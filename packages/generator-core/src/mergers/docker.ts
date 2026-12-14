import type { DockerServiceFragment } from '@web-starter/schemas';

export function buildDockerCompose(fragments: DockerServiceFragment[]): string {
  if (fragments.length === 0) {
    return '# No infrastructure containers required for this configuration.\nservices: {}\n';
  }

  const lines: string[] = ['services:'];
  const volumes: string[] = [];

  for (const fragment of fragments) {
    lines.push(fragment.yaml.trimEnd());
    lines.push('');
    if (fragment.volumeName) {
      volumes.push(fragment.volumeName);
    }
  }

  if (volumes.length > 0) {
    lines.push('volumes:');
    for (const vol of Array.from(new Set(volumes))) {
      lines.push(`  ${vol}:`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
