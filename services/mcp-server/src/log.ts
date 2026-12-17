import { createLogger } from '@dal/security/log';
import { config } from './config.ts';
export const log = createLogger(`mcp-${config.mode}`);
