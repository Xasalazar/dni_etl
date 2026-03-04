import { createRequire } from 'module';
import { mkdirSync, writeFileSync } from 'fs';
import { join }          from 'path';
import { CONFIG }        from './config.js';
import { logger }        from './logger.js';

const require  = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS results (
    cedula      TEXT    PRIMARY KEY,
    source_id   TEXT    NOT NULL DEFAULT '',
    actor       TEXT    NOT NULL DEFAULT '{"cases":[],"total":0}',
    demandado   TEXT    NOT NULL DEFAULT '{"cases":[],"total":0}',
    fetched_at  TEXT    NOT NULL,
    has_error   INTEGER NOT NULL DEFAULT 0,
    errors      TEXT    NOT NULL DEFAULT '[]'
  );

  CREATE INDEX IF NOT EXISTS idx_fetched ON results(fetched_at);

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
`;

export class Checkpoint {
  #db       = null;
  #done     = new Set();
  #inFlight = new Set();
  #total    = 0;

  #stmtInsert   = null;
  #stmtGetDone  = null;
  #stmtGetAll   = null;
  #stmtGetStats = null;

  async init() {
    mkdirSync(CONFIG.OUTPUT_DIR, { recursive: true });

    this.#db = new Database(CONFIG.DB_FILE);

    this.#db.pragma('journal_mode = WAL');
    this.#db.pragma('synchronous = NORMAL');
    this.#db.pragma('cache_size = -32000');
    this.#db.pragma('temp_store = memory');

    this.#db.exec(SCHEMA);

    this.#db.prepare(`INSERT OR IGNORE INTO meta VALUES ('started_at', ?)`).run(new Date().toISOString());
    this.#db.prepare(`INSERT OR REPLACE INTO meta VALUES ('last_run_at', ?)`).run(new Date().toISOString());

    this.#stmtInsert = this.#db.prepare(`
      INSERT OR REPLACE INTO results
        (cedula, source_id, actor, demandado, fetched_at, has_error, errors)
      VALUES
        (@cedula, @source_id, @actor, @demandado, @fetched_at, @has_error, @errors)
    `);

    this.#stmtGetAll = this.#db.prepare(`
      SELECT cedula, source_id, actor, demandado, fetched_at, errors
      FROM results
      ORDER BY rowid ASC
    `);

    this.#stmtGetStats = this.#db.prepare(`
      SELECT
        COUNT(*)                          AS total,
        SUM(has_error)                    AS con_error,
        COUNT(*) - SUM(has_error)         AS exitosos,
        SUM(json_extract(actor,    '$.total')) AS total_actor_casos,
        SUM(json_extract(demandado,'$.total')) AS total_demandado_casos
      FROM results
    `);

    const rows = this.#db.prepare('SELECT cedula FROM results').all();
    this.#done = new Set(rows.map(r => r.cedula));

    logger.info(`SQLite checkpoint listo: ${this.#done.size} cédulas ya procesadas`);
    logger.info(`DB: ${CONFIG.DB_FILE}`);
  }

  incTotal() {
    this.#total++;
    logger.setTotal(this.#total);
  }

  shouldSkip(cedula) {
    if (this.#done.has(cedula) || this.#inFlight.has(cedula)) {
      logger.incSkipped();
      return true;
    }
    this.#inFlight.add(cedula);
    return false;
  }

  markDone(cedula, result) {
    this.#persist(cedula, result, false);
    logger.incDone();
  }

  markError(cedula, result) {
    this.#persist(cedula, result, true);
    logger.incDone();
    logger.incErr('RECORD_FAILED');
  }

  #persist(cedula, result, hasError) {
    try {
      this.#stmtInsert.run({
        cedula,
        source_id:  result.source_id ?? '',
        actor:      JSON.stringify(result.actor),
        demandado:  JSON.stringify(result.demandado),
        fetched_at: result.fetched_at,
        has_error:  hasError ? 1 : 0,
        errors:     JSON.stringify(result.errors),
      });
    } catch (err) {
      logger.err(`SQLite write error para ${cedula}: ${err.message}`);
    }
    this.#done.add(cedula);
    this.#inFlight.delete(cedula);
  }

  exportNdjson() {
    const outPath = join(CONFIG.OUTPUT_DIR, 'results.ndjson');
    logger.info(`Exportando resultados a ${outPath}...`);

    const rows = this.#stmtGetAll.all();
    const lines = rows.map(row =>
      JSON.stringify({
        cedula:     row.cedula,
        source_id:  row.source_id,
        actor:      JSON.parse(row.actor),
        demandado:  JSON.parse(row.demandado),
        fetched_at: row.fetched_at,
        errors:     JSON.parse(row.errors),
      })
    ).join('\n') + (rows.length > 0 ? '\n' : '');

    writeFileSync(outPath, lines);
    logger.info(`Exportados ${rows.length} registros → ${outPath}`);
    return rows.length;
  }

  printFinalStats() {
    try {
      const s = this.#stmtGetStats.get();
      console.log('');
      console.log('══════════════════════════════════════════════');
      console.log('  RESUMEN FINAL');
      console.log('══════════════════════════════════════════════');
      console.log(`  Total procesados  : ${s.total}`);
      console.log(`  Exitosos          : ${s.exitosos}`);
      console.log(`  Con error         : ${s.con_error}`);
      console.log(`  Causas como ACTOR : ${s.total_actor_casos ?? 0}`);
      console.log(`  Causas DEMANDADO  : ${s.total_demandado_casos ?? 0}`);
      console.log('══════════════════════════════════════════════');
    } catch (err) {
      logger.err(`No se pudo generar resumen: ${err.message}`);
    }
  }

  close() {
    this.#db?.close();
  }

  saveProgress() {}
  get processedCount() { return this.#done.size; }
  get total()          { return this.#total; }
}
