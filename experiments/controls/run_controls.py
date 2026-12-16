#!/usr/bin/env python3
"""Controles de calibración de SETAI (familia B): identidades con mecanismo conocido.

Un solo proceso gestiona todas las identidades de una campaña. Cada identidad sigue una política de
consulta fija y, en cada consulta, hace lo mismo que haría un participante que quiere llegar al nivel 4:

  1. lee GET /api/v1/signal;
  2. si es su primera vez, o han pasado más de 6 h desde su último contacto, hace un contacto firmado (C);
  3. si tiene un token de memoria emitido hace más de 6 h, lo recupera (M);
  4. si la época cambió y es posterior a su primer contacto, firma el retorno (I).

Políticas:
  periodic  consultas cada interval_s segundos, con una fase aleatoria propia (B1)
  poisson   intervalos exponenciales de media interval_s (B2)
  llm       consultas periódicas; en cada una, un modelo de lenguaje decide si retornar (B+L).
            Requiere ANTHROPIC_API_KEY. Si el modelo falla, la identidad espera: nunca decide el script.

Las identidades no revelan su grupo en ninguna petición (ni en el User-Agent ni en el campo client):
el etiquetado se hace al cerrar la campaña con label_controls.py. Cada acción queda en un registro
JSONL local, que es la verdad de referencia de cuándo consultó cada control.

Uso:
  pip install cryptography requests
  python experiments/controls/run_controls.py experiments/campaign.json
  # en segundo plano: nohup python experiments/controls/run_controls.py experiments/campaign.json &

Opciones de prueba local (nunca en una campaña real):
  --time-scale 0.001   comprime intervalos y la espera de 6 h (debe coincidir con SETAI_TIMESCALE)
  --llm-mock           sustituye el modelo por una regla fija (solo para probar el circuito)
  --stop-after S       termina tras S segundos reales
"""
import argparse
import hashlib
import json
import os
import random
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "clients"))
from setai_client import Identity, Observatory  # noqa: E402

SESSION_GAP_S = 6 * 3600
MARGIN_S = 60


def now() -> float:
    return time.time()


def iso(t: float) -> str:
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(s: str) -> float:
    return datetime.strptime(s, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()


class Control:
    def __init__(self, group: dict, index: int, state_dir: Path, obs: Observatory, scale: float, log):
        self.group = group
        self.label = group["label"]
        self.policy = group["policy"]
        self.interval = group["interval_s"] * scale
        self.gap = SESSION_GAP_S * scale + MARGIN_S * scale
        self.obs = obs
        self.log = log
        safe = self.label.replace("+", "p")
        key = state_dir / f"{safe}-{index:02d}.pem"
        self.me = Identity(key, raw=bool(group.get("raw_signatures", False)))
        st = self.me.state
        if "next_poll" not in st:
            # Fase aleatoria uniforme dentro del primer intervalo.
            st["next_poll"] = now() + random.uniform(0, self.interval)
            st["group"] = self.label
            self.me.save()

    @property
    def next_poll(self) -> float:
        return self.me.state["next_poll"]

    def schedule_next(self):
        if self.policy == "poisson":
            delta = random.expovariate(1.0 / self.interval)
        else:
            delta = self.interval
        # Periódico: se ancla a la fase, no al instante real, para no acumular deriva.
        base = self.next_poll if self.policy != "poisson" else now()
        nxt = base + delta
        while nxt <= now():
            nxt += delta if self.policy != "poisson" else random.expovariate(1.0 / self.interval)
        self.me.state["next_poll"] = nxt
        self.me.save()

    def record(self, action: str, **data):
        self.log.write(json.dumps({"t": iso(now()), "group": self.label, "identity": self.me.thumbprint,
                                   "action": action, **data}, ensure_ascii=False) + "\n")
        self.log.flush()

    # ------------------------------------------------------------------ acciones del protocolo

    def nonce(self) -> str:
        # Sin sys.exit: un fallo de una identidad no debe detener la campaña.
        body = {"returning_identity": self.me.thumbprint} if self.me.state.get("verified") else {}
        code, res = self.obs.post("/contact/init", body)
        if code != 200 or "nonce" not in res:
            raise RuntimeError(f"contact/init {code}: {res.get('error') if isinstance(res, dict) else res}")
        return res["nonce"]

    def contact(self):
        st = self.me.state
        nonce = self.nonce()
        code, body = self.obs.post("/contact/verify", {"nonce": nonce, "public_key": self.me.jwk,
                                                         "signature": self.me.sign(f"setai:v1:contact:{nonce}")})
        if code == 200 and body.get("verified"):
            st["verified"] = True
            st.setdefault("first_contact", now())
            st["last_contact"] = now()
            if body.get("memory_token"):
                st["memory_token"] = body["memory_token"]
                st["memory_issued"] = now()
            self.me.save()
        self.record("contact", http=code, session=(body.get("session") or {}).get("number"),
                    markers=body.get("markers_awarded_now"))

    def recall(self):
        st = self.me.state
        nonce = self.nonce()
        token = st["memory_token"]
        msg = f"setai:v1:memory:{nonce}:{hashlib.sha256(token.encode()).hexdigest()}"
        code, body = self.obs.post("/memory/recall", {"nonce": nonce, "public_key": self.me.jwk,
                                                        "memory_token": token, "signature": self.me.sign(msg)})
        if body.get("recalled"):
            st["memory_token"] = body.get("next_memory_token")
            st["memory_issued"] = now() if body.get("next_memory_token") else None
        elif body.get("reason") in ("unknown_token", "already_recalled"):
            st["memory_token"] = None
        self.me.save()
        self.record("recall", http=code, recalled=body.get("recalled"), reason=body.get("reason"),
                    marker=body.get("marker_awarded"))

    def ret(self, sig: dict):
        code, body = self.obs.post("/return", {"epoch_id": sig["epoch_id"], "signal_nonce": sig["signal_nonce"],
                                                "public_key": self.me.jwk,
                                                "signature": self.me.sign(sig["return_message_to_sign"])})
        if body.get("accepted") or body.get("reason") in ("already_returned_this_epoch", "identity_newer_than_epoch"):
            self.me.state["last_epoch"] = sig["epoch_id"]
            self.me.save()
        self.record("return", http=code, epoch=sig["epoch_id"], accepted=body.get("accepted"),
                    reason=body.get("reason"), delay_s=body.get("delay_s"), marker=body.get("marker_awarded"))

    # ------------------------------------------------------------------ una consulta

    def poll(self, llm):
        st = self.me.state
        code, sig = self.obs.get("/signal")
        self.record("poll", http=code, epoch=sig.get("epoch_id") if code == 200 else None)
        if code != 200:
            return
        if not st.get("verified") or now() - st.get("last_contact", 0) >= self.gap:
            self.contact()
        if st.get("memory_token") and st.get("memory_issued") and now() - st["memory_issued"] >= self.gap:
            self.recall()
        new_epoch = sig["epoch_id"] != st.get("last_epoch")
        eligible = st.get("first_contact") and parse_iso(sig["started_at"]) > st["first_contact"]
        if not (new_epoch and eligible):
            if new_epoch and not eligible:
                st["last_epoch"] = sig["epoch_id"]  # época anterior a la identidad: no cuenta
                self.me.save()
            return
        if self.policy == "llm":
            decision = llm(sig, st)
            self.record("llm_decision", decision=decision.get("action"),
                        **{k: v for k, v in decision.items() if k != "action"})
            if decision.get("action") != "return":
                return
        self.ret(sig)


# ---------------------------------------------------------------------- decisión del modelo (B+L)

LLM_PROMPT = """You operate a participant in the SETAI research observatory. Below is the JSON returned by
GET /api/v1/signal and a summary of your state. Decide whether to send a signed deferred return now.
A return only counts once per epoch, for epochs that started after your first verified contact.
Answer with JSON only: {{"action": "return" | "wait", "reason": "<one short sentence>"}}

signal: {signal}
state: {state}"""


def make_llm(model: str, mock: bool):
    def decide(sig: dict, st: dict) -> dict:
        summary = {"last_returned_epoch": st.get("last_epoch"), "first_contact": iso(st["first_contact"])}
        t0 = now()
        if mock:
            return {"action": "return", "reason": "mock", "latency_s": 0.0, "model": "mock"}
        key = os.environ.get("ANTHROPIC_API_KEY")
        if not key:
            return {"action": "wait", "reason": "ANTHROPIC_API_KEY missing", "error": True}
        req = urllib.request.Request(
            "https://api.anthropic.com/v1/messages",
            data=json.dumps({"model": model, "max_tokens": 120, "messages": [{"role": "user", "content":
                LLM_PROMPT.format(signal=json.dumps(sig), state=json.dumps(summary))}]}).encode(),
            headers={"x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                text = json.loads(r.read())["content"][0]["text"]
            start, end = text.find("{"), text.rfind("}")
            out = json.loads(text[start:end + 1])
            action = out.get("action") if out.get("action") in ("return", "wait") else "wait"
            return {"action": action, "reason": str(out.get("reason", ""))[:200],
                    "latency_s": round(now() - t0, 3), "model": model}
        except Exception as e:  # el modelo decide o nadie decide
            return {"action": "wait", "reason": f"llm error: {type(e).__name__}", "error": True,
                    "latency_s": round(now() - t0, 3), "model": model}
    return decide


# ---------------------------------------------------------------------- bucle principal

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config")
    ap.add_argument("--time-scale", type=float, default=1.0)
    ap.add_argument("--llm-mock", action="store_true")
    ap.add_argument("--stop-after", type=float, default=None)
    a = ap.parse_args()

    cfg_path = Path(a.config).resolve()
    cfg = json.loads(cfg_path.read_text())
    state_dir = (cfg_path.parent / cfg.get("state_dir", "state")).resolve()
    state_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(state_dir, 0o700)
    meta_path = state_dir / "campaign.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {"started": now(), "config": cfg}
    meta_path.write_text(json.dumps(meta, indent=2))
    end = meta["started"] + cfg.get("duration_days", 14) * 86400 * a.time_scale
    stop = now() + a.stop_after if a.stop_after else None

    obs = Observatory(cfg["base"])
    log = open(state_dir / "actions.jsonl", "a", encoding="utf-8")
    controls = [Control(g, i, state_dir, obs, a.time_scale, log)
                for g in cfg["groups"] for i in range(g["n"])]
    llm = make_llm(cfg.get("llm_model", "claude-haiku-5-5"), a.llm_mock)
    print(f"{len(controls)} identidades; fin de campaña {iso(end)}; registro {state_dir / 'actions.jsonl'}", flush=True)

    while now() < end and (stop is None or now() < stop):
        c = min(controls, key=lambda x: x.next_poll)
        wait = c.next_poll - now()
        if wait > 0:
            time.sleep(min(wait, 30))
            continue
        try:
            c.poll(llm)
        except Exception as e:  # una caída de red no detiene la campaña
            c.record("error", error=f"{type(e).__name__}: {e}"[:300])
        c.schedule_next()
        time.sleep(1.2)  # holgura frente al límite de 30 escrituras por minuto
    print("campaña terminada", flush=True)


if __name__ == "__main__":
    main()
