import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { resolveMasterKey } from "../config.js";

const ALGO = "aes-256-gcm";
let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (!cachedKey) cachedKey = resolveMasterKey();
  return cachedKey;
}

/** Encrypt a UTF-8 string. Output: base64(iv).base64(tag).base64(ciphertext) */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function decrypt(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split(".");
  if (!ivB64 || !tagB64 || !dataB64) throw new Error("Malformed encrypted payload");
  const decipher = createDecipheriv(ALGO, key(), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  const dec = Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]);
  return dec.toString("utf8");
}

export function encryptJson(value: unknown): string {
  return encrypt(JSON.stringify(value));
}

export function decryptJson<T>(payload: string): T {
  return JSON.parse(decrypt(payload)) as T;
}

export function sha1(input: string): string {
  return createHash("sha1").update(input).digest("hex");
}

export function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

/** Mask a secret for display: keeps first 3 and last 3 characters. */
export function mask(secret: string | undefined | null): string {
  if (!secret) return "";
  if (secret.length <= 8) return "••••••";
  return `${secret.slice(0, 3)}••••••${secret.slice(-3)}`;
}
