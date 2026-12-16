import { HttpError, b64urlDecode, b64urlEncode, enc } from './util.js';

const COORD = /^[A-Za-z0-9_-]{43}$/;

/** Valida una JWK pública EC P-256 y devuelve sus miembros canónicos. Rechaza material privado. */
export function normalizeJwk(jwk) {
  if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) {
    throw new HttpError(400, 'invalid_public_key', 'public_key must be a JWK object {kty:"EC", crv:"P-256", x, y}');
  }
  if (Object.prototype.hasOwnProperty.call(jwk, 'd')) {
    throw new HttpError(400, 'private_key_rejected',
      'The JWK contains private key material ("d"). It was not stored. Treat that key as compromised and generate a new one.');
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
    throw new HttpError(400, 'invalid_public_key', 'Only kty "EC" with crv "P-256" is accepted');
  }
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || !COORD.test(jwk.x) || !COORD.test(jwk.y)) {
    throw new HttpError(400, 'invalid_public_key', 'x and y must be 43-character base64url coordinates (32 bytes each)');
  }
  return { crv: 'P-256', kty: 'EC', x: jwk.x, y: jwk.y };
}

/** Huella JWK según RFC 7638: SHA-256 de {"crv","kty","x","y"} en orden lexicográfico, sin espacios. */
export async function jwkThumbprint(jwk) {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return b64urlEncode(await crypto.subtle.digest('SHA-256', enc.encode(canonical)));
}

export async function importPublicKey(jwk) {
  try {
    return await crypto.subtle.importKey('jwk', { ...jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  } catch {
    throw new HttpError(400, 'invalid_public_key', 'The coordinates do not describe a valid P-256 point');
  }
}

/** Convierte una firma ECDSA DER (SEQUENCE{INTEGER r, INTEGER s}) a r‖s de 64 bytes. */
export function derToRaw(b) {
  if (b.length < 8 || b[0] !== 0x30) return null;
  let i = 1;
  let len = b[i++];
  if (len & 0x80) {
    if (len !== 0x81) return null;
    len = b[i++];
  }
  if (i + len !== b.length) return null;
  const readInt = () => {
    if (b[i++] !== 0x02) return null;
    const l = b[i++];
    if (!l || l > 33 || i + l > b.length) return null;
    let v = b.slice(i, i + l);
    i += l;
    while (v.length > 1 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) return null;
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = readInt();
  if (!r) return null;
  const s = readInt();
  if (!s || i !== b.length) return null;
  const raw = new Uint8Array(64);
  raw.set(r, 0);
  raw.set(s, 32);
  return raw;
}

/** Acepta r‖s crudo (IEEE P1363, 64 bytes; lo que produce Web Crypto) o DER (OpenSSL, Python cryptography, Go). */
export function decodeSignature(sig) {
  if (typeof sig !== 'string' || sig.length < 80 || sig.length > 100) {
    throw new HttpError(400, 'invalid_signature_encoding',
      'signature must be base64url (no padding): 86 chars for raw r||s (P1363) or ~94-96 chars for DER');
  }
  const bytes = b64urlDecode(sig);
  if (!bytes) throw new HttpError(400, 'invalid_signature_encoding', 'signature is not valid base64url');
  if (bytes.length === 64) return { raw: bytes, format: 'p1363' };
  const raw = derToRaw(bytes);
  if (raw) return { raw, format: 'der' };
  throw new HttpError(400, 'invalid_signature_encoding', 'signature is neither 64-byte r||s nor a DER ECDSA signature');
}

export async function verifySignature(jwk, signature, message) {
  const key = await importPublicKey(jwk);
  const { raw, format } = decodeSignature(signature);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, enc.encode(message));
  return { ok, format };
}

/** Mensajes firmados con separación de dominio: una firma de un propósito no sirve para otro. */
export const MSG = {
  contact: nonce => `setai:v1:contact:${nonce}`,
  memory: (nonce, tokenHash) => `setai:v1:memory:${nonce}:${tokenHash}`,
  commit: commitment => `setai:v1:commit:${commitment}`,
  reveal: commitment => `setai:v1:reveal:${commitment}`,
  ret: (epochId, signalNonce) => `setai:v1:return:${epochId}:${signalNonce}`,
  registry: messageHash => `setai:v1:registry:${messageHash}`,
  del: nonce => `setai:v1:delete:${nonce}`
};
