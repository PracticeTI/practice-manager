-- Complete data and compatibility changes that used to run from lazy table
-- initialisers. Schema changes belong here now; runtime code only queries tables.

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'contacts'
          AND column_name = 'patient_id'
    ) THEN
        IF to_regclass('public.contact_patients') IS NOT NULL
           AND to_regclass('public.patients') IS NOT NULL THEN
            INSERT INTO public.contact_patients (domain, contact_id, patient_id)
            SELECT contacts.domain, contacts.id, contacts.patient_id
            FROM public.contacts
            JOIN public.patients ON patients.id = contacts.patient_id
            WHERE contacts.patient_id IS NOT NULL
            ON CONFLICT (contact_id, patient_id) DO NOTHING;
        END IF;

        ALTER TABLE public.contacts DROP COLUMN patient_id;
    END IF;
END
$$;

DO $$
DECLARE
    column_name text;
BEGIN
    IF to_regclass('public.outbound_messages') IS NOT NULL THEN
        FOR column_name IN
            SELECT columns.column_name
            FROM information_schema.columns AS columns
            WHERE columns.table_schema = 'public'
              AND columns.table_name = 'outbound_messages'
              AND columns.column_name IN (
                  'next_attempt_at',
                  'claimed_at',
                  'sent_at',
                  'created_at',
                  'updated_at'
              )
              AND columns.data_type = 'timestamp without time zone'
        LOOP
            EXECUTE format(
                'ALTER TABLE public.outbound_messages ALTER COLUMN %I TYPE TIMESTAMPTZ USING %I AT TIME ZONE current_setting(''TimeZone'')',
                column_name,
                column_name
            );
        END LOOP;

        ALTER TABLE public.outbound_messages
            ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP,
            ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(128);
    END IF;
END
$$;

DO $$
BEGIN
    IF to_regclass('public.patient_report_jobs') IS NOT NULL THEN
        ALTER TABLE public.patient_report_jobs
            ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP,
            ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(128);

        ALTER TABLE public.patient_report_jobs
            ALTER COLUMN patient_id DROP NOT NULL;
    END IF;
END
$$;

DELETE FROM public.patient_report_drafts AS drafts
WHERE drafts.last_job_id IS NULL
  AND drafts.id <> (
      SELECT keep.id
      FROM public.patient_report_drafts AS keep
      WHERE keep.last_job_id IS NULL
        AND keep.domain = drafts.domain
        AND keep.patient_id IS NOT DISTINCT FROM drafts.patient_id
      ORDER BY keep.updated_at DESC, keep.id DESC
      LIMIT 1
  );

CREATE UNIQUE INDEX IF NOT EXISTS patient_report_drafts_working_draft_unique
    ON public.patient_report_drafts (domain, patient_id)
    WHERE last_job_id IS NULL;
