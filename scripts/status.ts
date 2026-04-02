#!/usr/bin/env node
/**
 * ClaudeClaw status check
 * Run: npm run status
 */

import { execSync } from 'child_process'
import { existsSync } from 'fs'
import https from 'https'
import path from 'path'
import { fileURLToPath } from 'url'
import os from 'os'

const PROJECT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

// ANSI
const C = {
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
}
const ok = (label: string, val?: string) =>
  console.log(`  ${C.green('✓')} ${label}${val ? C.dim(' — ' + val) : ''}`)
const warn = (label: string, val?: string) =>
  console.log(`  ${C.yellow('⚠')} ${label}${val ? C.dim(' — ' + val) : ''}`)
const fail = (label: string, val?: string) =>
  console.log(`  ${C.red('✗')} ${label}${val ? C.dim(' — ' + val) : ''}`)

// ── .env reader (inline, no imports to avoid path issues) ───────────────────

function readEnv(): Record<string, string> {
  const envPath = path.join(PROJECT_ROOT, '.env')
  if (!existsSync(envPath)) return {}
  const lines = (existsSync(envPath) ? require('fs').readFileSync(envPath, 'utf8') : '')
    .split('\n')
  const result: Record<string, string> = {}
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
      val = val.slice(1, -1)
    result[key] = val
  }
  return result
}

function httpGet(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve(Buffer.concat(chunks).toString()))
    }).on('error', reject)
  })
}

async function main(): Promise<void> {
  console.log('\n' + C.bold('ClaudeClaw Status') + '\n')

  const env = readEnv()

  // Node version
  const [major] = process.versions.node.split('.').map(Number)
  if (major >= 20) ok('Node.js', process.versions.node)
  else fail('Node.js', `${process.versions.node} — requires 20+`)

  // Claude CLI
  try {
    const v = execSync('claude --version 2>/dev/null', { encoding: 'utf8' }).trim()
    ok('Claude CLI', v)
  } catch {
    fail('Claude CLI', 'not found')
  }

  // Telegram token
  const token = env['TELEGRAM_BOT_TOKEN']
  if (token) {
    try {
      const res = await httpGet(`https://api.telegram.org/bot${token}/getMe`)
      const json = JSON.parse(res) as { ok: boolean; result?: { username?: string } }
      if (json.ok) ok('Telegram token', `@${json.result?.username ?? '?'}`)
      else fail('Telegram token', 'invalid')
    } catch {
      warn('Telegram token', 'could not verify (network error?)')
    }
  } else {
    fail('Telegram token', 'not set')
  }

  // Chat ID
  if (env['ALLOWED_CHAT_ID']) ok('Chat ID', env['ALLOWED_CHAT_ID'])
  else warn('Chat ID', 'not set — send /chatid to your bot')

  // Groq STT
  if (env['GROQ_API_KEY']) ok('Groq STT', 'configured')
  else warn('Groq STT', 'GROQ_API_KEY not set — voice transcription disabled')

  // Google / Gemini
  if (env['GOOGLE_API_KEY']) ok('Google/Gemini', 'configured')
  else warn('Google/Gemini', 'GOOGLE_API_KEY not set — video analysis disabled')

  // DB
  const dbPath = path.join(PROJECT_ROOT, 'store', 'claudeclaw.db')
  if (existsSync(dbPath)) {
    try {
      // Dynamic import to avoid hard dep
      const Database = (await import('better-sqlite3')).default
      const db = new Database(dbPath, { readonly: true })
      const memCount = (db.prepare('SELECT COUNT(*) as n FROM memories').get() as { n: number }).n
      const taskCount = (db.prepare('SELECT COUNT(*) as n FROM scheduled_tasks').get() as { n: number }).n
      ok('Database', `${memCount} memories, ${taskCount} scheduled tasks`)
      db.close()
    } catch {
      warn('Database', 'exists but could not query')
    }
  } else {
    warn('Database', 'not found — will be created on first run')
  }

  // Background service
  const platform = os.platform()
  if (platform === 'darwin') {
    try {
      const result = execSync('launchctl list com.claudeclaw.app 2>/dev/null', { encoding: 'utf8' })
      if (result.trim()) ok('launchd service', 'running')
      else warn('launchd service', 'not running')
    } catch {
      warn('launchd service', 'not installed')
    }
  } else if (platform === 'linux') {
    try {
      const result = execSync('systemctl --user is-active claudeclaw 2>/dev/null', { encoding: 'utf8' }).trim()
      if (result === 'active') ok('systemd service', 'active')
      else warn('systemd service', result)
    } catch {
      warn('systemd service', 'not installed or inactive')
    }
  }

  // Build freshness
  const distIndex = path.join(PROJECT_ROOT, 'dist', 'index.js')
  if (existsSync(distIndex)) ok('Build', 'dist/ exists')
  else warn('Build', 'dist/ not found — run npm run build')

  console.log('')
}

main().catch(err => {
  console.error('Status check failed:', err)
  process.exit(1)
})
