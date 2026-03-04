# cedula-etl

ETL de cédulas contra una fuente autorizada vía API HTTP.
Procesa archivos JSON de hasta 100k+ registros con concurrencia controlada, rate limiting, reintentos y checkpoint para reanudación.

---

## Requisitos

- **Node.js ≥ 20** (usa `fetch` global vía undici, ESM nativo, `for await`)
- npm / pnpm / yarn

---

## Instalación

```bash
npm install
cp .env.example .env
# Editar .env con la URL real de la API y ajustar parámetros
```

---

## Estructura de entrada

El archivo JSON de entrada debe ser un array:

```json
[
  { "_id": { "$oid": "661431c887e5a73e68473361" }, "cedula": "0100163500" },
  { "_id": { "$oid": "661431c887e5a73e68473362" }, "cedula": "0100163501" }
]
```

Colocar en `data/records.json` (o ajustar `INPUT_FILE` en `.env`).

---

## Ejecución

```bash
# Primera ejecución
node index.js

# Reanudar tras interrupción (Ctrl+C / crash) — automático
node index.js
```

Para detener de forma segura: `Ctrl+C` guarda el checkpoint antes de salir.

---

## Salidas

```
outputs/
├── results.db        # SQLite (checkpoint + resultados)
├── results.db-wal    # Write-ahead log (SQLite)
├── results.db-shm    # Shared memory (SQLite)
└── results.ndjson    # Un JSON por línea — resultado por cédula (export final)
```

### Esquema de resultado (`results.ndjson`)

```json
{
  "cedula":     "0100163500",
  "source_id":  "661431c887e5a73e68473361",
  "actor":      { "cases": [...], "total": 2 },
  "demandado":  { "cases": [...], "total": 0 },
  "fetched_at": "2026-03-04T12:00:00.000Z",
  "errors":     []
}
```

Si hubo error irrecuperable, `errors` contiene el detalle y `cases` queda vacío.
La cédula se marca como procesada en SQLite para no reintentarse en la próxima corrida.

---

## Variables de entorno

| Variable              | Default                       | Descripción                                          |
|-----------------------|-------------------------------|------------------------------------------------------|
| `INPUT_FILE`          | `data/records.json`           | Ruta al JSON de entrada                              |
| `OUTPUT_DIR`          | `outputs`                     | Carpeta de resultados y checkpoint                   |
| `API_BASE_URL`        | `https://api.ejemplo.local`   | URL base de la API autorizada (sin `/` final)        |
| `API_TIMEOUT_MS`      | `30000`                       | Timeout por petición HTTP (ms)                       |
| `CONCURRENCY`         | `10`                          | Cédulas procesadas en paralelo                       |
| `REQUESTS_PER_SECOND` | `10`                          | Peticiones HTTP/segundo (global entre todos workers) |
| `MAX_RETRIES`         | `5`                           | Reintentos por petición (429 / 5xx / timeout)        |
| `RETRY_BASE_DELAY_MS` | `1000`                        | Delay base del backoff exponencial (ms)              |
| `RETRY_MAX_DELAY_MS`  | `30000`                       | Delay máximo entre reintentos (ms)                   |
| `LOG_INTERVAL_MS`     | `5000`                        | Intervalo entre reportes de estadísticas (ms)        |

---

## Adaptar a la API real

En `src/fetcher.js`, función `normalizeRole()`:
Ajustar cómo se extrae el array de casos según el formato real de la respuesta:

```js
// Ejemplo si la API devuelve { juicios: [...] }
const cases = raw.juicios ?? [];
```

---

## Decisiones de arquitectura

### Streaming del JSON de entrada

`stream-json` + `StreamArray` parsea el array elemento a elemento sin cargar todo en RAM.
Con 100k registros de ~50 bytes c/u = 5 MB; con documentos más grandes el streaming es crítico.

**Alternativa recomendada**: convertir previamente a NDJSON con `jq`:
```bash
jq -c '.[]' records.json > records.ndjson
```
Y ajustar el parser a `readline`. Esto es ligeramente más rápido y más robusto.

### Concurrencia con p-limit

`p-limit(N)` garantiza que no más de N tareas corran simultáneamente.
Las demás quedan en la queue interna de p-limit con footprint mínimo (solo referencias a funciones).
El `for await` del stream y los workers corren concurrentemente: mientras se leen registros del disco, los workers ya están haciendo peticiones HTTP.

### Rate limiting con Token Bucket

Un token bucket global (compartido entre todos los workers) controla la tasa de peticiones HTTP.
Ventajas sobre un `sleep` fijo:
- Permite pequeños bursts (capacidad = 1 segundo de acumulación).
- No penaliza workers lentos: si un worker tardó más de lo normal, el token ya se acumuló.
- Distribuye la carga uniformemente en el tiempo.

### Backoff exponencial + jitter

Para 429 / 5xx / timeouts:
`delay = jitter(base × 2^attempt)` con `jitter(x) = x × random(0.5, 1.0)`
El jitter previene el **thundering herd**: si N workers fallan al mismo tiempo, no reintentarán exactamente en el mismo instante, evitando nuevas ráfagas sobre la API.

### Checkpoint / reanudación

- **SQLite** (`results.db`): checkpoint y resultados. Cada cédula se persiste con un INSERT atómico. Al reanudar se cargan las cédulas ya procesadas en un Set en RAM.
- **results.ndjson**: se genera al final del run (o con `node scripts/export-ndjson.js`) desde SQLite; es la salida entregable.
