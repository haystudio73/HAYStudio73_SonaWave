import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient, type Client as LibsqlClient } from '@libsql/client/web';

export interface UsageStatsPayload {
  visitCount: number;
  exportCount: number;
  formatCounts: {
    mp4: number;
    mov: number;
    webm: number;
  };
  lastVisitAt: string | null;
  lastExportAt: string | null;
  storageMode: 'turso' | 'local-sqlite' | 'tmp-sqlite' | 'tmp-json';
}

const VALID_FORMATS = new Set(['mp4', 'mov', 'webm']);
const COUNTER_KEYS = [
  'total_visits',
  'total_exports',
  'mp4_exports',
  'mov_exports',
  'webm_exports',
] as const;

export function sanitizeFormat(raw: unknown): 'mp4' | 'mov' | 'webm' | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.toLowerCase().trim();
  return VALID_FORMATS.has(normalized) ? (normalized as 'mp4' | 'mov' | 'webm') : null;
}

export function sanitizeResolution(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 16);
  return /^[a-zA-Z0-9._-]+$/.test(trimmed) ? trimmed : null;
}

function getTursoConfig(): { url: string; authToken?: string } | null {
  const rawUrl = (process.env.TURSO_DATABASE_URL || '').trim();
  if (!rawUrl) return null;

  // @libsql/client/web uses HTTPS/HTTP transport (pure JS, zero native binaries on Vercel)
  const httpUrl = rawUrl.startsWith('libsql://')
    ? `https://${rawUrl.slice('libsql://'.length)}`
    : rawUrl;

  if (!httpUrl.startsWith('https://') && !httpUrl.startsWith('http://')) {
    return null;
  }

  const authToken = (process.env.TURSO_AUTH_TOKEN || '').trim() || undefined;
  return { url: httpUrl, authToken };
}

// --- Mode 1: Persistent Cloud SQLite (Turso / libSQL over HTTPS) ---

let tursoClient: LibsqlClient | null = null;
let tursoInitPromise: Promise<void> | null = null;

async function getTursoClient(): Promise<LibsqlClient | null> {
  const cfg = getTursoConfig();
  if (!cfg) return null;

  if (!tursoClient) {
    tursoClient = createClient({
      url: cfg.url,
      authToken: cfg.authToken,
    });
  }

  if (!tursoInitPromise) {
    tursoInitPromise = (async () => {
      await tursoClient!.batch(
        [
          `CREATE TABLE IF NOT EXISTS usage_counters (
            key TEXT PRIMARY KEY,
            value INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          `CREATE TABLE IF NOT EXISTS usage_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_type TEXT NOT NULL,
            format TEXT,
            resolution TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
          )`,
          ...COUNTER_KEYS.map((key) => ({
            sql: `INSERT OR IGNORE INTO usage_counters (key, value, updated_at) VALUES (?, 0, datetime('now'))`,
            args: [key],
          })),
        ],
        'write'
      );
    })().catch((err) => {
      tursoInitPromise = null;
      throw err;
    });
  }

  await tursoInitPromise;
  return tursoClient;
}

async function readTursoStats(client: LibsqlClient): Promise<UsageStatsPayload> {
  const [countersRes, lastVisitRes, lastExportRes] = await client.batch(
    [
      { sql: 'SELECT key, value FROM usage_counters', args: [] },
      {
        sql: `SELECT created_at FROM usage_events WHERE event_type = ? ORDER BY id DESC LIMIT 1`,
        args: ['visit'],
      },
      {
        sql: `SELECT created_at FROM usage_events WHERE event_type = ? ORDER BY id DESC LIMIT 1`,
        args: ['export'],
      },
    ],
    'read'
  );

  const map: Record<string, number> = {};
  for (const row of countersRes.rows) {
    const k = String(row.key ?? '');
    map[k] = Number(row.value ?? 0);
  }

  const lastVisitAt = lastVisitRes.rows[0]?.created_at
    ? String(lastVisitRes.rows[0].created_at)
    : null;
  const lastExportAt = lastExportRes.rows[0]?.created_at
    ? String(lastExportRes.rows[0].created_at)
    : null;

  return {
    visitCount: map['total_visits'] ?? 0,
    exportCount: map['total_exports'] ?? 0,
    formatCounts: {
      mp4: map['mp4_exports'] ?? 0,
      mov: map['mov_exports'] ?? 0,
      webm: map['webm_exports'] ?? 0,
    },
    lastVisitAt,
    lastExportAt,
    storageMode: 'turso',
  };
}

// --- Mode 2: Local / Serverless /tmp SQLite Fallback ---

interface SyncDbLike {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): Record<string, unknown> | undefined;
    all(...params: unknown[]): Array<Record<string, unknown>>;
  };
}

let localDbInstance: SyncDbLike | null = null;
let localStorageMode: 'local-sqlite' | 'tmp-sqlite' = 'local-sqlite';

function resolveLocalDbPath(): { dbPath: string; mode: 'local-sqlite' | 'tmp-sqlite' } {
  const isVercel = Boolean(process.env.VERCEL);
  const projectDataDir = path.resolve(process.cwd(), 'data');
  const projectDbPath = path.join(projectDataDir, 'usage_stats.sqlite');

  if (!isVercel) {
    try {
      fs.mkdirSync(projectDataDir, { recursive: true });
      fs.accessSync(projectDataDir, fs.constants.W_OK);
      return { dbPath: projectDbPath, mode: 'local-sqlite' };
    } catch {
      // Fall through to writable temp directory
    }
  }

  const tmpDbPath = path.join(os.tmpdir(), 'usage_stats.sqlite');
  if (!fs.existsSync(tmpDbPath) && fs.existsSync(projectDbPath)) {
    try {
      fs.copyFileSync(projectDbPath, tmpDbPath);
    } catch {
      // Non-fatal; fresh DB will be initialized in /tmp
    }
  }
  return { dbPath: tmpDbPath, mode: 'tmp-sqlite' };
}

async function getLocalSqliteDb(): Promise<{
  db: SyncDbLike | null;
  mode: 'local-sqlite' | 'tmp-sqlite' | 'tmp-json';
}> {
  if (localDbInstance) {
    return { db: localDbInstance, mode: localStorageMode };
  }

  const { dbPath, mode } = resolveLocalDbPath();
  localStorageMode = mode;

  let db: SyncDbLike | null = null;
  try {
    const BetterSqlite3 = (await import('better-sqlite3')).default;
    const betterDb = new BetterSqlite3(dbPath);
    betterDb.pragma('journal_mode = WAL');
    betterDb.pragma('busy_timeout = 5000');
    db = betterDb as unknown as SyncDbLike;
  } catch {
    try {
      // Fallback to Node 22 built-in node:sqlite if native better-sqlite3 binary is unavailable
      const nodeSqlite = await import('node:sqlite');
      const syncDb = new nodeSqlite.DatabaseSync(dbPath);
      syncDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
      db = syncDb as unknown as SyncDbLike;
    } catch {
      db = null;
    }
  }

  if (!db) {
    return { db: null, mode: 'tmp-json' };
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS usage_counters (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      format TEXT,
      resolution TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const ensureStmt = db.prepare(`
    INSERT OR IGNORE INTO usage_counters (key, value, updated_at)
    VALUES (?, 0, datetime('now'))
  `);
  for (const key of COUNTER_KEYS) {
    ensureStmt.run(key);
  }

  localDbInstance = db;
  return { db, mode };
}

function readLocalStats(db: SyncDbLike, mode: 'local-sqlite' | 'tmp-sqlite'): UsageStatsPayload {
  const rows = db.prepare('SELECT key, value FROM usage_counters').all();
  const map: Record<string, number> = {};
  for (const row of rows) {
    map[String(row.key ?? '')] = Number(row.value ?? 0);
  }

  const lastVisitRow = db
    .prepare(`SELECT created_at FROM usage_events WHERE event_type = ? ORDER BY id DESC LIMIT 1`)
    .get('visit');
  const lastExportRow = db
    .prepare(`SELECT created_at FROM usage_events WHERE event_type = ? ORDER BY id DESC LIMIT 1`)
    .get('export');

  return {
    visitCount: map['total_visits'] ?? 0,
    exportCount: map['total_exports'] ?? 0,
    formatCounts: {
      mp4: map['mp4_exports'] ?? 0,
      mov: map['mov_exports'] ?? 0,
      webm: map['webm_exports'] ?? 0,
    },
    lastVisitAt: lastVisitRow?.created_at ? String(lastVisitRow.created_at) : null,
    lastExportAt: lastExportRow?.created_at ? String(lastExportRow.created_at) : null,
    storageMode: mode,
  };
}

// --- Mode 3: Emergency /tmp JSON fallback (if neither Turso nor SQLite driver is available) ---

const TMP_JSON_PATH = path.join(os.tmpdir(), 'usage_stats_fallback.json');

function readTmpJsonStats(): UsageStatsPayload {
  try {
    if (fs.existsSync(TMP_JSON_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TMP_JSON_PATH, 'utf8')) as Partial<UsageStatsPayload>;
      return {
        visitCount: Number(parsed.visitCount ?? 0),
        exportCount: Number(parsed.exportCount ?? 0),
        formatCounts: {
          mp4: Number(parsed.formatCounts?.mp4 ?? 0),
          mov: Number(parsed.formatCounts?.mov ?? 0),
          webm: Number(parsed.formatCounts?.webm ?? 0),
        },
        lastVisitAt: typeof parsed.lastVisitAt === 'string' ? parsed.lastVisitAt : null,
        lastExportAt: typeof parsed.lastExportAt === 'string' ? parsed.lastExportAt : null,
        storageMode: 'tmp-json',
      };
    }
  } catch {
    // Ignore malformed file and start fresh
  }
  return {
    visitCount: 0,
    exportCount: 0,
    formatCounts: { mp4: 0, mov: 0, webm: 0 },
    lastVisitAt: null,
    lastExportAt: null,
    storageMode: 'tmp-json',
  };
}

function writeTmpJsonStats(stats: UsageStatsPayload): UsageStatsPayload {
  try {
    fs.writeFileSync(TMP_JSON_PATH, JSON.stringify(stats), 'utf8');
  } catch {
    // Non-fatal in read-only edge cases
  }
  return stats;
}

// --- Public API ---

export async function getUsageStats(): Promise<UsageStatsPayload> {
  const turso = await getTursoClient();
  if (turso) {
    return readTursoStats(turso);
  }

  const { db, mode } = await getLocalSqliteDb();
  if (!db || mode === 'tmp-json') {
    return readTmpJsonStats();
  }
  return readLocalStats(db, mode);
}

export async function recordVisit(): Promise<UsageStatsPayload> {
  const turso = await getTursoClient();
  if (turso) {
    await turso.batch(
      [
        {
          sql: `INSERT INTO usage_counters (key, value, updated_at)
                VALUES (?, 1, datetime('now'))
                ON CONFLICT(key) DO UPDATE SET
                  value = value + 1,
                  updated_at = datetime('now')`,
          args: ['total_visits'],
        },
        {
          sql: `INSERT INTO usage_events (event_type, format, resolution, created_at)
                VALUES (?, NULL, NULL, datetime('now'))`,
          args: ['visit'],
        },
      ],
      'write'
    );
    return readTursoStats(turso);
  }

  const { db, mode } = await getLocalSqliteDb();
  if (!db || mode === 'tmp-json') {
    const current = readTmpJsonStats();
    current.visitCount += 1;
    current.lastVisitAt = new Date().toISOString();
    return writeTmpJsonStats(current);
  }
  db.prepare(
    `INSERT INTO usage_counters (key, value, updated_at)
     VALUES (?, 1, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value = value + 1,
       updated_at = datetime('now')`
  ).run('total_visits');
  db.prepare(
    `INSERT INTO usage_events (event_type, format, resolution, created_at)
     VALUES (?, NULL, NULL, datetime('now'))`
  ).run('visit');

  return readLocalStats(db, mode);
}

export async function recordExport(
  rawFormat: unknown,
  rawResolution: unknown
): Promise<UsageStatsPayload> {
  const validFormat = sanitizeFormat(rawFormat);
  const validResolution = sanitizeResolution(rawResolution);

  const turso = await getTursoClient();
  if (turso) {
    const statements: Array<{ sql: string; args: Array<string | null> }> = [
      {
        sql: `INSERT INTO usage_counters (key, value, updated_at)
              VALUES (?, 1, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = value + 1,
                updated_at = datetime('now')`,
        args: ['total_exports'],
      },
    ];

    if (validFormat) {
      statements.push({
        sql: `INSERT INTO usage_counters (key, value, updated_at)
              VALUES (?, 1, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = value + 1,
                updated_at = datetime('now')`,
        args: [`${validFormat}_exports`],
      });
    }

    statements.push({
      sql: `INSERT INTO usage_events (event_type, format, resolution, created_at)
            VALUES (?, ?, ?, datetime('now'))`,
      args: ['export', validFormat, validResolution],
    });

    await turso.batch(statements, 'write');
    return readTursoStats(turso);
  }

  const { db, mode } = await getLocalSqliteDb();
  if (!db || mode === 'tmp-json') {
    const current = readTmpJsonStats();
    current.exportCount += 1;
    if (validFormat) {
      current.formatCounts[validFormat] += 1;
    }
    current.lastExportAt = new Date().toISOString();
    return writeTmpJsonStats(current);
  }
  const incStmt = db.prepare(
    `INSERT INTO usage_counters (key, value, updated_at)
     VALUES (?, 1, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET
       value = value + 1,
       updated_at = datetime('now')`
  );
  incStmt.run('total_exports');
  if (validFormat) {
    incStmt.run(`${validFormat}_exports`);
  }
  db.prepare(
    `INSERT INTO usage_events (event_type, format, resolution, created_at)
     VALUES (?, ?, ?, datetime('now'))`
  ).run('export', validFormat, validResolution);

  return readLocalStats(db, mode);
}
