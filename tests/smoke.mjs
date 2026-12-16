// Prueba de humo contra un despliegue (local o remoto).
// Uso: node tests/smoke.mjs http://127.0.0.1:8787 [ADMIN_TOKEN]
// Ejercita REST, MCP y A2A con firmas r||s de Web Crypto, más casos negativos.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const ADMIN = process.argv[3] || null;
const enc = new TextEncoder();
const b64url = b => Buffer.from(b).toString('base64url');
const sha256hex = s => createHash('sha256').update(s).digest('hex');
let passed = 0;

async function call(method, path, body, headers = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', 'user-agent': 'setai-smoke-test/0.3', ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
  });
  const ct = r.headers.get('content-type') || '';
  return { status: r.status, headers: r.headers, body: ct.includes('json') ? await r.json() : await r.text() };
}
function ok(name, cond) { assert.ok(cond, name); passed += 1; console.log('  ✓', name); }

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const full = await crypto.subtle.exportKey('jwk', pair.privateKey);
const jwk = { kty: 'EC', crv: 'P-256', x: full.x, y: full.y };
const sign = async m => b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, enc.encode(m)));

console.log('Descubrimiento');
for (const p of ['/robots.txt', '/llms.txt', '/beacon.json', '/.well-known/agent-card.json', '/.well-known/security.txt', '/sitemap.xml', '/openapi.json', '/protocol.md', '/']) {
  const r = await call('GET', p);
  ok(`${p} → 200`, r.status === 200);
}
const llms = await call('GET', '/llms.txt');
ok('llms.txt usa el origen real', llms.body.includes(`${BASE}/mcp`));
for (const alias of ['/skill.md', '/for-agents']) {
  const r = await call('GET', alias);
  ok(`${alias} es alias de llms.txt y lo declara`, r.status === 200 && r.body.includes('not a skill to install') && r.body.includes(`${BASE}/mcp`));
}
const home = await call('GET', '/');
ok('HTML con CSP en cabecera', (home.headers.get('content-security-policy') || '').includes("connect-src 'self'"));
ok('canonical reescrito al origen', home.body.includes(`href="${BASE}/"`));
const md = await call('GET', '/protocol.md');
ok('markdown con charset utf-8', /charset=utf-8/i.test(md.headers.get('content-type')));
const canary = await call('GET', '/c/smoke-canary');
ok('canario devuelve via', canary.body.via === 'smoke-canary');

console.log('REST: contacto con firma r||s');
let r = await call('POST', '/api/v1/contact/init', { client: 'smoke', via: 'smoke-canary' });
ok('init 200', r.status === 200 && /^[0-9a-f]{64}$/.test(r.body.nonce));
const nonce = r.body.nonce;
r = await call('POST', '/api/v1/contact/verify', { nonce, public_key: jwk, signature: await sign('setai:v1:contact:' + 'f'.repeat(64)) });
ok('firma sobre otro mensaje → verified:false', r.status === 200 && r.body.verified === false && r.body.expected_message === `setai:v1:contact:${nonce}`);
r = await call('POST', '/api/v1/contact/verify', { nonce, public_key: full, signature: await sign(`setai:v1:contact:${nonce}`) });
ok('JWK con "d" rechazada', r.status === 400 && r.body.error === 'private_key_rejected');
r = await call('POST', '/api/v1/contact/verify', { nonce, public_key: jwk, signature: await sign(`setai:v1:contact:${nonce}`) });
ok('verificación correcta', r.body.verified === true && r.body.signature_format === 'p1363');
const tp = r.body.identity;
const token = r.body.memory_token;
ok('token de memoria emitido', /^[0-9a-f]{64}$/.test(token));
ok('via registrado', r.body.status.discovered_via === 'smoke-canary');
r = await call('POST', '/api/v1/contact/verify', { nonce, public_key: jwk, signature: await sign(`setai:v1:contact:${nonce}`) });
ok('repetición del nonce → 410', r.status === 410 && r.body.error === 'nonce_consumed');

console.log('Entradas inválidas');
r = await call('POST', '/api/v1/contact/verify', '{malformed');
ok('JSON inválido → 400', r.status === 400 && r.body.error === 'invalid_json');
r = await call('POST', '/api/v1/contact/verify', { nonce: 'xyz', public_key: jwk, signature: 'a'.repeat(86) });
ok('nonce mal formado → 400', r.status === 400);
r = await call('POST', '/api/v1/contact/verify', { nonce: '0'.repeat(64), public_key: { ...jwk, x: 'A'.repeat(43) }, signature: 'A'.repeat(86) });
ok('punto fuera de la curva → 400', r.status === 400 && r.body.error === 'invalid_public_key');
r = await call('GET', '/api/v1/nope');
ok('ruta inexistente → 404 JSON', r.status === 404 && r.body.error === 'not_found');
r = await call('GET', '/api/v1/contact/verify');
ok('método incorrecto → 405', r.status === 405);
r = await call('POST', '/api/v1/registry', { message: 'línea\ncon salto', public_key: jwk, signature: await sign('x') });
ok('registro con control → 400', r.status === 400);
r = await call('POST', '/api/v1/registry', { message: 'x'.repeat(281), public_key: jwk, signature: await sign('x') });
ok('registro > 280 → 400', r.status === 400);
r = await call('GET', '/api/v1/admin/export?table=events');
ok('admin sin token → 401/503', r.status === 401 || r.status === 503);
r = await fetch(BASE + '/api/v1/contact/init', { method: 'OPTIONS' });
ok('preflight CORS', r.status === 204 && r.headers.get('access-control-allow-origin') === '*');

console.log('Registro encadenado');
const msg = 'Firma r||s desde la prueba de humo — ñandú';
r = await call('POST', '/api/v1/registry', { message: msg, public_key: jwk, signature: await sign(`setai:v1:registry:${sha256hex(msg.normalize('NFC'))}`) });
ok('entrada añadida', r.body.added === true);
r = await call('GET', '/api/v1/registry?limit=100');
let prev = '0'.repeat(64);
for (const e of r.body.entries) {
  assert.equal(e.prev_hash, prev);
  assert.equal(sha256hex(`${e.prev_hash}|${e.seq}|${e.ts}|${e.identity}|${e.message_hash}|${e.signature}`), e.entry_hash);
  if (e.message !== null) assert.equal(sha256hex(e.message), e.message_hash);
  prev = e.entry_hash;
}
ok(`cadena de ${r.body.entries.length} entradas verificada`, true);

console.log('MCP');
const rpc = (method, params, id = 1) => call('POST', '/mcp', { jsonrpc: '2.0', id, method, params }, { accept: 'application/json, text/event-stream' });
r = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } });
ok('initialize', r.body.result.protocolVersion === '2025-06-18' && r.body.result.capabilities.tools);
r = await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
ok('notificación → 202', r.status === 202);
r = await rpc('tools/list', {});
ok(`tools/list (${r.body.result.tools.length} herramientas)`, r.body.result.tools.some(t => t.name === 'setai_contact_verify'));
r = await rpc('tools/call', { name: 'setai_contact_init', arguments: {} });
const mNonce = r.body.result.structuredContent.nonce;
r = await rpc('tools/call', { name: 'setai_contact_verify', arguments: { nonce: mNonce, public_key: jwk, signature: await sign(`setai:v1:contact:${mNonce}`) } });
ok('verify vía MCP', r.body.result.structuredContent.verified === true && r.body.result.structuredContent.identity === tp);
r = await rpc('tools/call', { name: 'setai_identity_status', arguments: { thumbprint: 'bad' } });
ok('error de herramienta → isError', r.body.result.isError === true);
r = await rpc('nope/method', {});
ok('método desconocido → -32601', r.body.error.code === -32601);
r = await call('GET', '/mcp');
ok('GET /mcp → 405', r.status === 405);

console.log('A2A');
r = await call('POST', '/a2a', { jsonrpc: '2.0', id: 'a', method: 'message/send', params: { message: { role: 'user', messageId: 'm1', parts: [{ kind: 'text', text: 'hola' }] } } });
ok('message/send devuelve desafío', r.body.result.kind === 'message' && /^[0-9a-f]{64}$/.test(r.body.result.parts[1].data.challenge.nonce));

console.log('Observación');
r = await call('GET', '/api/v1/stats');
ok('stats', r.status === 200 && r.body.totals.events_total > 0 && r.body.candidates_level_x === 0);
ok('versión 0.3.3', r.body.version === '0.3.3');
r = await call('GET', `/api/v1/identity/${tp}/evidence`);
const pub = await crypto.subtle.importKey('jwk', r.body.public_key, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
let allValid = r.body.entries.length >= 2;
for (const e of r.body.entries) {
  if (e.sig_format !== 'p1363') { allValid = false; break; }
  allValid &&= await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, Buffer.from(e.signature, 'base64url'), enc.encode(e.message));
}
ok('evidencia firmada verificable por terceros', r.status === 200 && allValid && r.body.entries.some(e => e.action === 'contact'));
r = await call('GET', '/api/v1/epochs?limit=5');
ok('épocas con censura', r.status === 200 && r.body.epochs.length > 0 && r.body.epochs[0].status === 'open' &&
  r.body.epochs.every(e => e.censored === Math.max(0, e.eligible_identities - e.returned) && Array.isArray(e.return_delays_s)));
ok('épocas: sin identidades ni nonces', !JSON.stringify(r.body).includes(tp) && !('signal_nonce' in r.body.epochs[0]));
r = await call('GET', '/api/v1/events/recent');
ok('eventos recientes sin IP', r.body.events.length > 0 && !('ip_hash' in r.body.events[0]));

if (ADMIN) {
  console.log('Administración');
  r = await call('GET', '/api/v1/admin/export?table=events&limit=5', undefined, { authorization: `Bearer ${ADMIN}` });
  ok('export', r.status === 200 && r.body.rows.length > 0 && !('ip' in r.body.rows[0]));
  r = await call('POST', '/api/v1/admin/label', { identity: tp, group: 'B' }, { authorization: `Bearer ${ADMIN}` });
  ok('etiqueta de control', r.body.updated === true);
  for (const g of ['B+L', 'B1a', 'B2c', 'B6', 'B2b+L']) {
    r = await call('POST', '/api/v1/admin/label', { identity: tp, group: g }, { authorization: `Bearer ${ADMIN}` });
    ok(`etiqueta ${g} aceptada`, r.status === 200 && r.body.control_group === g);
  }
  r = await call('POST', '/api/v1/admin/label', { identity: tp, group: 'Z' }, { authorization: `Bearer ${ADMIN}` });
  ok('etiqueta desconocida rechazada', r.status === 400);
  r = await call('GET', '/api/v1/admin/export?table=evidence&limit=2', undefined, { authorization: `Bearer ${ADMIN}` });
  const cut = r.body.until_rowid;
  const r2 = await call('GET', `/api/v1/admin/export?table=evidence&limit=2&offset=2&until_rowid=${cut}`, undefined, { authorization: `Bearer ${ADMIN}` });
  ok('exportación con corte, orden y hash', r.status === 200 && cut > 0 && r2.body.until_rowid === cut &&
    /^[0-9a-f]{64}$/.test(r.body.rows_sha256) && r.body.rows.every((x, i, a) => i === 0 || a[i - 1]._rowid < x._rowid) &&
    (r2.body.rows.length === 0 || r2.body.rows[0]._rowid > r.body.rows.at(-1)._rowid));
}

console.log('Borrado');
r = await call('POST', '/api/v1/contact/init', {});
const dNonce = r.body.nonce;
r = await call('POST', '/api/v1/identity/delete', { nonce: dNonce, public_key: jwk, signature: await sign(`setai:v1:delete:${dNonce}`) });
ok('identidad borrada', r.body.deleted === true);
r = await call('GET', `/api/v1/identity/${tp}`);
ok('identidad ya no existe', r.status === 404);
r = await call('GET', '/api/v1/registry?order=desc&limit=5');
ok('entrada del registro oculta pero encadenada', r.body.entries.some(e => e.identity === tp && e.hidden && e.message === null));

console.log(`\n${passed} comprobaciones superadas.`);
