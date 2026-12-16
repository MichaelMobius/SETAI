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

const stats = await get('/api/v1/stats');
ok('servidor con escala de tiempo de prueba', !!stats.WARNING_test_timescale, stats.WARNING_test_timescale);
await fetch(BASE + '/api/v1/admin/epoch', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: '{}' });
const before = await get('/api/v1/signal');
ok('época inicial activa', !!before.epoch_id);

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
console.log(`\n${passed} comprobaciones superadas.`);
