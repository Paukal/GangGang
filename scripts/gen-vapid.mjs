// Generates a VAPID key pair for Web Push.
//   node scripts/gen-vapid.mjs
// Prints:
//   VAPID_PUBLIC_KEY  → frontend config (.env / Cloudflare build variable). Public by design.
//   VAPID_KEYS        → Edge Function secret (JSON with the PRIVATE key). Never commit it.
import { webcrypto } from 'node:crypto';

const { subtle } = webcrypto;
const keys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const publicJwk = await subtle.exportKey('jwk', keys.publicKey);
const privateJwk = await subtle.exportKey('jwk', keys.privateKey);
const raw = Buffer.from(await subtle.exportKey('raw', keys.publicKey));

console.log(`VAPID_PUBLIC_KEY=${raw.toString('base64url')}`);
console.log(`VAPID_KEYS=${JSON.stringify({ publicKey: publicJwk, privateKey: privateJwk })}`);
