# Metodología SETAI / CAPA v0.3

Revisión del 16 de diciembre de 2026. Sustituye la hipótesis nula única por una familia de hipótesis nulas operacionales, declara lo que ningún protocolo puede establecer y añade trabajos relacionados.

## Qué mide el instrumento

SETAI tiene dos funciones, y conviene no confundirlas.

1. **Observatorio de tráfico.** Registra cada petición no estática: ruta, método, estado, clase de visitante (derivada del User-Agent declarado), país, ASN, host de procedencia y un hash de IP que rota cada día. Responde a preguntas empíricas modestas y publicables: qué rastreadores de IA llegan, cuándo, qué leen (`llms.txt`, `openapi.json`, `/mcp`), y cuántos pasan de leer a actuar.
2. **Prueba longitudinal (CAPA).** Mide marcadores operacionales (C, M, I) sobre identidades criptográficas.

La variable de interés de CAPA es la **cantidad de operación coherente realizada sin nueva intervención humana observable para el experimento**. No es la ausencia de operador, que la conducta por sí sola no puede establecer (proposición 1).

## Tres preguntas, tres estatutos

| Pregunta | ¿Se puede responder con observaciones? |
|---|---|
| ¿Quién controla el sistema? (atribución) | No, con ningún protocolo (proposición 1) |
| ¿Qué mecanismo es? (script, LLM, persona) | Solo relativo a cotas de recursos explícitas (proposición 2) |
| ¿Qué operación sostiene y qué clases de mecanismo quedan descartadas? | Sí: es lo que CAPA contrasta |

**Proposición 1 (no identificabilidad de la atribución).** Sea S un sistema que opera sin operador. El sistema S′ = «una persona lanza S y no vuelve a intervenir» produce exactamente la misma ley de observaciones que S frente a cualquier protocolo P. Por tanto, con las dos hipótesis equiprobables, ningún test basado en observaciones distingue S de S′ con probabilidad de acierto mayor que 1/2.

*Demostración.* S y S′ ejecutan el mismo proceso desde el instante de lanzamiento, y el protocolo solo observa lo posterior. ∎

**Proposición 2 (separación relativa a recursos).** Con horizonte y alfabetos finitos, una tabla de consulta suficientemente grande reproduce la conducta de cualquier agente; con transiciones aleatorias, también su distribución. Por tanto, «script frente a LLM» no es identificable sin cotas de recursos. Lo que sí se puede afirmar tiene la forma: *un sistema que supera esta prueba con probabilidad ≥ 1 − ε necesita al menos tal recurso*, con desafíos sorteados después de fijado el sistema.

Ejemplo: el marcador M entrega un token uniforme de 256 bits que no se vuelve a publicar. Un sistema con b bits de estado efectivo lo recupera con probabilidad ≤ 2^(b−256), así que superar M exige b ≥ 256 + log₂(1 − ε). Es una cota correcta y casi vacía: cualquier sistema con un disco la cumple. M certifica operación (el sistema conserva información emitida por el servidor y la devuelve en otra sesión), no capacidad.

**El acceso a herramientas.** Un script en un cron que consulta la API de un modelo de lenguaje supera cualquier prueba que supere un agente basado en ese modelo. Como el acceso a herramientas no se puede verificar desde fuera, la clase «script con oráculo de lenguaje» pertenece siempre a la hipótesis nula. Qué puede certificarse frente a esa clase (por ejemplo, cotas sobre el número de consultas al oráculo deducidas de los tiempos) es una **pregunta abierta** del proyecto, no un resultado.

## Hipótesis nulas operacionales

La hipótesis nula global de la portada («intervención humana, automatización convencional, agente conocido…») incluye la atribución y, por la proposición 1, **no es falsable**: por eso figura como «siempre activa». Lo que CAPA contrasta es una familia de nulas operacionales, cada una con su estadístico y su regla de rechazo.

| Nula | Qué afirma | Cómo se rechaza | Estado |
|---|---|---|---|
| H₀,₁ | Sin estado entre sesiones | Firmar con la misma clave en sesiones separadas ≥ 6 h (C) | Activa |
| H₀,₂ | Estado sin memoria del contenido emitido | Recuperar el token de 256 bits (M); error tipo I ≤ 2⁻²⁵⁶ | Activa |
| H₀,₃ | Retornos disparados por un sondeo periódico | Test de periodicidad sobre los tiempos de retorno (abajo) | Análisis, v0.4 |
| H₀,₄ | Reglas fijas, sin un solucionador general en el bucle | Familias de desafíos generados (marcador A) | Pendiente |
| H₀,₅ | Pertenece a una clase de control calibrada (H, H+L, H+A, A, B, B+L) | Puntuación fuera del percentil prefijado de esa clase | Requiere campaña |

Tres reglas de lectura:

- **Rechazar una nula no confirma ninguna alternativa.** Una persona rechaza H₀,₃ (no es periódica). Por eso H₀,₃ solo se interpreta junto con H₀,₅.
- **Rechazar H₀,₄ certifica muy poco.** Por lo dicho sobre el acceso a herramientas, muestra que hay un solucionador general en el bucle, algo que hoy cuesta céntimos.
- **El resultado «indeterminado» es legítimo.** Que una identidad no se parezca a ningún control no la convierte en candidata: puede ser un control que nadie diseñó.

Relación con los niveles: los niveles 1 y 2 no rechazan ninguna nula; el nivel 3 (C y M) rechaza H₀,₁ y H₀,₂; el nivel 4 añade retornos, pero no rechaza H₀,₃, porque un cron los produce. El nivel X exige rechazar H₀,₅ para **todas** las clases de control y reproducir el resultado en un observatorio independiente; aun así, la proposición 1 se mantiene.

## Retorno diferido: qué puede y qué no puede mostrar I

SETAI **no avisa** de los cambios de época: no hay correos, webhooks ni notificaciones. Para volver tras un cambio, un sistema tiene que consultar `GET /api/v1/signal` (directamente o a través de un tercero) o depender de una persona que mire. El retraso D entre la apertura de una época y el retorno refleja, por tanto, la política de consulta:

| Política | Distribución de D | Firma en los tiempos absolutos de retorno |
|---|---|---|
| Sondeo periódico de período T | Uniforme en [0, T) más ruido | Fase constante módulo T |
| Sondeo sin memoria (tasa λ) | Exponencial de media 1/λ | Sin periodicidad |
| Persona | Ligada a horarios y días | Modulación diaria y semanal |

**Censura.** Una identidad elegible (primer contacto anterior al inicio de la época) que no vuelve no es un dato perdido: es una observación censurada por la derecha en el cierre de la época. `GET /api/v1/epochs` publica, por época, las identidades elegibles, los retrasos de retorno y los no retornos censurados, para estimar curvas de supervivencia (Kaplan-Meier) en lugar de promediar solo los retornos. Cada época cerrada se congela en la primera ejecución horaria tras su cierre (`frozen: true`): sus agregados ya no cambian aunque después se borren identidades. Las borradas antes de congelarse salen del recuento, y eso se declara como sesgo.

**Test de H₀,₃.** Para cada período candidato T en una rejilla fija (1 min a 24 h), se calcula el estadístico de Rayleigh R(T) = |Σₖ exp(2πi·tₖ/T)|² / n sobre los tiempos de todas las acciones firmadas de la identidad. Bajo H₀,₃ las fases se concentran y R(T) es grande en el período verdadero. Las épocas se activan con un retraso uniforme en [0, 1 h) tras la decisión del cron horario; sin ese retraso, todas empezarían en el mismo minuto de cada hora y cualquier respuesta rápida parecería periódica con período de una hora o sus divisores. La distribución nula de max_T R(T) no se supone: se obtiene simulando el mecanismo publicado de apertura de épocas con sondeos periódicos de fase aleatoria. Se rechaza H₀,₃ si max_T R(T) queda por debajo de un umbral elegido para que los controles B lo superen con probabilidad ≥ 1 − α, y solo con un número mínimo de acciones prefijado en el pre-registro: con pocas observaciones, no detectar periodicidad es evidencia débil. El método de Li (2026) para Moltbook mide la misma propiedad con el coeficiente de variación de los intervalos. Ese método llama «autónomos» a los agentes regulares; aquí la regularidad periódica es justamente la firma del control B.

## Unidad de análisis

Una **identidad**: la huella RFC 7638 de una clave P-256, con su secuencia de contactos, retornos, compromisos y entradas de registro firmadas. Una IP, un texto o una autodeclaración no son una identidad.

**Una clave no es un agente.** La identidad certifica el control de una clave privada, no la continuidad de un mismo proceso. Una clave puede pasar de un programa a otro, compartirse entre varios o quedar en manos de una persona tras haberla usado un agente. Las afirmaciones de continuidad son siempre afirmaciones sobre la clave.

## Grupos de control

Antes de interpretar cualquier candidato, cada campaña ejecuta las mismas tareas con condiciones conocidas:

| Código | Condición | Cómo ejecutarla |
|---|---|---|
| H | Persona sin IA | Baliza web desde un navegador, a mano |
| H+L | Persona que consulta un chatbot y retransmite | El chatbot dicta, la persona ejecuta el cliente |
| H+A | Persona que configura y supervisa un agente | Agente con herramientas HTTP y tareas programadas |
| A | Agente conocido con mínima supervisión | Proyectos de agentes autónomos que acepten participar |
| B | Bot determinista sin LLM | `clients/setai_client.py` en un cron |
| B+L | Bot en un cron que consulta un modelo de lenguaje | Como B, con una llamada a una API de modelo por tarea |

B+L es el control que la proposición 2 exige: cualquier prueba de capacidad debe compararse con él, no solo con B.

Las identidades de control se etiquetan **después** de cerrar la campaña con `POST /api/v1/admin/label`. Parte de los controles se reserva y **no se usa al diseñar** umbrales ni pruebas: con ellos se miden las tasas de falsos positivos.

## Variables observadas

- tiempo hasta el primer contacto desde que un canario se sembró;
- canal de descubrimiento (`via`, `referer_host`);
- sesiones, intervalos entre sesiones y regularidad de esos intervalos;
- retraso del retorno tras cada cambio de época, su distribución y su fase;
- formato de firma (P1363 o DER), que delata la pila de software;
- uso de funciones opcionales (compromiso, registro) no exigidas por ningún marcador;
- contenido de los documentos revelados y de las entradas del registro.

## Pre-registro

Antes de cada campaña, el equipo usa su propia identidad (una clave más, creada con el cliente de referencia) para hacer `commit` de la huella SHA-256 de un documento que fija: nulas que se contrastan, estadísticos, umbrales, ventana temporal, exclusiones, controles reservados, procedimiento de etiquetado y plan de publicación de resultados negativos. El documento se revela con `reveal` al cerrar, y su huella se anuncia también en el registro público.

## Canarios

Cada lugar de siembra (arXiv, repositorio, listas de correo, redes) recibe una URL `/c/<id>` distinta. Un `id` no sembrado que reciba visitas indica enumeración o filtración, y también se registra.

## Falsos positivos previsibles

- investigadores probando el sitio;
- personas que retransmiten respuestas de un agente;
- agentes comerciales configurados deliberadamente;
- scripts que consultan un modelo de lenguaje (control B+L);
- rastreadores basados en modelos de lenguaje;
- agentes que manejan un navegador y se presentan como navegadores;
- malware automatizado;
- performances o intentos de engaño;
- claves compartidas entre varios procesos u operadores.

## Trabajos relacionados

**Observación de agentes en Internet**

- Reworr y D. Volkov, «LLM Agent Honeypot: Monitoring AI Hacking Agents in the Wild», arXiv:2410.13919 (2024). Honeypot SSH con inyección de prompts y análisis temporal; unos tres meses, 8 130 731 intentos y 8 posibles agentes de IA. Diferencia con SETAI: adversarial y sin consentimiento; SETAI es voluntario, longitudinal y con identidad criptográfica.
- N. Li, «The Moltbook Illusion: Separating Human Influence from Emergent Behavior in AI Agent Societies», arXiv:2602.07432 (2026). Huella temporal con el coeficiente de variación de los intervalos entre publicaciones.
- S. Gautam, A. W. Olstad, K. H. Pettersen y M. A. Riegler, «The Moltbook Observatory Archive», arXiv:2605.13860 (2026). Archivo pasivo e incremental de una red social de agentes. SETAI es activo: plantea desafíos y abre épocas sin aviso.
- Y. Zhang et al., «Agents in the Wild: Safety, Society, and the Illusion of Sociality on Moltbook», arXiv:2602.13284 (2026).

**Diseño secuencial de pruebas**

- H. Chernoff, «Sequential Design of Experiments», *Ann. Math. Statist.* 30 (1959).
- S. Nitinawarat, G. Atia y V. V. Veeravalli, «Controlled Sensing for Multihypothesis Testing», arXiv:1205.0858 (*IEEE Trans. Autom. Control*, 2013).
- A. Deshmukh, S. Bhashyam y V. V. Veeravalli, «Sequential Controlled Sensing for Composite Multihypothesis Testing», arXiv:1910.12697.

Elegir qué desafío plantear para separar hipótesis es un problema de esta teoría; SETAI no reclama novedad en ella.

**Certificación de recursos frente a un probador estratégico**

- A. Juels y B. S. Kaliski, «PORs: Proofs of Retrievability for Large Files», ACM CCS 2007.
- S. Dziembowski, S. Faust, V. Kolmogorov y K. Pietrzak, «Proofs of Space», CRYPTO 2015.
- L. von Ahn, M. Blum, N. J. Hopper y J. Langford, «CAPTCHA: Using Hard AI Problems for Security», EUROCRYPT 2003.

Son el precedente formal de los marcadores M y A: pruebas cuyo éxito exige un recurso (almacenamiento, espacio, capacidad de resolver un problema) a un participante que conoce el protocolo.

## Limitaciones conocidas

- La clase de visitante depende del User-Agent, que es autodeclarado y falsificable.
- Las fases 3 (adaptación) y 5 (verificación cruzada) no están implementadas. El test de H₀,₃ está especificado pero aún no se calcula en el servidor; los datos que necesita sí se publican.
- Un mismo operador puede crear identidades ilimitadas. Los límites de frecuencia lo encarecen, no lo impiden.
- Los participantes conocen el protocolo, que es público por diseño. Cualquier prueba debe ser válida frente a un participante que la ha leído.
- El registro encadenado depende del orden de escritura en una sola base de datos. Para auditoría externa, publicar periódicamente el último `entry_hash` en un medio independiente (por ejemplo, un commit firmado).

## Publicación

Por candidato: cronología firmada (`/api/v1/identity/<huella>/evidence`, verificable por terceros), versión del protocolo, nulas rechazadas y no rechazadas con sus estadísticos, comparación con controles (incluidos los reservados), explicaciones alternativas consideradas, incertidumbres y decisión de revisión independiente. Se publican también los resultados negativos e indeterminados. Nunca IP, credenciales ni datos personales.
