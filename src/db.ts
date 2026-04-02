import Database from 'better-sqlite3'
import path from 'path'
import { STORE_DIR } from './config.js'

const DB_PATH = path.join(STORE_DIR, 'claudeclaw.db')

let db: Database.Database

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(DB_PATH)
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
  }
  return db
}

export function initDatabase(): void {
  const db = getDb()

  // Sessions table — one row per Telegram chat
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      chat_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `)

  // Full dual-sector memory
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
    CREATE INDEX IF NOT EXISTS idx_memories_chat ON memories(chat_id, accessed_at DESC)
  `)

  // FTS5 virtual table for full-text search over memory content
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      content,
      content='memories',
      content_rowid='id'
    )
  `)

  // Triggers to keep FTS in sync with memories table
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
    END
  `)

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
    END
  `)

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, content) VALUES ('delete', old.id, old.content);
      INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
    END
  `)

  // Scheduled tasks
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

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tasks_status_next ON scheduled_tasks(status, next_run)
  `)

  // WhatsApp bridge tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_jid TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      sent_at INTEGER
    )
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_messages (
      id TEXT PRIMARY KEY,
      chat_jid TEXT NOT NULL,
      from_me INTEGER NOT NULL DEFAULT 0,
      author TEXT,
      body TEXT NOT NULL,
      timestamp INTEGER NOT NULL
    )
  `)

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_wa_messages_chat ON wa_messages(chat_jid, timestamp DESC)
  `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_message_map (
      telegram_msg_id INTEGER NOT NULL,
      wa_chat_jid TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (telegram_msg_id)
    )
  `)
}

// ── Sessions ──────────────────────────────────────────────────────────────────

export function getSession(chatId: string): string | undefined {
  const row = getDb()
    .prepare('SELECT session_id FROM sessions WHERE chat_id = ?')
    .get(chatId) as { session_id: string } | undefined
  return row?.session_id
}

export function setSession(chatId: string, sessionId: string): void {
  getDb()
    .prepare(`
      INSERT INTO sessions (chat_id, session_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET session_id=excluded.session_id, updated_at=excluded.updated_at
    `)
    .run(chatId, sessionId, Math.floor(Date.now() / 1000))
}

export function clearSession(chatId: string): void {
  getDb().prepare('DELETE FROM sessions WHERE chat_id = ?').run(chatId)
}

// ── Memories ──────────────────────────────────────────────────────────────────

export interface Memory {
  id: number
  chat_id: string
  topic_key: string | null
  content: string
  sector: 'semantic' | 'episodic'
  salience: number
  created_at: number
  accessed_at: number
}

export function insertMemory(
  chatId: string,
  content: string,
  sector: 'semantic' | 'episodic',
  topicKey?: string,
  salience = 1.0
): void {
  const now = Math.floor(Date.now() / 1000)
  getDb()
    .prepare(`
      INSERT INTO memories (chat_id, topic_key, content, sector, salience, created_at, accessed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(chatId, topicKey ?? null, content, sector, salience, now, now)
}

export function searchMemoriesFts(chatId: string, query: string, limit = 3): Memory[] {
  return getDb()
    .prepare(`
      SELECT m.* FROM memories m
      JOIN memories_fts fts ON fts.rowid = m.id
      WHERE fts.content MATCH ? AND m.chat_id = ?
      ORDER BY rank
      LIMIT ?
    `)
    .all(query, chatId, limit) as Memory[]
}

export function getRecentMemories(chatId: string, limit = 5): Memory[] {
  return getDb()
    .prepare(`
      SELECT * FROM memories WHERE chat_id = ?
      ORDER BY accessed_at DESC LIMIT ?
    `)
    .all(chatId, limit) as Memory[]
}

export function touchMemory(id: number): void {
  const now = Math.floor(Date.now() / 1000)
  getDb()
    .prepare(`
      UPDATE memories SET accessed_at = ?, salience = MIN(salience + 0.1, 5.0) WHERE id = ?
    `)
    .run(now, id)
}

export function decayMemories(): void {
  const oneDayAgo = Math.floor(Date.now() / 1000) - 86400
  getDb()
    .prepare(`
      UPDATE memories SET salience = salience * 0.98
      WHERE created_at < ?
    `)
    .run(oneDayAgo)
  getDb()
    .prepare('DELETE FROM memories WHERE salience < 0.1')
    .run()
}

export function getMemoryCount(chatId: string): number {
  const row = getDb()
    .prepare('SELECT COUNT(*) as cnt FROM memories WHERE chat_id = ?')
    .get(chatId) as { cnt: number }
  return row.cnt
}

export function deleteMemories(chatId: string): void {
  getDb().prepare('DELETE FROM memories WHERE chat_id = ?').run(chatId)
}

// ── Scheduled tasks ──────────────────────────────────────────────────────────

export interface ScheduledTask {
  id: string
  chat_id: string
  prompt: string
  schedule: string
  next_run: number
  last_run: number | null
  last_result: string | null
  status: 'active' | 'paused'
  created_at: number
}

export function createTask(task: Omit<ScheduledTask, 'last_run' | 'last_result'>): void {
  getDb()
    .prepare(`
      INSERT INTO scheduled_tasks (id, chat_id, prompt, schedule, next_run, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    .run(task.id, task.chat_id, task.prompt, task.schedule, task.next_run, task.status, task.created_at)
}

export function getDueTasks(): ScheduledTask[] {
  const now = Math.floor(Date.now() / 1000)
  return getDb()
    .prepare(`
      SELECT * FROM scheduled_tasks WHERE status = 'active' AND next_run <= ?
    `)
    .all(now) as ScheduledTask[]
}

export function getAllTasks(): ScheduledTask[] {
  return getDb()
    .prepare('SELECT * FROM scheduled_tasks ORDER BY created_at DESC')
    .all() as ScheduledTask[]
}

export function updateTaskAfterRun(id: string, lastResult: string, nextRun: number): void {
  const now = Math.floor(Date.now() / 1000)
  getDb()
    .prepare(`
      UPDATE scheduled_tasks SET last_run=?, last_result=?, next_run=? WHERE id=?
    `)
    .run(now, lastResult, nextRun, id)
}

export function setTaskStatus(id: string, status: 'active' | 'paused'): void {
  getDb()
    .prepare('UPDATE scheduled_tasks SET status=? WHERE id=?')
    .run(status, id)
}

export function deleteTask(id: string): void {
  getDb().prepare('DELETE FROM scheduled_tasks WHERE id=?').run(id)
}

// ── WhatsApp ──────────────────────────────────────────────────────────────────

export interface WaMessage {
  id: string
  chat_jid: string
  from_me: number
  author: string | null
  body: string
  timestamp: number
}

export function upsertWaMessage(msg: WaMessage): void {
  getDb()
    .prepare(`
      INSERT OR REPLACE INTO wa_messages (id, chat_jid, from_me, author, body, timestamp)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(msg.id, msg.chat_jid, msg.from_me, msg.author, msg.body, msg.timestamp)
}

export function getWaMessages(chatJid: string, limit = 20): WaMessage[] {
  return getDb()
    .prepare(`
      SELECT * FROM wa_messages WHERE chat_jid=? ORDER BY timestamp DESC LIMIT ?
    `)
    .all(chatJid, limit) as WaMessage[]
}

export function enqueueWaOutbox(chatJid: string, body: string): number {
  const info = getDb()
    .prepare('INSERT INTO wa_outbox (chat_jid, body, created_at) VALUES (?, ?, ?)')
    .run(chatJid, body, Math.floor(Date.now() / 1000))
  return info.lastInsertRowid as number
}

export function getPendingWaOutbox(): Array<{ id: number; chat_jid: string; body: string }> {
  return getDb()
    .prepare('SELECT id, chat_jid, body FROM wa_outbox WHERE sent_at IS NULL ORDER BY id ASC')
    .all() as Array<{ id: number; chat_jid: string; body: string }>
}

export function markWaOutboxSent(id: number): void {
  getDb()
    .prepare('UPDATE wa_outbox SET sent_at=? WHERE id=?')
    .run(Math.floor(Date.now() / 1000), id)
}

export function setWaMessageMap(telegramMsgId: number, waChatJid: string): void {
  getDb()
    .prepare(`
      INSERT OR REPLACE INTO wa_message_map (telegram_msg_id, wa_chat_jid, created_at)
      VALUES (?, ?, ?)
    `)
    .run(telegramMsgId, waChatJid, Math.floor(Date.now() / 1000))
}

export function getWaMessageMap(telegramMsgId: number): string | undefined {
  const row = getDb()
    .prepare('SELECT wa_chat_jid FROM wa_message_map WHERE telegram_msg_id=?')
    .get(telegramMsgId) as { wa_chat_jid: string } | undefined
  return row?.wa_chat_jid
}
