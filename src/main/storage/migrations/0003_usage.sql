-- [usage] Usage events (messages / responses / limit hits) and Claude official-page snapshots.
CREATE TABLE IF NOT EXISTS usage_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id       TEXT NOT NULL,
  type             TEXT NOT NULL,            -- 'message' | 'response' | 'limit'
  tokens_in_approx INTEGER NOT NULL DEFAULT 0,
  tokens_out_approx INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL          -- epoch ms
);
CREATE INDEX IF NOT EXISTS idx_usage_events_service_time ON usage_events (service_id, created_at);
CREATE INDEX IF NOT EXISTS idx_usage_events_time ON usage_events (created_at);

CREATE TABLE IF NOT EXISTS usage_snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  service_id  TEXT NOT NULL,
  session_pct REAL,
  weekly_pct  REAL,
  reset_at    INTEGER,                       -- epoch ms, nullable
  created_at  INTEGER NOT NULL               -- epoch ms
);
CREATE INDEX IF NOT EXISTS idx_usage_snapshots_service_time ON usage_snapshots (service_id, created_at);
