# Prerregistro — Campaña piloto de calibración C1

**Estado:** borrador. Se congela al publicar su huella SHA-256 con `commit` (identidad del equipo) y en el registro público, **antes** de lanzar los controles. Se revela con `reveal` al cerrar la campaña.

## Pregunta

¿Permiten los tiempos de las acciones firmadas que ve el servidor distinguir políticas de consulta conocidas (periódica frente a Poisson, con la misma frecuencia media) y estimar su período? ¿Distinguen un script periódico de uno idéntico que consulta a un modelo de lenguaje antes de cada retorno?

## Instrumento congelado

- Servidor SETAI 0.3.3, Worker con huella SHA-256 `b049ed7de6a9d14a32dbb56df305e2a3d054567fc731a9122e7f2a6efe225e79` (bundle esbuild de `src/` en el commit de esta versión), migraciones 0001–0002.
- Ningún cambio de código durante la campaña. Si es imprescindible, la campaña se reinicia.

## Grupos (35 identidades, 14 días)

| Grupo | Política | Intervalo | n |
|---|---|---|---|
| B1a / B1b / B1c | Periódica, fase aleatoria | 15 min / 1 h / 6 h | 5 + 5 + 5 |
| B2a / B2b / B2c | Poisson | media 15 min / 1 h / 6 h | 5 + 5 + 5 |
| B+L | Periódica 1 h; un modelo de lenguaje decide cada retorno | 1 h | 5 |

Configuración exacta: `experiments/campaign.json`. Ejecutor: `experiments/controls/run_controls.py`. Las identidades no revelan su grupo en ninguna petición; se etiquetan al cerrar con `label_controls.py`.

## Datos

- **Del servidor:** tiempos de contactos, recuperaciones y retornos firmados (`/api/v1/identity/<huella>/evidence`, exportación de `evidence`), y supervivencia por época (`/api/v1/epochs`).
- **Verdad de referencia:** `state/actions.jsonl` del ejecutor (cada consulta con su instante). No se usa para clasificar, solo para validar.

Las lecturas de `/api/v1/signal` son anónimas: el servidor no sabe qué identidad consulta. Solo cuentan los tiempos de las acciones firmadas, unas 60–80 por identidad en 14 días (contactos cada ~6 h, recuperaciones y unos 11 retornos).

## Análisis primario

1. Para cada identidad, estadístico de Rayleigh R(T) = |Σₖ exp(2πi·tₖ/T)|² / n sobre los tiempos de sus acciones firmadas, en una rejilla de T entre 1 min y 24 h; estadístico S = max_T R(T) y período estimado T̂ = argmax.
2. Distribución nula de S bajo «sin periodicidad»: simulación del mecanismo publicado de épocas con sondeos Poisson de la misma tasa (10 000 réplicas).
3. **Resultado primario:** exactitud de clasificación periódica/Poisson por validación dejando fuera una identidad, con umbral sobre S fijado en los datos de entrenamiento. Se compara con el azar (50 %) mediante una prueba binomial exacta, α = 0,05.
4. **Secundario:** error relativo |T̂ − T| / T en los grupos periódicos.
5. **Predicción negativa registrada:** B+L y B1b **no** se distinguen por tiempos (exactitud esperada ≈ 50 %), salvo por la latencia del modelo (segundos). Si se distinguieran por otra vía, se investiga antes de interpretar.

## Supervivencia

Curvas de Kaplan-Meier del retraso de retorno por grupo, con los no retornos censurados al cierre de cada época. Comparación periódico frente a Poisson con prueba de rangos logarítmicos (log-rank), por pares de igual frecuencia.

## Exclusiones

- Identidades con más del 20 % de consultas fallidas (errores de red o HTTP 5xx en el registro del ejecutor).
- Épocas abiertas al cerrar la campaña: se analizan como censuradas.
- Ninguna otra exclusión.

## Lo que este piloto no puede mostrar

No dice nada sobre agentes desconocidos ni sobre autonomía: solo mide si el instrumento discrimina mecanismos conocidos. El tamaño (5 por grupo) es exploratorio, no procede de un cálculo de potencia. Todos los resultados se publican, incluidos los negativos.
