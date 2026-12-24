import type { DockerServiceFragment } from '@web-starter/schemas';

export function buildDockerCompose(fragments: DockerServiceFragment[]): string {
  if (fragments.length === 0) {
    return '# No infrastructure containers required for this configuration.\nservices: {}\n';
  }

  const resolvedOrder: string[] = [];
  const resolvedByName = new Map<string, DockerServiceFragment>();

  for (const fragment of fragments) {
    if (resolvedByName.has(fragment.serviceName)) {
      if (!fragment.override) {
        throw new Error(
          `Duplicate Docker Compose service "${fragment.serviceName}" without override: true.`
        );
      }
      resolvedByName.set(fragment.serviceName, fragment);
    } else {
      resolvedOrder.push(fragment.serviceName);
      resolvedByName.set(fragment.serviceName, fragment);
    }
  }

  const lines: string[] = ['services:'];
  const volumes: string[] = [];

  for (const serviceName of resolvedOrder) {
    const fragment = resolvedByName.get(serviceName)!;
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
