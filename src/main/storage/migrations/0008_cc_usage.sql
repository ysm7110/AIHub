-- [cc] Token usage card (cc:usageSummary): finished-run logs (role 'log') are summed by time range.
-- Partial index so the period filter only scans log rows. No data change: existing logs are counted as they are
-- (tokens live in cc_messages.content JSON at $.log.tokensIn / $.log.tokensOut / $.log.costUsd).
CREATE INDEX IF NOT EXISTS idx_cc_messages_log_time ON cc_messages (created_at, room_id) WHERE role = 'log';
