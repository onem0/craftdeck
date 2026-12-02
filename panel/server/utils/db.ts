// SQLite storage for panel data (audit log, sessions, automation rules, settings, SDK modules, key-value store).
// Uses node:sqlite (built into Node >= 22.13), so no native module has to be compiled.
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { chmodSync } from 'node:fs'

let db: DatabaseSync | null = null

/** SQL, or a function for migrations that convert data. Each one runs in a transaction together with user_version. */
const MIGRATIONS: (string | ((db: DatabaseSync) => void))[] = [
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS audit (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     ts TEXT NOT NULL,
     source TEXT NOT NULL,      -- ui | cli | api | scheduler | system
     actor TEXT NOT NULL,       -- e.g. ui@192.168.1.5, cli, scheduler
     action TEXT NOT NULL,      -- e.g. server.restart
     target TEXT,               -- e.g. main
     details TEXT,              -- JSON
     ok INTEGER NOT NULL DEFAULT 1,
     message TEXT
   );
   CREATE INDEX IF NOT EXISTS audit_ts ON audit(ts);
   CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created TEXT NOT NULL, expires TEXT NOT NULL, ip TEXT);
   CREATE TABLE IF NOT EXISTS rules (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     enabled INTEGER NOT NULL DEFAULT 0,
     trigger TEXT NOT NULL,     -- JSON: {type:'at', at} | {type:'cron', cron}
     actions TEXT NOT NULL,     -- JSON array
     catch_up INTEGER NOT NULL DEFAULT 1,
     last_run TEXT,
     last_result TEXT,
     missed TEXT,
     created TEXT NOT NULL,
     updated TEXT NOT NULL
   );`,
  // craftdeck SDK: modules (descriptor reported by plugins), their settings per scope, key-value store, service tokens
  `CREATE TABLE IF NOT EXISTS modules (id TEXT PRIMARY KEY, name TEXT NOT NULL, descriptor TEXT NOT NULL, updated TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS module_settings (
     module TEXT NOT NULL, scope TEXT NOT NULL, scope_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated TEXT NOT NULL,
     PRIMARY KEY (module, scope, scope_id, key)
   );
   CREATE TABLE IF NOT EXISTS kv (
     scope TEXT NOT NULL, scope_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated TEXT NOT NULL,
     PRIMARY KEY (scope, scope_id, key)
   );
   CREATE TABLE IF NOT EXISTS service_tokens (service TEXT PRIMARY KEY, hash TEXT NOT NULL, created TEXT NOT NULL);`,
  // which tasks (or task-less services) may provide a module: JSON array of "task:<name>" / "service:<id>";
  // NULL = not bound yet (bound to the first provider that registers it)
  `ALTER TABLE modules ADD COLUMN providers TEXT;`,
  // MCP server: tokens with their own permissions (only the sha256 hash of the token is stored)
  `CREATE TABLE IF NOT EXISTS mcp_tokens (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     hash TEXT NOT NULL UNIQUE,
     prefix TEXT NOT NULL,
     enabled INTEGER NOT NULL DEFAULT 1,
     permissions TEXT NOT NULL, -- JSON: {permission: {targets?, commands?, paths?}} (format 1, 0.6.x; '{}' since 0.7)
     expires TEXT,
     created TEXT NOT NULL,
     updated TEXT NOT NULL,
     last_used TEXT,
     last_ip TEXT
   );`,
  // MCP permissions in format 2 ({permission: {targets?, limits?}}, see mcp-policy.ts) in their own column. Tokens of
  // 0.6 keep exactly what they could do (world.time_weather -> world.time + world.weather, command and path patterns
  // -> limits). The old column is emptied, so an older craftdeck sees tokens without permissions (fail closed).
  (d) => {
    d.exec('ALTER TABLE mcp_tokens ADD COLUMN grants TEXT')
    const upd = d.prepare('UPDATE mcp_tokens SET grants = ?, permissions = ? WHERE id = ?')
    for (const r of d.prepare('SELECT id, permissions, updated FROM mcp_tokens').all() as { id: string; permissions: string; updated: string }[]) {
      let v1: unknown = {}
      try { v1 = JSON.parse(r.permissions) } catch {}
      upd.run(grantsColumn(mcpGrantsFromV1(v1), r.updated), '{}', r.id)
    }
  },
  // server list icons of the proxy (64×64 PNG), referenced by id from the bridge settings (see icons.ts)
  `CREATE TABLE IF NOT EXISTS proxy_icons (id TEXT PRIMARY KEY, name TEXT NOT NULL, png BLOB NOT NULL, created TEXT NOT NULL);`,
  // backups (see backup-*.ts): every run, and the snapshots of every target as the target last listed them
  `CREATE TABLE IF NOT EXISTS backup_runs (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     kind TEXT NOT NULL,        -- backup | restore | check | prune
     plan TEXT,                 -- plan id (NULL: safety backup, restore …)
     target TEXT NOT NULL,
     source TEXT NOT NULL,      -- server:<id> | template:<ref> | templates | craftdeck | luckperms
     reason TEXT NOT NULL,      -- schedule | manual | automation | safety:<action> | seed
     actor TEXT,
     state TEXT NOT NULL,       -- running | done | failed | skipped
     started TEXT NOT NULL,
     finished TEXT,
     snapshot TEXT,             -- restic snapshot id or archive path
     bytes_added INTEGER,
     bytes_total INTEGER,
     files INTEGER,
     message TEXT,
     job TEXT
   );
   CREATE INDEX IF NOT EXISTS backup_runs_started ON backup_runs(started);
   CREATE INDEX IF NOT EXISTS backup_runs_source ON backup_runs(source, started);
   CREATE TABLE IF NOT EXISTS backup_snapshots (
     target TEXT NOT NULL,
     id TEXT NOT NULL,          -- restic snapshot id or archive path below <target>/archives
     kind TEXT NOT NULL,        -- restic | archive
     source TEXT,
     plan TEXT,
     safety INTEGER NOT NULL DEFAULT 0,
     time TEXT NOT NULL,
     size INTEGER,
     base TEXT,                 -- folder the snapshot was taken of (restic)
     paths TEXT,                -- JSON: what of that folder it holds (relative; ["."] = all)
     tags TEXT,                 -- JSON
     PRIMARY KEY (target, id)
   );
   CREATE INDEX IF NOT EXISTS backup_snapshots_source ON backup_snapshots(source, time);`,
  // the repository a snapshot is in: NULL = the panel's (restic/), else a node's own (restic-node-<node>/)
  `ALTER TABLE backup_snapshots ADD COLUMN repo TEXT;`
]

export function useDb (): DatabaseSync {
  if (db) return db
  ensureHome()
  const file = join(DATA_DIR, 'craftdeck.db')
  db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;')
  try { chmodSync(file, 0o600) } catch {}
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    const m = MIGRATIONS[v]!
    db.exec('BEGIN IMMEDIATE')
    try {
      if (typeof m === 'function') m(db)
      else db.exec(m)
      db.exec(`PRAGMA user_version = ${v + 1}`)
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  return db
}

export function getSetting (key: string): string | undefined {
  const r = useDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return r?.value
}

export function setSetting (key: string, value: string): void {
  useDb().prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}
