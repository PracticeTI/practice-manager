/**
 * Schema upgrades a worker may attempt but never depends on.
 *
 * Queue tables used to create themselves on first write. They are owned by the
 * migrations in `packages/db/supabase/migrations` now, and the role a worker logs in
 * as is often not the table owner: hosted installs connect as `practice_manager_app`
 * (or a similar constrained login), which holds USAGE on `public` but no CREATE.
 *
 * PostgreSQL refuses *any* schema DDL for such a role — including
 * `CREATE TABLE IF NOT EXISTS` on a table that already exists — with SQLSTATE 42501.
 * Left unguarded, every worker cycle fails with `permission denied for schema public`
 * before it reads a single job. Probing first means a provisioned database issues no
 * DDL at all, and a genuinely missing table still fails loudly.
 *
 * Schema belongs to `db:init` (`npm run db:init --workspace @practice-manager/core`).
 */

/**
 * The tables among `tables` that do not exist yet.
 *
 * @param {{ query: Function }} connection
 * @param {string[]} tables
 * @returns {Promise<string[]>}
 */
export async function missingTables(connection, tables) {
    if (!Array.isArray(tables) || tables.length === 0) return []

    const result = await connection.query(
        `SELECT name FROM unnest($1::text[]) AS name
         WHERE to_regclass('public.' || quote_ident(name)) IS NULL`,
        [tables]
    )
    return (result?.rows || []).map((row) => row.name)
}

/**
 * True when PostgreSQL refused a statement for lack of ownership or privilege rather
 * than because the statement was wrong.
 *
 * @param {any} error
 * @returns {boolean}
 */
export function isDdlPermissionError(error) {
    if (!error) return false
    if (error.code === '42501') return true

    const message = String(error.message || '')
    return /must be owner of (table|relation|sequence)|permission denied for (table|relation|sequence|schema)/i.test(message)
}

const warnedStatements = new Set()

/**
 * Run a schema upgrade that is expected to already be in place.
 *
 * @param {{ query: Function }} connection
 * @param {string} sql
 * @returns {Promise<boolean>} Whether the statement ran.
 */
export async function runOptionalDdl(connection, sql) {
    try {
        await connection.query(sql)
        return true
    } catch (error) {
        if (!isDdlPermissionError(error)) throw error

        const normalized = String(sql).trim()
        if (!warnedStatements.has(normalized)) {
            warnedStatements.add(normalized)
            console.warn(`[optional-ddl] skipped, run as the table owner (npm run db:init): ${normalized}`)
        }

        return false
    }
}

function isDuplicateError(error) {
    const message = String(error?.message || '')
    return message.includes('already exists') || message.includes('Duplicate')
}

/**
 * Bring a queue-like table up to the shape its module describes.
 *
 * PostgreSQL: probe first so a provisioned database issues no DDL, then run the
 * additive upgrades through the owner-only guard. MySQL keeps the original sequence —
 * the engine is deprecated and has no `to_regclass` to probe with.
 *
 * @param {{ query: Function }} connection
 * @param {string} dbType
 * @param {string} table
 * @param {{ create: string, additions?: string[], indexes?: string[] }} schema
 * @returns {Promise<{ created: boolean, owned: boolean }>}
 */
export async function ensureTableSchema(connection, dbType, table, schema) {
    if (dbType !== 'postgresql') {
        await connection.query(schema.create)

        for (const addition of schema.additions || []) {
            try {
                await connection.query(`ALTER TABLE ${table} ${addition}`)
            } catch (error) {
                if (!isDuplicateError(error)) throw error
            }
        }

        for (const indexStatement of schema.indexes || []) {
            try {
                await connection.query(indexStatement)
            } catch (error) {
                if (!isDuplicateError(error)) throw error
            }
        }

        return { created: true, owned: true }
    }

    const missing = await missingTables(connection, [table])
    const created = missing.length > 0
    if (created) await connection.query(schema.create)

    let owned = true
    for (const addition of schema.additions || []) {
        if (!(await runOptionalDdl(connection, `ALTER TABLE ${table} ${addition}`))) {
            // Every remaining upgrade targets the same table, so they would all be
            // refused for the same reason. One warning per table is enough.
            owned = false
            break
        }
    }

    for (const indexStatement of schema.indexes || []) {
        if (!(await runOptionalDdl(connection, indexStatement))) owned = false
    }

    return { created, owned }
}
