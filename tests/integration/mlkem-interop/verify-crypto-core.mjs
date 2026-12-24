import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AwsKmsMlKemKeyProvider,
  ByokCredentialCache,
  ByokCryptoError,
  LocalFileMlKemKeyProvider,
  decryptCredentialEnvelope,
  encryptCredentialEnvelope,
  generateLocalKeypairRecord,
  resolveByokOrAppKey,
  rewrapCredentialEnvelope,
} from '/ts-crypto/index.ts';

function envToJson(env) {
  return JSON.stringify({
    installationId: env.installationId,
    workspaceId: env.workspaceId,
    provider: env.provider,
    credentialId: env.credentialId,
    credentialFormatVersion: env.credentialFormatVersion,
    wrapFormatVersion: env.wrapFormatVersion,
    algorithm: env.algorithm,
    kemKeyId: env.kemKeyId,
    kemKeyVersion: env.kemKeyVersion,
    ciphertext: Buffer.from(env.ciphertext).toString('base64'),
    dataIv: Buffer.from(env.dataIv).toString('base64'),
    dataAuthTag: Buffer.from(env.dataAuthTag).toString('base64'),
    wrappedDek: Buffer.from(env.wrappedDek).toString('base64'),
    wrapIv: Buffer.from(env.wrapIv).toString('base64'),
    wrapAuthTag: Buffer.from(env.wrapAuthTag).toString('base64'),
    kemCiphertext: Buffer.from(env.kemCiphertext).toString('base64'),
  });
}

function jsonToEnv(raw) {
  const o = JSON.parse(raw);
  return {
    ...o,
    ciphertext: new Uint8Array(Buffer.from(o.ciphertext, 'base64')),
    dataIv: new Uint8Array(Buffer.from(o.dataIv, 'base64')),
    dataAuthTag: new Uint8Array(Buffer.from(o.dataAuthTag, 'base64')),
    wrappedDek: new Uint8Array(Buffer.from(o.wrappedDek, 'base64')),
    wrapIv: new Uint8Array(Buffer.from(o.wrapIv, 'base64')),
    wrapAuthTag: new Uint8Array(Buffer.from(o.wrapAuthTag, 'base64')),
    kemCiphertext: new Uint8Array(Buffer.from(o.kemCiphertext, 'base64')),
  };
}

const [, , cmd, workDir] = process.argv;

if (cmd === 'setup-and-encrypt') {
  const k1 = generateLocalKeypairRecord('local-k1', 1);
  const k2 = generateLocalKeypairRecord('local-k2', 2);
  const k1Path = path.join(workDir, 'k1.json');
  const k2Path = path.join(workDir, 'k2.json');
  fs.writeFileSync(k1Path, JSON.stringify(k1, null, 2), { mode: 0o600 });
  fs.writeFileSync(k2Path, JSON.stringify(k2, null, 2), { mode: 0o600 });

  // Production guard check
  assert.throws(
    () =>
      new LocalFileMlKemKeyProvider({
        keyFiles: [k1Path],
        activeKeyId: 'local-k1',
        activeKeyVersion: 1,
        isProduction: true,
        allowLocalKeyfileInProd: false,
      }),
    ByokCryptoError
  );

  const kp1 = new LocalFileMlKemKeyProvider({
    keyFiles: [k1Path, k2Path],
    activeKeyId: 'local-k1',
    activeKeyVersion: 1,
    isProduction: false,
  });
  const envV1 = await encryptCredentialEnvelope({
    plaintextApiKey: 'sk-ts-origin-secret-999',
    installationId: 'inst_01',
    workspaceId: 'ws_user_alice',
    provider: 'openai',
    credentialId: 'cred_01',
    keyProvider: kp1,
  });
  fs.writeFileSync(path.join(workDir, 'env-ts-v1.json'), envToJson(envV1));

  // Non-destructive wrap-only rotation: k1#1 -> k2#2
  const envV2 = await rewrapCredentialEnvelope({
    envelope: envV1,
    keyProvider: kp1,
    targetKemKeyId: 'local-k2',
    targetKemKeyVersion: 2,
  });
  assert.deepEqual(envV2.ciphertext, envV1.ciphertext);
  assert.deepEqual(envV2.dataIv, envV1.dataIv);
  assert.deepEqual(envV2.dataAuthTag, envV1.dataAuthTag);
  assert.equal(envV2.kemKeyId, 'local-k2');
  assert.equal(envV2.kemKeyVersion, 2);
  assert.equal(await decryptCredentialEnvelope(envV2, kp1), 'sk-ts-origin-secret-999');
  fs.writeFileSync(path.join(workDir, 'env-ts-v2-rotated.json'), envToJson(envV2));

  // Tamper tests
  const tamperChecks = [
    (e) => ({ ...e, ciphertext: e.ciphertext.map((b, i) => (i === 0 ? b ^ 1 : b)) }),
    (e) => ({ ...e, dataAuthTag: e.dataAuthTag.map((b, i) => (i === 0 ? b ^ 1 : b)) }),
    (e) => ({ ...e, wrappedDek: e.wrappedDek.map((b, i) => (i === 0 ? b ^ 1 : b)) }),
    (e) => ({ ...e, wrapAuthTag: e.wrapAuthTag.map((b, i) => (i === 0 ? b ^ 1 : b)) }),
    (e) => ({ ...e, kemCiphertext: e.kemCiphertext.map((b, i) => (i === 0 ? b ^ 1 : b)) }),
    (e) => ({ ...e, workspaceId: 'ws_user_mallory' }),
    (e) => ({ ...e, provider: 'anthropic' }),
    (e) => ({ ...e, algorithm: 'RSA-OAEP-256' }),
  ];
  for (const mutate of tamperChecks) {
    await assert.rejects(() => decryptCredentialEnvelope(mutate(envV1), kp1), ByokCryptoError);
  }

  // AWS KMS contract tests (including implicit rejection caught by GCM tag)
  const awsArn = 'arn:aws:kms:us-east-1:111122223333:key/test-mlkem-768';
  assert.throws(
    () =>
      new AwsKmsMlKemKeyProvider({
        client: {},
        region: 'me-central-1',
        activeKeyArn: awsArn,
        activeKeyVersion: 1,
      }),
    /not supported in region/
  );
  const { publicKey: kmsPub, privateKey: kmsPriv } = crypto.generateKeyPairSync('ml-kem-768');
  let kmsCalls = 0;
  let forceThrottle = false;
  const mockAwsClient = {
    async describeKey() {
      return {
        KeyMetadata: {
          Arn: awsArn,
          KeyState: 'Enabled',
          KeySpec: 'ML_KEM_768',
          KeyUsage: 'ENCAPSULATE_DECAPSULATE',
        },
      };
    },
    async encapsulate(input) {
      assert.equal(input.EncapsulationAlgorithm, 'ML_KEM');
      assert.equal(input.KeyId, awsArn);
      const { ciphertext, sharedKey } = crypto.encapsulate(kmsPub);
      return {
        KeyId: awsArn,
        EncapsulationAlgorithm: 'ML_KEM',
        SharedSecret: new Uint8Array(sharedKey),
        SharedSecretCiphertextBlob: new Uint8Array(ciphertext),
      };
    },
    async decapsulate(input) {
      kmsCalls += 1;
      if (forceThrottle) {
        const err = new Error('rate exceeded');
        err.name = 'ThrottlingException';
        throw err;
      }
      assert.equal(input.EncapsulationAlgorithm, 'ML_KEM');
      const ss = crypto.decapsulate(kmsPriv, input.SharedSecretCiphertextBlob);
      return {
        KeyId: awsArn,
        EncapsulationAlgorithm: 'ML_KEM',
        SharedSecret: new Uint8Array(ss),
      };
    },
  };
  const awsProvider = new AwsKmsMlKemKeyProvider({
    client: mockAwsClient,
    region: 'us-east-1',
    activeKeyArn: awsArn,
    activeKeyVersion: 1,
  });
  await awsProvider.healthCheck();
  const awsEnv = await encryptCredentialEnvelope({
    plaintextApiKey: 'sk-aws-kms-secret',
    installationId: 'inst_01',
    workspaceId: 'ws_user_alice',
    provider: 'openai',
    credentialId: 'cred_aws',
    keyProvider: awsProvider,
  });
  assert.equal(await decryptCredentialEnvelope(awsEnv, awsProvider), 'sk-aws-kms-secret');
  // Implicit rejection: flip ciphertext byte -> KMS returns pseudo-random 32B -> GCM rejects
  await assert.rejects(
    () =>
      decryptCredentialEnvelope(
        { ...awsEnv, kemCiphertext: awsEnv.kemCiphertext.map((b, i) => (i === 5 ? b ^ 1 : b)) },
        awsProvider
      ),
    ByokCryptoError
  );
  forceThrottle = true;
  await assert.rejects(
    () => decryptCredentialEnvelope(awsEnv, awsProvider),
    (err) => err instanceof ByokCryptoError && err.code === 'SERVICE_UNAVAILABLE' && err.retryable
  );
  assert.ok(kmsCalls >= 3);

  // Authoritative BYOK cache tests
  let metaLookups = 0;
  let decrypts = 0;
  let currentMeta = {
    id: 'cred_01',
    workspaceId: 'ws_user_alice',
    provider: 'openai',
    status: 'active',
    credentialVersion: 1,
    kemKeyVersion: 1,
  };
  let dbDown = false;
  const cache = new ByokCredentialCache({ ttlSeconds: 60, maxEntries: 500 });
  const callResolve = (allowFallback = true) =>
    resolveByokOrAppKey({
      workspaceId: 'ws_user_alice',
      provider: 'openai',
      allowAppKeyFallback: allowFallback,
      appEnvKey: 'sk-app-owned',
      cache,
      fetchAuthoritativeMeta: async () => {
        metaLookups += 1;
        if (dbDown) throw new Error('db offline');
        return currentMeta;
      },
      decryptCurrent: async (m) => {
        decrypts += 1;
        return `sk-byok-v${m.credentialVersion}`;
      },
    });
  assert.deepEqual(await callResolve(), {
    apiKey: 'sk-byok-v1',
    source: 'byok',
    credentialVersion: 1,
  });
  assert.deepEqual(await callResolve(), {
    apiKey: 'sk-byok-v1',
    source: 'byok',
    credentialVersion: 1,
  });
  assert.equal(metaLookups, 2); // ALWAYS hits DB even on cache hit!
  assert.equal(decrypts, 1);
  // Version bump -> evicts stale & decrypts new
  currentMeta = { ...currentMeta, credentialVersion: 2 };
  assert.deepEqual(await callResolve(), {
    apiKey: 'sk-byok-v2',
    source: 'byok',
    credentialVersion: 2,
  });
  assert.equal(decrypts, 2);
  // DB outage -> fail closed 503 (never stale cache)
  dbDown = true;
  await assert.rejects(
    () => callResolve(),
    (e) => e.code === 'SERVICE_UNAVAILABLE'
  );
  dbDown = false;
  // Revoked / invalid / deleted tombstones NEVER fall back to app key
  for (const [status, expectedCode] of [
    ['revoked', 'BYOK_KEY_INACTIVE'],
    ['invalid', 'BYOK_INVALID_KEY'],
    ['deleted', 'BYOK_KEY_DELETED'],
  ]) {
    currentMeta = { ...currentMeta, status, credentialVersion: currentMeta.credentialVersion + 1 };
    await assert.rejects(
      () => callResolve(true),
      (e) => e.code === expectedCode
    );
  }
  // Genuinely absent -> app key only when policy allows
  currentMeta = null;
  assert.deepEqual(await callResolve(true), {
    apiKey: 'sk-app-owned',
    source: 'app',
    credentialVersion: null,
  });
  await assert.rejects(
    () => callResolve(false),
    (e) => e.code === 'PROVIDER_NOT_CONFIGURED'
  );

  console.log(JSON.stringify({ ok: true, runtime: process.version, cmd }));
} else if (cmd === 'decrypt-py-envelope') {
  const k1Path = path.join(workDir, 'k1.json');
  const k2Path = path.join(workDir, 'k2.json');
  const kp = new LocalFileMlKemKeyProvider({
    keyFiles: [k1Path, k2Path],
    activeKeyId: 'local-k2',
    activeKeyVersion: 2,
    isProduction: false,
  });
  const pyEnv = jsonToEnv(fs.readFileSync(path.join(workDir, 'env-py-v1.json'), 'utf8'));
  const rotatedEnv = jsonToEnv(
    fs.readFileSync(path.join(workDir, 'env-ts-v2-rotated.json'), 'utf8')
  );
  assert.equal(await decryptCredentialEnvelope(pyEnv, kp), 'sk-py-origin-secret-777');
  assert.equal(await decryptCredentialEnvelope(rotatedEnv, kp), 'sk-ts-origin-secret-999');
  console.log(JSON.stringify({ ok: true, runtime: process.version, cmd }));
} else {
  throw new Error(`Unknown command: ${cmd}`);
}
