import { mkdirSync, readdirSync, statSync, unlinkSync } from 'fs'
import https from 'https'
import http from 'http'
import path from 'path'
import { createWriteStream } from 'fs'
import { fileURLToPath } from 'url'
import { logger } from './logger.js'

const PROJECT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const UPLOADS_DIR = path.join(PROJECT_ROOT, 'workspace', 'uploads')

export function ensureUploadsDir(): void {
  mkdirSync(UPLOADS_DIR, { recursive: true })
}

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '-')
}

function download(url: string, destPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(destPath)
    const client = url.startsWith('https') ? https : http

    const req = (client as typeof https).get(url, res => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close()
        download(res.headers.location, destPath).then(resolve).catch(reject)
        return
      }
      res.pipe(file)
      file.on('finish', () => file.close(() => resolve()))
    })

    req.on('error', (err: Error) => {
      unlinkSync(destPath)
      reject(err)
    })
  })
}

export async function downloadMedia(
  botToken: string,
  fileId: string,
  originalFilename?: string
): Promise<string> {
  ensureUploadsDir()

  // Step 1: get file path from Telegram
  const fileInfoUrl = `https://api.telegram.org/bot${botToken}/getFile?file_id=${fileId}`
  const fileInfo = await new Promise<{ result: { file_path: string } }>((resolve, reject) => {
    https.get(fileInfoUrl, res => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString()) as { result: { file_path: string } })
        } catch (e) {
          reject(e)
        }
      })
    }).on('error', reject)
  })

  const remotePath = fileInfo.result.file_path
  const ext = path.extname(remotePath) || path.extname(originalFilename ?? '') || ''
  const baseName = originalFilename
    ? sanitizeFilename(path.basename(originalFilename, ext))
    : 'file'
  const localName = `${Date.now()}_${baseName}${ext}`
  const localPath = path.join(UPLOADS_DIR, localName)

  const downloadUrl = `https://api.telegram.org/file/bot${botToken}/${remotePath}`
  await download(downloadUrl, localPath)
  logger.debug({ localPath }, 'media downloaded')

  return localPath
}

export function buildPhotoMessage(localPath: string, caption?: string): string {
  const cap = caption ? ` Caption: "${caption}"` : ''
  return `The user sent a photo (saved at ${localPath}).${cap} Please describe and analyze it.`
}

export function buildDocumentMessage(localPath: string, filename: string, caption?: string): string {
  const cap = caption ? ` Caption: "${caption}"` : ''
  return `The user sent a document named "${filename}" (saved at ${localPath}).${cap} Please read and analyze it.`
}

export function buildVideoMessage(localPath: string, caption?: string): string {
  const cap = caption ? ` Caption: "${caption}"` : ''
  return `The user sent a video (saved at ${localPath}).${cap} Use the GOOGLE_API_KEY from .env with the Gemini API to analyze this video and describe what's in it.`
}

export function cleanupOldUploads(maxAgeMs = 24 * 60 * 60 * 1000): void {
  try {
    ensureUploadsDir()
    const now = Date.now()
    for (const file of readdirSync(UPLOADS_DIR)) {
      const filePath = path.join(UPLOADS_DIR, file)
      try {
        const stats = statSync(filePath)
        if (now - stats.mtimeMs > maxAgeMs) {
          unlinkSync(filePath)
          logger.debug({ filePath }, 'cleaned up old upload')
        }
      } catch {
        // ignore individual file errors
      }
    }
  } catch (err) {
    logger.warn({ err }, 'cleanupOldUploads error')
  }
}
