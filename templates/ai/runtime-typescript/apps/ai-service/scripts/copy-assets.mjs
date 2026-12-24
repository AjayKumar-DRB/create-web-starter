import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const srcMigrations = path.join(root, 'src', 'migrations');
const distMigrations = path.join(root, 'dist', 'migrations');

fs.mkdirSync(distMigrations, { recursive: true });
for (const entry of fs.readdirSync(srcMigrations)) {
  if (entry.endsWith('.sql')) {
    fs.copyFileSync(path.join(srcMigrations, entry), path.join(distMigrations, entry));
  }
}
