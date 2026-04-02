import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { writeFileSync, unlinkSync, existsSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

// We test the parser logic inline (same algorithm as env.ts) to avoid
// importing from src/ which would need the .env to already exist.

const PROJECT_ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))
const TEST_ENV_PATH = path.join(PROJECT_ROOT, '.env.test')

function parseEnvContent(content: string, keys?: string[]): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eqIdx = trimmed.indexOf('=')
    if (eqIdx === -1) continue
    const key = trimmed.slice(0, eqIdx).trim()
    let value = trimmed.slice(eqIdx + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  if (keys) {
    return Object.fromEntries(keys.map(k => [k, result[k] ?? '']).filter(([, v]) => v !== ''))
  }
  return result
}

describe('env parser', () => {
  it('parses simple key=value pairs', () => {
    const result = parseEnvContent('FOO=bar\nBAZ=qux')
    expect(result).toEqual({ FOO: 'bar', BAZ: 'qux' })
  })

  it('strips comment lines', () => {
    const result = parseEnvContent('# comment\nFOO=bar')
    expect(result).toEqual({ FOO: 'bar' })
  })

  it('handles double-quoted values', () => {
    const result = parseEnvContent('FOO="hello world"')
    expect(result).toEqual({ FOO: 'hello world' })
  })

  it('handles single-quoted values', () => {
    const result = parseEnvContent("FOO='hello world'")
    expect(result).toEqual({ FOO: 'hello world' })
  })

  it('filters by keys when provided', () => {
    const result = parseEnvContent('FOO=bar\nBAZ=qux\nQUX=xxx', ['FOO', 'QUX'])
    expect(result).toEqual({ FOO: 'bar', QUX: 'xxx' })
  })

  it('returns empty object for empty content', () => {
    expect(parseEnvContent('')).toEqual({})
  })

  it('skips lines without = sign', () => {
    expect(parseEnvContent('INVALIDLINE\nFOO=bar')).toEqual({ FOO: 'bar' })
  })

  it('handles empty values', () => {
    const result = parseEnvContent('FOO=')
    expect(result['FOO']).toBe('')
  })
})
