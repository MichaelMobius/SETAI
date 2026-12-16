// Verificación en buscadores (Bing, Google) e IndexNow. Todo se activa con variables de entorno:
//   BING_SITE_AUTH     código de BingSiteAuth.xml (solo hexadecimal)
//   GOOGLE_SITE_FILE   nombre del archivo que da Google, p. ej. google1234abcd.html
//   INDEXNOW_KEY       clave IndexNow (8-128 caracteres [A-Za-z0-9-]); se sirve en /<clave>.txt
//   PUBLIC_ORIGIN      origen público, necesario para avisar a IndexNow desde el cron
import { HttpError, nowIso } from './util.js';

const INDEXED_PATHS = ['/', '/protocol.md', '/methodology.md', '/privacy.md', '/security.md', '/llms.txt',
  '/beacon.json', '/openapi.json', '/.well-known/agent-card.json'];

export function verificationResponse(env, path) {
  if (path === '/BingSiteAuth.xml' && /^[A-F0-9]{8,64}$/i.test(env.BING_SITE_AUTH || '')) {
    return new Response(`<?xml version="1.0"?>\n<users>\n\t<user>${env.BING_SITE_AUTH}</user>\n</users>\n`,
      { headers: { 'content-type': 'text/xml; charset=utf-8' } });
  }
  if (/^google[0-9a-f]{8,32}\.html$/.test(env.GOOGLE_SITE_FILE || '') && path === `/${env.GOOGLE_SITE_FILE}`) {
    return new Response(`google-site-verification: ${env.GOOGLE_SITE_FILE}`, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }
  if (/^[A-Za-z0-9-]{8,128}$/.test(env.INDEXNOW_KEY || '') && path === `/${env.INDEXNOW_KEY}.txt`) {
    return new Response(env.INDEXNOW_KEY, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  return null;
}

export async function submitIndexNow(origin, key) {
  const res = await fetch('https://api.indexnow.org/indexnow', {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({
      host: new URL(origin).host,
      key,
      keyLocation: `${origin}/${key}.txt`,
      urlList: INDEXED_PATHS.map(p => origin + p)
    })
  });
  return { status: res.status, submitted: INDEXED_PATHS.length, detail: (await res.text()).slice(0, 300) };
}

/** Endpoint de administración: avisa a IndexNow ahora. */
export async function adminIndexNow(c) {
  if (!c.env.INDEXNOW_KEY) throw new HttpError(503, 'indexnow_disabled', 'INDEXNOW_KEY is not configured');
  const out = await submitIndexNow(c.url.origin, c.env.INDEXNOW_KEY);
  await recordIndexNow(c.env, out.status);
  return out;
}

async function recordIndexNow(env, status) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
  await env.DB.prepare("INSERT OR REPLACE INTO state (k, v) VALUES ('indexnow', ?)")
    .bind(JSON.stringify({ at: nowIso(), status })).run();
}

/**
 * Desde el cron: avisa a IndexNow una vez cada 30 días si el último aviso fue aceptado (2xx),
 * o reintenta tras 24 h si falló. No repite envíos de URLs sin cambios.
 */
export async function autoIndexNow(env) {
  if (!env.INDEXNOW_KEY || !env.PUBLIC_ORIGIN) return;
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS state (k TEXT PRIMARY KEY, v TEXT NOT NULL)').run();
  const row = await env.DB.prepare("SELECT v FROM state WHERE k = 'indexnow'").first();
  if (row) {
    const last = JSON.parse(row.v);
    const age = Date.now() - Date.parse(last.at);
    const ok = last.status >= 200 && last.status < 300;
    if ((ok && age < 30 * 864e5) || (!ok && age < 864e5)) return;
  }
  const out = await submitIndexNow(env.PUBLIC_ORIGIN, env.INDEXNOW_KEY);
  await recordIndexNow(env, out.status);
}
