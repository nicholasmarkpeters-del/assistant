import { query } from '@anthropic-ai/claude-agent-sdk'
import { PROJECT_ROOT, TYPING_REFRESH_MS } from './config.js'
import { logger } from './logger.js'

export interface AgentResult {
  text: string | null
  newSessionId?: string
}

export async function runAgent(
  message: string,
  sessionId?: string,
  onTyping?: () => void
): Promise<AgentResult> {
  let typingInterval: ReturnType<typeof setInterval> | undefined
  if (onTyping) {
    typingInterval = setInterval(() => {
      onTyping()
    }, TYPING_REFRESH_MS)
  }

  let resultText: string | null = null
  let newSessionId: string | undefined

  try {
    for await (const event of query({
      prompt: message,
      options: {
        cwd: PROJECT_ROOT,
        permissionMode: 'bypassPermissions',
        allowDangerouslySkipPermissions: true,
        settingSources: ['project', 'user'],
        ...(sessionId ? { resume: sessionId } : {}),
      },
    })) {
      // Capture session ID from any event that carries it
      if ('session_id' in event && typeof event.session_id === 'string' && !newSessionId) {
        newSessionId = event.session_id
      }

      if (event.type === 'result') {
        const ev = event as { type: 'result'; result?: string; subtype?: string }
        if (typeof ev.result === 'string') {
          resultText = ev.result
        }
      }
    }
  } catch (err) {
    logger.error({ err }, 'runAgent error')
    throw err
  } finally {
    if (typingInterval !== undefined) {
      clearInterval(typingInterval)
    }
  }

  return { text: resultText, newSessionId }
}
