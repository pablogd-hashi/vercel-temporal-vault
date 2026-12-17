// Structured logging with redaction. Never log secret values or raw authentication headers.
import { pino, type Logger } from 'pino';

export const REDACT_PATHS = [
  'password', '*.password', 'token', '*.token', 'client_token', '*.client_token', 'jwt', '*.jwt',
  'secret', '*.secret', 'authorization', '*.authorization', 'headers.authorization', 'req.headers.authorization',
  'approval_grant', '*.approval_grant', 'connectionString', '*.connectionString', 'access_token', '*.access_token',
];

export function createLogger(service: string): Logger {
  return pino({
    name: service,
    level: process.env.LOG_LEVEL ?? 'info',
    redact: { paths: REDACT_PATHS, censor: '[redacted]' },
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
