#!/usr/bin/env python3
"""Etiqueta las identidades de control al CERRAR la campaña (no antes: el análisis debe ser ciego al grupo).

Uso:
  SETAI_ADMIN_TOKEN=... python experiments/controls/label_controls.py experiments/campaign.json [--dry-run]
"""
import argparse
import json
import os
import sys
from pathlib import Path

import requests


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("config")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    cfg_path = Path(a.config).resolve()
    cfg = json.loads(cfg_path.read_text())
    state_dir = (cfg_path.parent / cfg.get("state_dir", "state")).resolve()
    token = os.environ.get("SETAI_ADMIN_TOKEN")
    if not token and not a.dry_run:
        sys.exit("Falta SETAI_ADMIN_TOKEN")
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "clients"))
    from setai_client import Identity
    for pem in sorted(state_dir.glob("*.pem")):
        me = Identity(pem, raw=False)
        group = me.state.get("group")
        if not group or not me.state.get("verified"):
            continue
        if a.dry_run:
            print(group, me.thumbprint)
            continue
        r = requests.post(cfg["base"].rstrip("/") + "/api/v1/admin/label", timeout=30,
                          headers={"authorization": f"Bearer {token}"},
                          json={"identity": me.thumbprint, "group": group})
        print(group, me.thumbprint, r.status_code, r.json().get("updated"))


if __name__ == "__main__":
    main()
