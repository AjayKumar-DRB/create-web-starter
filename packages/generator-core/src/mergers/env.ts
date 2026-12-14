import type { EnvEntry } from '@web-starter/schemas';

export function buildEnvExample(entries: EnvEntry[]): string {
  const seen = new Map<string, EnvEntry>();
  for (const entry of entries) {
    seen.set(entry.key, entry);
  }

  const lines: string[] = [
    '# Generated Environment Configuration',
    '# Copy to .env and fill in production secrets before deploying.',
    '',
  ];

  for (const entry of seen.values()) {
    if (entry.comment) {
      lines.push(`# ${entry.comment}`);
    }
    lines.push(`${entry.key}=${entry.value}`);
  }
  lines.push('');
  return lines.join('\n');
}
