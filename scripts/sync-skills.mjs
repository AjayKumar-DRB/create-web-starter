import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..');
const skillName = 'create-web-starter';
const canonicalDir = path.join(repoRoot, 'skills', skillName);

const mirrorDirs = [
  path.join(repoRoot, '.agents', 'skills', skillName),
  path.join(repoRoot, '.claude', 'skills', skillName),
  path.join(repoRoot, '.github', 'skills', skillName),
];

function walkFilesRelative(dir, prefix = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkFilesRelative(full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.toSorted((a, b) => a.localeCompare(b));
}

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    throw new Error('SKILL.md is missing valid YAML frontmatter delimited by --- lines');
  }

  const fields = {};
  const lines = match[1].split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith('#')) {
      i += 1;
      continue;
    }
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1];
    const rest = kv[2].trim();
    if (rest === '>-' || rest === '|' || rest === '|-' || rest === '>') {
      const folded = rest.startsWith('>');
      const block = [];
      i += 1;
      while (i < lines.length && (lines[i].startsWith('  ') || lines[i].trim() === '')) {
        block.push(lines[i].trim());
        i += 1;
      }
      fields[key] = folded ? block.filter(Boolean).join(' ') : block.join('\n').trim();
    } else {
      fields[key] = rest.replace(/^(['"])(.*)\1$/, '$2');
      i += 1;
    }
  }
  return fields;
}

function validateCanonicalSkill() {
  const skillFile = path.join(canonicalDir, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    throw new Error(`Canonical skill file not found: ${skillFile}`);
  }

  const markdown = fs.readFileSync(skillFile, 'utf8');
  const meta = parseFrontmatter(markdown);

  if (typeof meta.name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(meta.name)) {
    throw new Error(`Invalid skill name "${meta.name}" in SKILL.md`);
  }
  if (meta.name.length > 64) {
    throw new Error(`Skill name exceeds 64 characters (${meta.name.length})`);
  }
  if (meta.name !== skillName) {
    throw new Error(`Skill name "${meta.name}" must match directory name "${skillName}"`);
  }

  if (typeof meta.description !== 'string' || meta.description.trim().length === 0) {
    throw new Error('SKILL.md frontmatter requires a non-empty description');
  }
  if (meta.description.length > 1024) {
    throw new Error(`SKILL.md description exceeds 1024 characters (${meta.description.length})`);
  }

  const canonicalFiles = walkFilesRelative(canonicalDir);
  for (const rel of canonicalFiles) {
    if (!rel.endsWith('.md')) continue;
    const full = path.join(canonicalDir, rel);
    const content = fs.readFileSync(full, 'utf8');
    const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
    for (const m of content.matchAll(linkRe)) {
      const href = m[1];
      if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('#')) {
        continue;
      }
      const [filePart] = href.split('#');
      if (!filePart) continue;
      const target = path.resolve(path.dirname(full), filePart);
      if (!fs.existsSync(target)) {
        throw new Error(`Broken relative link in skills/${skillName}/${rel}: ${href}`);
      }
    }
  }

  return canonicalFiles;
}

function syncMirrors(canonicalFiles) {
  for (const mirrorDir of mirrorDirs) {
    fs.rmSync(mirrorDir, { recursive: true, force: true });
    fs.mkdirSync(mirrorDir, { recursive: true });
    for (const rel of canonicalFiles) {
      const src = path.join(canonicalDir, rel);
      const dest = path.join(mirrorDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
  }
}

function checkMirrors(canonicalFiles) {
  for (const mirrorDir of mirrorDirs) {
    if (!fs.existsSync(mirrorDir)) {
      throw new Error(
        `Missing mirror directory: ${path.relative(repoRoot, mirrorDir)}. Run: node scripts/sync-skills.mjs --sync`
      );
    }
    const mirrorFiles = walkFilesRelative(mirrorDir);
    if (JSON.stringify(mirrorFiles) !== JSON.stringify(canonicalFiles)) {
      throw new Error(
        `File set mismatch in ${path.relative(repoRoot, mirrorDir)}. Run: node scripts/sync-skills.mjs --sync`
      );
    }
    for (const rel of canonicalFiles) {
      const srcBuf = fs.readFileSync(path.join(canonicalDir, rel));
      const dstBuf = fs.readFileSync(path.join(mirrorDir, rel));
      if (Buffer.compare(srcBuf, dstBuf) !== 0) {
        throw new Error(
          `Content drift detected at ${path.relative(repoRoot, path.join(mirrorDir, rel))}. Run: node scripts/sync-skills.mjs --sync`
        );
      }
    }
  }
}

const args = new Set(process.argv.slice(2));
const shouldSync = args.has('--sync');
const shouldCheck = args.has('--check') || !shouldSync;

if (args.has('--help') || args.has('-h')) {
  console.log('Usage: node scripts/sync-skills.mjs [--sync] [--check]');
  process.exit(0);
}

const canonicalFiles = validateCanonicalSkill();
if (shouldSync) {
  syncMirrors(canonicalFiles);
  console.log(
    `Synced ${canonicalFiles.length} skill file(s) from skills/${skillName} to .agents, .claude, and .github mirrors.`
  );
}
if (shouldCheck) {
  checkMirrors(canonicalFiles);
  console.log(
    `Verified canonical skill (${canonicalFiles.length} files) and exact mirror parity across .agents, .claude, and .github.`
  );
}
