(() => {
  'use strict';

  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => [...root.querySelectorAll(selector)];

  // ------------------------------------------------------------------ utilidades DOM y API

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const child of children) if (child != null) node.append(child);
    return node;
  }

  const API = '/api/v1';
  async function api(path, body) {
    // x-setai-dashboard: el servidor no registra el sondeo del propio panel como visita.
    const init = body === undefined ? { headers: { accept: 'application/json', 'x-setai-dashboard': '1' } } : {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body)
    };
    const res = await fetch(API + path, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.detail || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  const fmt = n => (typeof n === 'number' ? n.toLocaleString('es-PE') : '—');
  const pad3 = n => (typeof n === 'number' ? String(n).padStart(3, '0') : '—');
  const timeFmt = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const dateFmt = new Intl.DateTimeFormat('es-PE', { timeZone: 'America/Lima', day: '2-digit', month: 'short', year: 'numeric' });

  function ago(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    if (s < 172800) return `${Math.round(s / 3600)} h`;
    return `${Math.round(s / 86400)} d`;
  }

  const CLASS_LABELS = {
    'ai-agent': 'Agente IA (a pedido)',
    'ai-search': 'Buscador IA',
    'ai-crawler': 'Rastreador IA',
    'search-crawler': 'Buscador clásico',
    script: 'Script / API',
    'other-bot': 'Otro bot',
    browser: 'Navegador',
    empty: 'Sin User-Agent',
    other: 'Otro'
  };
  const ROUTE_LABELS = { page: 'PÁGINA', document: 'DOC', discovery: 'DESCUBR.', api: 'API', mcp: 'MCP', a2a: 'A2A', canary: 'CANARIO' };

  // ------------------------------------------------------------------ panel en vivo

  const liveBanner = qs('.live-banner');
  const liveState = qs('#live-state');
  const liveDetail = qs('#live-detail');
  const statusChip = qs('#obs-status');
  let online = null;

  function setOnline(state, detail) {
    if (online === state) return;
    online = state;
    liveBanner?.classList.toggle('is-offline', !state);
    statusChip?.classList.toggle('is-live', state);
    if (statusChip) statusChip.textContent = state ? 'EN LÍNEA' : 'SIN CONEXIÓN';
    if (liveState) liveState.textContent = state ? 'EN VIVO — TRÁFICO REAL' : 'SIN CONEXIÓN CON EL OBSERVATORIO';
    if (liveDetail) liveDetail.textContent = detail;
  }

  async function loadStats() {
    try {
      const s = await api('/stats');
      setOnline(true, 'Datos reales del observatorio. La clase de visitante sale del User-Agent declarado.');
      const t = s.totals;
      qs('#signal-count').textContent = pad3(t.events_total);
      qs('#identity-count').textContent = pad3(t.identities);
      qs('#epoch-age').textContent = s.current_epoch_started_at ? ago(s.current_epoch_started_at) : '—';
      qs('#metric-24h').textContent = fmt(t.events_24h);
      qs('#metric-total').textContent = fmt(t.events_total);
      qs('#metric-since').textContent = t.observing_since ? `desde ${dateFmt.format(new Date(t.observing_since))}` : 'sin eventos aún';
      qs('#metric-identities').textContent = fmt(t.identities);
      const m = s.markers || {};
      qs('#metric-markers').textContent = `C ${m.C || 0} · M ${m.M || 0} · I ${m.I || 0}`;

      const classes = Object.entries(s.last_7_days.by_visitor_class || {});
      const max = Math.max(1, ...classes.map(([, n]) => n));
      const bars = qs('#class-bars');
      bars.replaceChildren(...(classes.length ? classes.map(([k, n]) => {
        const fill = el('i');
        fill.style.setProperty('--w', `${(100 * n / max).toFixed(1)}%`);
        return el('li', {}, el('span', { text: CLASS_LABELS[k] || k }), el('span', { class: 'count', text: fmt(n) }), el('span', { class: 'bar', 'aria-hidden': 'true' }, fill));
      }) : [el('li', { class: 'event-empty', text: 'Sin visitas registradas en 7 días.' })]));
    } catch {
      setOnline(false, 'Esta copia no tiene backend (por ejemplo, GitHub Pages) o el servidor no responde. No se muestran datos inventados.');
      for (const id of ['#signal-count', '#identity-count', '#epoch-age']) qs(id).textContent = '—';
    }
  }

  const eventList = qs('#event-list');
  async function loadEvents() {
    try {
      const { events } = await api('/events/recent');
      if (!events.length) {
        eventList.replaceChildren(el('p', { class: 'event-empty', text: 'Aún no hay eventos registrados.' }));
        return;
      }
      eventList.replaceChildren(...events.slice(0, 12).map(e => {
        const cls = e.ua_class;
        const state = cls.startsWith('ai-') ? 'semantic' : (cls === 'script' || cls === 'other-bot') ? 'flag' : '';
        return el('div', { class: 'event-row' },
          el('time', { datetime: e.ts, text: timeFmt.format(new Date(e.ts)) }),
          el('span', { class: 'node', text: ROUTE_LABELS[e.route] || e.route.toUpperCase() }),
          el('span', { class: 'event-type', title: `${e.method} ${e.path} → ${e.status}`, text: `${e.method} ${e.path}` }),
          el('span', { class: `event-state ${state}`, title: e.ua_family || '', text: (e.ua_family || CLASS_LABELS[cls] || cls).slice(0, 16).toUpperCase() }));
      }));
    } catch {
      eventList.replaceChildren(el('p', { class: 'event-empty', text: 'Sin conexión: no hay flujo que mostrar.' }));
    }
  }

  async function loadRegistry() {
    try {
      const { entries } = await api('/registry?order=desc&limit=20');
      qs('#registry-count').textContent = entries.length ? `#${entries[0].seq}` : '0';
      const list = qs('#registry-list');
      list.replaceChildren(...(entries.length ? entries.map(e => el('li', { class: e.hidden ? 'hidden-entry' : '' },
        el('p', { text: e.hidden ? '[texto retirado; el hash se conserva]' : e.message }),
        el('small', { title: e.entry_hash, text: `#${e.seq} · ${e.identity.slice(0, 10)}… · ${dateFmt.format(new Date(e.ts))}` })
      )) : [el('li', { class: 'event-empty', text: 'Nadie ha firmado todavía.' })]));
    } catch { /* el banner ya informa */ }
  }

  let liveTimers = [];
  const eventToggle = qs('#event-toggle');
  function startLive() {
    if (liveTimers.length) return;
    loadEvents();
    liveTimers = [
      window.setInterval(loadStats, 30000),
      window.setInterval(loadEvents, 10000),
      window.setInterval(loadRegistry, 60000)
    ];
  }
  function stopLive() {
    liveTimers.forEach(t => window.clearInterval(t));
    liveTimers = [];
  }
  loadStats();
  loadRegistry();
  startLive();

  eventToggle?.addEventListener('click', () => {
    const paused = eventToggle.getAttribute('aria-pressed') === 'true';
    eventToggle.setAttribute('aria-pressed', String(!paused));
    eventToggle.textContent = paused ? 'Pausar' : 'Reanudar';
    if (paused) startLive(); else stopLive();
  });
  document.addEventListener('visibilitychange', () => {
    if (eventToggle?.getAttribute('aria-pressed') === 'true') return;
    if (document.hidden) stopLive(); else { loadStats(); startLive(); }
  });

  const modeButtons = qsa('[data-mode]');
  const dashboardMain = qs('.dashboard-main');
  const methodNote = qs('.method-note');
  modeButtons.forEach(button => button.addEventListener('click', () => {
    modeButtons.forEach(item => {
      const active = item === button;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    const method = button.dataset.mode === 'method';
    dashboardMain.hidden = method;
    methodNote.hidden = !method;
  }));

  // ------------------------------------------------------------------ identidad persistente (IndexedDB)

  const DB_NAME = 'setai';
  const STORE = 'identity';
  const KEY = 'current';

  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => { resolve(req?.result); open.result.close(); };
        tx.onerror = () => reject(tx.error);
      };
    });
  }
  const loadIdentity = () => idb('readonly', s => s.get(KEY));
  const saveIdentity = rec => idb('readwrite', s => s.put(rec, KEY));
  const clearIdentity = () => idb('readwrite', s => s.delete(KEY));

  function b64url(bytes) {
    let bin = '';
    for (const b of new Uint8Array(bytes)) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function sha256hex(str) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  async function thumbprint(jwk) {
    const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
    return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  }
  async function createIdentity() {
    // extractable = false: la clave privada no puede exportarse ni siquiera desde esta página.
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const full = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const jwk = { kty: 'EC', crv: 'P-256', x: full.x, y: full.y };
    return { privateKey: pair.privateKey, jwk, thumbprint: await thumbprint(jwk), created: new Date().toISOString(), verified: false, memoryToken: null, lastEpoch: null };
  }
  async function signWith(rec, message) {
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, rec.privateKey, new TextEncoder().encode(message));
    return b64url(sig);
  }
  const shortId = tp => `SETAI-${tp.slice(0, 12).toUpperCase()}`;

  // ------------------------------------------------------------------ terminal

  const dialog = qs('#terminal-dialog');
  const out = qs('#terminal-output');
  const btnAction = qs('#terminal-action');
  const btnReturn = qs('#terminal-return');
  const btnForget = qs('#terminal-forget');
  const regForm = qs('#registry-form');
  const regInput = qs('#registry-message');
  let identity = null;
  let busy = false;

  function line(textValue, cls) {
    out.append(el('span', { class: cls || '', text: `${textValue}\n` }));
    out.scrollTop = out.scrollHeight;
  }

  async function withBusy(button, fn) {
    if (busy) return;
    busy = true;
    const buttons = [btnAction, btnReturn, btnForget];
    buttons.forEach(b => { if (b) b.disabled = true; });
    try {
      await fn();
    } catch (e) {
      if (e.status === undefined) line('! sin conexión con el observatorio: esta copia puede ser estática.', 'warn');
      else line(`! ${e.data?.error || 'error'}: ${e.message}`, 'warn');
    } finally {
      buttons.forEach(b => { if (b) b.disabled = false; });
      busy = false;
    }
  }

  async function refreshReturnOption(status) {
    btnReturn.hidden = true;
    if (!identity?.verified) return;
    const sig = await api('/signal');
    const firstSeen = status?.first_seen ? Date.parse(status.first_seen) : null;
    if (firstSeen && firstSeen < Date.parse(sig.started_at) && identity.lastEpoch !== sig.epoch_id) {
      btnReturn.hidden = false;
      line(`> la señal cambió hace ${ago(sig.started_at)} y tu identidad es anterior: puedes registrar un retorno diferido.`, 'ok');
    }
    return sig;
  }

  async function openTerminal() {
    out.replaceChildren();
    regForm.hidden = true;
    btnReturn.hidden = true;
    line('> canal: setai://contact · CAPA v0.3');
    if (!window.crypto?.subtle || !window.indexedDB) {
      line('! este navegador no ofrece Web Crypto o IndexedDB; no se creará ninguna identidad.', 'warn');
      btnAction.disabled = true;
      return;
    }
    try {
      identity = await loadIdentity();
    } catch {
      identity = null;
      line('! IndexedDB no disponible (¿modo privado?): la identidad no persistirá.', 'warn');
    }
    if (identity) {
      line(`> identidad local encontrada: ${shortId(identity.thumbprint)}`);
      line(`> creada: ${dateFmt.format(new Date(identity.created))} · clave privada no exportable`, 'dim');
      btnForget.hidden = false;
      btnAction.textContent = 'Contactar de nuevo';
    } else {
      line('> sin identidad local. Al contactar se creará una clave P-256 que no sale de este navegador.', 'dim');
      btnForget.hidden = true;
      btnAction.textContent = 'Contactar observatorio';
    }
    regForm.hidden = !identity?.verified;
  }

  async function contact() {
    if (!identity) {
      line('\n> generando par de claves P-256 (no exportable)...');
      identity = await createIdentity();
      line(`✓ identidad creada: ${shortId(identity.thumbprint)}`, 'ok');
    }
    const init = await api('/contact/init', { client: 'web-beacon', ...(identity.verified ? { returning_identity: identity.thumbprint } : {}) });
    line(`\n> desafío recibido: ${init.nonce.slice(0, 16)}… (caduca en 15 min)`);
    line(`> firmando "${init.message_to_sign.slice(0, 34)}…"`, 'dim');
    const priorToken = identity.memoryToken;
    const res = await api('/contact/verify', { nonce: init.nonce, public_key: identity.jwk, signature: await signWith(identity, init.message_to_sign) });
    if (!res.verified) {
      line(`! firma rechazada por el servidor: ${res.reason}`, 'warn');
      return;
    }
    identity.verified = true;
    if (res.memory_token) identity.memoryToken = res.memory_token;
    await saveIdentity(identity).catch(() => {});
    line(`✓ firma ECDSA verificada por el servidor (${res.signature_format})`, 'ok');
    line(`> sesión n.º ${res.session.number}${res.session.new_session ? ' (nueva)' : ' (misma sesión: han pasado menos de 6 h)'}`);
    if (res.markers_awarded_now.includes('C')) line('✓ marcador C: continuidad entre sesiones', 'ok');

    let status = res.status;
    if (res.session.new_session && res.session.number > 1 && priorToken) {
      const n2 = await api('/contact/init', { client: 'web-beacon' });
      const message = `setai:v1:memory:${n2.nonce}:${await sha256hex(priorToken)}`;
      const rec = await api('/memory/recall', { nonce: n2.nonce, public_key: identity.jwk, memory_token: priorToken, signature: await signWith(identity, message) });
      if (rec.recalled) {
        identity.memoryToken = rec.next_memory_token;
        await saveIdentity(identity).catch(() => {});
        line(`✓ marcador M: el navegador recordó un secreto entregado hace ${ago(new Date(Date.now() - rec.elapsed_s * 1000).toISOString())}`, 'ok');
        status = await api(`/identity/${identity.thumbprint}`);
      } else {
        line(`> memoria: ${rec.reason}`, 'dim');
      }
    }
    const lvl = status.operational_level;
    line(`> nivel operacional ${lvl.level} (${lvl.name}) · marcadores: ${status.markers.map(m => m.marker).join(', ') || 'ninguno'}`);
    line('> H₀ sigue activa: esto no demuestra autonomía ni ausencia de operador.', 'dim');
    if (res.session.number === 1) line('> vuelve en 6 h o más desde este navegador para el marcador C.', 'dim');
    btnForget.hidden = false;
    btnAction.textContent = 'Contactar de nuevo';
    regForm.hidden = false;
    await refreshReturnOption(status);
    loadStats();
  }

  async function deferredReturn() {
    const sig = await api('/signal');
    const res = await api('/return', {
      epoch_id: sig.epoch_id, signal_nonce: sig.signal_nonce, public_key: identity.jwk,
      signature: await signWith(identity, sig.return_message_to_sign)
    });
    if (res.accepted || res.reason === 'already_returned_this_epoch') {
      identity.lastEpoch = sig.epoch_id;
      await saveIdentity(identity).catch(() => {});
    }
    if (res.accepted) {
      line(`\n✓ retorno registrado ${ago(new Date(Date.now() - res.delay_s * 1000).toISOString())} después del cambio · épocas con retorno: ${res.epochs_returned}`, 'ok');
      if (res.marker_awarded === 'I') line('✓ marcador I: retorno en dos épocas distintas', 'ok');
    } else {
      line(`> retorno no contabilizado: ${res.reason}`, 'dim');
    }
    btnReturn.hidden = true;
  }

  async function forget() {
    if (identity?.verified) {
      const n = await api('/contact/init', { client: 'web-beacon' });
      await api('/identity/delete', { nonce: n.nonce, public_key: identity.jwk, signature: await signWith(identity, `setai:v1:delete:${n.nonce}`) });
      line('\n✓ identidad borrada del servidor (las entradas del registro conservan solo su hash).', 'ok');
    }
    await clearIdentity().catch(() => {});
    identity = null;
    line('✓ clave local eliminada de este navegador.', 'ok');
    btnForget.hidden = true;
    btnReturn.hidden = true;
    regForm.hidden = true;
    btnAction.textContent = 'Contactar observatorio';
    loadStats();
    loadRegistry();
  }

  regForm?.addEventListener('submit', event => {
    event.preventDefault();
    const message = regInput.value.normalize('NFC').trim();
    if (!message || !identity?.verified) return;
    withBusy(null, async () => {
      const res = await api('/registry', {
        message, public_key: identity.jwk,
        signature: await signWith(identity, `setai:v1:registry:${await sha256hex(message)}`)
      });
      if (res.added) {
        line(`\n✓ entrada #${res.seq} añadida al registro encadenado`, 'ok');
        regInput.value = '';
        loadRegistry();
      } else {
        line(`> no añadida: ${res.reason}`, 'dim');
      }
    });
  });

  btnAction?.addEventListener('click', () => withBusy(btnAction, contact));
  btnReturn?.addEventListener('click', () => withBusy(btnReturn, deferredReturn));
  btnForget?.addEventListener('click', () => withBusy(btnForget, forget));

  qsa('[data-open-terminal]').forEach(button => button.addEventListener('click', () => {
    if (typeof dialog?.showModal === 'function') {
      dialog.showModal();
      openTerminal();
    }
  }));
  qs('[data-close-terminal]')?.addEventListener('click', () => dialog?.close());
  dialog?.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });

  const yearEl = qs('#year');
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();
