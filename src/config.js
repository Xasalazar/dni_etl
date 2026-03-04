import 'dotenv/config';

export const CONFIG = Object.freeze({
  INPUT_FILE: process.env.INPUT_FILE ?? 'data/records.json',
  OUTPUT_DIR: process.env.OUTPUT_DIR ?? 'outputs',
  DB_FILE: process.env.DB_FILE ?? 'outputs/results.db',

  API_BASE_URL: process.env.API_BASE_URL ?? 'https://api.funcionjudicial.gob.ec',
  API_TIMEOUT_MS: Number(process.env.API_TIMEOUT_MS ?? 30_000),
  PAGE_SIZE: Number(process.env.PAGE_SIZE ?? 100),

  CONCURRENCY: Number(process.env.CONCURRENCY ?? 15),
  REQUESTS_PER_SECOND: Number(process.env.REQUESTS_PER_SECOND ?? 15),

  MAX_RETRIES: Number(process.env.MAX_RETRIES ?? 5),
  RETRY_BASE_DELAY_MS: Number(process.env.RETRY_BASE_DELAY_MS ?? 1_000),
  RETRY_MAX_DELAY_MS: Number(process.env.RETRY_MAX_DELAY_MS ?? 30_000),

  LOG_INTERVAL_MS: Number(process.env.LOG_INTERVAL_MS ?? 5_000),
});
