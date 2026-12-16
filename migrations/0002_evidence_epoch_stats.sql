-- v0.3.3: evidencia criptográfica verificable y estadísticas de época congeladas.

-- Cada firma verificada que cambió el estado del protocolo, con el mensaje exacto firmado.
-- Permite que un tercero verifique la cronología de una identidad con su clave pública,
-- sin confiar en el servidor. No contiene secretos: el mensaje de memoria lleva sha256(token).
CREATE TABLE IF NOT EXISTS evidence (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL,
  thumbprint TEXT NOT NULL,
  action     TEXT NOT NULL,
  message    TEXT NOT NULL,
  signature  TEXT NOT NULL,
  sig_format TEXT NOT NULL,
  protocol   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS evidence_tp ON evidence(thumbprint, id);

-- Agregados anónimos de cada época, congelados al cerrarse: los borrados posteriores de
-- identidades no cambian la historia estadística.
CREATE TABLE IF NOT EXISTS epoch_stats (
  epoch_id           TEXT PRIMARY KEY,
  started_at         TEXT NOT NULL,
  ended_at           TEXT NOT NULL,
  eligible           INTEGER NOT NULL,
  returned           INTEGER NOT NULL,
  return_delays_json TEXT NOT NULL,
  frozen_at          TEXT NOT NULL
);
