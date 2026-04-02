import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, unlinkSync, mkdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

// Override STORE_DIR before importing db module
const PROJECT_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const TEST_STORE = path.join(PROJECT_ROOT, 'store', 'test')

// We test db by directly using better-sqlite3 to verify schema correctness
import Database from 'better-sqlite3'

const TEST_DB_PATH = path.join(TEST_STORE, 'test.db')

let db: Database.Database

beforeEach(() => {
  mkdirSync(TEST_STORE, { recursive: true })
  db = new Database(TEST_DB_PATH)
  db.pragma('journal_mode = WAL')

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      chat_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      topic_key TEXT,
      content TEXT NOT NULL,
      sector TEXT NOT NULL CHECK(sector IN ('semantic','episodic')),
      salience REAL NOT NULL DEFAULT 1.0,
      created_at INTEGER NOT NULL,
      accessed_at INTEGER NOT NULL
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule TEXT NOT NULL,
      next_run INTEGER NOT NULL,
      last_run INTEGER,
      last_result TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused')),
      created_at INTEGER NOT NULL
    )
  `)
})

afterEach(() => {
  db.close()
  try { unlinkSync(TEST_DB_PATH) } catch { /* ignore */ }
})

describe('sessions table', () => {
  it('stores and retrieves a session', () => {
    const now = Math.floor(Date.now() / 1000)
    db.prepare('INSERT INTO sessions (chat_id, session_id, updated_at) VALUES (?,?,?)')
      .run('123', 'sess-abc', now)
    const row = db.prepare('SELECT session_id FROM sessions WHERE chat_id=?').get('123') as { session_id: string }
    expect(row.session_id).toBe('sess-abc')
  })

  it('upserts session on conflict', () => {
    const now = Math.floor(Date.now() / 1000)
    db.prepare('INSERT INTO sessions (chat_id, session_id, updated_at) VALUES (?,?,?)').run('123', 'old', now)
    db.prepare(`
      INSERT INTO sessions (chat_id, session_id, updated_at)
      VALUES (?,?,?)
      ON CONFLICT(chat_id) DO UPDATE SET session_id=excluded.session_id, updated_at=excluded.updated_at
    `).run('123', 'new', now + 1)
    const row = db.prepare('SELECT session_id FROM sessions WHERE chat_id=?').get('123') as { session_id: string }
    expect(row.session_id).toBe('new')
  })
})

describe('memories table', () => {
  it('stores semantic and episodic memories', () => {
    const now = Math.floor(Date.now() / 1000)
    db.prepare('INSERT INTO memories (chat_id, content, sector, salience, created_at, accessed_at) VALUES (?,?,?,?,?,?)')
      .run('chat1', 'I prefer dark mode', 'semantic', 1.0, now, now)
    db.prepare('INSERT INTO memories (chat_id, content, sector, salience, created_at, accessed_at) VALUES (?,?,?,?,?,?)')
      .run('chat1', 'talked about code', 'episodic', 0.8, now, now)

    const rows = db.prepare('SELECT * FROM memories WHERE chat_id=? ORDER BY id').all('chat1') as Array<{ sector: string; content: string }>
    expect(rows).toHaveLength(2)
    expect(rows[0].sector).toBe('semantic')
    expect(rows[1].sector).toBe('episodic')
  })

  it('rejects invalid sector values', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(() => {
      db.prepare('INSERT INTO memories (chat_id, content, sector, salience, created_at, accessed_at) VALUES (?,?,?,?,?,?)')
        .run('chat1', 'test', 'invalid', 1.0, now, now)
    }).toThrow()
  })

  it('decays salience correctly', () => {
    const longAgo = Math.floor(Date.now() / 1000) - 86401
    db.prepare('INSERT INTO memories (chat_id, content, sector, salience, created_at, accessed_at) VALUES (?,?,?,?,?,?)')
      .run('chat1', 'old memory', 'episodic', 1.0, longAgo, longAgo)
    db.prepare('UPDATE memories SET salience = salience * 0.98 WHERE created_at < ?').run(Math.floor(Date.now() / 1000) - 86400)
    const row = db.prepare('SELECT salience FROM memories WHERE chat_id=?').get('chat1') as { salience: number }
    expect(row.salience).toBeCloseTo(0.98, 5)
  })
})

describe('scheduled_tasks table', () => {
  it('creates and retrieves tasks', () => {
    const now = Math.floor(Date.now() / 1000)
    db.prepare(`
      INSERT INTO scheduled_tasks (id, chat_id, prompt, schedule, next_run, status, created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run('task1', 'chat1', 'summarize emails', '0 9 * * *', now + 3600, 'active', now)

    const row = db.prepare('SELECT * FROM scheduled_tasks WHERE id=?').get('task1') as { prompt: string; status: string }
    expect(row.prompt).toBe('summarize emails')
    expect(row.status).toBe('active')
  })

  it('rejects invalid status values', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(() => {
      db.prepare(`
        INSERT INTO scheduled_tasks (id, chat_id, prompt, schedule, next_run, status, created_at)
        VALUES (?,?,?,?,?,?,?)
      `).run('task2', 'chat1', 'test', '0 9 * * *', now, 'invalid', now)
    }).toThrow()
  })

  it('finds due tasks', () => {
    const now = Math.floor(Date.now() / 1000)
    db.prepare(`
      INSERT INTO scheduled_tasks (id, chat_id, prompt, schedule, next_run, status, created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run('due1', 'chat1', 'due task', '0 9 * * *', now - 100, 'active', now)
    db.prepare(`
      INSERT INTO scheduled_tasks (id, chat_id, prompt, schedule, next_run, status, created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run('future1', 'chat1', 'future task', '0 9 * * *', now + 3600, 'active', now)

    const due = db.prepare('SELECT * FROM scheduled_tasks WHERE status=? AND next_run <= ?').all('active', now) as Array<{ id: string }>
    expect(due).toHaveLength(1)
    expect(due[0].id).toBe('due1')
  })
})
