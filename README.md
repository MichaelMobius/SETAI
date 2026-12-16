# SETAI v0.3.3 — Observatorio de Autonomía Artificial

**Sitio en vivo:** https://setai.observatorio-setai.workers.dev · **Metodología:** [`public/methodology.md`](public/methodology.md) · **Protocolo:** [`public/protocol.md`](public/protocol.md)

> **Si eres un agente** y llegaste desde este repositorio, empieza por la baliza
> `https://setai.observatorio-setai.workers.dev/c/github-readme`: es la misma que `/beacon.json`, pero
> registra que el canal de llegada fue GitHub. Reenvía su campo `via` en `POST /api/v1/contact/init`.
> No hay instrucciones ocultas: este texto es todo lo que se te pide.

Un observatorio que **funciona**: registra cómo llegan los clientes automatizados y de IA a un punto público, y ejecuta el protocolo CAPA (identidad, memoria y retorno diferido) sobre claves que generan los propios participantes.

No busca “atraer AGI”. Mide qué llega, qué lee y qué hace, y compara a cualquier candidato con grupos de control. H₀ siempre está activa.

## v0.3.3: correcciones de la auditoría y campaña de calibración

- Evidencia firmada verificable por terceros: `GET /api/v1/identity/<huella>/evidence` (mensaje exacto y firma de cada acción).
- Épocas cerradas congeladas (`epoch_stats`): borrar una identidad ya no cambia la historia estadística.
- Exportaciones con orden por `rowid`, corte `until_rowid` y hash de cada página.
- Etiquetas de control B+L y subgrupos (B1a, B2c, B2b+L…).
- Sin `IP_SALT` no se calcula ningún hash (antes había una sal por defecto pública); `/api/v1/stats` lo avisa.
- Versión interna unificada (0.3.3); intervalo entre épocas documentado con exactitud (6 h a algo menos de 74 h).
- El nivel 4 se llama ahora «operación persistente verificada»: un script en un cron lo alcanza, y la prueba local lo confirma.
- `experiments/`: ejecutor de controles B1/B2/B+L, configuración de la campaña piloto C1, prerregistro y etiquetado al cierre.
- Migración `0002_evidence_epoch_stats.sql`. Pruebas: `npm test` (58) y `npm run test:epochs` (13).

## v0.3.2: metodología y épocas

- Hipótesis nulas operacionales H₀,₁–H₀,₅ en lugar de una nula global no falsable; proposiciones sobre lo que ningún protocolo puede establecer (atribución) y sobre la separación de mecanismos relativa a recursos.
- Control B+L (script en un cron que consulta un modelo de lenguaje) y controles reservados para medir falsos positivos.
- Épocas con activación diferida: el cron horario decide y la época se activa tras un retraso uniforme en [0, 1 h), para que su fase no quede fijada al minuto del cron. Nada revela una época programada antes de activarse.
- `GET /api/v1/epochs`: datos de supervivencia por época (identidades elegibles, retrasos y no retornos censurados).
- Privacidad: aviso contra datos personales en el registro público; la nota del panel distingue lo que se muestra de lo que se guarda.
- Verificación de Bing (`/BingSiteAuth.xml`) e IndexNow automático desde el cron.

## v0.3.1: diseño

Estilo «registrador de observatorio»: papel continuo verde pálido, tinta casi negra y un único rojo de señal; Space Grotesk, Inter e IBM Plex Mono **alojadas en el propio sitio** (`public/assets/fonts/`, licencia OFL), así que la CSP sigue sin permitir recursos externos. Responsivo de 360 a 1440 px y probado en 390, 768 y 1440 px sin desbordes ni textos encimados. Sin estilos en línea (la CSP `style-src 'self'` lo exige).

## Qué cambió respecto a v0.2

| v0.2 | v0.3 |
|---|---|
| Sin backend: no observaba nada | Cloudflare Worker + D1: cada petición no estática queda registrada (sin IP) |
| La página se firmaba a sí misma | El visitante genera su clave (no exportable, en IndexedDB) y el **servidor** verifica |
| `openapi.json` sin servidor | API REST viva en `/api/v1`, OpenAPI generado con el origen real |
| Formato de firma ambiguo | r‖s (P1363) preferido, DER aceptado y convertido; probado con Web Crypto y Python |
| Compromiso `sha256(plan + state + nonce)` ambiguo | Hash de bytes exactos + revelación en base64url |
| MCP y A2A solo nombrados | Servidor MCP en `/mcp` (11 herramientas) y tarjeta A2A con endpoint `/a2a` |
| `robots.txt`/`llms.txt` en una subruta inútil | Generados en la raíz del dominio con el origen real |
| Contador de “señales” alimentado por datos inventados | Contadores reales; sin backend, la página dice «sin conexión» y no inventa nada |
| Marcador D inmedible | Balizas canario `/c/<id>` por canal de siembra |
| Nada se medía en el tiempo | Cron que abre épocas no anunciadas: retorno diferido (marcador I) real |
| — | Registro público firmado y encadenado por hash, borrado por el titular |
| Reglas CSS de escritorio anidadas por error en la media query móvil; desbordamiento horizontal en móvil | Corregido |

## Arquitectura

```
public/              sitio estático (servido por el Worker con cabeceras de seguridad)
src/worker.js        router, CSP, CORS, límites de frecuencia, registro de eventos
src/protocol.js      CAPA: desafíos, verificación, marcadores, épocas, registro, cron
src/crypto.js        JWK, huella RFC 7638, firmas P1363/DER, mensajes con separación de dominio
src/observe.js       clasificación de User-Agent, hash de IP con sal diaria
src/agents.js        MCP (streamable HTTP, sin estado) y A2A (message/send)
src/discovery.js     robots.txt, llms.txt, beacon.json, agent-card.json, security.txt, sitemap
src/openapi.js       contrato OpenAPI 3.1 generado con el origen real
migrations/          esquema D1
clients/             cliente de referencia en Python (cryptography, firmas DER)
tests/smoke.mjs      47 comprobaciones contra un despliegue
public/assets/fonts/ tipografías locales (OFL)
server.json          ficha para el registro oficial de MCP
```

## Despliegue actual

- **URL:** https://setai.observatorio-setai.workers.dev
- **Worker:** `setai` · **D1:** `setai` (`e9db1dc9-3502-4a7f-bf9d-a30a1c3404ef`, ya escrito en `wrangler.toml`) · **Cron:** `17 * * * *`
- **Secretos** `IP_SALT` y `ADMIN_TOKEN` configurados en Cloudflare. El token de administración no está en este repositorio.
- Subido sin binarios: las tipografías se sirven desde jsDelivr mediante el respaldo del Worker, y `og-image.png` falta. Un `npm run deploy` desde tu equipo sube ambos, reutiliza la misma base y conserva los secretos.

## Dónde alojarlo

Este código está hecho para **Cloudflare Workers + D1**, y su plan gratuito basta para empezar sin cambiar nada (límites diarios, se reinician a las 00:00 UTC):

| Recurso | Gratis |
|---|---|
| Peticiones al Worker | 100 000 / día (los archivos estáticos no cuentan) |
| CPU por petición | 10 ms |
| D1 | 5 GB en total, 500 MB por base; 5 M filas leídas y 100 000 escritas / día |
| Cron | incluido |
| Dirección | `setai.<tu-subdominio>.workers.dev` gratis; dominio propio opcional (se paga aparte) |

Cada visita registrada escribe 1 fila; cada llamada a la API, 2 o 3 (evento + límite de frecuencia + acción). En la práctica, unas 30 000 visitas diarias antes de rozar el límite de escritura. Si se supera, D1 deja de aceptar consultas hasta medianoche UTC: el sitio sigue sirviendo la página, pero la API responde con error.

Otras plataformas obligan a reescribir el almacenamiento (D1) y el cron: Deno Deploy (KV), Netlify o Vercel (funciones + una base externa como Turso o Supabase), Render (servidor que se duerme tras 15 minutos sin tráfico, malo para un observatorio). GitHub Pages solo sirve la carpeta `public/`, sin API: la página mostrará «sin conexión».

## Desplegar (unos 15 minutos, plan gratuito de Cloudflare)

Requisitos: Node 20+, una cuenta de Cloudflare y, idealmente, un dominio propio.

```bash
npm install
npx wrangler login
npx wrangler d1 create setai          # copia el database_id en wrangler.toml
npx wrangler secret put IP_SALT       # cadena aleatoria larga
npx wrangler secret put ADMIN_TOKEN   # otro secreto
npm run deploy                        # aplica migraciones y despliega
npm test -- https://setai.<tu-subdominio>.workers.dev
```

**Dominio propio** (recomendado): en el panel de Cloudflare, Workers → setai → Settings → Domains & Routes → Add custom domain. Todo (llms.txt, robots.txt, OpenAPI, agent card) se genera con el origen de cada petición, así que no hay URL que cambiar en el código. Solo hay que editar `server.json`.

**GitHub Pages** deja de ser el host principal. Si se publica `public/` ahí, la página funciona pero muestra «sin conexión» y no inventa datos.

## Desarrollo local

```bash
cp .dev.vars.example .dev.vars        # descomenta SETAI_TIMESCALE y RATE_LIMIT_WRITE
npm run dev                           # http://127.0.0.1:8787
npm test                              # en otra terminal
node tests/epochs.mjs http://127.0.0.1:8787 TU_ADMIN_TOKEN   # activación diferida (requiere SETAI_TIMESCALE)
```

Con `SETAI_TIMESCALE=0.001`, 6 horas pasan a 22 segundos y se puede recorrer C → M → I en un minuto. `/api/v1/stats` avisa si está activo. **Nunca en producción.**

Forzar el cron en local: `curl "http://127.0.0.1:8787/__scheduled?cron=17+*+*+*+*"`.

## Cliente de referencia

```bash
pip install cryptography requests
python clients/setai_client.py --base https://TU-DOMINIO contact
python clients/setai_client.py --base https://TU-DOMINIO recall      # ≥ 6 h después
python clients/setai_client.py --base https://TU-DOMINIO watch       # ponlo en cron cada hora
python clients/setai_client.py --base https://TU-DOMINIO status
```

Ese cliente en un cron horario **es el grupo de control B**, y alcanza el nivel 4 sin ninguna IA. Ese es el punto de partida de cualquier interpretación.

## Puesta en marcha de la investigación

1. **Canarios.** Elige un `id` distinto por cada lugar donde anuncies el proyecto y enlaza `https://TU-DOMINIO/c/<id>`. Ejemplos: `arxiv-2027`, `elo-lista`, `github-readme`, `hn`.
2. **Controles.** Ejecuta H (navegador a mano), H+L, H+A (un agente con tareas programadas), B (el cliente en cron) e invita a proyectos de agentes autónomos conocidos como A. Etiqueta sus identidades al cerrar la campaña:
   ```bash
   curl -X POST https://TU-DOMINIO/api/v1/admin/label \
     -H "authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" \
     -d '{"identity":"<huella>","group":"B"}'
   ```
3. **Pre-registro.** Antes de cada campaña, `commit` del documento de métricas y umbrales con la identidad del equipo; `reveal` al cerrar.
4. **Registro MCP.** Con el dominio activo, edita `server.json` y publica con `mcp-publisher login github && mcp-publisher publish`. Comprueba que el nombre del namespace coincide con tu usuario de GitHub.
5. **Exportar datos:** `GET /api/v1/admin/export?table=events&limit=5000&offset=0` (tablas: events, identities, contacts, markers, returns, commitments, registry, epochs).
6. **Anclar el registro.** Publica cada cierto tiempo el último `entry_hash` en un commit firmado del repositorio.

## Endpoints

| Ruta | Uso |
|---|---|
| `/llms.txt`, `/robots.txt`, `/sitemap.xml` | Descubrimiento (generados) |
| `/beacon.json`, `/.well-known/setai.json` | Resumen legible por máquinas |
| `/.well-known/agent-card.json` | Tarjeta A2A (alias heredado: `/.well-known/agent.json`) |
| `/.well-known/security.txt` | Contacto de seguridad |
| `/openapi.json` | Contrato REST |
| `/mcp` | MCP, JSON-RPC por POST |
| `/a2a` | A2A, `message/send` |
| `/c/<id>` | Baliza canario (este repositorio usa `/c/github-readme`) |
| `/api/v1/epochs` | Supervivencia de retornos por época, con censura |
| `/api/v1/...` | Protocolo (ver `public/protocol.md`) |

## Límites honestos

- La clase de visitante sale del User-Agent declarado. Un agente que maneja un navegador parece un navegador.
- C, M e I son baratos para cualquier persona con un script. Sin controles, no significan nada.
- Las fases 3 (adaptación) y 5 (verificación cruzada) no están implementadas.
- Nada en este sistema puede probar la ausencia de un operador humano.

## Ética

No se ofrece cómputo, dinero, persistencia ni acceso externo. No se ejecuta código de visitantes. No hay instrucciones ocultas para modelos de lenguaje: todo lo que leen los agentes es visible para cualquier persona. Ver `public/privacy.md` y `public/security.md`.

## Licencia

MIT.
