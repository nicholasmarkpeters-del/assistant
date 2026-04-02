import {
  insertMemory,
  searchMemoriesFts,
  getRecentMemories,
  touchMemory,
  decayMemories as dbDecayMemories,
  type Memory,
} from './db.js'

const SEMANTIC_PATTERN = /\b(my|i am|i'm|i prefer|remember|always|never|i like|i hate|i work|i use|i have)\b/i

function sanitizeFtsQuery(text: string): string {
  // Strip non-alphanumeric chars (except spaces), trim, add wildcard suffix
  return text
    .replace(/[^a-zA-Z0-9 ]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(w => w + '*')
    .join(' OR ')
}

export async function buildMemoryContext(chatId: string, userMessage: string): Promise<string> {
  const seen = new Set<number>()
  const results: Memory[] = []

  // FTS5 semantic search
  const ftsQuery = sanitizeFtsQuery(userMessage)
  if (ftsQuery) {
    try {
      const ftsResults = searchMemoriesFts(chatId, ftsQuery, 3)
      for (const m of ftsResults) {
        if (!seen.has(m.id)) {
          seen.add(m.id)
          results.push(m)
        }
      }
    } catch {
      // FTS query may fail on unusual input — degrade gracefully
    }
  }

  // Recent memories fallback
  const recent = getRecentMemories(chatId, 5)
  for (const m of recent) {
    if (!seen.has(m.id)) {
      seen.add(m.id)
      results.push(m)
    }
  }

  if (results.length === 0) return ''

  // Touch all retrieved memories (reinforce salience)
  for (const m of results) {
    touchMemory(m.id)
  }

  const lines = results.map(m => `- ${m.content} (${m.sector})`)
  return `[Memory context]\n${lines.join('\n')}`
}

export async function saveConversationTurn(
  chatId: string,
  userMsg: string,
  assistantMsg: string
): Promise<void> {
  // Skip very short messages and commands
  if (userMsg.length <= 20 || userMsg.startsWith('/')) return

  const sector: 'semantic' | 'episodic' = SEMANTIC_PATTERN.test(userMsg) ? 'semantic' : 'episodic'

  // Store a combined memory entry from the exchange
  const content = `User said: "${userMsg.slice(0, 200)}" — Assistant: "${assistantMsg.slice(0, 200)}"`
  insertMemory(chatId, content, sector, undefined, 1.0)
}

export function runDecaySweep(): void {
  dbDecayMemories()
}
