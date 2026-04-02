import { upsertWaMessage, getPendingWaOutbox, markWaOutboxSent } from './db.js'
import { logger } from './logger.js'

// WhatsApp types (whatsapp-web.js)
// We import dynamically to avoid hard failures if not installed
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type WWebClient = any

export type IncomingWaMessage = {
  chatJid: string
  from: string
  body: string
  timestamp: number
  id: string
}

let waClient: WWebClient | null = null

export async function initWhatsApp(
  onIncoming: (msg: IncomingWaMessage) => Promise<void>
): Promise<void> {
  // Dynamic import so the whole app doesn't crash if whatsapp-web.js isn't installed
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Client, LocalAuth } = await import('whatsapp-web.js') as any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const qrcode = await import('qrcode-terminal') as any

  waClient = new Client({
    authStrategy: new LocalAuth({ dataPath: 'store/wa-session' }),
    puppeteer: {
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
      headless: true,
    },
  })

  waClient.on('qr', (qr: string) => {
    logger.info('WhatsApp QR code — scan with your phone:')
    qrcode.generate(qr, { small: true })
  })

  waClient.on('ready', () => {
    logger.info('WhatsApp client ready')
    // Start outbox drain loop
    drainOutbox()
  })

  waClient.on('message', async (msg: WWebClient) => {
    try {
      const chat = await msg.getChat()
      const incoming: IncomingWaMessage = {
        chatJid: chat.id._serialized,
        from: msg.from,
        body: msg.body,
        timestamp: msg.timestamp,
        id: msg.id._serialized,
      }

      upsertWaMessage({
        id: incoming.id,
        chat_jid: incoming.chatJid,
        from_me: 0,
        author: incoming.from,
        body: incoming.body,
        timestamp: incoming.timestamp,
      })

      await onIncoming(incoming)
    } catch (err) {
      logger.error({ err }, 'wa incoming message error')
    }
  })

  await waClient.initialize()
}

async function drainOutbox(): Promise<void> {
  if (!waClient) return

  const pending = getPendingWaOutbox()
  for (const item of pending) {
    try {
      await waClient.sendMessage(item.chat_jid, item.body)
      markWaOutboxSent(item.id)
      upsertWaMessage({
        id: `out_${item.id}_${Date.now()}`,
        chat_jid: item.chat_jid,
        from_me: 1,
        author: null,
        body: item.body,
        timestamp: Math.floor(Date.now() / 1000),
      })
    } catch (err) {
      logger.error({ err, item }, 'wa outbox send error')
    }
  }

  setTimeout(drainOutbox, 5000)
}

export async function sendWaMessage(chatJid: string, body: string): Promise<void> {
  if (!waClient) throw new Error('WhatsApp client not initialized')
  await waClient.sendMessage(chatJid, body)
  upsertWaMessage({
    id: `out_${Date.now()}`,
    chat_jid: chatJid,
    from_me: 1,
    author: null,
    body,
    timestamp: Math.floor(Date.now() / 1000),
  })
}

export async function getWaChats(): Promise<Array<{ jid: string; name: string; unread: number }>> {
  if (!waClient) return []
  try {
    const chats = await waClient.getChats()
    return (chats as WWebClient[]).slice(0, 20).map((c: WWebClient) => ({
      jid: c.id._serialized,
      name: c.name ?? c.id.user,
      unread: c.unreadCount ?? 0,
    }))
  } catch (err) {
    logger.error({ err }, 'getWaChats error')
    return []
  }
}

export function isWhatsAppReady(): boolean {
  return waClient !== null
}
