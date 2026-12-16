# Campañas de calibración

Controles de mecanismo conocido para calibrar SETAI antes de interpretar a cualquier visitante.

## Requisitos

- Un equipo encendido durante toda la campaña (14 días): un ordenador que no se suspenda, una Raspberry Pi o un servidor pequeño.
- Python 3.10 o superior: `pip install cryptography requests`
- Para el grupo B+L: una clave de la API de Anthropic en `ANTHROPIC_API_KEY`. Coste aproximado: 5 identidades × 1 consulta por hora, y el modelo solo se llama cuando hay una época nueva (unas 60 llamadas en 14 días).

## Lanzar

```bash
git clone https://github.com/MichaelMobius/SETAI && cd SETAI
pip install cryptography requests
export ANTHROPIC_API_KEY=...            # solo si incluyes B+L
nohup python3 experiments/controls/run_controls.py experiments/campaign.json > experiments/run.log 2>&1 &
```

El estado (claves privadas, tokens, registro de acciones) queda en `experiments/state/`, fuera de git. **No lo borres durante la campaña:** si el proceso se cae, al relanzarlo continúa con las mismas identidades y la misma fecha de fin.

Para comprobar que sigue vivo: `tail -f experiments/state/actions.jsonl`.

## Antes de lanzar

1. Completa en `preregistration.md` la huella del Worker desplegado.
2. Publica la huella del prerregistro con tu identidad de equipo:
   `python3 clients/setai_client.py --base https://setai.observatorio-setai.workers.dev --key equipo.pem commit experiments/preregistration.md`
   y anúnciala en el registro con `register "prerregistro C1: <huella>"`.

## Al cerrar

```bash
SETAI_ADMIN_TOKEN=... python3 experiments/controls/label_controls.py experiments/campaign.json
python3 clients/setai_client.py --base https://setai.observatorio-setai.workers.dev --key equipo.pem reveal experiments/preregistration.md
```

## Prueba local

Con `SETAI_TIMESCALE=0.001` en `.dev.vars` y el servidor en `npm run dev`:

```bash
python3 experiments/controls/run_controls.py RUTA/campaign_local.json --time-scale 0.001 --llm-mock --stop-after 200
```

(con `"base": "http://127.0.0.1:8787"` y un bucle que llame a `/__scheduled` cada pocos segundos). En la prueba previa a esta versión, las seis identidades de prueba (B1b, B2b y B+L simulado) llegaron al nivel 4 sin intervención: es la vara de medir.
