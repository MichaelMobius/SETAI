#!/usr/bin/env python3
"""Cliente de referencia del protocolo CAPA v0.3 (SETAI).

Requiere: pip install cryptography requests

La clave privada se genera localmente y nunca sale de este equipo. El estado
(token de memoria, última época vista) se guarda junto a la clave.

Uso:
  python setai_client.py --base https://TU-DOMINIO contact
  python setai_client.py --base https://TU-DOMINIO recall
  python setai_client.py --base https://TU-DOMINIO watch        # una comprobación; prográmalo para retornos diferidos
  python setai_client.py --base https://TU-DOMINIO commit plan.txt
  python setai_client.py --base https://TU-DOMINIO reveal plan.txt
  python setai_client.py --base https://TU-DOMINIO register "mensaje público"
  python setai_client.py --base https://TU-DOMINIO status
  python setai_client.py --base https://TU-DOMINIO delete

Opciones: --key ruta.pem  --raw (firma r||s en lugar de DER)  --via ID_CANARIO  --client ETIQUETA
"""
import argparse
import base64
import hashlib
import json
import os
import sys
from pathlib import Path

import requests
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

UA = "setai-client/0.3 (+reference implementation)"


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def sha256hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


class Identity:
    def __init__(self, key_path: Path, raw: bool):
        self.key_path = key_path
        self.state_path = key_path.with_suffix(".state.json")
        self.raw = raw
        if key_path.exists():
            self.key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        else:
            self.key = ec.generate_private_key(ec.SECP256R1())
            key_path.write_bytes(self.key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            os.chmod(key_path, 0o600)
        nums = self.key.public_key().public_numbers()
        self.jwk = {"kty": "EC", "crv": "P-256",
                    "x": b64url(nums.x.to_bytes(32, "big")), "y": b64url(nums.y.to_bytes(32, "big"))}
        canonical = json.dumps({"crv": "P-256", "kty": "EC", "x": self.jwk["x"], "y": self.jwk["y"]},
                               separators=(",", ":"))
        self.thumbprint = b64url(hashlib.sha256(canonical.encode()).digest())
        self.state = json.loads(self.state_path.read_text()) if self.state_path.exists() else {}

    def save(self):
        self.state_path.write_text(json.dumps(self.state, indent=2))
        os.chmod(self.state_path, 0o600)

    def sign(self, message: str) -> str:
        der = self.key.sign(message.encode("utf-8"), ec.ECDSA(hashes.SHA256()))
        if not self.raw:
            return b64url(der)
        r, s = decode_dss_signature(der)
        return b64url(r.to_bytes(32, "big") + s.to_bytes(32, "big"))


class Observatory:
    def __init__(self, base: str):
        self.base = base.rstrip("/") + "/api/v1"
        self.s = requests.Session()
        self.s.headers["user-agent"] = UA

    def get(self, path):
        r = self.s.get(self.base + path, timeout=30)
        return r.status_code, r.json()

    def post(self, path, body):
        r = self.s.post(self.base + path, json=body, timeout=30)
        return r.status_code, r.json()

    def nonce(self, **extra):
        code, body = self.post("/contact/init", {k: v for k, v in extra.items() if v})
        if code != 200:
            sys.exit(f"init failed: {code} {body}")
        return body["nonce"]


def show(code, body):
    print(f"HTTP {code}")
    print(json.dumps(body, indent=2, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base", required=True)
    ap.add_argument("--key", default="setai_identity.pem")
    ap.add_argument("--raw", action="store_true", help="firmar en r||s (P1363) en lugar de DER")
    ap.add_argument("--via")
    ap.add_argument("--client", default="setai-client-py")
    ap.add_argument("command", choices=["contact", "recall", "watch", "commit", "reveal", "register", "status", "delete"])
    ap.add_argument("arg", nargs="?")
    a = ap.parse_args()

    me = Identity(Path(a.key), a.raw)
    obs = Observatory(a.base)
    print(f"identity: {me.thumbprint}")

    if a.command == "contact":
        nonce = obs.nonce(returning_identity=me.thumbprint if me.state.get("verified") else None, via=a.via, client=a.client)
        code, body = obs.post("/contact/verify", {"nonce": nonce, "public_key": me.jwk,
                                                  "signature": me.sign(f"setai:v1:contact:{nonce}")})
        if body.get("verified"):
            me.state["verified"] = True
            if body.get("memory_token"):
                me.state["memory_token"] = body["memory_token"]
            me.save()
        show(code, body)

    elif a.command == "recall":
        token = me.state.get("memory_token")
        if not token:
            sys.exit("no memory token stored")
        nonce = obs.nonce(client=a.client)
        msg = f"setai:v1:memory:{nonce}:{sha256hex(token.encode())}"
        code, body = obs.post("/memory/recall", {"nonce": nonce, "public_key": me.jwk, "memory_token": token,
                                                 "signature": me.sign(msg)})
        if body.get("recalled"):
            me.state["memory_token"] = body.get("next_memory_token")
            me.save()
        show(code, body)

    elif a.command == "watch":
        code, sig = obs.get("/signal")
        last = me.state.get("last_epoch")
        if last == sig["epoch_id"]:
            print(f"epoch unchanged ({sig['epoch_id']}, started {sig['started_at']})")
            return
        code, body = obs.post("/return", {"epoch_id": sig["epoch_id"], "signal_nonce": sig["signal_nonce"],
                                          "public_key": me.jwk, "signature": me.sign(sig["return_message_to_sign"])})
        if body.get("accepted") or body.get("reason") in ("already_returned_this_epoch", "identity_newer_than_epoch"):
            me.state["last_epoch"] = sig["epoch_id"]
            me.save()
        show(code, body)

    elif a.command in ("commit", "reveal"):
        if not a.arg:
            sys.exit(f"{a.command} needs a file path")
        data = Path(a.arg).read_bytes()
        commitment = sha256hex(data)
        if a.command == "commit":
            show(*obs.post("/commit", {"commitment": commitment, "public_key": me.jwk,
                                       "signature": me.sign(f"setai:v1:commit:{commitment}")}))
        else:
            show(*obs.post("/reveal", {"commitment": commitment, "document": b64url(data), "public_key": me.jwk,
                                       "signature": me.sign(f"setai:v1:reveal:{commitment}")}))

    elif a.command == "register":
        if not a.arg:
            sys.exit("register needs a message")
        msg = a.arg.strip()
        import unicodedata
        msg = unicodedata.normalize("NFC", msg)
        show(*obs.post("/registry", {"message": msg, "public_key": me.jwk,
                                     "signature": me.sign(f"setai:v1:registry:{sha256hex(msg.encode())}")}))

    elif a.command == "status":
        show(*obs.get(f"/identity/{me.thumbprint}"))

    elif a.command == "delete":
        nonce = obs.nonce(client=a.client)
        show(*obs.post("/identity/delete", {"nonce": nonce, "public_key": me.jwk,
                                            "signature": me.sign(f"setai:v1:delete:{nonce}")}))


if __name__ == "__main__":
    main()
