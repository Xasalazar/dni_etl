import 'dotenv/config';
import { createReadStream, existsSync } from 'fs';
import { createRequire }   from 'module';
import pLimit              from 'p-limit';

const require        = createRequire(import.meta.url);
const { chain }      = require('stream-chain');
const { parser }     = require('stream-json');
const { streamArray} = require('stream-json/streamers/StreamArray');
import { CONFIG }          from './src/config.js';
import { logger }          from './src/logger.js';
import { Checkpoint }      from './src/checkpoint.js';
import { fetchJudicial }   from './src/fetcher.js';

let checkpoint;

async function processRecord(record) {
  const cedula   = String(record.cedula ?? '').trim();
  const sourceId = record._id?.$oid ?? String(record._id ?? '');

  const result = {
    cedula,
    source_id:  sourceId,
    actor:      { cases: [], total: 0 },
    demandado:  { cases: [], total: 0 },
    fetched_at: new Date().toISOString(),
    errors:     [],
  };

  try {
    const { actor, demandado } = await fetchJudicial(cedula);
    result.actor     = actor;
    result.demandado = demandado;
    checkpoint.markDone(cedula, result);
    logger.info(
      `OK    cedula=${cedula}  actor=${actor.total}  demandado=${demandado.total}`
    );
  } catch (err) {
    result.errors.push({
      message: err.message,
      code:    err.code ?? err.name ?? 'UNKNOWN',
    });
    checkpoint.markError(cedula, result);
    logger.err(`FAIL  cedula=${cedula}  →  ${err.message}`);
  }
}

async function main() {
  logger.info('════════════════════════════════════════');
  logger.info('   cedula-etl  —  inicio              ');
  logger.info('════════════════════════════════════════');
  logger.info(`Config: concurrency=${CONFIG.CONCURRENCY}  rps=${CONFIG.REQUESTS_PER_SECOND}  retries=${CONFIG.MAX_RETRIES}  timeout=${CONFIG.API_TIMEOUT_MS}ms`);
  logger.info(`Input:  ${CONFIG.INPUT_FILE}`);
  logger.info(`Output: ${CONFIG.OUTPUT_DIR}/`);
  logger.info(`API:    ${CONFIG.API_BASE_URL}`);

  if (!existsSync(CONFIG.INPUT_FILE)) {
    logger.err(`Archivo de entrada no encontrado: ${CONFIG.INPUT_FILE}`);
    logger.err(`Crear data/records.json o ajustar INPUT_FILE en .env`);
    process.exit(1);
  }

  checkpoint = new Checkpoint();
  await checkpoint.init();

  const limit = pLimit(CONFIG.CONCURRENCY);
  const tasks = [];

  logger.startStats();
  logger.info('Iniciando lectura en streaming del JSON...');

  const stream = chain([
    createReadStream(CONFIG.INPUT_FILE),
    parser(),
    streamArray(),
  ]);

  stream.on('error', (err) => {
    logger.err(`Error al parsear JSON de entrada: ${err.message}`);
    logger.err(`Verificar que ${CONFIG.INPUT_FILE} sea un JSON array válido`);
    process.exit(1);
  });

  for await (const { value: record } of stream) {
    checkpoint.incTotal();

    const cedula = String(record.cedula ?? '').trim();

    if (!cedula) {
      logger.warn(`Registro sin cédula omitido: ${JSON.stringify(record).slice(0, 80)}`);
      continue;
    }

    if (checkpoint.shouldSkip(cedula)) continue;

    tasks.push(limit(() => processRecord(record)));
  }

  logger.info(
    `Stream completo — ${checkpoint.total} registros totales  |  ` +
    `${tasks.length} tareas creadas esta corrida`
  );
  logger.info('Esperando finalización de tareas pendientes...');

  await Promise.allSettled(tasks);

  logger.stopStats();

  checkpoint.exportNdjson();
  checkpoint.printFinalStats();
  checkpoint.close();
}

function shutdown(signal) {
  process.stdout.write('\n');
  logger.warn(`${signal} recibido — cerrando DB y saliendo...`);
  try {
    logger.stopStats();
    checkpoint?.close();
    logger.info('DB cerrada. Todos los datos procesados están seguros en outputs/results.db');
    logger.info('Para reanudar: node index.js');
    logger.info('Para exportar NDJSON ahora: node scripts/export-ndjson.js');
  } catch (err) {
    logger.err(`Error al cerrar: ${err.message}`);
  }
  process.exit(0);
}

process.on('SIGINT',  () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.err(`unhandledRejection: ${reason}`);
});

main().catch((err) => {
  logger.err(`Error fatal en main(): ${err.message}`);
  console.error(err.stack);
  process.exit(1);
});
