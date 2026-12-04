import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes, sign, verify } from "node:crypto";
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, unlinkSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

const repository = "hoguengine-stack/Wonremote";
const assetName = "WonRemote-Agent-Update.exe";
const version = "0.1.124";
const downloadUrl = "https://github.com/" + repository + "/releases/download/v" + version + "/" + assetName;
const operatingPublicKey = "MCowBQYDK2VwAyEAwwhk0hWhfnVUQc8DS6XsT1XGaFNLBa94h//lHmRPIzY=";
const hashPattern = /^[0-9a-f]{64}$/;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const planFile = new URL("./sha256-signing-plan.json", import.meta.url);
const localDirectory = new URL("./.local-private/", import.meta.url);
const recipientFile = new URL("recipient-private.pem", localDirectory);
const sealedFile = new URL("signed-envelope.txt", localDirectory);
const manifestFile = new URL("wonremote-update-manifest.json", localDirectory);
const maxInstallerBytes = 64 * 1024 * 1024;

class PlanError extends Error {}
function requireValue(condition, message) {
  if (!condition) throw new PlanError(message);
}

function readBounded(file, limit) {
  requireValue(lstatSync(file).isFile(), "Expected a regular input file.");
  const fd = openSync(file, "r");
  try {
    const stat = fstatSync(fd);
    requireValue(stat.isFile() && stat.size > 0 && stat.size <= limit, "Invalid input file size.");
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    const length = readSync(fd, bytes);
    requireValue(length === stat.size, "Input file changed while it was being read.");
    return bytes.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function checkInstaller(bytes, size, hash) {
  requireValue(Number.isSafeInteger(size) && size >= 70 && size <= maxInstallerBytes &&
    bytes.length === size && hashPattern.test(hash) && sha256(bytes) === hash,
  "Installer size or SHA-256 differs from approval.");
  const peOffset = bytes.readUInt32LE(0x3c);
  requireValue(bytes.readUInt16LE(0) === 0x5a4d && peOffset < size - 5 &&
    bytes.readUInt32LE(peOffset) === 0x4550 && bytes.readUInt16LE(peOffset + 4) === 0x14c,
  "Expected the approved Windows x86 executable.");
}

function readInstaller(file, size, hash) {
  requireValue(basename(file) === assetName, "Expected the fixed Agent Update file name.");
  checkInstaller(readBounded(file, maxInstallerBytes), size, hash);
}

function base64(text, min, max) {
  requireValue(typeof text === "string" && text.length <= Math.ceil(max / 3) * 4,
    "Invalid encoded signing input.");
  const bytes = Buffer.from(text, "base64");
  requireValue(bytes.length >= min && bytes.length <= max && bytes.toString("base64") === text,
    "Invalid encoded signing input.");
  return bytes;
}

export function readPlan(bytes) {
  requireValue(bytes.length > 0 && bytes.length <= 2048, "Invalid signing plan size.");
  const plan = JSON.parse(bytes);
  requireValue(plan && Object.keys(plan).join(",") === "source,sha256,size,nonce,recipient" &&
    [plan.source, plan.sha256].every(hash => typeof hash === "string" && hashPattern.test(hash)) &&
    Number.isSafeInteger(plan.size) && plan.size >= 70 && plan.size <= maxInstallerBytes &&
    typeof plan.nonce === "string" && /^[0-9a-f]{32}$/.test(plan.nonce), "Invalid fixed signing plan.");
  const recipient = createPublicKey({ key: base64(plan.recipient, 384, 512), format: "der", type: "spki" });
  requireValue(recipient.asymmetricKeyType === "rsa" && recipient.asymmetricKeyDetails.modulusLength === 3072,
    "Invalid one-use encryption recipient.");
  return { plan, recipient };
}

export function assertOwnerRun(env, plan, bytes) {
  requireValue(env.GITHUB_REPOSITORY === repository && env.GITHUB_REPOSITORY_ID === "1136941328" &&
    env.GITHUB_REF === "refs/heads/codex/sign-wonremote-compat124-digests-" + plan.nonce &&
    env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.GITHUB_ACTOR === "hoguengine-stack" &&
    env.GITHUB_ACTOR_ID === "246740147" && env.GITHUB_TRIGGERING_ACTOR === "hoguengine-stack" &&
    env.GITHUB_RUN_ATTEMPT === "1" && /^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? "") &&
    /^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? "") && env.APPROVED_COMMIT === env.GITHUB_SHA &&
    env.APPROVED_PLAN === sha256(bytes), "Expected the approved exact owner-dispatched signing run.");
}

function signedPayloads(hash) {
  const v1 = ["version=" + version, "url=" + downloadUrl, "sha256=" + hash, "assetName=" + assetName];
  const v2 = ["signatureVersion=2", ...v1, "forceUpdate=false", "updateKind=installer", "arch=x86"];
  return [v1, v2].map(fields => Buffer.from(fields.join("\n"), "utf8"));
}

function fixedAsset(hash) {
  return { name: assetName, url: downloadUrl, sha256: hash };
}

export function sealedManifest(bytes, plan, key, recipient) {
  const [signature, signatureV2] = signedPayloads(plan.sha256)
    .map(payload => sign(null, payload, key).toString("base64"));
  const item = { ...fixedAsset(plan.sha256), signature, signatureV2 };
  const manifest = { version, forceUpdate: false, agentFileUpdates: { x86: item } };
  const sessionKey = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sessionKey, iv);
  cipher.setAAD(bytes);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(manifest)), cipher.final()]);
  return [publicEncrypt({ key: recipient, oaepHash: "sha256" }, sessionKey), iv,
    cipher.getAuthTag(), encrypted].map(field => field.toString("base64")).join(".");
}

export function openManifest(envelope, bytes, plan, recipient, trustedSigner) {
  requireValue(envelope.length <= 4096 && envelope.split(".").length === 4, "Invalid encrypted signing result.");
  const parts = envelope.split(".");
  const [wrapped, iv, auth, encrypted] = [base64(parts[0], 384, 384), base64(parts[1], 12, 12),
    base64(parts[2], 16, 16), base64(parts[3], 1, 2048)];
  const decipher = createDecipheriv("aes-256-gcm", privateDecrypt({ key: recipient, oaepHash: "sha256" }, wrapped), iv);
  decipher.setAAD(bytes);
  decipher.setAuthTag(auth);
  const manifest = JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]));
  const item = manifest?.agentFileUpdates?.x86;
  requireValue(manifest && Object.keys(manifest).sort().join(",") === "agentFileUpdates,forceUpdate,version" &&
    manifest.version === version && manifest.forceUpdate === false &&
    Object.keys(manifest.agentFileUpdates).join(",") === "x86" && item &&
    Object.keys(item).sort().join(",") === "name,sha256,signature,signatureV2,url" &&
    Object.entries(fixedAsset(plan.sha256)).every(([field, value]) => item[field] === value),
  "Signed manifest differs from the fixed 124 candidate.");
  const signatures = [item.signature, item.signatureV2];
  requireValue(signedPayloads(plan.sha256).every((payload, index) =>
    verify(null, payload, trustedSigner, base64(signatures[index], 64, 64))),
  "Operating signatures do not match the approved 124 manifest.");
  return manifest;
}

function main([action, ...args]) {
  if (action === "prepare" && args.length === 4) {
    const [file, sizeText, hash, source] = args;
    requireValue(/^[1-9][0-9]{1,7}$/.test(sizeText) && hashPattern.test(source),
      "Expected approved installer size and source snapshot SHA-256.");
    const size = Number(sizeText);
    readInstaller(file, size, hash);
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const plan = { source, sha256: hash, size, nonce: randomBytes(16).toString("hex"),
      recipient: publicKey.export({ type: "spki", format: "der" }).toString("base64") };
    const bytes = Buffer.from(JSON.stringify(plan));
    mkdirSync(localDirectory, { recursive: true });
    writeFileSync(recipientFile, privateKey.export({ type: "pkcs8", format: "pem" }), { flag: "wx", mode: 0o600 });
    try {
      writeFileSync(planFile, bytes, { flag: "wx" });
    } catch (error) {
      unlinkSync(recipientFile);
      throw error;
    }
    console.log("APPROVED_PLAN_SHA256 " + sha256(bytes));
    return;
  }
  requireValue((action === "sign" && args.length === 0) || (action === "open" && args.length === 1),
    "Usage: prepare <installer> <approved bytes> <approved SHA-256> <source snapshot SHA-256>, sign, or open <installer>.");
  const bytes = readBounded(planFile, 2048);
  const { plan, recipient } = readPlan(bytes);
  if (action === "sign") {
    assertOwnerRun(process.env, plan, bytes);
    const key = createPrivateKey(process.env.WONREMOTE_UPDATE_MANIFEST_PRIVATE_KEY);
    const keyId = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
    requireValue(key.asymmetricKeyType === "ed25519" && keyId === operatingPublicKey,
      "Signing key does not match the embedded operating public key.");
    console.log("SIGNED_COMPAT124_ENVELOPE " + sealedManifest(bytes, plan, key, recipient));
    return;
  }
  readInstaller(args[0], plan.size, plan.sha256);
  const issuer = createPublicKey({ key: Buffer.from(operatingPublicKey, "base64"), format: "der", type: "spki" });
  const manifest = openManifest(readBounded(sealedFile, 4096).toString("utf8").trim(), bytes, plan,
    createPrivateKey(readBounded(recipientFile, 8192)), issuer);
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof PlanError ? error.message : "The fixed 124 signing operation failed.");
    process.exitCode = 1;
  }
}
