import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, sign } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildProductionUpdateSignaturePayload, buildProductionUpdateSignaturePayloadV2 } from '../../aether-link-app/src/domain/updateManifest.ts';

const repo = 'hoguengine-stack/Wonremote';
const trustedKey = 'MCowBQYDK2VwAyEAwwhk0hWhfnVUQc8DS6XsT1XGaFNLBa94h//lHmRPIzY=';
const assets = ['WonRemote-Viewer-Setup.exe', 'WonRemote-Agent-Setup.exe', 'WonRemote-Agent-Update.exe'];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const version = '0.1.126';
const requireValue = (condition, message) => { if (!condition) throw new Error(message); };

export function fixedManifest(pins, key) {
  const files = assets.map((name, index) => {
    const sha256 = pins.sha256[index];
    const url = `https://github.com/${repo}/releases/download/v${version}/${name}`;
    const data = { latestVersion: version, downloadUrl: url, checksum: sha256, assetName: name };
    const signature = sign(null, Buffer.from(buildProductionUpdateSignaturePayload(data)), key).toString('base64');
    return Object.fromEntries(['x64', 'x86'].map(arch => {
      const payload = buildProductionUpdateSignaturePayloadV2({ ...data, forceUpdate: false, updateKind: 'installer', arch });
      return [arch, { name, url, sha256, signature, signatureV2: sign(null, Buffer.from(payload), key).toString('base64') }];
    }));
  });
  const [viewer, setup, update] = files;
  return { version, generatedAt: pins.generatedAt, forceUpdate: false, windows: viewer, viewerWindows: viewer,
    agentWindows: setup, agentFileUpdates: update, agentInstallers: setup };
}

function main([action, directory, arg, extra, out]) {
  const localInputs = path => assets.map(name => {
    const file = join(path, name);
    return { hash: sha256(readFileSync(file)), size: statSync(file).size };
  });
  if (action === 'prepare') {
    requireValue(/^[a-f0-9]{64}$/.test(arg) && extra && !out, 'Expected exact source snapshot and local installer paths.');
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 3072 });
    writeFileSync(join(directory, 'recipient-private.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx' });
    const files = localInputs(extra);
    const pins = { source: arg, sha256: files.map(file => file.hash), sizes: files.map(file => file.size),
      generatedAt: new Date().toISOString(), nonce: randomBytes(16).toString('hex'),
      recipient: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
    writeFileSync(join(directory, 'sha256-signing-plan.json'), JSON.stringify(pins), { flag: 'wx' });
  } else {
    const plan = readFileSync(join(directory, 'sha256-signing-plan.json'));
    const pins = JSON.parse(plan);
    requireValue(Object.keys(pins).join(',') === 'source,sha256,sizes,generatedAt,nonce,recipient' && Array.isArray(pins.sha256) &&
      pins.sha256.length === 3 && new Set(pins.sha256).size === 3 && [pins.source,...pins.sha256].every(hash => /^[a-f0-9]{64}$/.test(hash)) &&
      Array.isArray(pins.sizes) && pins.sizes.length === 3 && pins.sizes.every(size => Number.isSafeInteger(size) && size > 0) &&
      /^[a-f0-9]{32}$/.test(pins.nonce) && new Date(pins.generatedAt).toISOString() === pins.generatedAt, 'Invalid fixed signing plan.');
    if (action === 'sign') {
      const ref = 'refs/heads/codex/sign-rust126-digests-' + pins.nonce;
      const env = process.env;
      requireValue(env.GITHUB_REPOSITORY === repo && env.GITHUB_REPOSITORY_ID === '1136941328' && env.GITHUB_REF === ref &&
        env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_ACTOR_ID === '246740147' && env.GITHUB_TRIGGERING_ACTOR === 'hoguengine-stack' &&
        env.GITHUB_RUN_ATTEMPT === '1' && env.APPROVED_PLAN === sha256(plan), 'Signing requires the pinned owner approval, exact branch and first attempt.');
      const key = createPrivateKey(env.WONREMOTE_UPDATE_MANIFEST_PRIVATE_KEY);
      const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
      requireValue(key.asymmetricKeyType === 'ed25519' && publicKey === trustedKey, 'Signing key did not match the product trust key.');
      const recipient = createPublicKey({ key: Buffer.from(pins.recipient, 'base64'), format: 'der', type: 'spki' });
      requireValue(recipient.asymmetricKeyType === 'rsa' && recipient.asymmetricKeyDetails.modulusLength === 3072, 'Bad encryption recipient.');
      const sessionKey = randomBytes(32);
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
      cipher.setAAD(plan);
      const content = Buffer.concat([cipher.update(JSON.stringify(fixedManifest(pins, key))), cipher.final()]);
      const sealed = [publicEncrypt({ key: recipient, oaepHash: 'sha256' }, sessionKey), iv, cipher.getAuthTag(), content];
      console.log('SIGNED_RUST126_ENVELOPE ' + sealed.map(bytes => bytes.toString('base64')).join('.'));
    } else if (action === 'open') {
      const files = localInputs(extra);
      requireValue(pins.sha256.every((sha, index) => sha === files[index].hash && pins.sizes[index] === files[index].size),
        'Candidate installer sizes and hashes do not match the signing plan.');
      const [wrapped, iv, auth, encrypted] = readFileSync(arg, 'utf8').trim().split('.').map(value => Buffer.from(value, 'base64'));
      const key = readFileSync(join(directory, 'recipient-private.pem'));
      const decipher = createDecipheriv('aes-256-gcm', privateDecrypt({ key, oaepHash: 'sha256' }, wrapped), iv);
      decipher.setAAD(plan);
      decipher.setAuthTag(auth);
      const result = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      writeFileSync(out, result, { flag: 'wx' });
    } else {
      throw new Error('Expected prepare, sign or open.');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error('Pinned 126 signing stopped · ' + (error.code ?? error.message));
    process.exitCode = 1;
  }
}
