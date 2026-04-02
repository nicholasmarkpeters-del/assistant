#!/usr/bin/env node
/**
 * wa-daemon.ts — standalone WhatsApp bridge daemon
 *
 * Run separately: tsx scripts/wa-daemon.ts
 *
 * This process:
 *  1. Initializes the WhatsApp client (scan QR on first run)
 *  2. Stores incoming messages in SQLite
 *  3. Drains the wa_outbox table every 5s, sending queued messages
 *
 * The main bot process queues messages via enqueueWaOutbox() in db.ts.
 * This daemon picks them up and delivers them.
 */

import { initDatabase } from '../src/db.js'
import { initWhatsApp } from '../src/whatsapp.js'
import { logger } from '../src/logger.js'
import { mkdirSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const PROJECT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

async function main(): Promise<void> {
  mkdirSync(path.join(PROJECT_ROOT, 'store'), { recursive: true })
  initDatabase()

  logger.info('wa-daemon starting — waiting for WhatsApp client...')

  await initWhatsApp(async msg => {
    logger.info({ from: msg.from, body: msg.body.slice(0, 80) }, 'wa incoming (daemon mode)')
    // In daemon mode, incoming messages are just stored in the DB.
    // The main bot polls wa_messages and notifies Telegram.
  })
}

main().catch(err => {
  logger.error({ err }, 'wa-daemon fatal error')
  process.exit(1)
})
