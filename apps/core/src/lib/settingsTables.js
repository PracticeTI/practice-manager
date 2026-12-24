/**
 * Read-only availability probe for the settings tables provisioned by migrations.
 */
export const SETTINGS_TABLES = ['system_settings', 'domain_settings', 'user_settings']

const EXISTS_SQL = `
  SELECT to_regclass('public.system_settings') IS NOT NULL AS system_settings,
         to_regclass('public.domain_settings') IS NOT NULL AS domain_settings,
         to_regclass('public.user_settings') IS NOT NULL AS user_settings
`

export function createSettingsTablesProbe({ logger = console } = {}) {
    const state = { present: false, warned: false }
    let inFlight = null

    async function probe(connection) {
        try {
            const result = await connection.query(EXISTS_SQL)
            const row = result?.rows?.[0] || {}
            state.present = SETTINGS_TABLES.every((table) => row[table] === true)
        } catch (error) {
            state.present = false
            if (!state.warned) {
                state.warned = true
                logger.warn(`[settings] settings schema is unavailable (${error?.message || error}). Run database migrations.`)
            }
        }
        return state.present
    }

    return {
        async ensure(connection) {
            if (!connection?.query) throw new Error('A PostgreSQL connection is required')
            if (state.present) return true
            if (!inFlight) {
                inFlight = probe(connection).finally(() => {
                    inFlight = null
                })
            }
            return inFlight
        },
        isPresent: () => state.present,
        reset: () => {
            state.present = false
            state.warned = false
        },
    }
}

export const settingsTablesProbe = createSettingsTablesProbe()
