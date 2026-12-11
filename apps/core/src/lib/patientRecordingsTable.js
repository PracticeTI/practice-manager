import { detectDatabaseType, getDatabaseConnection } from '@/lib/database'
import { runOptionalDdl, whenTablesMissing } from './pgOptionalDdl.js'

/**
 * Compressed audio for a live transcription.
 *
 * The transcript is built from 7-second PCM chunks that are sent to the provider and
 * discarded. A recording keeps the microphone audio as Opus and stores one row per
 * uploaded fragment: appending to a single BYTEA column rewrites the whole value on
 * every chunk, and fragments leave a partial recording recoverable after a crash.
 *
 * The schema of record is the migration in `packages/db/supabase/migrations`; this
 * initialiser exists for installs that never run it, and creates the same shape.
 */
const CREATE_TABLES_SQL = `
    CREATE TABLE IF NOT EXISTS patient_recordings (
        id integer DEFAULT nextval('patient_recordings_id_seq'::regclass) NOT NULL,
        domain VARCHAR(100) NOT NULL,
        patient_id INTEGER NOT NULL,
        transcription_id INTEGER,
        client_id VARCHAR(100) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'recording',
        mime_type VARCHAR(100) NOT NULL DEFAULT 'audio/webm',
        codec VARCHAR(20) NOT NULL DEFAULT 'opus',
        audio_seconds NUMERIC,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        total_bytes BIGINT NOT NULL DEFAULT 0,
        started_at TIMESTAMPTZ DEFAULT NOW(),
        completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT patient_recordings_pkey PRIMARY KEY (id),
        CONSTRAINT patient_recordings_domain_client_key UNIQUE (domain, client_id),
        CONSTRAINT patient_recordings_transcription_id_fkey
            FOREIGN KEY (transcription_id) REFERENCES patient_transcriptions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS patient_recording_chunks (
        recording_id INTEGER NOT NULL,
        domain VARCHAR(100) NOT NULL,
        chunk_index INTEGER NOT NULL,
        byte_length INTEGER NOT NULL,
        chunk_data BYTEA NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT patient_recording_chunks_pkey PRIMARY KEY (recording_id, chunk_index),
        CONSTRAINT patient_recording_chunks_recording_id_fkey
            FOREIGN KEY (recording_id) REFERENCES patient_recordings(id) ON DELETE CASCADE
    )
`

export async function ensurePatientRecordingsTable() {
    const dbType = detectDatabaseType()
    if (dbType !== 'postgresql') {
        throw new Error('Recording storage requires a configured PostgreSQL database')
    }

    let connection = null
    try {
        connection = await getDatabaseConnection()

        // The sequence is created separately so the table's column default can name it.
        await whenTablesMissing(connection, ['patient_recordings', 'patient_recording_chunks'], async () => {
            await connection.query('CREATE SEQUENCE IF NOT EXISTS patient_recordings_id_seq')
            await connection.query(CREATE_TABLES_SQL)
        })

        // Index creation needs table ownership even when the index already exists, which
        // the runtime role deliberately does not have. `db:prepare` owns the real schema.
        await runOptionalDdl(connection, 'CREATE INDEX IF NOT EXISTS patient_recordings_domain_patient_idx ON patient_recordings(domain, patient_id)')
        await runOptionalDdl(connection, 'CREATE INDEX IF NOT EXISTS patient_recordings_transcription_idx ON patient_recordings(transcription_id)')
    } finally {
        if (connection?.end) {
            await connection.end().catch(() => { })
        }
    }
}
