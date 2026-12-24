import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FORMAT = 'cws-mlkem-keypair-v1';
const ALGORITHM = 'ML-KEM-768';
const SEED_LEN = 64;
const PUB_LEN = 1184;
const CT_LEN = 1088;
const SS_LEN = 32;

function parseKeypairJson(rawJson) {
  const obj = JSON.parse(rawJson);
  if (obj.format !== FORMAT) {
    throw new Error(`Unsupported key format: ${String(obj.format)}`);
  }
  if (obj.algorithm !== ALGORITHM) {
    throw new Error(`Unsupported algorithm: ${String(obj.algorithm)}`);
  }
  if (obj.privateSeedEncoding !== 'raw-seed' || obj.publicKeyEncoding !== 'raw-public') {
    throw new Error('Unsupported raw encoding');
  }
  if (obj.privateSeedLength !== SEED_LEN || obj.publicKeyLength !== PUB_LEN) {
    throw new Error('Unexpected declared key lengths');
  }
  const seed = Buffer.from(obj.privateSeedBase64, 'base64');
  const pub = Buffer.from(obj.publicKeyBase64, 'base64');
  if (seed.byteLength !== SEED_LEN) {
    throw new Error(`Invalid private seed byte length: ${seed.byteLength}`);
  }
  if (pub.byteLength !== PUB_LEN) {
    throw new Error(`Invalid public key byte length: ${pub.byteLength}`);
  }
  return { obj, seed, pub };
}

function importAndVerifyKeypair(rawJson) {
  const { obj, seed, pub } = parseKeypairJson(rawJson);
  const privKey = crypto.createPrivateKey({
    key: seed,
    format: 'raw-seed',
    type: 'raw-seed',
    asymmetricKeyType: 'ml-kem-768',
  });
  const storedPubKey = crypto.createPublicKey({
    key: pub,
    format: 'raw-public',
    type: 'raw-public',
    asymmetricKeyType: 'ml-kem-768',
  });
  const derivedPubKey = crypto.createPublicKey(privKey);
  const derivedPubBytes = derivedPubKey.export({ format: 'raw-public' });
  if (derivedPubBytes.byteLength !== PUB_LEN) {
    throw new Error(`Derived public key length mismatch: ${derivedPubBytes.byteLength}`);
  }
  if (!derivedPubBytes.equals(pub)) {
    throw new Error('Derived public key does NOT match stored public key');
  }
  return { obj, seed, pub, privKey, storedPubKey, derivedPubKey, derivedPubBytes };
}

const [, , cmd, arg1, arg2] = process.argv;

if (cmd === 'keygen') {
  const outPath = arg1;
  const keyId = arg2 ?? 'interop-node';
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ml-kem-768');
  const seed = privateKey.export({ format: 'raw-seed' });
  const pub = publicKey.export({ format: 'raw-public' });
  if (seed.byteLength !== SEED_LEN) {
    throw new Error(`Expected 64-byte raw-seed, got ${seed.byteLength}`);
  }
  if (pub.byteLength !== PUB_LEN) {
    throw new Error(`Expected 1184-byte raw-public, got ${pub.byteLength}`);
  }

  // Re-import seed and verify derived public key equals exported public key
  const reimportedPriv = crypto.createPrivateKey({
    key: seed,
    format: 'raw-seed',
    asymmetricKeyType: 'ml-kem-768',
  });
  const derivedPub = crypto.createPublicKey(reimportedPriv).export({ format: 'raw-public' });
  if (!derivedPub.equals(pub)) {
    throw new Error('Node raw-seed round-trip derived public key mismatch!');
  }

  const record = {
    format: FORMAT,
    algorithm: ALGORITHM,
    kemKeyId: keyId,
    kemKeyVersion: 1,
    privateSeedEncoding: 'raw-seed',
    publicKeyEncoding: 'raw-public',
    privateSeedLength: SEED_LEN,
    publicKeyLength: PUB_LEN,
    publicKeyBase64: pub.toString('base64'),
    privateSeedBase64: seed.toString('base64'),
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  console.log(
    JSON.stringify({
      ok: true,
      runtime: `node-${process.version}`,
      cmd: 'keygen',
      seedLen: seed.byteLength,
      pubLen: pub.byteLength,
      derivedMatches: true,
    })
  );
} else if (cmd === 'verify-key') {
  const raw = fs.readFileSync(arg1, 'utf8');
  const { pub, privKey } = importAndVerifyKeypair(raw);
  const { ciphertext, sharedKey } = crypto.encapsulate(
    crypto.createPublicKey({ key: pub, format: 'raw-public', asymmetricKeyType: 'ml-kem-768' })
  );
  const recovered = crypto.decapsulate(privKey, ciphertext);
  if (ciphertext.byteLength !== CT_LEN) {
    throw new Error(`Expected 1088-byte ciphertext, got ${ciphertext.byteLength}`);
  }
  if (sharedKey.byteLength !== SS_LEN || recovered.byteLength !== SS_LEN) {
    throw new Error(`Expected 32-byte shared secret`);
  }
  if (!sharedKey.equals(recovered)) {
    throw new Error('Self encap/decap shared secret mismatch');
  }
  console.log(
    JSON.stringify({
      ok: true,
      runtime: `node-${process.version}`,
      cmd: 'verify-key',
      ctLen: ciphertext.byteLength,
      ssLen: sharedKey.byteLength,
    })
  );
} else if (cmd === 'encap') {
  const keyPath = arg1;
  const outPath = arg2;
  const raw = fs.readFileSync(keyPath, 'utf8');
  const { storedPubKey } = importAndVerifyKeypair(raw);
  const { ciphertext, sharedKey } = crypto.encapsulate(storedPubKey);
  if (ciphertext.byteLength !== CT_LEN || sharedKey.byteLength !== SS_LEN) {
    throw new Error('Unexpected encap output sizes');
  }
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        runtime: `node-${process.version}`,
        ciphertextBase64: ciphertext.toString('base64'),
        sharedSecretSha256Hex: crypto.createHash('sha256').update(sharedKey).digest('hex'),
      },
      null,
      2
    ) + '\n'
  );
  console.log(
    JSON.stringify({
      ok: true,
      runtime: `node-${process.version}`,
      cmd: 'encap',
      ctLen: ciphertext.byteLength,
      ssLen: sharedKey.byteLength,
    })
  );
} else if (cmd === 'decap') {
  const keyPath = arg1;
  const encapPath = arg2;
  const raw = fs.readFileSync(keyPath, 'utf8');
  const { privKey } = importAndVerifyKeypair(raw);
  const encapObj = JSON.parse(fs.readFileSync(encapPath, 'utf8'));
  const ct = Buffer.from(encapObj.ciphertextBase64, 'base64');
  const recovered = crypto.decapsulate(privKey, ct);
  const recoveredHash = crypto.createHash('sha256').update(recovered).digest('hex');
  if (recoveredHash !== encapObj.sharedSecretSha256Hex) {
    throw new Error(
      `Cross-runtime decap mismatch! sender=${encapObj.runtime} receiver=node-${process.version}`
    );
  }
  console.log(
    JSON.stringify({
      ok: true,
      runtime: `node-${process.version}`,
      cmd: 'decap',
      sender: encapObj.runtime,
      match: true,
    })
  );
} else if (cmd === 'negative-tests') {
  const validPath = arg1;
  const validObj = JSON.parse(fs.readFileSync(validPath, 'utf8'));
  const cases = [
    { name: 'bad-format', mut: (o) => ({ ...o, format: 'cws-mlkem-keypair-v99' }) },
    { name: 'bad-alg', mut: (o) => ({ ...o, algorithm: 'ML-KEM-512' }) },
    {
      name: 'truncated-seed',
      mut: (o) => ({ ...o, privateSeedBase64: Buffer.alloc(63).toString('base64') }),
    },
    {
      name: 'truncated-pub',
      mut: (o) => ({ ...o, publicKeyBase64: Buffer.alloc(1183).toString('base64') }),
    },
    {
      name: 'mismatched-pub',
      mut: (o) => {
        const b = Buffer.from(o.publicKeyBase64, 'base64');
        b[0] ^= 0xff;
        return { ...o, publicKeyBase64: b.toString('base64') };
      },
    },
    { name: 'bad-encoding', mut: (o) => ({ ...o, privateSeedEncoding: 'pkcs8' }) },
  ];
  for (const tc of cases) {
    let threw = false;
    try {
      importAndVerifyKeypair(JSON.stringify(tc.mut(validObj)));
    } catch {
      threw = true;
    }
    if (!threw) {
      throw new Error(`Negative test "${tc.name}" failed to reject invalid keypair!`);
    }
  }
  // Check malformed JSON
  let jsonThrew = false;
  try {
    importAndVerifyKeypair('{not-json');
  } catch {
    jsonThrew = true;
  }
  if (!jsonThrew) throw new Error('Malformed JSON was not rejected!');
  // Optional arg2: compare raw-seed/public-key export note with PKCS#8/SPKI
  if (arg2) {
    const { privKey, storedPubKey } = importAndVerifyKeypair(JSON.stringify(validObj));
    const pkcs8Der = privKey.export({ format: 'der', type: 'pkcs8' });
    const spkiDer = storedPubKey.export({ format: 'der', type: 'spki' });
    fs.writeFileSync(
      arg2,
      JSON.stringify({ pkcs8DerLen: pkcs8Der.byteLength, spkiDerLen: spkiDer.byteLength })
    );
  }
  console.log(
    JSON.stringify({
      ok: true,
      runtime: `node-${process.version}`,
      cmd: 'negative-tests',
      passed: cases.length + 1,
    })
  );
} else {
  throw new Error(`Unknown command: ${cmd}`);
}
