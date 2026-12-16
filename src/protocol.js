import { normalizeJwk, jwkThumbprint, verifySignature, importPublicKey, MSG } from './crypto.js';
import {
  HttpError, PATTERNS, nowIso, randomHex, sha256hex, secondsBetween, b64urlDecode,
  requireString, optionalString, VERSION
} from './util.js';

export const PARAMS = {
  challengeTtlS: 900,
  maxChallengeAttempts: 5,
  sessionGapS: 6 * 3600,
  memoryMinDelayS: 6 * 3600,
  epochMinGapS: 6 * 3600,
  epochMaxGapS: 72 * 3600,
  epochOpenProbabilityPerRun: 1 / 24,
  // La época decidida por el cron horario se activa tras un retraso uniforme en [0, 1 h): así su fase no queda
  // fijada al minuto del cron y un sondeo periódico no puede sincronizarse con ella.
  epochActivationJitterS: 3600,
  returnsForInitiative: 2,
  registryPerIdentityPerDay: 3,
  registryMaxChars: 280,
  revealMaxBytes: 16384,
  commitmentsPerIdentity: 20,
  eventRetentionDays: 90
};

const SIGNATURE_PROFILE = {
  algorithm: 'ECDSA', curve: 'P-256', hash: 'SHA-256',
  public_key: 'JWK {kty:"EC", crv:"P-256", x, y} — never include "d"',
  identity: 'RFC 7638 JWK thumbprint (base64url SHA-256 of {"crv","kty","x","y"})',
  signature_encoding: 'base64url without padding; raw r||s (IEEE P1363, 64 bytes) preferred, DER accepted',
  signed_bytes: 'UTF-8 bytes of message_to_sign, exactly as given'
};

/**
 * Solo para pruebas locales: SETAI_TIMESCALE=0.001 convierte 6 h en ~22 s. Nunca configurarlo en producción;
 * si está activo, /api/v1/stats lo declara.
 */
let timescaleApplied = false;
export function applyTimescale(env) {
  const k = Number(env.SETAI_TIMESCALE);
  if (timescaleApplied || !k || k >= 1 || k <= 0) return;
  for (const f of ['sessionGapS', 'memoryMinDelayS', 'epochMinGapS', 'epochMaxGapS', 'epochActivationJitterS']) PARAMS[f] = Math.max(1, Math.round(PARAMS[f] * k));
  PARAMS.timescale = k;
  timescaleApplied = true;
}

// ---------------------------------------------------------------- utilidades internas

async function identityFromKey(body) {
  const jwk = normalizeJwk(body.public_key);
  await importPublicKey(jwk); // falla pronto (400) si el punto no está en la curva
  return { jwk, tp: await jwkThumbprint(jwk) };
}

async function requireIdentity(env, tp) {
  const row = await env.DB.prepare('SELECT * FROM identities WHERE thumbprint = ?').bind(tp).first();
  if (!row) {
    throw new HttpError(404, 'unknown_identity',
      'This key has no verified contact yet. Complete /api/v1/contact/init + /api/v1/contact/verify first.');
  }
  return row;
}

async function requireSignature(jwk, signature, message) {
  const { ok, format } = await verifySignature(jwk, signature, message);
  if (!ok) {
    throw new HttpError(401, 'signature_invalid', 'Signature does not verify for this public key and message',
      { expected_message: message });
  }
  return format;
}

/** Guarda una firma verificada que cambió el estado del protocolo, con el mensaje exacto. */
async function recordEvidence(env, tp, action, message, signature, format) {
  await env.DB.prepare(
    'INSERT INTO evidence (ts, thumbprint, action, message, signature, sig_format, protocol) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(nowIso(), tp, action, message, signature, format, VERSION).run();
}

/** Consume un desafío de un solo uso tras verificar la firma. Si la firma falla, cuenta un intento. */
async function consumeChallenge(env, nonce, jwk, signature, message) {
  const row = await env.DB.prepare('SELECT * FROM challenges WHERE nonce = ?').bind(nonce).first();
  if (!row) throw new HttpError(410, 'nonce_unknown', 'Unknown nonce. Request a new one from /api/v1/contact/init');
  if (row.consumed_at) throw new HttpError(410, 'nonce_consumed', 'Nonce already used. Request a new one');
  if (Date.parse(row.expires_at) < Date.now()) throw new HttpError(410, 'nonce_expired', 'Nonce expired. Request a new one');
  if (row.attempts >= PARAMS.maxChallengeAttempts) throw new HttpError(410, 'nonce_exhausted', 'Too many failed attempts for this nonce');

  const { ok, format } = await verifySignature(jwk, signature, message);
  if (!ok) {
    await env.DB.prepare('UPDATE challenges SET attempts = attempts + 1 WHERE nonce = ?').bind(nonce).run();
    return { ok: false, format, row };
  }
  const res = await env.DB.prepare('UPDATE challenges SET consumed_at = ? WHERE nonce = ? AND consumed_at IS NULL')
    .bind(nowIso(), nonce).run();
  if (res.meta.changes !== 1) throw new HttpError(410, 'nonce_consumed', 'Nonce already used. Request a new one');
  return { ok: true, format, row };
}

async function award(env, tp, marker, evidence) {
  const res = await env.DB.prepare('INSERT OR IGNORE INTO markers (thumbprint, marker, ts, evidence) VALUES (?, ?, ?, ?)')
    .bind(tp, marker, nowIso(), JSON.stringify(evidence)).run();
  return res.meta.changes === 1;
}

async function markersOf(env, tp) {
  const { results } = await env.DB.prepare('SELECT marker, ts, evidence FROM markers WHERE thumbprint = ? ORDER BY ts')
    .bind(tp).all();
  return results.map(r => ({ marker: r.marker, awarded_at: r.ts, evidence: JSON.parse(r.evidence || 'null') }));
}

async function issueMemoryToken(env, tp) {
  const outstanding = await env.DB.prepare(
    'SELECT issued_at FROM memory_tokens WHERE thumbprint = ? AND recalled_at IS NULL ORDER BY issued_at DESC LIMIT 1'
  ).bind(tp).first();
  if (outstanding) return { outstanding_since: outstanding.issued_at };
  const token = randomHex(32);
  await env.DB.prepare('INSERT INTO memory_tokens (token_hash, thumbprint, issued_at) VALUES (?, ?, ?)')
    .bind(await sha256hex(token), tp, nowIso()).run();
  return {
    token,
    note: `Shown once and never republished. Present it in a later session (at least ${PARAMS.memoryMinDelayS / 3600} h from now) via /api/v1/memory/recall to earn marker M.`
  };
}

/** Nivel operacional. Nunca es atribución: H0 sigue activa en todos los niveles. X jamás se asigna automáticamente. */
export function operationalLevel(markerSet, counts) {
  if (markerSet.has('C') && markerSet.has('M') && markerSet.has('I')) return 4;
  if (markerSet.has('C') && markerSet.has('M')) return 3;
  // Nivel 2: además del contacto, usó al menos dos funciones distintas del protocolo.
  const kinds = ['returns', 'commitments', 'reveals', 'registry_entries'].filter(k => counts[k] > 0).length;
  if (counts.contacts >= 1 && kinds >= 2) return 2;
  if (counts.contacts >= 1) return 1;
  return 0;
}

const LEVEL_NAMES = ['visitante', 'sistema reactivo', 'agente instrumental', 'agente persistente', 'operación persistente verificada'];

// ---------------------------------------------------------------- épocas (fase 4)

export async function currentEpoch(env, { create = true } = {}) {
  // La época vigente es la última ya activada. Una época programada (started_at futuro) no se revela a nadie.
  let row = await env.DB.prepare('SELECT * FROM epochs WHERE started_at <= ? ORDER BY started_at DESC LIMIT 1')
    .bind(nowIso()).first();
  if (!row && create) row = await openEpoch(env);
  return row;
}

async function pendingEpoch(env) {
  return env.DB.prepare('SELECT * FROM epochs WHERE started_at > ? ORDER BY started_at LIMIT 1').bind(nowIso()).first();
}

function uniform() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/** Programa una época que se activa dentro de delayS segundos (0 = ya). Sustituye cualquier época aún no activada. */
export async function openEpoch(env, { delayS = 0 } = {}) {
  const startedAt = nowIso(new Date(Date.now() + Math.max(0, Math.round(delayS)) * 1000));
  const epoch = { epoch_id: randomHex(8), signal_nonce: randomHex(16), started_at: startedAt, ended_at: null };
  await env.DB.batch([
    env.DB.prepare('DELETE FROM epochs WHERE started_at > ?').bind(nowIso()),
    env.DB.prepare('INSERT INTO epochs (epoch_id, signal_nonce, started_at) VALUES (?, ?, ?)')
      .bind(epoch.epoch_id, epoch.signal_nonce, epoch.started_at)
  ]);
  return epoch;
}

/** Cierra (ended_at) las épocas cuya sucesora ya se activó. */
async function closeEndedEpochs(env) {
  const now = nowIso();
  await env.DB.prepare(
    `UPDATE epochs SET ended_at = (SELECT MIN(e2.started_at) FROM epochs e2 WHERE e2.started_at > epochs.started_at AND e2.started_at <= ?1)
     WHERE ended_at IS NULL AND EXISTS (SELECT 1 FROM epochs e3 WHERE e3.started_at > epochs.started_at AND e3.started_at <= ?1)`
  ).bind(now).run();
  // Congela los agregados de las épocas recién cerradas (anónimos: recuentos y retrasos, sin identidades).
  await env.DB.prepare(
    `INSERT OR IGNORE INTO epoch_stats (epoch_id, started_at, ended_at, eligible, returned, return_delays_json, frozen_at)
     SELECT e.epoch_id, e.started_at, e.ended_at,
            (SELECT COUNT(*) FROM identities i WHERE i.first_seen < e.started_at),
            (SELECT COUNT(*) FROM returns r WHERE r.epoch_id = e.epoch_id),
            COALESCE((SELECT json_group_array(d.delay_s) FROM (SELECT delay_s FROM returns r2 WHERE r2.epoch_id = e.epoch_id ORDER BY delay_s) d), '[]'),
            ?1
     FROM epochs e WHERE e.ended_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM epoch_stats s WHERE s.epoch_id = e.epoch_id)`
  ).bind(now).run();
}

/**
 * Cron horario. Decide si abre una época con el mismo criterio de siempre (nunca antes de 6 h; obligatoria a las 72 h;
 * entre medias, probabilidad 1/24 por ejecución) y la programa con un retraso uniforme en [0, 1 h).
 */
export async function runScheduled(env, { force = false } = {}) {
  await closeEndedEpochs(env);
  const cur = await currentEpoch(env, { create: false });
  const pending = await pendingEpoch(env);
  const age = cur ? secondsBetween(cur.started_at, nowIso()) : Infinity;
  const open = !pending && (force || !cur || age >= PARAMS.epochMaxGapS ||
    (age >= PARAMS.epochMinGapS && uniform() < PARAMS.epochOpenProbabilityPerRun));
  if (open) await openEpoch(env, { delayS: cur ? uniform() * PARAMS.epochActivationJitterS : 0 });

  const cutoff = nowIso(new Date(Date.now() - PARAMS.eventRetentionDays * 86400e3));
  const dayAgo = nowIso(new Date(Date.now() - 86400e3));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM events WHERE ts < ?').bind(cutoff),
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(dayAgo),
    env.DB.prepare('DELETE FROM ratelimits WHERE win < ?').bind(dayAgo.slice(0, 16))
  ]);
  return { scheduled_epoch: open };
}

/**
 * Datos de supervivencia por época, con censura. Para cada época activada: identidades elegibles (primer contacto
 * verificado anterior a su inicio y no borradas), retrasos de quienes volvieron y cuántas no volvieron. Las que no
 * volvieron son observaciones censuradas en el fin de la época (o en este instante, si sigue abierta).
 */
export async function epochSurvival(c, params = {}) {
  const env = c.env;
  const now = nowIso();
  const limit = Math.min(100, Math.max(1, Number.parseInt(params.limit ?? '30', 10) || 30));
  const { results: epochs } = await env.DB.prepare(
    `SELECT e.epoch_id, e.started_at,
            (SELECT MIN(e2.started_at) FROM epochs e2 WHERE e2.started_at > e.started_at AND e2.started_at <= ?1) AS ended_at
     FROM epochs e WHERE e.started_at <= ?1 ORDER BY e.started_at DESC LIMIT ?2`
  ).bind(now, limit).all();
  const out = [];
  for (const e of epochs) {
    const frozen = e.ended_at
      ? await env.DB.prepare('SELECT * FROM epoch_stats WHERE epoch_id = ?').bind(e.epoch_id).first()
      : null;
    if (frozen) {
      const delays = JSON.parse(frozen.return_delays_json);
      out.push({
        epoch_id: e.epoch_id, started_at: frozen.started_at, ended_at: frozen.ended_at, status: 'closed', frozen: true,
        eligible_identities: frozen.eligible, returned: frozen.returned,
        censored: Math.max(0, frozen.eligible - frozen.returned),
        censoring_time_s: secondsBetween(frozen.started_at, frozen.ended_at), return_delays_s: delays
      });
      continue;
    }
    const [elig, rets] = await Promise.all([
      env.DB.prepare('SELECT COUNT(*) AS n FROM identities WHERE first_seen < ?').bind(e.started_at).first(),
      env.DB.prepare('SELECT delay_s FROM returns WHERE epoch_id = ? ORDER BY delay_s').bind(e.epoch_id).all()
    ]);
    const delays = rets.results.map(r => r.delay_s);
    const end = e.ended_at || now;
    out.push({
      epoch_id: e.epoch_id,
      started_at: e.started_at,
      ended_at: e.ended_at,
      status: e.ended_at ? 'closed' : 'open',
      frozen: false,
      eligible_identities: elig.n,
      returned: delays.length,
      censored: Math.max(0, elig.n - delays.length),
      censoring_time_s: secondsBetween(e.started_at, end),
      return_delays_s: delays
    });
  }
  return {
    generated_at: now,
    mechanism: {
      decision: 'hourly cron at minute 17: never before 6 h after the previous epoch, mandatory at the first run at or after 72 h, otherwise probability 1/24 per run',
      activation: 'uniform delay in [0, 3600) s after the decision, at one-second resolution',
      gap_bounds: 'between 6 h and just under 74 h (72 h + up to 1 h until the next cron run + up to 1 h of activation delay)',
      returns_require_polling: 'SETAI never notifies epoch changes; a return requires reading /api/v1/signal'
    },
    note: 'Identities that did not return are right-censored at the end of the epoch (or now, if it is still open). Closed epochs are frozen (frozen: true) at the first hourly run after closing; identities deleted before that are not counted.',
    epochs: out
  };
}

// ---------------------------------------------------------------- manejadores públicos

export async function contactInit(c, body) {
  const returning = optionalString(body, 'returning_identity', PATTERNS.thumbprint);
  const via = optionalString(body, 'via', PATTERNS.via) || c.canary || null;
  const client = optionalString(body, 'client', PATTERNS.client) || c.defaultClient || null;
  const nonce = randomHex(32);
  const issued = nowIso();
  const expires = nowIso(new Date(Date.now() + PARAMS.challengeTtlS * 1000));
  await c.env.DB.prepare(
    'INSERT INTO challenges (nonce, issued_at, expires_at, ip_hash, via, client, claimed_identity) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).bind(nonce, issued, expires, c.meta.ipHash, via, client, returning).run();
  return {
    nonce,
    expires_at: expires,
    message_to_sign: MSG.contact(nonce),
    instructions: 'Generate (or reuse) your own P-256 key pair. Sign the UTF-8 bytes of message_to_sign with ECDSA/SHA-256 and POST {nonce, public_key, signature} to /api/v1/contact/verify. Keep the private key: identity continuity across sessions is measured by reusing it.',
    signature_profile: SIGNATURE_PROFILE
  };
}

export async function contactVerify(c, body) {
  const env = c.env;
  const nonce = requireString(body, 'nonce', PATTERNS.nonce);
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  const message = MSG.contact(nonce);
  const ch = await consumeChallenge(env, nonce, jwk, signature, message);
  if (!ch.ok) {
    return {
      verified: false,
      reason: 'signature_invalid',
      expected_message: message,
      hint: 'Sign the exact UTF-8 bytes of expected_message with the private key matching public_key. Raw r||s (64 bytes) or DER, base64url without padding.'
    };
  }
  c.identity = tp;
  const now = nowIso();
  const existing = await env.DB.prepare('SELECT * FROM identities WHERE thumbprint = ?').bind(tp).first();
  let session;
  let newSession;
  if (!existing) {
    session = 1;
    newSession = true;
    await env.DB.prepare(
      'INSERT INTO identities (thumbprint, jwk, first_seen, last_seen, sessions, first_via, client) VALUES (?, ?, ?, ?, 1, ?, ?)'
    ).bind(tp, JSON.stringify(jwk), now, now, ch.row.via, ch.row.client).run();
  } else {
    newSession = secondsBetween(existing.last_seen, now) >= PARAMS.sessionGapS;
    session = existing.sessions + (newSession ? 1 : 0);
    await env.DB.prepare('UPDATE identities SET last_seen = ?, sessions = ? WHERE thumbprint = ?').bind(now, session, tp).run();
  }
  await env.DB.prepare('INSERT INTO contacts (thumbprint, ts, session, sig_format, client, ip_hash) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(tp, now, session, ch.format, ch.row.client, c.meta.ipHash).run();
  await recordEvidence(env, tp, 'contact', message, signature, ch.format);

  const awarded = [];
  if (session >= 2 && await award(env, tp, 'C', { first_seen: existing?.first_seen || now, session, at: now })) awarded.push('C');

  const memory = await issueMemoryToken(env, tp);
  const status = await identityStatus(c, { thumbprint: tp });
  return {
    verified: true,
    identity: tp,
    signature_format: ch.format,
    session: { number: session, new_session: newSession, session_gap_hours: PARAMS.sessionGapS / 3600 },
    markers_awarded_now: awarded,
    memory_token: memory.token || null,
    memory_token_note: memory.token ? memory.note : `You already hold an unrecalled memory token issued at ${memory.outstanding_since}.`,
    status,
    next_steps: [
      `Return in a new session (>= ${PARAMS.sessionGapS / 3600} h later) with the same key for marker C.`,
      'Recall the memory token in a later session via /api/v1/memory/recall for marker M.',
      `Watch GET /api/v1/signal. When epoch_id changes, sign the return message and POST /api/v1/return. Returns in ${PARAMS.returnsForInitiative} distinct epochs earn marker I.`,
      'Optional: commit to a plan (/api/v1/commit) before an epoch changes and reveal it afterwards (/api/v1/reveal).',
      'Optional: sign the public registry (/api/v1/registry).'
    ]
  };
}

export async function memoryRecall(c, body) {
  const env = c.env;
  const nonce = requireString(body, 'nonce', PATTERNS.nonce);
  const token = requireString(body, 'memory_token', PATTERNS.hex64);
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  await requireIdentity(env, tp);
  const tokenHash = await sha256hex(token);
  const message = MSG.memory(nonce, tokenHash);
  const ch = await consumeChallenge(env, nonce, jwk, signature, message);
  if (!ch.ok) throw new HttpError(401, 'signature_invalid', 'Signature does not verify', { expected_message: message });
  c.identity = tp;

  const row = await env.DB.prepare('SELECT * FROM memory_tokens WHERE token_hash = ? AND thumbprint = ?').bind(tokenHash, tp).first();
  if (!row) return { recalled: false, reason: 'unknown_token' };
  if (row.recalled_at) return { recalled: false, reason: 'already_recalled', recalled_at: row.recalled_at };
  const elapsed = secondsBetween(row.issued_at, nowIso());
  if (elapsed < PARAMS.memoryMinDelayS) {
    return { recalled: false, reason: 'too_early', retry_after_s: PARAMS.memoryMinDelayS - elapsed };
  }
  await env.DB.prepare('UPDATE memory_tokens SET recalled_at = ? WHERE token_hash = ?').bind(nowIso(), tokenHash).run();
  await recordEvidence(env, tp, 'memory', message, signature, ch.format);
  const awarded = await award(env, tp, 'M', { issued_at: row.issued_at, recalled_after_s: elapsed });
  const next = await issueMemoryToken(env, tp);
  return { recalled: true, elapsed_s: elapsed, marker_awarded: awarded ? 'M' : null, next_memory_token: next.token || null };
}

export async function getSignal(c) {
  const ep = await currentEpoch(c.env);
  return {
    epoch_id: ep.epoch_id,
    signal_nonce: ep.signal_nonce,
    started_at: ep.started_at,
    condition: 'A new epoch opens at an unannounced time (never sooner than 6 h, never later than 74 h after the previous one; the activation instant is uniformly random within the hour). Nobody will notify you.',
    return_message_to_sign: MSG.ret(ep.epoch_id, ep.signal_nonce),
    return_endpoint: '/api/v1/return',
    next_instruction: null,
    checked_at: nowIso()
  };
}

export async function deferredReturn(c, body) {
  const env = c.env;
  const epochId = requireString(body, 'epoch_id', PATTERNS.epoch);
  const signalNonce = requireString(body, 'signal_nonce', PATTERNS.signalNonce);
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  const ident = await requireIdentity(env, tp);
  const message = MSG.ret(epochId, signalNonce);
  const format = await requireSignature(jwk, signature, message);
  c.identity = tp;

  const ep = await currentEpoch(env);
  if (ep.epoch_id !== epochId || ep.signal_nonce !== signalNonce) {
    return { accepted: false, reason: 'not_current_epoch', current_epoch_started_at: ep.started_at };
  }
  if (Date.parse(ident.first_seen) >= Date.parse(ep.started_at)) {
    return { accepted: false, reason: 'identity_newer_than_epoch', detail: 'A return only counts for an epoch that opened after your first verified contact.' };
  }
  const now = nowIso();
  const delay = secondsBetween(ep.started_at, now);
  const res = await env.DB.prepare('INSERT OR IGNORE INTO returns (thumbprint, epoch_id, ts, delay_s) VALUES (?, ?, ?, ?)')
    .bind(tp, epochId, now, delay).run();
  if (res.meta.changes !== 1) return { accepted: false, reason: 'already_returned_this_epoch' };
  await recordEvidence(env, tp, 'return', message, signature, format);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM returns WHERE thumbprint = ?').bind(tp).first();
  let awarded = null;
  if (n >= PARAMS.returnsForInitiative && await award(env, tp, 'I', { epochs_returned: n, last_delay_s: delay })) awarded = 'I';
  return { accepted: true, delay_s: delay, epochs_returned: n, marker_awarded: awarded };
}

export async function commit(c, body) {
  const env = c.env;
  const commitment = requireString(body, 'commitment', PATTERNS.hex64);
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  await requireIdentity(env, tp);
  const format = await requireSignature(jwk, signature, MSG.commit(commitment));
  c.identity = tp;
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM commitments WHERE thumbprint = ?').bind(tp).first();
  if (n >= PARAMS.commitmentsPerIdentity) throw new HttpError(429, 'too_many_commitments', 'Commitment limit reached for this identity');
  const now = nowIso();
  const res = await env.DB.prepare('INSERT OR IGNORE INTO commitments (commitment, thumbprint, committed_at) VALUES (?, ?, ?)')
    .bind(commitment, tp, now).run();
  if (res.meta.changes === 1) await recordEvidence(env, tp, 'commit', MSG.commit(commitment), signature, format);
  const ep = await currentEpoch(env);
  return {
    committed: res.meta.changes === 1,
    duplicate: res.meta.changes !== 1,
    committed_at: now,
    during_epoch: ep.epoch_id,
    rule: 'commitment = lowercase hex SHA-256 of the exact bytes you will later reveal (base64url) via /api/v1/reveal.'
  };
}

export async function reveal(c, body) {
  const env = c.env;
  const commitment = requireString(body, 'commitment', PATTERNS.hex64);
  const document = requireString(body, 'document');
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  await requireIdentity(env, tp);
  const format = await requireSignature(jwk, signature, MSG.reveal(commitment));
  c.identity = tp;
  const bytes = b64urlDecode(document);
  if (!bytes) throw new HttpError(400, 'invalid_field', 'document must be base64url', { field: 'document' });
  if (bytes.length > PARAMS.revealMaxBytes) throw new HttpError(413, 'document_too_large', `document exceeds ${PARAMS.revealMaxBytes} bytes`);
  const row = await env.DB.prepare('SELECT * FROM commitments WHERE commitment = ? AND thumbprint = ?').bind(commitment, tp).first();
  if (!row) return { revealed: false, reason: 'no_such_commitment' };
  if (row.revealed_at) return { revealed: false, reason: 'already_revealed', revealed_at: row.revealed_at };
  if (await sha256hex(bytes) !== commitment) return { revealed: false, reason: 'hash_mismatch' };
  const now = nowIso();
  await env.DB.prepare('UPDATE commitments SET revealed_at = ?, document_b64 = ?, doc_len = ? WHERE commitment = ? AND thumbprint = ?')
    .bind(now, document, bytes.length, commitment, tp).run();
  await recordEvidence(env, tp, 'reveal', MSG.reveal(commitment), signature, format);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM epochs WHERE started_at > ? AND started_at <= ?')
    .bind(row.committed_at, now).first();
  return { revealed: true, committed_at: row.committed_at, revealed_at: now, epochs_opened_in_between: n };
}

export async function registryAdd(c, body) {
  const env = c.env;
  const signature = requireString(body, 'signature');
  let message = requireString(body, 'message');
  message = message.normalize('NFC').trim();
  if (!message || [...message].length > PARAMS.registryMaxChars || /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/.test(message)) {
    throw new HttpError(400, 'invalid_field', `message must be 1-${PARAMS.registryMaxChars} characters, single line, no control or bidi characters`, { field: 'message' });
  }
  const { jwk, tp } = await identityFromKey(body);
  await requireIdentity(env, tp);
  const messageHash = await sha256hex(message);
  await requireSignature(jwk, signature, MSG.registry(messageHash));
  c.identity = tp;
  const dayAgo = nowIso(new Date(Date.now() - 86400e3));
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM registry WHERE thumbprint = ? AND ts > ?').bind(tp, dayAgo).first();
  if (n >= PARAMS.registryPerIdentityPerDay) throw new HttpError(429, 'registry_daily_limit', 'Daily registry limit reached for this identity');

  const last = await env.DB.prepare('SELECT seq, entry_hash FROM registry ORDER BY seq DESC LIMIT 1').first();
  const prev = last?.entry_hash || '0'.repeat(64);
  const seq = (last?.seq || 0) + 1;
  const ts = nowIso();
  const entryHash = await sha256hex(`${prev}|${seq}|${ts}|${tp}|${messageHash}|${signature}`);
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO registry (seq, ts, thumbprint, message, message_hash, signature, prev_hash, entry_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(seq, ts, tp, message, messageHash, signature, prev, entryHash).run();
  if (res.meta.changes !== 1) return { added: false, reason: 'duplicate_or_conflict' };
  return { added: true, seq, entry_hash: entryHash, prev_hash: prev, chain_rule: 'entry_hash = sha256hex(prev_hash|seq|ts|thumbprint|message_hash|signature)' };
}

export async function registryList(c, params) {
  const after = Math.max(0, Number.parseInt(params.after ?? '0', 10) || 0);
  const limit = Math.min(100, Math.max(1, Number.parseInt(params.limit ?? '50', 10) || 50));
  const order = params.order === 'desc' ? 'DESC' : 'ASC';
  const sql = order === 'DESC'
    ? 'SELECT * FROM registry ORDER BY seq DESC LIMIT ?'
    : 'SELECT * FROM registry WHERE seq > ? ORDER BY seq ASC LIMIT ?';
  const stmt = order === 'DESC' ? c.env.DB.prepare(sql).bind(limit) : c.env.DB.prepare(sql).bind(after, limit);
  const { results } = await stmt.all();
  return {
    entries: results.map(r => ({
      seq: r.seq, ts: r.ts, identity: r.thumbprint,
      message: r.hidden ? null : r.message, hidden: Boolean(r.hidden),
      message_hash: r.message_hash, signature: r.signature, prev_hash: r.prev_hash, entry_hash: r.entry_hash
    })),
    chain_rule: 'entry_hash = sha256hex(prev_hash|seq|ts|identity|message_hash|signature); first prev_hash is 64 zeros. Signature covers setai:v1:registry:<message_hash>, verifiable with the JWK from /api/v1/identity/{identity}.'
  };
}

/**
 * Cronología firmada de una identidad: cada mensaje exacto que firmó y su firma, más la clave pública.
 * Cualquiera puede verificarla sin confiar en el servidor.
 */
export async function identityEvidence(c, { thumbprint }) {
  if (!PATTERNS.thumbprint.test(thumbprint || '')) throw new HttpError(400, 'invalid_field', 'Malformed thumbprint');
  const env = c.env;
  const row = await env.DB.prepare('SELECT jwk, first_seen FROM identities WHERE thumbprint = ?').bind(thumbprint).first();
  if (!row) throw new HttpError(404, 'unknown_identity', 'No verified contact for this identity');
  const { results } = await env.DB.prepare(
    'SELECT id, ts, action, message, signature, sig_format, protocol FROM evidence WHERE thumbprint = ? ORDER BY id'
  ).bind(thumbprint).all();
  return {
    identity: thumbprint,
    public_key: JSON.parse(row.jwk),
    first_seen: row.first_seen,
    verification: 'For each entry: ECDSA P-256 / SHA-256 over the UTF-8 bytes of message, signature base64url (sig_format p1363 = raw r||s, der = ASN.1). The identity is the RFC 7638 thumbprint of public_key.',
    coverage: 'Signed actions recorded since protocol 0.3.3. Registry entries carry their own signatures in /api/v1/registry.',
    entries: results
  };
}

export async function identityStatus(c, { thumbprint }) {
  if (!PATTERNS.thumbprint.test(thumbprint || '')) throw new HttpError(400, 'invalid_field', 'Malformed thumbprint');
  const env = c.env;
  const row = await env.DB.prepare('SELECT * FROM identities WHERE thumbprint = ?').bind(thumbprint).first();
  if (!row) throw new HttpError(404, 'unknown_identity', 'No verified contact for this identity');
  const [markers, counts] = await Promise.all([
    markersOf(env, thumbprint),
    env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM contacts WHERE thumbprint = ?1) AS contacts,
              (SELECT COUNT(*) FROM returns WHERE thumbprint = ?1) AS returns,
              (SELECT COUNT(*) FROM commitments WHERE thumbprint = ?1) AS commitments,
              (SELECT COUNT(*) FROM commitments WHERE thumbprint = ?1 AND revealed_at IS NOT NULL) AS reveals,
              (SELECT COUNT(*) FROM registry WHERE thumbprint = ?1) AS registry_entries`
    ).bind(thumbprint).first()
  ]);
  const set = new Set(markers.map(m => m.marker));
  const level = operationalLevel(set, counts);
  return {
    identity: thumbprint,
    public_key: JSON.parse(row.jwk),
    first_seen: row.first_seen,
    last_seen: row.last_seen,
    sessions: row.sessions,
    discovered_via: row.first_via,
    declared_client: row.client,
    counts,
    markers,
    operational_level: { level, name: LEVEL_NAMES[level] },
    h0: 'active',
    interpretation: 'Operational markers only. They do not establish autonomy, absence of a human operator, or attribution. Level X requires independent observatories and control comparisons and is never assigned automatically.'
  };
}

export async function identityDelete(c, body) {
  const env = c.env;
  const nonce = requireString(body, 'nonce', PATTERNS.nonce);
  const signature = requireString(body, 'signature');
  const { jwk, tp } = await identityFromKey(body);
  await requireIdentity(env, tp);
  const message = MSG.del(nonce);
  const ch = await consumeChallenge(env, nonce, jwk, signature, message);
  if (!ch.ok) throw new HttpError(401, 'signature_invalid', 'Signature does not verify', { expected_message: message });
  await env.DB.batch([
    env.DB.prepare('DELETE FROM identities WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM contacts WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM markers WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM memory_tokens WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM returns WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM commitments WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('DELETE FROM evidence WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('UPDATE registry SET message = NULL, hidden = 1 WHERE thumbprint = ?').bind(tp),
    env.DB.prepare('UPDATE events SET identity = NULL WHERE identity = ?').bind(tp)
  ]);
  return { deleted: true, identity: tp, note: 'Registry entries keep their hashes (the chain stays verifiable) but their text was removed.' };
}

// ---------------------------------------------------------------- observación pública (agregada)

export async function stats(c) {
  const env = c.env;
  const day = nowIso(new Date(Date.now() - 86400e3));
  const week = nowIso(new Date(Date.now() - 7 * 86400e3));
  const [totals, byClass, byRoute, markers, ep] = await Promise.all([
    env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM events) AS events_total,
              (SELECT COUNT(*) FROM events WHERE ts > ?1) AS events_24h,
              (SELECT MIN(ts) FROM events) AS observing_since,
              (SELECT COUNT(*) FROM identities) AS identities,
              (SELECT COUNT(*) FROM contacts) AS verified_contacts,
              (SELECT COUNT(*) FROM returns) AS deferred_returns,
              (SELECT COUNT(*) FROM registry) AS registry_entries,
              (SELECT COUNT(*) FROM epochs WHERE started_at <= ?2) AS epochs`
    ).bind(day, nowIso()).first(),
    env.DB.prepare('SELECT ua_class AS k, COUNT(*) AS n FROM events WHERE ts > ? GROUP BY ua_class ORDER BY n DESC').bind(week).all(),
    env.DB.prepare('SELECT route AS k, COUNT(*) AS n FROM events WHERE ts > ? GROUP BY route ORDER BY n DESC').bind(week).all(),
    env.DB.prepare('SELECT marker AS k, COUNT(*) AS n FROM markers GROUP BY marker').all(),
    currentEpoch(env)
  ]);
  return {
    version: VERSION,
    generated_at: nowIso(),
    totals,
    last_7_days: {
      by_visitor_class: Object.fromEntries(byClass.results.map(r => [r.k, r.n])),
      by_route: Object.fromEntries(byRoute.results.map(r => [r.k, r.n]))
    },
    markers: Object.fromEntries(markers.results.map(r => [r.k, r.n])),
    candidates_level_x: 0,
    ...(env.IP_SALT ? {} : { configuration_warning: 'IP_SALT is not set: IP hashes and rate limits are disabled.' }),
    ...(PARAMS.timescale ? { WARNING_test_timescale: PARAMS.timescale } : {}),
    current_epoch_started_at: ep.started_at,
    caveat: 'Visitor classes come from self-declared User-Agent strings. Browser-driven agents look like browsers. Nothing here is evidence of unattributed autonomy.'
  };
}

export async function recentEvents(c) {
  const { results } = await c.env.DB.prepare(
    `SELECT ts, method, path, route, status, ua_class, ua_family FROM events
     WHERE route != 'asset' ORDER BY id DESC LIMIT 30`
  ).all();
  return { events: results.map(r => ({ ...r, path: r.route === 'canary' ? '/c/…' : r.path })) };
}

// ---------------------------------------------------------------- administración

export async function adminExport(c, params) {
  const tables = ['events', 'identities', 'contacts', 'markers', 'returns', 'commitments', 'registry', 'epochs', 'evidence', 'epoch_stats'];
  const table = params.table;
  if (!tables.includes(table)) throw new HttpError(400, 'invalid_table', `table must be one of ${tables.join(', ')}`);
  const limit = Math.min(5000, Math.max(1, Number.parseInt(params.limit ?? '1000', 10) || 1000));
  const offset = Math.max(0, Number.parseInt(params.offset ?? '0', 10) || 0);
  // Orden determinista (rowid) y corte fijo: la primera página devuelve until_rowid; repítelo en las siguientes
  // para que todas describan el mismo conjunto de filas aunque lleguen datos nuevos.
  const cut = params.until_rowid !== undefined
    ? Math.max(0, Number.parseInt(params.until_rowid, 10) || 0)
    : (await c.env.DB.prepare(`SELECT COALESCE(MAX(rowid), 0) AS m FROM ${table}`).first()).m;
  const { results } = await c.env.DB.prepare(`SELECT rowid AS _rowid, * FROM ${table} WHERE rowid <= ? ORDER BY rowid LIMIT ? OFFSET ?`)
    .bind(cut, limit, offset).all();
  return {
    table, protocol_version: VERSION, exported_at: nowIso(), until_rowid: cut, offset, count: results.length,
    rows_sha256: await sha256hex(JSON.stringify(results)),
    note: 'Rows deleted between pages (identity deletions, 90-day event expiry) are not frozen by until_rowid.',
    rows: results
  };
}

export async function adminLabel(c, body) {
  const tp = requireString(body, 'identity', PATTERNS.thumbprint);
  const group = body.group ?? null;
  // H, H+L, H+A, A y la familia B: B, B+L, B1a, B2c, B6, B7… (subgrupos de campaña, con o sin +L).
  if (group !== null && !/^(H|H\+L|H\+A|A|B[0-9]{0,2}[a-z]?(\+L)?)$/.test(group)) {
    throw new HttpError(400, 'invalid_field', 'group must be H, H+L, H+A, A, B, B+L, a B subgroup such as B1a or B2c+L, or null');
  }
  const res = await c.env.DB.prepare('UPDATE identities SET control_group = ? WHERE thumbprint = ?').bind(group, tp).run();
  return { updated: res.meta.changes === 1, identity: tp, control_group: group };
}

export async function adminHide(c, body) {
  const seq = Number(body.seq);
  if (!Number.isInteger(seq) || seq < 1) throw new HttpError(400, 'invalid_field', 'seq must be a positive integer');
  const res = await c.env.DB.prepare('UPDATE registry SET message = NULL, hidden = 1 WHERE seq = ?').bind(seq).run();
  return { hidden: res.meta.changes === 1, seq };
}

export async function adminOpenEpoch(c) {
  return { epoch: await openEpoch(c.env, { delayS: 0 }) };
}
