// Prueba de la activación diferida de épocas. Requiere un servidor local con SETAI_TIMESCALE (p. ej. 0.001),
// wrangler dev --test-scheduled y ADMIN_TOKEN.
// Uso: node tests/epochs.mjs http://127.0.0.1:8787 ADMIN_TOKEN
const BASE = (process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const ADMIN = process.argv[3];
if (!ADMIN) { console.error('Falta ADMIN_TOKEN'); process.exit(2); }
const auth = { authorization: `Bearer ${ADMIN}` };
let passed = 0;
function ok(name, cond, extra) {
  if (!cond) { console.error(`  ✗ ${name}`, extra ?? ''); process.exit(1); }
  passed++; console.log(`  ✓ ${name}`);
}
const get = async (p, h = {}) => (await fetch(BASE + p, { headers: h })).json();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const enc = new TextEncoder();
const b64url = b => Buffer.from(b).toString('base64url');
const post = async (p, body, h = {}) => {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const full = await crypto.subtle.exportKey('jwk', pair.privateKey);
const jwk = { kty: 'EC', crv: 'P-256', x: full.x, y: full.y };
const sign = async m => b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, enc.encode(m)));

const stats = await get('/api/v1/stats');
ok('servidor con escala de tiempo de prueba', !!stats.WARNING_test_timescale, stats.WARNING_test_timescale);
await fetch(BASE + '/api/v1/admin/epoch', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
const before = await get('/api/v1/signal');
ok('época inicial activa', !!before.epoch_id);
// Una identidad creada antes de la próxima época, para medir retorno y estabilidad tras el borrado.
await sleep(1100);
const init = await post('/api/v1/contact/init', {});
const v = await post('/api/v1/contact/verify', { nonce: init.body.nonce, public_key: jwk, signature: await sign(init.body.message_to_sign) });
ok('identidad de prueba verificada', v.body.verified === true);
const tp = v.body.identity;

// Ejecuta el cron hasta que programe una época nueva (activación con retraso uniforme).
let pending = null;
for (let i = 0; i < 400 && !pending; i++) {
  await fetch(BASE + '/__scheduled?cron=17+*+*+*+*');
  const ex = await get('/api/v1/admin/export?table=epochs&limit=5000', auth);
  pending = ex.rows.find(e => Date.parse(e.started_at) > Date.now());
  if (!pending) await sleep(250);
}
ok('el cron programa una época futura', !!pending);
const sig = await get('/api/v1/signal');
ok('la época programada no se revela antes de activarse', sig.epoch_id === before.epoch_id && sig.epoch_id !== pending.epoch_id);
const st = await get('/api/v1/stats');
const ep = await get('/api/v1/epochs');
ok('ni /stats ni /epochs la revelan', !JSON.stringify(ep).includes(pending.epoch_id) &&
  !JSON.stringify(st).includes(pending.started_at));
await fetch(BASE + '/__scheduled?cron=17+*+*+*+*');
const ex2 = await get('/api/v1/admin/export?table=epochs&limit=5000', auth);
ok('no se programa otra mientras hay una pendiente', ex2.rows.filter(e => Date.parse(e.started_at) > Date.now()).length <= 1);
const wait = Date.parse(pending.started_at) - Date.now() + 1500;
if (wait > 0) await sleep(wait);
const after = await get('/api/v1/signal');
ok('se activa en su instante', after.epoch_id === pending.epoch_id && after.started_at === pending.started_at);
await fetch(BASE + '/__scheduled?cron=17+*+*+*+*');
const ep2 = await get('/api/v1/epochs');
const prev = ep2.epochs.find(e => e.epoch_id === before.epoch_id);
ok('la época anterior queda cerrada en el inicio de la siguiente', prev && prev.status === 'closed' && prev.ended_at === pending.started_at);

// Retorno en la época nueva, cierre, congelación y borrado: la historia no debe cambiar.
const ret = await post('/api/v1/return', { epoch_id: after.epoch_id, signal_nonce: after.signal_nonce, public_key: jwk,
  signature: await sign(after.return_message_to_sign) });
ok('retorno aceptado en la época nueva', ret.body.accepted === true);
await sleep(1100);
await post('/api/v1/admin/epoch', {}, auth);
await fetch(BASE + '/__scheduled?cron=17+*+*+*+*');
const frozen1 = (await get('/api/v1/epochs')).epochs.find(e => e.epoch_id === after.epoch_id);
ok('época cerrada y congelada con el retorno', frozen1 && frozen1.frozen === true && frozen1.returned === 1 && frozen1.eligible_identities >= 1);
const dn = await post('/api/v1/contact/init', {});
const del = await post('/api/v1/identity/delete', { nonce: dn.body.nonce, public_key: jwk, signature: await sign(`setai:v1:delete:${dn.body.nonce}`) });
ok('identidad borrada', del.body.deleted === true);
const frozen2 = (await get('/api/v1/epochs')).epochs.find(e => e.epoch_id === after.epoch_id);
ok('el borrado no cambia la historia congelada', JSON.stringify(frozen2) === JSON.stringify(frozen1));
console.log(`\n${passed} comprobaciones superadas.`);
