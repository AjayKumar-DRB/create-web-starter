import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const NODE24_IMG = 'node:24.24.0-alpine';
const NODE26_IMG = 'node:26.8.1-alpine';
const PY312_IMG = 'python:3.12-slim';

const harnessDir = path.resolve(import.meta.dirname);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cws-mlkem-gate-'));

function run(cmd, args, label) {
  console.log(`\n>>> [${label}] ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { encoding: 'utf8', stdio: 'pipe' });
  if (res.stdout.trim()) console.log(res.stdout.trim());
  if (res.stderr.trim()) console.error(res.stderr.trim());
  if (res.status !== 0) {
    throw new Error(`Step failed [${label}] with exit code ${res.status}`);
  }
  return res.stdout.trim();
}

function dockerNode(image, nodeArgs, label) {
  return run(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${harnessDir}:/harness:ro`,
      '-v',
      `${tmpDir}:/work`,
      image,
      'node',
      '/harness/node-interop.mjs',
      ...nodeArgs,
    ],
    label
  );
}

try {
  console.log(`Temp interop workspace: ${tmpDir}`);

  // 1. Keygen on Node 24, Node 26, and Python 3.12 (all self-verify derived pub === exported pub)
  dockerNode(NODE24_IMG, ['keygen', '/work/k-n24.json', 'gate-n24'], 'n24-keygen');
  dockerNode(NODE26_IMG, ['keygen', '/work/k-n26.json', 'gate-n26'], 'n26-keygen');

  // Run all Python checks inside a SINGLE container so pip installs only once!
  const pyScript = [
    'pip install --no-cache-dir -q "cryptography>=51.0.0"',
    'python /harness/python-interop.py keygen /work/k-py312.json gate-py312',
    'python /harness/python-interop.py verify-key /work/k-n24.json',
    'python /harness/python-interop.py verify-key /work/k-n26.json',
    'python /harness/python-interop.py negative-tests /work/k-py312.json /work/py-der-sizes.json',
    'python /harness/python-interop.py encap /work/k-n24.json /work/ct-py-to-n24.json',
    'python /harness/python-interop.py encap /work/k-n26.json /work/ct-py-to-n26.json',
  ].join(' && ');
  run(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${harnessDir}:/harness:ro`,
      '-v',
      `${tmpDir}:/work`,
      PY312_IMG,
      'sh',
      '-c',
      pyScript,
    ],
    'py312-batch-1'
  );

  // 2. Node 24 & Node 26 verify Python keys, decap Python ciphertexts, encap for Python, cross-Node, and run negative tests
  dockerNode(NODE24_IMG, ['verify-key', '/work/k-py312.json'], 'n24-verify-py-key');
  dockerNode(
    NODE24_IMG,
    ['decap', '/work/k-n24.json', '/work/ct-py-to-n24.json'],
    'py-to-n24-decap'
  );
  dockerNode(
    NODE24_IMG,
    ['encap', '/work/k-py312.json', '/work/ct-n24-to-py.json'],
    'n24-to-py-encap'
  );
  dockerNode(
    NODE24_IMG,
    ['encap', '/work/k-n26.json', '/work/ct-n24-to-n26.json'],
    'n24-to-n26-encap'
  );
  dockerNode(
    NODE24_IMG,
    ['negative-tests', '/work/k-n24.json', '/work/n24-der-sizes.json'],
    'n24-neg'
  );

  dockerNode(NODE26_IMG, ['verify-key', '/work/k-py312.json'], 'n26-verify-py-key');
  dockerNode(
    NODE26_IMG,
    ['decap', '/work/k-n26.json', '/work/ct-py-to-n26.json'],
    'py-to-n26-decap'
  );
  dockerNode(
    NODE26_IMG,
    ['decap', '/work/k-n26.json', '/work/ct-n24-to-n26.json'],
    'n24-to-n26-decap'
  );
  dockerNode(
    NODE26_IMG,
    ['encap', '/work/k-py312.json', '/work/ct-n26-to-py.json'],
    'n26-to-py-encap'
  );
  dockerNode(
    NODE26_IMG,
    ['negative-tests', '/work/k-n26.json', '/work/n26-der-sizes.json'],
    'n26-neg'
  );

  // 3. Python decapsulates Node 24 & Node 26 ciphertexts
  const pyDecapScript = [
    'pip install --no-cache-dir -q "cryptography>=51.0.0"',
    'python /harness/python-interop.py decap /work/k-py312.json /work/ct-n24-to-py.json',
    'python /harness/python-interop.py decap /work/k-py312.json /work/ct-n26-to-py.json',
  ].join(' && ');
  run(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${harnessDir}:/harness:ro`,
      '-v',
      `${tmpDir}:/work`,
      PY312_IMG,
      'sh',
      '-c',
      pyDecapScript,
    ],
    'py312-decap-node-ciphertexts'
  );

  console.log('\n=== DER SIZE COMPARISON ===');
  for (const name of ['n24-der-sizes.json', 'n26-der-sizes.json', 'py-der-sizes.json']) {
    console.log(name, fs.readFileSync(path.join(tmpDir, name), 'utf8').trim());
  }
  console.log('\nALL PHASE 2 ML-KEM-768 CROSS-RUNTIME INTEROP GATE CHECKS PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
