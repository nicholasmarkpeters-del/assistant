import * as readline from 'readline'
import { initDatabase } from './db.js'
import { runAgent } from './agent.js'
import { runDecaySweep } from './memory.js'

initDatabase()
runDecaySweep()

let sessionId: string | undefined

const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

const prompt = () => rl.question('you: ', async (input) => {
  const text = input.trim()
  if (!text) return prompt()
  if (text === '/newchat') {
    sessionId = undefined
    console.log('chad: session cleared.\n')
    return prompt()
  }

  process.stdout.write('chad: ')
  try {
    const result = await runAgent(text, sessionId)
    if (result.newSessionId) sessionId = result.newSessionId
    console.log(result.text ?? '(no response)')
    console.log()
  } catch (err) {
    console.error('error:', err)
  }
  prompt()
})

console.log('Chad CLI — type your message, /newchat to reset session, Ctrl+C to quit\n')
prompt()
