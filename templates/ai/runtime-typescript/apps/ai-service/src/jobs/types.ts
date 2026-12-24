const FORBIDDEN_PAYLOAD_KEYS = new Set([
  'apikey',
  'api_key',
  'secret',
  'password',
  'authorization',
  'privateseed',
  'privateseedbase64',
  'sharedsecret',
  'dek',
  'kek',
  's2ssignature',
  'x-s2s-signature',
]);

/**
 * Ensures outbox records and queue payloads NEVER contain plaintext provider credentials or secrets.
 */
export function assertNoSecretsInJobPayload(payload: Record<string, unknown>, path = '$'): void {
  for (const [key, value] of Object.entries(payload)) {
    if (FORBIDDEN_PAYLOAD_KEYS.has(key.toLowerCase())) {
      throw new Error(
        `Forbidden secret-bearing field "${path}.${key}" rejected in job/outbox payload.`
      );
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      assertNoSecretsInJobPayload(value as Record<string, unknown>, `${path}.${key}`);
    } else if (Array.isArray(value)) {
      value.forEach((item, idx) => {
        if (typeof item === 'object' && item !== null && !Array.isArray(item)) {
          assertNoSecretsInJobPayload(item as Record<string, unknown>, `${path}.${key}[${idx}]`);
        }
      });
    }
  }
}

export interface JobQueuePublisher {
  publish(input: {
    jobId: string;
    queueName: string;
    jobType: string;
    workspaceId: string;
    payloadRef: Record<string, unknown>;
  }): Promise<void>;
}

export interface QueueJobMessage {
  jobId: string;
  jobType: string;
  workspaceId: string;
  payloadRef: Record<string, unknown>;
}
