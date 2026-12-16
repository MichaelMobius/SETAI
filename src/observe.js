import { enc, toHex, nowIso } from './util.js';

// Orden importa: el primer token que coincide gana.
// Clases: ai-agent (petición iniciada por un usuario de un asistente), ai-search, ai-crawler (entrenamiento),
// search-crawler, script, other-bot, browser, empty.
const UA_RULES = [
  ['ChatGPT-User', 'ai-agent'],
  ['Claude-User', 'ai-agent'],
  ['Perplexity-User', 'ai-agent'],
  ['MistralAI-User', 'ai-agent'],
  ['Meta-ExternalFetcher', 'ai-agent'],
  ['OAI-SearchBot', 'ai-search'],
  ['Claude-SearchBot', 'ai-search'],
  ['PerplexityBot', 'ai-search'],
  ['DuckAssistBot', 'ai-search'],
  ['YouBot', 'ai-search'],
  ['GPTBot', 'ai-crawler'],
  ['ClaudeBot', 'ai-crawler'],
  ['anthropic-ai', 'ai-crawler'],
  ['CCBot', 'ai-crawler'],
  ['Bytespider', 'ai-crawler'],
  ['Meta-ExternalAgent', 'ai-crawler'],
  ['Amazonbot', 'ai-crawler'],
  ['cohere-ai', 'ai-crawler'],
  ['Google-CloudVertexBot', 'ai-crawler'],
  ['AI2Bot', 'ai-crawler'],
  ['Diffbot', 'ai-crawler'],
  ['Timpibot', 'ai-crawler'],
  ['ImagesiftBot', 'ai-crawler'],
  ['PanguBot', 'ai-crawler'],
  ['Googlebot', 'search-crawler'],
  ['bingbot', 'search-crawler'],
  ['Applebot', 'search-crawler'],
  ['DuckDuckBot', 'search-crawler'],
  ['YandexBot', 'search-crawler'],
  ['Baiduspider', 'search-crawler'],
  ['curl/', 'script'],
  ['Wget/', 'script'],
  ['python-requests', 'script'],
  ['python-httpx', 'script'],
  ['aiohttp', 'script'],
  ['Python-urllib', 'script'],
  ['node-fetch', 'script'],
  ['undici', 'script'],
  ['axios/', 'script'],
  ['Go-http-client', 'script'],
  ['okhttp', 'script'],
  ['Java/', 'script'],
  ['libwww-perl', 'script'],
  ['PostmanRuntime', 'script'],
  ['HTTPie', 'script'],
  ['Deno/', 'script'],
  ['Bun/', 'script'],
  ['setai-client', 'script'],
  ['setai-smoke-test', 'script']
].map(([token, cls]) => [token.toLowerCase(), token, cls]);

export function classifyUA(ua) {
  if (!ua) return { cls: 'empty', family: null };
  const low = ua.toLowerCase();
  for (const [needle, token, cls] of UA_RULES) {
    if (low.includes(needle)) return { cls, family: token.replace(/\/$/, '') };
  }
  if (/bot|crawl|spider|scrap|fetch|agent/i.test(ua)) return { cls: 'other-bot', family: null };
  if (/^Mozilla\/5\.0/.test(ua)) return { cls: 'browser', family: null };
  if (/^node$/i.test(ua)) return { cls: 'script', family: 'node' };
  return { cls: 'other', family: null };
}

export function classifyRoute(pathname) {
  if (pathname === '/mcp') return 'mcp';
  if (pathname === '/a2a') return 'a2a';
  if (pathname.startsWith('/api/')) return 'api';
  if (pathname.startsWith('/c/')) return 'canary';
  if (/^\/(robots\.txt|llms\.txt|beacon\.json|openapi\.json|sitemap\.xml|\.well-known\/.*)$/.test(pathname)) return 'discovery';
  if (/\.(md)$/.test(pathname)) return 'document';
  if (/\.(css|js|png|svg|ico|jpg|jpeg|webp|woff2?|map)$/.test(pathname)) return 'asset';
  return 'page';
}

/** HMAC-SHA256(IP_SALT, fecha + ip) truncado. La fecha en la clave hace que el hash rote cada día UTC. */
export async function ipHash(env, ip) {
  if (!ip) return null;
  // Sin sal secreta no se calcula ningún hash: uno con clave conocida sería reversible por fuerza bruta.
  // /api/v1/stats avisa del fallo de configuración.
  if (!env.IP_SALT) return null;
  const secret = env.IP_SALT;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const day = new Date().toISOString().slice(0, 10);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(`${day}|${ip}`));
  return toHex(mac).slice(0, 16);
}

export async function requestMeta(env, request) {
  const ua = request.headers.get('user-agent') || '';
  const { cls, family } = classifyUA(ua);
  let refererHost = null;
  try {
    const ref = request.headers.get('referer');
    if (ref) refererHost = new URL(ref).host.slice(0, 100);
  } catch { /* referer inválido */ }
  return {
    ua: cls === 'browser' ? null : ua.slice(0, 300) || null,
    uaClass: cls,
    uaFamily: family,
    ipHash: await ipHash(env, request.headers.get('cf-connecting-ip')),
    country: request.cf?.country || null,
    asn: request.cf?.asn || null,
    refererHost
  };
}

export async function logEvent(env, c, status, route) {
  const m = c.meta;
  await env.DB.prepare(
    `INSERT INTO events (ts, method, path, route, status, ua_class, ua_family, ua, ip_hash, country, asn, referer_host, canary, identity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    nowIso(), c.request.method, c.url.pathname.slice(0, 200), route, status,
    m.uaClass, m.uaFamily, m.ua, m.ipHash, m.country, m.asn, m.refererHost, c.canary, c.identity
  ).run();
}

/** Ventana fija de un minuto por clave. Devuelve true si se excede el límite. */
export async function rateLimited(env, key, limit) {
  const win = new Date().toISOString().slice(0, 16);
  const row = await env.DB.prepare(
    `INSERT INTO ratelimits (key, win, count) VALUES (?, ?, 1)
     ON CONFLICT(key) DO UPDATE SET count = CASE WHEN win = excluded.win THEN count + 1 ELSE 1 END, win = excluded.win
     RETURNING count`
  ).bind(key, win).first();
  return (row?.count || 0) > limit;
}
