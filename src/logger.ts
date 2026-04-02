import pinoLib from 'pino'

// pino's ESM compat: default export may be the constructor or wrapped
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pino = (pinoLib as any).default ?? pinoLib

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  transport: process.env.NODE_ENV !== 'production'
    ? { target: 'pino-pretty', options: { colorize: true } }
    : undefined,
})
