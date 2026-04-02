import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'fs'
import path from 'path'
import { STORE_DIR, TELEGRAM_BOT_TOKEN } from './config.js'
import { initDatabase } from './db.js'
import { runDecaySweep } from './memory.js'
import { cleanupOldUploads } from './media.js'
import { createBot, type ClaudeClawBot } from './bot.js'
import { initScheduler, stopScheduler } from './scheduler.js'
import { initWhatsApp } from './whatsapp.js'
import { logger } from './logger.js'
import { enqueueWaOutbox, getWaMessages } from './db.js'

const PID_FILE = path.join(STORE_DIR, 'claudeclaw.pid')

function acquireLock(): void {
  mkdirSync(STORE_DIR, { recursive: true })

  if (existsSync(PID_FILE)) {
    const pidStr = readFileSync(PID_FILE, 'utf8').trim()
    const pid = Number(pidStr)
    if (pid && !isNaN(pid)) {
      try {
        process.kill(pid, 0) // check if alive
        // If we get here, it's alive — kill it
        logger.info({ pid }, 'killing existing ClaudeClaw process')
        process.kill(pid, 'SIGTERM')
      } catch {
        // Process not found — stale PID, safe to overwrite
      }
    }
  }

  writeFileSync(PID_FILE, String(process.pid))
}

function releaseLock(): void {
  try {
    if (existsSync(PID_FILE)) unlinkSync(PID_FILE)
  } catch {
    // ignore
  }
}

async function main(): Promise<void> {
  // Banner
  console.log(`
 ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗
██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝
██║     ██║     ███████║██║   ██║██║  ██║█████╗
██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝
╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗
 ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝╚══════╝
`)

  if (!TELEGRAM_BOT_TOKEN) {
    logger.error('TELEGRAM_BOT_TOKEN is not set. Run: npm run setup')
    process.exit(1)
  }

  acquireLock()

  // Database
  initDatabase()
  logger.info('database initialized')

  // Memory decay sweep — once on startup, then daily
  runDecaySweep()
  setInterval(runDecaySweep, 24 * 60 * 60 * 1000)

  // Clean up old uploads
  cleanupOldUploads()

  // Bot
  let bot: ClaudeClawBot
  try {
    bot = createBot() as ClaudeClawBot
  } catch (err) {
    logger.error({ err }, 'failed to create bot')
    releaseLock()
    process.exit(1)
  }

  // Scheduler
  initScheduler(async (chatId, text) => {
    await bot.sendToChat(chatId, text)
  })

  // WhatsApp bridge — notify Telegram on incoming messages
  initWhatsApp(async msg => {
    // Find all session chat IDs that have WhatsApp notifications enabled
    // For now, use ALLOWED_CHAT_ID as the notification target
    const { ALLOWED_CHAT_ID } = await import('./config.js')
    if (!ALLOWED_CHAT_ID) return

    const preview = msg.body.slice(0, 100)
    await bot.sendToChat(
      ALLOWED_CHAT_ID,
      `[WhatsApp] From ${msg.from}:\n${preview}${msg.body.length > 100 ? '...' : ''}\n\nReply with: /wa send ${msg.chatJid} <your message>`
    )
  }).catch(err => {
    logger.warn({ err }, 'WhatsApp init failed — running without WA bridge')
  })

  // Graceful shutdown
  const shutdown = () => {
    logger.info('shutting down...')
    stopScheduler()
    releaseLock()
    process.exit(0)
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)

  // Start bot
  try {
    logger.info('ClaudeClaw running — waiting for messages')
    await bot.start()
  } catch (err) {
    logger.error({ err }, 'bot.start() failed — check TELEGRAM_BOT_TOKEN in .env')
    releaseLock()
    process.exit(1)
  }
}

main().catch(err => {
  logger.error({ err }, 'fatal error')
  releaseLock()
  process.exit(1)
})
