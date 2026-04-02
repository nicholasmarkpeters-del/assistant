import { Bot, Context, InputFile } from 'grammy'
import {
  TELEGRAM_BOT_TOKEN,
  ALLOWED_CHAT_ID,
  MAX_MESSAGE_LENGTH,
  TYPING_REFRESH_MS,
} from './config.js'
import { getSession, setSession, clearSession, getMemoryCount } from './db.js'
import { runAgent } from './agent.js'
import { buildMemoryContext, saveConversationTurn } from './memory.js'
import { transcribeAudio, voiceCapabilities } from './voice.js'
import {
  downloadMedia,
  buildPhotoMessage,
  buildDocumentMessage,
  buildVideoMessage,
} from './media.js'
import { getWaChats, sendWaMessage, isWhatsAppReady } from './whatsapp.js'
import { getWaMessages, setWaMessageMap, enqueueWaOutbox, getAllTasks, createTask, deleteTask, setTaskStatus } from './db.js'
import { computeNextRun } from './scheduler.js'
import { randomUUID } from 'crypto'
import { logger } from './logger.js'

// Track which chats have voice-reply mode enabled
const voiceModeChats = new Set<string>()

export function isAuthorised(chatId: number): boolean {
  if (!ALLOWED_CHAT_ID) return true // first-run: not yet configured
  return String(chatId) === ALLOWED_CHAT_ID
}

// ── Telegram Markdown → HTML ───────────────────────────────────────────────

export function formatForTelegram(text: string): string {
  // Step 1: extract and protect code blocks
  const codeBlocks: string[] = []
  let processed = text.replace(/```[\s\S]*?```/g, match => {
    const idx = codeBlocks.length
    codeBlocks.push(match)
    return `\x00CODE${idx}\x00`
  })

  // Step 2: extract inline code
  const inlineCodes: string[] = []
  processed = processed.replace(/`[^`\n]+`/g, match => {
    const idx = inlineCodes.length
    inlineCodes.push(match)
    return `\x00INLINE${idx}\x00`
  })

  // Step 3: escape HTML in plain text regions
  processed = escapeHtmlInTextNodes(processed)

  // Step 4: convert markdown formatting
  // Headings
  processed = processed.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
  // Bold
  processed = processed.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  processed = processed.replace(/__(.+?)__/g, '<b>$1</b>')
  // Italic
  processed = processed.replace(/\*([^*\n]+?)\*/g, '<i>$1</i>')
  processed = processed.replace(/_([^_\n]+?)_/g, '<i>$1</i>')
  // Strikethrough
  processed = processed.replace(/~~(.+?)~~/g, '<s>$1</s>')
  // Links
  processed = processed.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
  // Checkboxes
  processed = processed.replace(/^- \[ \]/gm, '☐')
  processed = processed.replace(/^- \[x\]/gim, '☑')
  // Strip horizontal rules
  processed = processed.replace(/^---+$/gm, '')
  processed = processed.replace(/^\*\*\*+$/gm, '')

  // Step 5: restore inline code
  processed = processed.replace(/\x00INLINE(\d+)\x00/g, (_, idx) => {
    const inner = inlineCodes[Number(idx)]
      .slice(1, -1) // remove backticks
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    return `<code>${inner}</code>`
  })

  // Step 6: restore code blocks
  processed = processed.replace(/\x00CODE(\d+)\x00/g, (_, idx) => {
    const block = codeBlocks[Number(idx)]
    const match = block.match(/^```(\w*)\n?([\s\S]*?)```$/)
    if (!match) return `<pre>${block.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`
    const inner = (match[2] ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    const lang = match[1] ? ` class="language-${match[1]}"` : ''
    return `<pre><code${lang}>${inner}</code></pre>`
  })

  return processed.trim()
}

function escapeHtmlInTextNodes(text: string): string {
  // Only escape outside placeholder tokens
  return text
    .replace(/&(?!amp;|lt;|gt;|#)/g, '&amp;')
    .replace(/<(?!\x00)/g, '&lt;')
    .replace(/(?<!\x00)>/g, '&gt;')
}

export function splitMessage(text: string, limit = MAX_MESSAGE_LENGTH): string[] {
  if (text.length <= limit) return [text]

  const chunks: string[] = []
  const lines = text.split('\n')
  let current = ''

  for (const line of lines) {
    const candidate = current ? current + '\n' + line : line
    if (candidate.length > limit) {
      if (current) chunks.push(current)
      // If single line is too long, hard-split it
      if (line.length > limit) {
        for (let i = 0; i < line.length; i += limit) {
          chunks.push(line.slice(i, i + limit))
        }
        current = ''
      } else {
        current = line
      }
    } else {
      current = candidate
    }
  }

  if (current) chunks.push(current)
  return chunks
}

async function sendChunks(ctx: Context, text: string): Promise<void> {
  const formatted = formatForTelegram(text)
  const chunks = splitMessage(formatted)
  for (const chunk of chunks) {
    await ctx.reply(chunk, { parse_mode: 'HTML' })
  }
}

// ── Core message handler ───────────────────────────────────────────────────

async function handleMessage(
  ctx: Context,
  rawText: string,
  forceVoiceReply = false
): Promise<void> {
  const chatId = ctx.chat?.id
  if (!chatId || !isAuthorised(chatId)) {
    await ctx.reply('Unauthorized.')
    return
  }

  const chatIdStr = String(chatId)

  // Build memory context
  const memCtx = await buildMemoryContext(chatIdStr, rawText)
  const fullMessage = memCtx ? `${memCtx}\n\n${rawText}` : rawText

  // Resume existing session
  const sessionId = getSession(chatIdStr)

  // Typing indicator
  let typingInterval: ReturnType<typeof setInterval> | undefined
  const refreshTyping = async () => {
    try {
      await ctx.replyWithChatAction('typing')
    } catch {
      // ignore
    }
  }
  await refreshTyping()
  typingInterval = setInterval(() => {
    refreshTyping().catch(() => undefined)
  }, TYPING_REFRESH_MS)

  try {
    const result = await runAgent(fullMessage, sessionId)
    clearInterval(typingInterval)

    if (result.newSessionId) {
      setSession(chatIdStr, result.newSessionId)
    }

    const responseText = result.text ?? '(no response)'

    // Save memory
    await saveConversationTurn(chatIdStr, rawText, responseText)

    // Voice capabilities check
    const caps = voiceCapabilities()
    const wantVoice = forceVoiceReply || voiceModeChats.has(chatIdStr)

    if (wantVoice && caps.tts) {
      // TTS not enabled in this build — fall back to text
      await sendChunks(ctx, responseText)
    } else {
      await sendChunks(ctx, responseText)
    }
  } catch (err) {
    clearInterval(typingInterval)
    logger.error({ err }, 'handleMessage error')
    await ctx.reply('An error occurred. Check the logs.')
  }
}

// ── WhatsApp command helpers ──────────────────────────────────────────────

async function handleWaCommand(ctx: Context, args: string[]): Promise<void> {
  if (!isWhatsAppReady()) {
    await ctx.reply('WhatsApp is not connected. Start the wa-daemon first: tsx scripts/wa-daemon.ts')
    return
  }

  const subCmd = args[0]

  if (!subCmd || subCmd === 'list') {
    const chats = await getWaChats()
    if (chats.length === 0) {
      await ctx.reply('No recent WhatsApp chats found.')
      return
    }
    const lines = chats.map((c, i) => `${i + 1}. ${c.name}${c.unread > 0 ? ` (${c.unread} unread)` : ''}\n   JID: ${c.jid}`)
    await ctx.reply(`Recent WhatsApp chats:\n\n${lines.join('\n\n')}`)
    return
  }

  if (subCmd === 'read') {
    const jid = args[1]
    if (!jid) { await ctx.reply('Usage: /wa read <jid>'); return }
    const msgs = getWaMessages(jid, 20)
    if (msgs.length === 0) { await ctx.reply('No messages found.'); return }
    const lines = [...msgs].reverse().map(m => {
      const who = m.from_me ? 'You' : (m.author ?? 'Them')
      const ts = new Date(m.timestamp * 1000).toLocaleTimeString()
      return `[${ts}] ${who}: ${m.body}`
    })
    await ctx.reply(lines.join('\n'), { parse_mode: undefined })
    return
  }

  if (subCmd === 'send') {
    const jid = args[1]
    const body = args.slice(2).join(' ')
    if (!jid || !body) { await ctx.reply('Usage: /wa send <jid> <message>'); return }
    enqueueWaOutbox(jid, body)
    await ctx.reply(`Queued message to ${jid}`)
    return
  }

  await ctx.reply('WhatsApp commands:\n/wa list — list recent chats\n/wa read <jid> — read messages\n/wa send <jid> <message> — send a message')
}

// ── Schedule command helpers ──────────────────────────────────────────────

async function handleScheduleCommand(ctx: Context, args: string[]): Promise<void> {
  const subCmd = args[0]

  if (!subCmd || subCmd === 'list') {
    const tasks = getAllTasks()
    if (tasks.length === 0) { await ctx.reply('No scheduled tasks.'); return }
    const lines = tasks.map(t => {
      const next = new Date(t.next_run * 1000).toLocaleString()
      return `ID: ${t.id}\nPrompt: ${t.prompt.slice(0, 60)}\nSchedule: ${t.schedule}\nStatus: ${t.status}\nNext: ${next}`
    })
    await ctx.reply(lines.join('\n\n---\n\n'))
    return
  }

  if (subCmd === 'create') {
    const chatId = String(ctx.chat?.id)
    // /schedule create "prompt" "cron"
    const rest = args.slice(1).join(' ')
    const match = rest.match(/^"([^"]+)"\s+"([^"]+)"/)
    if (!match) {
      await ctx.reply('Usage: /schedule create "your prompt" "0 9 * * *"')
      return
    }
    const [, prompt, cronExpr] = match
    let nextRun: number
    try {
      nextRun = computeNextRun(cronExpr)
    } catch {
      await ctx.reply(`Invalid cron expression: "${cronExpr}"\nExample: "0 9 * * *" for daily 9am`)
      return
    }
    const id = randomUUID().slice(0, 8)
    createTask({ id, chat_id: chatId, prompt, schedule: cronExpr, next_run: nextRun, status: 'active', created_at: Math.floor(Date.now() / 1000) })
    await ctx.reply(`Task created: ${id}\nSchedule: ${cronExpr}\nNext run: ${new Date(nextRun * 1000).toLocaleString()}`)
    return
  }

  if (subCmd === 'delete') {
    const id = args[1]
    if (!id) { await ctx.reply('Usage: /schedule delete <id>'); return }
    deleteTask(id)
    await ctx.reply(`Deleted task ${id}`)
    return
  }

  if (subCmd === 'pause') {
    const id = args[1]
    if (!id) { await ctx.reply('Usage: /schedule pause <id>'); return }
    setTaskStatus(id, 'paused')
    await ctx.reply(`Paused task ${id}`)
    return
  }

  if (subCmd === 'resume') {
    const id = args[1]
    if (!id) { await ctx.reply('Usage: /schedule resume <id>'); return }
    setTaskStatus(id, 'active')
    await ctx.reply(`Resumed task ${id}`)
    return
  }

  await ctx.reply('/schedule commands:\nlist — show tasks\ncreate "prompt" "cron"\ndelete <id>\npause <id>\nresume <id>')
}

// ── Bot factory ────────────────────────────────────────────────────────────

export function createBot(): Bot {
  if (!TELEGRAM_BOT_TOKEN) {
    throw new Error('TELEGRAM_BOT_TOKEN is not set in .env — run npm run setup first')
  }

  const bot = new Bot(TELEGRAM_BOT_TOKEN)

  bot.command('start', async ctx => {
    const chatId = ctx.chat?.id
    await ctx.reply(
      `ClaudeClaw is running.\n\nYour chat ID: ${chatId}\n\nCommands:\n/newchat — start fresh session\n/memory — show memory count\n/voice — toggle voice replies\n/schedule — manage scheduled tasks\n/wa — WhatsApp bridge\n/chatid — show your chat ID`
    )
  })

  bot.command('chatid', async ctx => {
    await ctx.reply(`Your chat ID is: ${ctx.chat?.id}`)
  })

  bot.command('newchat', async ctx => {
    const chatIdStr = String(ctx.chat?.id)
    clearSession(chatIdStr)
    await ctx.reply('Session cleared. Starting fresh.')
  })

  bot.command('forget', async ctx => {
    const chatIdStr = String(ctx.chat?.id)
    clearSession(chatIdStr)
    await ctx.reply('Session cleared.')
  })

  bot.command('memory', async ctx => {
    const chatIdStr = String(ctx.chat?.id)
    const count = getMemoryCount(chatIdStr)
    await ctx.reply(`Memory: ${count} stored memories for this chat.`)
  })

  bot.command('voice', async ctx => {
    const chatIdStr = String(ctx.chat?.id)
    if (voiceModeChats.has(chatIdStr)) {
      voiceModeChats.delete(chatIdStr)
      await ctx.reply('Voice reply mode off. Responses will be text.')
    } else {
      const caps = voiceCapabilities()
      if (!caps.tts) {
        await ctx.reply('TTS is not configured (no ELEVENLABS_API_KEY). Voice replies are unavailable.')
        return
      }
      voiceModeChats.add(chatIdStr)
      await ctx.reply('Voice reply mode on. Responses will be audio.')
    }
  })

  bot.command('wa', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) { await ctx.reply('Unauthorized.'); return }
    const args = ctx.message?.text?.split(' ').slice(1) ?? []
    await handleWaCommand(ctx, args)
  })

  bot.command('schedule', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) { await ctx.reply('Unauthorized.'); return }
    const args = ctx.message?.text?.split(' ').slice(1) ?? []
    await handleScheduleCommand(ctx, args)
  })

  // Text messages
  bot.on('message:text', async ctx => {
    const text = ctx.message.text
    if (text.startsWith('/')) return // unhandled command — ignore
    await handleMessage(ctx, text)
  })

  // Voice notes
  bot.on('message:voice', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) return
    const caps = voiceCapabilities()
    if (!caps.stt) {
      await ctx.reply('Voice transcription is not configured (no GROQ_API_KEY).')
      return
    }
    try {
      await ctx.replyWithChatAction('typing')
      const fileId = ctx.message.voice.file_id
      const localPath = await downloadMedia(TELEGRAM_BOT_TOKEN, fileId, 'voice.oga')
      const transcript = await transcribeAudio(localPath)
      if (!transcript.trim()) {
        await ctx.reply('Could not transcribe audio.')
        return
      }
      await handleMessage(ctx, `[Voice transcribed]: ${transcript}`, true)
    } catch (err) {
      logger.error({ err }, 'voice handler error')
      await ctx.reply('Failed to transcribe voice note.')
    }
  })

  // Photos
  bot.on('message:photo', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) return
    try {
      await ctx.replyWithChatAction('upload_photo')
      const photos = ctx.message.photo
      const largest = photos[photos.length - 1]
      const localPath = await downloadMedia(TELEGRAM_BOT_TOKEN, largest.file_id, 'photo.jpg')
      const caption = ctx.message.caption
      const message = buildPhotoMessage(localPath, caption)
      await handleMessage(ctx, message)
    } catch (err) {
      logger.error({ err }, 'photo handler error')
      await ctx.reply('Failed to process photo.')
    }
  })

  // Documents
  bot.on('message:document', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) return
    try {
      await ctx.replyWithChatAction('upload_document')
      const doc = ctx.message.document
      const localPath = await downloadMedia(TELEGRAM_BOT_TOKEN, doc.file_id, doc.file_name ?? 'document')
      const caption = ctx.message.caption
      const message = buildDocumentMessage(localPath, doc.file_name ?? 'document', caption)
      await handleMessage(ctx, message)
    } catch (err) {
      logger.error({ err }, 'document handler error')
      await ctx.reply('Failed to process document.')
    }
  })

  // Videos
  bot.on('message:video', async ctx => {
    if (!isAuthorised(ctx.chat?.id ?? 0)) return
    try {
      await ctx.replyWithChatAction('upload_video')
      const video = ctx.message.video
      const localPath = await downloadMedia(TELEGRAM_BOT_TOKEN, video.file_id, 'video.mp4')
      const caption = ctx.message.caption
      const message = buildVideoMessage(localPath, caption)
      await handleMessage(ctx, message)
    } catch (err) {
      logger.error({ err }, 'video handler error')
      await ctx.reply('Failed to process video.')
    }
  })

  // Send a text message programmatically (used by scheduler)
  ;(bot as Bot & { sendToChat: (chatId: string, text: string) => Promise<void> }).sendToChat =
    async (chatId: string, text: string) => {
      const chunks = splitMessage(formatForTelegram(text))
      for (const chunk of chunks) {
        await bot.api.sendMessage(Number(chatId), chunk, { parse_mode: 'HTML' })
      }
    }

  return bot
}

export type ClaudeClawBot = Bot & { sendToChat: (chatId: string, text: string) => Promise<void> }
