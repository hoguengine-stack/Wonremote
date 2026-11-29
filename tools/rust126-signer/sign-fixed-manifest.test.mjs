import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import { fixedManifest } from './sign-fixed-manifest.mjs';
import { buildProductionUpdateSignaturePayload, buildProductionUpdateSignaturePayloadV2 } from '../../aether-link-app/src/domain/updateManifest.ts';

test('signs the three exact roles for both architecture readers using fixed non-forced installer metadata', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const sha256 = ['a', 'b', 'c'].map(c => c.repeat(64));
  const manifest = fixedManifest({ sha256, generatedAt: '2026-11-30T00:00:00.000Z' }, privateKey);
  assert.equal(manifest.forceUpdate, false);
  assert.deepEqual(manifest.windows, manifest.viewerWindows);
  assert.deepEqual(manifest.agentWindows, manifest.agentInstallers);
  for (const [index, role] of ['viewerWindows','agentWindows','agentFileUpdates'].entries()) {
    for (const arch of ['x64', 'x86']) {
      const asset = manifest[role][arch];
      assert.equal(asset.sha256, sha256[index]);
      const input = { latestVersion: '0.1.126', downloadUrl: asset.url, checksum: sha256[index], assetName: asset.name };
      assert.ok(verify(null, Buffer.from(buildProductionUpdateSignaturePayload(input)), publicKey, Buffer.from(asset.signature, 'base64')));
      const v2 = { ...input, arch, forceUpdate: false, updateKind: 'installer' };
      assert.ok(verify(null, Buffer.from(buildProductionUpdateSignaturePayloadV2(v2)), publicKey, Buffer.from(asset.signatureV2, 'base64')));
      assert.equal(verify(null, Buffer.from(buildProductionUpdateSignaturePayloadV2({...v2, forceUpdate: true})), publicKey, Buffer.from(asset.signatureV2, 'base64')), false);
    }
  }
});
