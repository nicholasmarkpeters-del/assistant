#!/usr/bin/env node
import * as readline from 'readline'
import { mkdirSync } from 'fs'
import { initDatabase, getSession, setSession, clearSession } from './db.js'
import { runAgent } from './agent.js'
import { buildMemoryContext, saveConversationTurn } from './memory.js'
import { STORE_DIR } from './config.js'

const CHAT_ID = 'cli'

async function handleMessage(text: string): Promise<void> {
  const memCtx = await buildMemoryContext(CHAT_ID, text)
  const fullMessage = memCtx ? `${memCtx}\n\n${text}` : text
  const sessionId = getSession(CHAT_ID)

  const result = await runAgent(fullMessage, sessionId)

  if (result.newSessionId) {
    setSession(CHAT_ID, result.newSessionId)
  }

  const response = result.text ?? '(no response)'
  await saveConversationTurn(CHAT_ID, text, response)
  process.stdout.write('\n' + response + '\n\n')
}

async function main(): Promise<void> {
  mkdirSync(STORE_DIR, { recursive: true })
  initDatabase()

  // Single-shot mode: node dist/cli.js "some message"
  const args = process.argv.slice(2)
  if (args[0] === '--reset') {
    clearSession(CHAT_ID)
    console.log('Session cleared.')
    process.exit(0)
  }

  if (args.length > 0) {
    const msg = args.join(' ')
    await handleMessage(msg)
    process.exit(0)
  }

  // Interactive REPL mode
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: true,
  })

  console.log('Chad CLI — type a message, Ctrl+C to quit, /reset to clear session\n')

  const prompt = () => rl.question('you: ', async (line) => {
    const text = line.trim()
    if (!text) { prompt(); return }

    if (text === '/reset') {
      clearSession(CHAT_ID)
      console.log('Session cleared.\n')
      prompt()
      return
    }

    try {
      await handleMessage(text)
    } catch (err) {
      console.error('Error:', err)
    }
    prompt()
  })

  prompt()

  rl.on('close', () => process.exit(0))
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
