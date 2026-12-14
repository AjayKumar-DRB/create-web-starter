export function getServerApiBaseUrl(): string {
  const explicit = process.env.API_INTERNAL_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const apiPort = process.env.API_PORT?.trim() || '4000';
  return `http://127.0.0.1:${apiPort}`;
}
