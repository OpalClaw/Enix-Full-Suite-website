-- =============================================================================
-- Migration 0005 — Integrations build-out
-- =============================================================================
-- Covers:
--   • contracts: docusign_* -> documenso_* (column + index renames)
--   • materials: ABC Supply ordering bridge (order id + status)
--   • appointments: google_event_id for two-way calendar sync
--   • jobs: convenience link to the chosen EagleView report
--   • webhook_events: provider/event idempotency ledger
--
-- The column/index renames are wrapped in idempotency guards so the file is
-- safe even if a prior partial run already applied some of them. The migration
-- runner (schema_migrations tracker) prevents normal re-runs; the guards cover
-- the partial-failure recovery case.
-- =============================================================================

-- ---- contracts: docusign -> documenso -----------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'contracts' AND column_name = 'docusign_envelope_id') THEN
    ALTER TABLE contracts RENAME COLUMN docusign_envelope_id TO documenso_document_id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'contracts' AND column_name = 'docusign_status') THEN
    ALTER TABLE contracts RENAME COLUMN docusign_status TO documenso_status;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_name = 'contracts' AND column_name = 'docusign_last_event_at') THEN
    ALTER TABLE contracts RENAME COLUMN docusign_last_event_at TO documenso_last_event_at;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'contracts_docusign_envelope_idx') THEN
    ALTER INDEX contracts_docusign_envelope_idx RENAME TO contracts_documenso_document_idx;
  END IF;
END $$;

-- ---- R2 object keys for generated PDFs ----------------------------------
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS document_key varchar(500);
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS document_key varchar(500);

-- ---- Airtable one-way mirror: record id storage on estimates ---------------
ALTER TABLE estimates ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ---- materials: ordering bridge -----------------------------------------
ALTER TABLE materials ADD COLUMN IF NOT EXISTS abc_supply_order_id varchar(100);
ALTER TABLE materials ADD COLUMN IF NOT EXISTS order_status varchar(30) NOT NULL DEFAULT 'draft';

-- ---- appointments: google calendar --------------------------------------
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS google_event_id varchar(200);

-- ---- jobs: convenience link to the chosen eagleview report (nullable) ----
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS eagleview_report_id uuid;

-- ---- email deliverability suppression (Mailgun complaints / hard bounces) --
ALTER TABLE customers ADD COLUMN IF NOT EXISTS do_not_contact boolean NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS do_not_contact boolean NOT NULL DEFAULT false;

-- ---- webhook idempotency ledger -----------------------------------------
CREATE TABLE IF NOT EXISTS webhook_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider    text NOT NULL,
  event_id    text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS webhook_events_provider_event_idx
  ON webhook_events (provider, event_id);

-- ---- app_settings: integration.docusign -> integration.documenso ---------
-- Rename the legacy DocuSign settings row to Documenso with the new config
-- shape. Idempotent: only acts if the old key still exists and the new one
-- does not. If neither exists, seed a disabled Documenso row.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app_settings WHERE key = 'integration.docusign')
     AND NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'integration.documenso') THEN
    UPDATE app_settings
       SET key = 'integration.documenso',
           value = '{"api_key":"","api_base":"https://app.documenso.com/api/v2","webhook_secret":"","enabled":false}'::jsonb,
           description = 'Documenso e-signature credentials. Powers Contracts e-signature.'
     WHERE key = 'integration.docusign';
  ELSIF EXISTS (SELECT 1 FROM app_settings WHERE key = 'integration.docusign')
        AND EXISTS (SELECT 1 FROM app_settings WHERE key = 'integration.documenso') THEN
    DELETE FROM app_settings WHERE key = 'integration.docusign';
  ELSIF NOT EXISTS (SELECT 1 FROM app_settings WHERE key = 'integration.documenso') THEN
    INSERT INTO app_settings (key, value, is_secret, description)
    VALUES ('integration.documenso',
            '{"api_key":"","api_base":"https://app.documenso.com/api/v2","webhook_secret":"","enabled":false}'::jsonb,
            true,
            'Documenso e-signature credentials. Powers Contracts e-signature.');
  END IF;
END $$;
