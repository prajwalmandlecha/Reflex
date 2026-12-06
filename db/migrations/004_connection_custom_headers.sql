-- Add optional custom static HTTP headers per bank connection (e.g. X-Sandbox-ID,
-- X-Tenant-ID) forwarded by the gateway on downstream requests.
ALTER TABLE bank_connections
    ADD COLUMN IF NOT EXISTS custom_headers JSONB NOT NULL DEFAULT '{}'::jsonb;
