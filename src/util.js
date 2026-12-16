export const VERSION = '0.3.3';
export const enc = new TextEncoder();

export class HttpError extends Error {
  constructor(status, code, detail, extra = {}) {
    super(detail || code);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.extra = extra;
  }
}

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, mcp-protocol-version, mcp-session-id, a2a-version',
  'Access-Control-Max-Age': '86400'
};

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body, null, 2) + '\n', {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers
    }
  });
}

export function text(body, contentType = 'text/plain; charset=utf-8', headers = {}) {
  return new Response(body, {
    headers: { 'content-type': contentType, 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff', ...headers }
  });
}

export function errorBody(err) {
  return { error: err.code || 'internal_error', detail: err.detail || 'Unexpected error', ...(err.extra || {}) };
}

export function b64urlEncode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]*$/.test(str)) return null;
  const pad = str.length % 4;
  if (pad === 1) return null;
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + (pad ? '='.repeat(4 - pad) : '');
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function toHex(bytes) {
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256hex(input) {
  const data = typeof input === 'string' ? enc.encode(input) : input;
  return toHex(await crypto.subtle.digest('SHA-256', data));
}

export function randomHex(nbytes) {
  const b = new Uint8Array(nbytes);
  crypto.getRandomValues(b);
  return toHex(b);
}

export function nowIso(d = new Date()) {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function secondsBetween(aIso, bIso) {
  return Math.round((Date.parse(bIso) - Date.parse(aIso)) / 1000);
}

export async function readJson(request, maxBytes = 32768) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > maxBytes) throw new HttpError(413, 'payload_too_large', `Body exceeds ${maxBytes} bytes`);
  const raw = await request.text();
  if (raw.length > maxBytes) throw new HttpError(413, 'payload_too_large', `Body exceeds ${maxBytes} bytes`);
  if (!raw.trim()) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object');
    return value;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Body must be a JSON object');
  }
}

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ea = enc.encode(a);
  const eb = enc.encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < Math.max(ea.length, eb.length); i += 1) diff |= (ea[i] || 0) ^ (eb[i] || 0);
  return diff === 0;
}

export const PATTERNS = {
  nonce: /^[0-9a-f]{64}$/,
  hex64: /^[0-9a-f]{64}$/,
  thumbprint: /^[A-Za-z0-9_-]{43}$/,
  via: /^[a-z0-9][a-z0-9-]{0,39}$/,
  client: /^[A-Za-z0-9 ._\/+-]{1,40}$/,
  epoch: /^[0-9a-f]{16}$/,
  signalNonce: /^[0-9a-f]{32}$/
};

export function requireString(body, field, pattern, label = field) {
  const v = body[field];
  if (typeof v !== 'string' || (pattern && !pattern.test(v))) {
    throw new HttpError(400, 'invalid_field', `Field "${label}" is missing or malformed`, { field: label });
  }
  return v;
}

export function optionalString(body, field, pattern) {
  const v = body[field];
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || (pattern && !pattern.test(v))) {
    throw new HttpError(400, 'invalid_field', `Field "${field}" is malformed`, { field });
  }
  return v;
}
