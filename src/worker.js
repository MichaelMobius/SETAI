import * as P from './protocol.js';
import * as D from './discovery.js';
import { openapi } from './openapi.js';
import { handleMcp, handleA2A } from './agents.js';
import { verificationResponse, adminIndexNow, autoIndexNow } from './search.js';
import { requestMeta, logEvent, classifyRoute, rateLimited } from './observe.js';
import { HttpError, CORS_HEADERS, json, text, errorBody, readJson, timingSafeEqual } from './util.js';

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:",
  "connect-src 'self'", "font-src 'self'", "object-src 'none'", "base-uri 'none'",
  "form-action 'none'", "frame-ancestors 'none'", 'upgrade-insecure-requests'
].join('; ');

const SECURITY_HEADERS = {
  'content-security-policy': CSP,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin'
};

// Límites por minuto y por IP-hash (configurables con RATE_LIMIT_WRITE / RATE_LIMIT_READ).
function limits(env) {
  return { write: Number(env.RATE_LIMIT_WRITE) || 30, read: Number(env.RATE_LIMIT_READ) || 120 };
}

const POST_ROUTES = {
  '/api/v1/contact/init': P.contactInit,
  '/api/v1/contact/verify': P.contactVerify,
  '/api/v1/memory/recall': P.memoryRecall,
  '/api/v1/return': P.deferredReturn,
  '/api/v1/commit': P.commit,
  '/api/v1/reveal': P.reveal,
  '/api/v1/registry': P.registryAdd,
  '/api/v1/identity/delete': P.identityDelete
};

function withCors(response) {
  const r = new Response(response.body, response);
  for (const [k, v] of Object.entries(CORS_HEADERS)) r.headers.set(k, v);
  return r;
}

function requireAdmin(c) {
  const token = c.env.ADMIN_TOKEN;
  if (!token) throw new HttpError(503, 'admin_disabled', 'ADMIN_TOKEN is not configured');
  const auth = c.request.headers.get('authorization') || '';
  if (!timingSafeEqual(auth, `Bearer ${token}`)) throw new HttpError(401, 'unauthorized', 'Invalid admin token');
}

async function api(c) {
  const { request, url } = c;
  const path = url.pathname;
  const isWrite = request.method === 'POST';
  const L = limits(c.env);
  if (c.meta.ipHash && await rateLimited(c.env, `${isWrite ? 'w' : 'r'}:${c.meta.ipHash}`, isWrite ? L.write : L.read)) {
    throw new HttpError(429, 'rate_limited', 'Too many requests. Retry in a minute.', { retry_after_s: 60 });
  }

  if (path.startsWith('/api/v1/admin/')) {
    requireAdmin(c);
    const q = Object.fromEntries(url.searchParams);
    if (request.method === 'GET' && path === '/api/v1/admin/export') return json(await P.adminExport(c, q));
    if (isWrite && path === '/api/v1/admin/label') return json(await P.adminLabel(c, await readJson(request)));
    if (isWrite && path === '/api/v1/admin/hide') return json(await P.adminHide(c, await readJson(request)));
    if (isWrite && path === '/api/v1/admin/epoch') return json(await P.adminOpenEpoch(c));
    if (isWrite && path === '/api/v1/admin/indexnow') return json(await adminIndexNow(c));
    throw new HttpError(404, 'not_found', 'Unknown admin route');
  }

  if (isWrite && POST_ROUTES[path]) {
    return json(await POST_ROUTES[path](c, await readJson(request)));
  }
  if (request.method === 'GET') {
    if (path === '/api/v1/signal') return json(await P.getSignal(c));
    if (path === '/api/v1/epochs') return json(await P.epochSurvival(c, Object.fromEntries(url.searchParams)), 200, { 'cache-control': 'public, max-age=60' });
    if (path === '/api/v1/stats') return json(await P.stats(c), 200, { 'cache-control': 'public, max-age=30' });
    if (path === '/api/v1/events/recent') return json(await P.recentEvents(c), 200, { 'cache-control': 'public, max-age=10' });
    if (path === '/api/v1/registry') return json(await P.registryList(c, Object.fromEntries(url.searchParams)));
    const m = path.match(/^\/api\/v1\/identity\/([A-Za-z0-9_-]{43})(\/evidence)?$/);
    if (m) return json(m[2] ? await P.identityEvidence(c, { thumbprint: m[1] }) : await P.identityStatus(c, { thumbprint: m[1] }));
    if (path === '/api/v1' || path === '/api/v1/') return json(D.beacon(url.origin));
  }
  if (POST_ROUTES[path] || ['/api/v1/signal', '/api/v1/stats', '/api/v1/registry', '/api/v1/epochs'].includes(path)) {
    throw new HttpError(405, 'method_not_allowed', `Wrong method for ${path}`);
  }
  throw new HttpError(404, 'not_found', `No API route ${path}. See /openapi.json`);
}

// Si las tipografías no se subieron con el sitio (despliegue sin binarios), se sirven desde el
// paquete @fontsource publicado en jsDelivr, con el mismo origen para la CSP y caché larga.
const FONT_FILE = /^\/assets\/fonts\/((space-grotesk|inter|ibm-plex-mono)-latin-\d{3}-normal\.woff2)$/;

async function staticAsset(c) {
  let res = await c.env.ASSETS.fetch(c.request);
  const font = c.url.pathname.match(FONT_FILE);
  if (res.status === 404 && font) {
    const up = await fetch(`https://cdn.jsdelivr.net/npm/@fontsource/${font[2]}@5/files/${font[1]}`,
      { cf: { cacheTtl: 2592000, cacheEverything: true } });
    if (up.ok) res = new Response(up.body, { headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=2592000, immutable' } });
  }
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  const ct = out.headers.get('content-type') || '';
  if (/^text\/(markdown|plain)/.test(ct) && !/charset/i.test(ct)) out.headers.set('content-type', `${ct}; charset=utf-8`);
  if (ct.startsWith('text/html')) {
    const origin = c.url.origin;
    return new HTMLRewriter()
      .on('link[rel="canonical"]', { element: el => el.setAttribute('href', `${origin}/`) })
      .on('meta[property="og:url"]', { element: el => el.setAttribute('content', `${origin}/`) })
      .on('meta[property="og:image"], meta[name="twitter:image"]', { element: el => el.setAttribute('content', `${origin}/assets/og-image.png`) })
      .transform(out);
  }
  return out;
}

async function route(c) {
  const { request, url } = c;
  const path = url.pathname;
  const origin = url.origin;
  const isAgentRoute = path.startsWith('/api/') || path === '/mcp' || path === '/a2a';

  if (request.method === 'OPTIONS' && isAgentRoute) return new Response(null, { status: 204, headers: CORS_HEADERS });

  if (path.startsWith('/api/')) return withCors(await api(c));
  if (path === '/mcp' || path === '/a2a') {
    if (c.meta.ipHash && await rateLimited(c.env, `m:${c.meta.ipHash}`, limits(c.env).write * 2)) {
      throw new HttpError(429, 'rate_limited', 'Too many requests. Retry in a minute.');
    }
    return withCors(path === '/mcp' ? await handleMcp(c) : await handleA2A(c));
  }

  const canary = path.match(/^\/c\/([a-z0-9][a-z0-9-]{0,39})\/?$/);
  if (canary) {
    c.canary = canary[1];
    return withCors(json(D.beacon(origin, canary[1]), 200, { 'x-robots-tag': 'noindex' }));
  }

  const verification = verificationResponse(c.env, path);
  if (verification) return verification;

  switch (path) {
    case '/robots.txt': return text(D.robots(origin));
    case '/llms.txt': return text(D.llmsTxt(origin), 'text/markdown; charset=utf-8');
    // Convenciones de otros ecosistemas de agentes: el mismo texto, declarado como documentación.
    case '/skill.md':
    case '/for-agents': return text(D.aliasNote(path, origin) + D.llmsTxt(origin), 'text/markdown; charset=utf-8');
    case '/beacon.json':
    case '/.well-known/setai.json': return withCors(json(D.beacon(origin), 200, { 'cache-control': 'public, max-age=300' }));
    case '/.well-known/agent-card.json':
    case '/.well-known/agent.json': return withCors(json(D.agentCard(origin), 200, { 'cache-control': 'public, max-age=300' }));
    case '/.well-known/security.txt': return text(D.securityTxt(origin));
    case '/sitemap.xml': return text(D.sitemap(origin), 'application/xml; charset=utf-8');
    case '/openapi.json': return withCors(json(openapi(origin), 200, { 'cache-control': 'public, max-age=300' }));
    default: return staticAsset(c);
  }
}

export default {
  async fetch(request, env, ctx) {
    P.applyTimescale(env);
    const url = new URL(request.url);
    const c = { request, url, env, ctx, meta: await requestMeta(env, request), canary: null, identity: null, defaultClient: null };
    let response;
    try {
      response = await route(c);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error('unhandled', e?.stack || e);
      const err = known ? e : new HttpError(500, 'internal_error', 'Unexpected error');
      response = json(errorBody(err), err.status, err.status === 429 ? { 'retry-after': '60' } : {});
      if (url.pathname.startsWith('/api/') || url.pathname === '/mcp' || url.pathname === '/a2a') response = withCors(response);
    }
    const routeClass = classifyRoute(url.pathname);
    // No se registran: recursos estáticos, preflights, rutas de administración ni el sondeo
    // del propio panel (GET marcados con x-setai-dashboard), que ahogaría la señal real.
    const selfPolling = request.method === 'GET' && request.headers.get('x-setai-dashboard') === '1';
    const adminRoute = url.pathname.startsWith('/api/v1/admin/');
    if (routeClass !== 'asset' && request.method !== 'OPTIONS' && !selfPolling && !adminRoute) {
      ctx.waitUntil(logEvent(env, c, response.status, routeClass).catch(e => console.error('log failed', e)));
    }
    return response;
  },

  async scheduled(event, env, ctx) {
    P.applyTimescale(env);
    ctx.waitUntil(P.runScheduled(env).then(() => autoIndexNow(env)).catch(e => console.error('cron failed', e)));
  }
};

