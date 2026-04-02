#!/usr/bin/env node
import { randomUUID } from 'crypto'
import { initDatabase, createTask, getAllTasks, deleteTask, setTaskStatus } from './db.js'
import { computeNextRun } from './scheduler.js'

function printUsage(): void {
  console.log(`
Usage: node dist/schedule-cli.js <command> [args]

Commands:
  create "<prompt>" "<cron>" <chat_id>   Create a new scheduled task
  list                                    List all tasks
  delete <id>                             Delete a task
  pause <id>                              Pause a task
  resume <id>                             Resume a paused task
`)
}

function padEnd(str: string, len: number): string {
  return str.length >= len ? str.slice(0, len) : str + ' '.repeat(len - str.length)
}

function main(): void {
  initDatabase()

  const args = process.argv.slice(2)
  const cmd = args[0]

  if (!cmd) {
    printUsage()
    process.exit(0)
  }

  switch (cmd) {
    case 'create': {
      const prompt = args[1]
      const cronExpr = args[2]
      const chatId = args[3]

      if (!prompt || !cronExpr || !chatId) {
        console.error('Usage: create "<prompt>" "<cron>" <chat_id>')
        process.exit(1)
      }

      let nextRun: number
      try {
        nextRun = computeNextRun(cronExpr)
      } catch {
        console.error(`Invalid cron expression: "${cronExpr}"`)
        console.error('Examples: "0 9 * * *" (daily 9am), "0 */4 * * *" (every 4h), "0 9 * * 1" (Monday 9am)')
        process.exit(1)
      }

      const id = randomUUID().slice(0, 8)
      createTask({
        id,
        chat_id: chatId,
        prompt,
        schedule: cronExpr,
        next_run: nextRun,
        status: 'active',
        created_at: Math.floor(Date.now() / 1000),
      })

      console.log(`Created task ${id}`)
      console.log(`  Prompt:   ${prompt}`)
      console.log(`  Schedule: ${cronExpr}`)
      console.log(`  Next run: ${new Date(nextRun * 1000).toLocaleString()}`)
      break
    }

    case 'list': {
      const tasks = getAllTasks()
      if (tasks.length === 0) {
        console.log('No scheduled tasks.')
        break
      }
      console.log('')
      console.log(
        `${padEnd('ID', 10)} ${padEnd('STATUS', 8)} ${padEnd('SCHEDULE', 14)} ${padEnd('NEXT RUN', 22)} PROMPT`
      )
      console.log('-'.repeat(90))
      for (const t of tasks) {
        const nextRun = new Date(t.next_run * 1000).toLocaleString()
        console.log(
          `${padEnd(t.id, 10)} ${padEnd(t.status, 8)} ${padEnd(t.schedule, 14)} ${padEnd(nextRun, 22)} ${t.prompt.slice(0, 40)}`
        )
      }
      console.log('')
      break
    }

    case 'delete': {
      const id = args[1]
      if (!id) { console.error('Usage: delete <id>'); process.exit(1) }
      deleteTask(id)
      console.log(`Deleted task ${id}`)
      break
    }

    case 'pause': {
      const id = args[1]
      if (!id) { console.error('Usage: pause <id>'); process.exit(1) }
      setTaskStatus(id, 'paused')
      console.log(`Paused task ${id}`)
      break
    }

    case 'resume': {
      const id = args[1]
      if (!id) { console.error('Usage: resume <id>'); process.exit(1) }
      setTaskStatus(id, 'active')
      console.log(`Resumed task ${id}`)
      break
    }

    default:
      console.error(`Unknown command: ${cmd}`)
      printUsage()
      process.exit(1)
  }
}

main()
