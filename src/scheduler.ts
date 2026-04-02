import cronParser from 'cron-parser'
const { parseExpression } = cronParser
import { getDueTasks, updateTaskAfterRun } from './db.js'
import { runAgent } from './agent.js'
import { logger } from './logger.js'

export type Sender = (chatId: string, text: string) => Promise<void>

const POLL_INTERVAL_MS = 60_000

let pollTimer: ReturnType<typeof setInterval> | undefined

export function computeNextRun(cronExpression: string): number {
  const interval = parseExpression(cronExpression)
  return Math.floor(interval.next().getTime() / 1000)
}

export async function runDueTasks(send: Sender): Promise<void> {
  const tasks = getDueTasks()
  if (tasks.length === 0) return

  logger.info({ count: tasks.length }, 'running due scheduled tasks')

  for (const task of tasks) {
    try {
      await send(task.chat_id, `Running scheduled task: "${task.prompt.slice(0, 60)}..."`)
      const result = await runAgent(task.prompt)
      const text = result.text ?? '(no result)'
      const nextRun = computeNextRun(task.schedule)
      updateTaskAfterRun(task.id, text, nextRun)
      await send(task.chat_id, `Scheduled task result:\n\n${text}`)
    } catch (err) {
      logger.error({ err, taskId: task.id }, 'scheduled task failed')
      try {
        await send(task.chat_id, `Scheduled task "${task.prompt.slice(0, 40)}..." failed: ${String(err)}`)
      } catch {
        // swallow send errors
      }
    }
  }
}

export function initScheduler(send: Sender): void {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = setInterval(() => {
    runDueTasks(send).catch(err => logger.error({ err }, 'scheduler poll error'))
  }, POLL_INTERVAL_MS)
  logger.info('scheduler started')
}

export function stopScheduler(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = undefined
  }
}
