import { readFileSync, renameSync, existsSync } from 'fs'
import https from 'https'
import path from 'path'
import { readEnvFile } from './env.js'
import { logger } from './logger.js'

export function voiceCapabilities(): { stt: boolean; tts: boolean } {
  const env = readEnvFile()
  return {
    stt: Boolean(env['GROQ_API_KEY']),
    tts: false,
  }
}

export async function transcribeAudio(filePath: string): Promise<string> {
  const env = readEnvFile()
  const apiKey = env['GROQ_API_KEY']
  if (!apiKey) throw new Error('GROQ_API_KEY not set in .env')

  // Groq requires .ogg extension — rename .oga if needed
  let targetPath = filePath
  if (filePath.endsWith('.oga')) {
    targetPath = filePath.replace(/\.oga$/, '.ogg')
    if (!existsSync(targetPath)) {
      renameSync(filePath, targetPath)
    }
  }

  const fileBuffer = readFileSync(targetPath)
  const filename = path.basename(targetPath)
  const boundary = `----ClaudeClawBoundary${Date.now()}`

  const bodyParts: Buffer[] = []

  // -- model field
  bodyParts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-large-v3\r\n`
  ))

  // -- file field
  bodyParts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: audio/ogg\r\n\r\n`
  ))
  bodyParts.push(fileBuffer)
  bodyParts.push(Buffer.from(`\r\n--${boundary}--\r\n`))

  const body = Buffer.concat(bodyParts)

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.groq.com',
        path: '/openai/v1/audio/transcriptions',
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
        },
      },
      res => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          try {
            const json = JSON.parse(raw) as { text?: string; error?: { message?: string } }
            if (json.error) {
              reject(new Error(json.error.message ?? 'Groq API error'))
            } else {
              resolve(json.text ?? '')
            }
          } catch {
            reject(new Error(`Failed to parse Groq response: ${raw}`))
          }
        })
      }
    )

    req.on('error', (err: Error) => {
      logger.error({ err }, 'Groq STT request error')
      reject(err)
    })

    req.write(body)
    req.end()
  })
}
