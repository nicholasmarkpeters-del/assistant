import { describe, it, expect } from 'vitest'
import { formatForTelegram, splitMessage } from '../bot.js'

describe('formatForTelegram', () => {
  it('converts bold markdown to HTML', () => {
    expect(formatForTelegram('**bold text**')).toBe('<b>bold text</b>')
  })

  it('converts italic markdown to HTML', () => {
    expect(formatForTelegram('*italic*')).toBe('<i>italic</i>')
  })

  it('converts inline code to HTML', () => {
    expect(formatForTelegram('`code`')).toBe('<code>code</code>')
  })

  it('converts strikethrough to HTML', () => {
    expect(formatForTelegram('~~strike~~')).toBe('<s>strike</s>')
  })

  it('converts links to HTML', () => {
    expect(formatForTelegram('[text](https://example.com)')).toBe('<a href="https://example.com">text</a>')
  })

  it('converts headings to bold', () => {
    expect(formatForTelegram('# Heading')).toBe('<b>Heading</b>')
  })

  it('protects code block content from HTML escaping', () => {
    const result = formatForTelegram('```\n<div>hello</div>\n```')
    expect(result).toContain('<pre>')
    expect(result).toContain('&lt;div&gt;')
  })

  it('escapes & in plain text', () => {
    expect(formatForTelegram('cats & dogs')).toContain('cats &amp; dogs')
  })

  it('converts unchecked checkbox', () => {
    expect(formatForTelegram('- [ ] task')).toContain('☐')
  })

  it('converts checked checkbox', () => {
    expect(formatForTelegram('- [x] done')).toContain('☑')
  })

  it('strips horizontal rules', () => {
    const result = formatForTelegram('above\n---\nbelow')
    expect(result).not.toContain('---')
    expect(result).toContain('above')
    expect(result).toContain('below')
  })
})

describe('splitMessage', () => {
  it('returns single chunk for short messages', () => {
    const chunks = splitMessage('hello world', 4096)
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toBe('hello world')
  })

  it('splits long messages at newlines', () => {
    const long = 'a'.repeat(3000) + '\n' + 'b'.repeat(3000)
    const chunks = splitMessage(long, 4096)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4096)
    }
  })

  it('hard-splits a single line longer than limit', () => {
    const long = 'x'.repeat(5000)
    const chunks = splitMessage(long, 4096)
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4096)
    }
  })

  it('preserves all content when splitting', () => {
    const original = Array.from({ length: 10 }, (_, i) => 'line ' + i).join('\n')
    const chunks = splitMessage(original, 30)
    const rejoined = chunks.join('\n')
    expect(rejoined).toContain('line 0')
    expect(rejoined).toContain('line 9')
  })
})
