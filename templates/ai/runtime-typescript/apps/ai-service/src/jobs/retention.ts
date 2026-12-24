import type { OperationalDb } from '../db/ports.js';
import { logJson } from '../observability/logger.js';

export async function runRetentionCleanup(operationalDb: OperationalDb, now = new Date()) {
  const result = await operationalDb.cleanupExpiredRecords(now);
  logJson('info', 'ai_retention_cleanup_complete', result);
  return result;
}
