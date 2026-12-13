-- Compressed audio for a live transcription.
--
-- The transcript is built from 7-second PCM chunks that are sent to the provider and
-- discarded, so nothing lets a practitioner listen back to what was actually said. A
-- recording keeps the original microphone audio as compressed Opus (24 kbps mono),
-- stored as one row per uploaded fragment rather than one BYTEA column: appending to a
-- single value rewrites and re-TOASTs the whole column on every chunk, and fragments
-- leave a recoverable partial recording when a tab closes mid-session.

CREATE SEQUENCE IF NOT EXISTS public.patient_recordings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE TABLE IF NOT EXISTS public.patient_recordings (
    id integer DEFAULT nextval('public.patient_recordings_id_seq'::regclass) NOT NULL,
    domain character varying(100) NOT NULL,
    patient_id integer NOT NULL,
    transcription_id integer,
    -- One recording per client session: a retried fragment resolves to the row the
    -- first upload created instead of starting a second recording.
    client_id character varying(100) NOT NULL,
    status character varying(20) DEFAULT 'recording'::character varying NOT NULL,
    mime_type character varying(100) DEFAULT 'audio/webm'::character varying NOT NULL,
    codec character varying(20) DEFAULT 'opus'::character varying NOT NULL,
    audio_seconds numeric,
    chunk_count integer DEFAULT 0 NOT NULL,
    total_bytes bigint DEFAULT 0 NOT NULL,
    started_at timestamp with time zone DEFAULT now(),
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT patient_recordings_pkey PRIMARY KEY (id),
    CONSTRAINT patient_recordings_domain_client_key UNIQUE (domain, client_id),
    CONSTRAINT patient_recordings_transcription_id_fkey
        FOREIGN KEY (transcription_id) REFERENCES public.patient_transcriptions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS patient_recordings_domain_patient_idx
    ON public.patient_recordings (domain, patient_id);

CREATE INDEX IF NOT EXISTS patient_recordings_transcription_idx
    ON public.patient_recordings (transcription_id);

CREATE TABLE IF NOT EXISTS public.patient_recording_chunks (
    recording_id integer NOT NULL,
    -- The chunks table carries its own domain so the tenant policy can filter it
    -- directly; relying on the parent row's policy would leave direct chunk reads
    -- unprotected.
    domain character varying(100) NOT NULL,
    chunk_index integer NOT NULL,
    byte_length integer NOT NULL,
    chunk_data bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT patient_recording_chunks_pkey PRIMARY KEY (recording_id, chunk_index),
    CONSTRAINT patient_recording_chunks_recording_id_fkey
        FOREIGN KEY (recording_id) REFERENCES public.patient_recordings(id) ON DELETE CASCADE
);
ALTER TABLE public.patient_recordings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dev_allow_all_patient_recordings ON public.patient_recordings;
DROP POLICY IF EXISTS patient_recordings_rls_policy ON public.patient_recordings;
DROP POLICY IF EXISTS patient_recordings_access_policy ON public.patient_recordings;
DROP POLICY IF EXISTS patient_recordings_domain_policy ON public.patient_recordings;
CREATE POLICY patient_recordings_domain_policy ON public.patient_recordings
    FOR ALL
    TO practice_manager_app
    USING (
        current_setting('app.current_role', true) = 'superadmin'
        OR domain = current_setting('app.current_domain', true)
    )
    WITH CHECK (
        current_setting('app.current_role', true) = 'superadmin'
        OR domain = current_setting('app.current_domain', true)
    );

ALTER TABLE public.patient_recording_chunks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS dev_allow_all_patient_recording_chunks ON public.patient_recording_chunks;
DROP POLICY IF EXISTS patient_recording_chunks_rls_policy ON public.patient_recording_chunks;
DROP POLICY IF EXISTS patient_recording_chunks_access_policy ON public.patient_recording_chunks;
DROP POLICY IF EXISTS patient_recording_chunks_domain_policy ON public.patient_recording_chunks;
CREATE POLICY patient_recording_chunks_domain_policy ON public.patient_recording_chunks
    FOR ALL
    TO practice_manager_app
    USING (
        current_setting('app.current_role', true) = 'superadmin'
        OR domain = current_setting('app.current_domain', true)
    )
    WITH CHECK (
        current_setting('app.current_role', true) = 'superadmin'
        OR domain = current_setting('app.current_domain', true)
    );
