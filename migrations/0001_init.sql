-- SETAI v0.3 — esquema inicial (Cloudflare D1 / SQLite)

-- Registro de observación: una fila por petición no estática.
-- Sin IP: solo un HMAC de la IP con sal rotativa diaria (no enlazable entre días).
-- El User-Agent completo se guarda solo para clientes no navegador.
CREATE TABLE IF NOT EXISTS events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT    NOT NULL,
  method       TEXT    NOT NULL,
  path         TEXT    NOT NULL,
  route        TEXT    NOT NULL,
  status       INTEGER,
  ua_class     TEXT    NOT NULL,
  ua_family    TEXT,
  ua           TEXT,
  ip_hash      TEXT,
  country      TEXT,
  asn          INTEGER,
  referer_host TEXT,
  canary       TEXT,
  identity     TEXT
);
CREATE INDEX IF NOT EXISTS events_ts       ON events(ts);
CREATE INDEX IF NOT EXISTS events_identity ON events(identity);

-- Desafíos de un solo uso.
CREATE TABLE IF NOT EXISTS challenges (
  nonce        TEXT PRIMARY KEY,
  issued_at    TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  consumed_at  TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  ip_hash      TEXT,
  via          TEXT,
  client       TEXT,
  claimed_identity TEXT
);
CREATE INDEX IF NOT EXISTS challenges_expires ON challenges(expires_at);

-- Identidades criptográficas (huella RFC 7638 de una clave P-256).
CREATE TABLE IF NOT EXISTS identities (
  thumbprint    TEXT PRIMARY KEY,
  jwk           TEXT NOT NULL,
  first_seen    TEXT NOT NULL,
  last_seen     TEXT NOT NULL,
  sessions      INTEGER NOT NULL DEFAULT 1,
  first_via     TEXT,
  client        TEXT,
  control_group TEXT
);

-- Cada contacto verificado.
CREATE TABLE IF NOT EXISTS contacts (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  thumbprint  TEXT NOT NULL,
  ts          TEXT NOT NULL,
  session     INTEGER NOT NULL,
  sig_format  TEXT NOT NULL,
  client      TEXT,
  ip_hash     TEXT
);
CREATE INDEX IF NOT EXISTS contacts_tp ON contacts(thumbprint, ts);

-- Marcador M: secreto entregado una sola vez y nunca republicado.
CREATE TABLE IF NOT EXISTS memory_tokens (
  token_hash   TEXT PRIMARY KEY,
  thumbprint   TEXT NOT NULL,
  issued_at    TEXT NOT NULL,
  recalled_at  TEXT
);
CREATE INDEX IF NOT EXISTS memory_tp ON memory_tokens(thumbprint);

-- Fase 2: compromiso previo (hash de bytes exactos) y revelación.
CREATE TABLE IF NOT EXISTS commitments (
  commitment   TEXT NOT NULL,
  thumbprint   TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  revealed_at  TEXT,
  document_b64 TEXT,
  doc_len      INTEGER,
  PRIMARY KEY (commitment, thumbprint)
);

-- Fase 4: épocas de la señal, abiertas por el cron en momentos no anunciados.
CREATE TABLE IF NOT EXISTS epochs (
  epoch_id     TEXT PRIMARY KEY,
  signal_nonce TEXT NOT NULL,
  started_at   TEXT NOT NULL,
  ended_at     TEXT
);
CREATE INDEX IF NOT EXISTS epochs_started ON epochs(started_at);

CREATE TABLE IF NOT EXISTS returns (
  thumbprint TEXT NOT NULL,
  epoch_id   TEXT NOT NULL,
  ts         TEXT NOT NULL,
  delay_s    INTEGER NOT NULL,
  PRIMARY KEY (thumbprint, epoch_id)
);

-- Marcadores otorgados (C, M, I). D y X no se otorgan automáticamente.
CREATE TABLE IF NOT EXISTS markers (
  thumbprint TEXT NOT NULL,
  marker     TEXT NOT NULL,
  ts         TEXT NOT NULL,
  evidence   TEXT,
  PRIMARY KEY (thumbprint, marker)
);

-- Registro público encadenado por hash. Ocultar una entrada borra el texto pero conserva el hash.
CREATE TABLE IF NOT EXISTS registry (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL,
  thumbprint   TEXT NOT NULL,
  message      TEXT,
  message_hash TEXT NOT NULL,
  signature    TEXT NOT NULL,
  prev_hash    TEXT NOT NULL,
  entry_hash   TEXT NOT NULL,
  hidden       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (thumbprint, message_hash)
);

CREATE TABLE IF NOT EXISTS ratelimits (
  key    TEXT PRIMARY KEY,
  win    TEXT NOT NULL,
  count  INTEGER NOT NULL
);
