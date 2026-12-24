import fs from 'node:fs';
import path from 'node:path';
import { generateLocalKeypairRecord } from '../dist/crypto/keyfile-format.js';

const [, , outPathArg, keyIdArg, keyVersionArg] = process.argv;
if (!outPathArg) {
  console.error('Usage: node generate-mlkem-keypair.mjs <output-path> [kemKeyId] [kemKeyVersion]');
  process.exit(1);
}

const outPath = path.resolve(outPathArg);
const kemKeyId = keyIdArg ?? 'local-dev-01';
const kemKeyVersion = keyVersionArg ? Number.parseInt(keyVersionArg, 10) : 1;
if (!Number.isInteger(kemKeyVersion) || kemKeyVersion < 1) {
  console.error('kemKeyVersion must be a positive integer');
  process.exit(1);
}

const record = generateLocalKeypairRecord(kemKeyId, kemKeyVersion);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });

// Never log privateSeedBase64!
console.log(
  JSON.stringify({
    ok: true,
    format: record.format,
    algorithm: record.algorithm,
    kemKeyId: record.kemKeyId,
    kemKeyVersion: record.kemKeyVersion,
    outputPath: outPath,
    note:
      process.platform === 'win32'
        ? 'On Windows, restrict ACLs with icacls <file> /inheritance:r /grant:r "%USERNAME%:(R,W)"'
        : 'File created with mode 0600 (owner read/write only).',
  })
);
