import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const tsCryptoSrc = path.join(
  repoRoot,
  'templates/ai/runtime-typescript/apps/ai-service/src/crypto'
);
const pySrc = path.join(repoRoot, 'templates/ai/runtime-python/apps/ai-service/src');
const harnessDir = path.resolve(import.meta.dirname);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cws-phase2-core-'));
const tsDist = path.join(tmpDir, 'ts-crypto');

function run(cmd, args, label) {
  console.log(`\n>>> [${label}]`);
  const res = spawnSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', cwd: repoRoot });
  if (res.stdout.trim()) console.log(res.stdout.trim());
  if (res.stderr.trim()) console.error(res.stderr.trim());
  if (res.status !== 0) {
    throw new Error(`Failed [${label}] exit=${res.status}`);
  }
}

try {
  // 1. Compile TS crypto core strictly into temp dir (zero repo pollution!)
  fs.mkdirSync(tsDist, { recursive: true });
  fs.writeFileSync(path.join(tsDist, 'package.json'), JSON.stringify({ type: 'module' }));
  const tscBin = path.join(repoRoot, 'node_modules/typescript/bin/tsc');
  run(
    process.execPath,
    [
      tscBin,
      '--target',
      'ES2023',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--strict',
      '--skipLibCheck',
      '--outDir',
      tsDist,
      '--rootDir',
      tsCryptoSrc,
      ...fs
        .readdirSync(tsCryptoSrc)
        .filter((f) => f.endsWith('.ts'))
        .map((f) => path.join(tsCryptoSrc, f)),
    ],
    'tsc-compile-ts-crypto'
  );

  // Patch verify-crypto-core.mjs import to compiled index.js inside tmpDir
  const mjsSrc = fs
    .readFileSync(path.join(harnessDir, 'verify-crypto-core.mjs'), 'utf8')
    .replace("'/ts-crypto/index.ts'", "'/work/ts-crypto/index.js'");
  fs.writeFileSync(path.join(tmpDir, 'verify.mjs'), mjsSrc);

  // 2. Node 24.24.0 encrypts, rotates, runs tamper/AWS KMS/cache tests
  run(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${tmpDir}:/work`,
      'node:24.24.0-alpine',
      'node',
      '/work/verify.mjs',
      'setup-and-encrypt',
      '/work',
    ],
    'node24-crypto-core'
  );

  // 3. Python 3.12 (cryptography 51.0.1) decrypts TS v1 & rotated v2, encrypts/rotates Py, runs tamper/AWS KMS/cache tests
  run(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${pySrc}:/py-src:ro`,
      '-v',
      `${harnessDir}:/harness:ro`,
      '-v',
      `${tmpDir}:/work`,
      'python:3.12-slim',
      'sh',
      '-c',
      'pip install --no-cache-dir -q cryptography==51.0.1 && python /harness/verify_crypto_core.py /work',
    ],
    'py312-crypto-core'
  );

  // 4. Both Node 24.24.0 and Node 26.8.1 decrypt Python's envelope & TS rotated v2 envelope
  for (const [label, image] of [
    ['node24-decrypt-py', 'node:24.24.0-alpine'],
    ['node26-decrypt-py', 'node:26.8.1-alpine'],
  ]) {
    run(
      'docker',
      [
        'run',
        '--rm',
        '-v',
        `${tmpDir}:/work`,
        image,
        'node',
        '/work/verify.mjs',
        'decrypt-py-envelope',
        '/work',
      ],
      label
    );
  }

  console.log('\nALL LIVE PHASE 2 TS <-> PYTHON CRYPTO CORE TESTS PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
