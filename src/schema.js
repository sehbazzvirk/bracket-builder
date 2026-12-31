// Tables are created automatically on the first request (see withSchema in worker.js).
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS tournaments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    items TEXT NOT NULL,
    config TEXT NOT NULL,
    results_by TEXT NOT NULL,
    forecast_visibility TEXT NOT NULL,
    admin_hash TEXT NOT NULL,
    password_hash TEXT,
    access_token TEXT,
    locked INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS results (
    tournament_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_by TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (tournament_id, key)
  ) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (tournament_id, name_key)
  )`,
  `CREATE TABLE IF NOT EXISTS forecasts (
    id TEXT PRIMARY KEY,
    tournament_id TEXT NOT NULL,
    player_id TEXT NOT NULL,
    base TEXT NOT NULL,
    picks TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS forecasts_by_tournament ON forecasts (tournament_id, created_at)',
  'CREATE INDEX IF NOT EXISTS forecasts_by_player ON forecasts (player_id)',
  `CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tournament_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    who TEXT NOT NULL,
    action TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS events_by_tournament ON events (tournament_id, id)',
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    hits INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS rate_limits_by_expiry ON rate_limits (expires_at)',
];
