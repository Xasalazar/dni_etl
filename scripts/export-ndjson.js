import 'dotenv/config';
import { createRequire } from 'module';
import { writeFileSync, existsSync } from 'fs';
import { join }          from 'path';
import { CONFIG }        from '../src/config.js';

const require  = createRequire(import.meta.url);
const Database = require('better-sqlite3');

const statsOnly = process.argv.includes('--stats');

if (!existsSync(CONFIG.DB_FILE)) {
  console.error(`❌ No se encontró la base de datos: ${CONFIG.DB_FILE}`);
  console.error('   Ejecuta primero: node index.js');
  process.exit(1);
}

const db = new Database(CONFIG.DB_FILE, { readonly: true });

const stats = db.prepare(`
  SELECT
    COUNT(*)                                    AS total,
    SUM(has_error)                              AS con_error,
    COUNT(*) - SUM(has_error)                   AS exitosos,
    SUM(json_extract(actor,     '$.total'))     AS total_actor_casos,
    SUM(json_extract(demandado, '$.total'))     AS total_demandado_casos,
    MIN(fetched_at)                             AS primer_fetch,
    MAX(fetched_at)                             AS ultimo_fetch
  FROM results
`).get();

console.log('');
console.log('══════════════════════════════════════════════');
console.log('  ESTADÍSTICAS DE LA BASE DE DATOS');
console.log('══════════════════════════════════════════════');
console.log(`  Total en DB           : ${stats.total}`);
console.log(`  Exitosos              : ${stats.exitosos}`);
console.log(`  Con error             : ${stats.con_error}`);
console.log(`  Causas como ACTOR     : ${stats.total_actor_casos  ?? 0}`);
console.log(`  Causas como DEMANDADO : ${stats.total_demandado_casos ?? 0}`);
console.log(`  Primer fetch          : ${stats.primer_fetch ?? 'N/A'}`);
console.log(`  Último fetch          : ${stats.ultimo_fetch ?? 'N/A'}`);
console.log('══════════════════════════════════════════════');

if (statsOnly) {
  db.close();
  process.exit(0);
}

const outPath = join(CONFIG.OUTPUT_DIR, 'results.ndjson');
console.log(`\nExportando ${stats.total} registros a ${outPath}...`);

const rows = db.prepare(`
  SELECT cedula, source_id, actor, demandado, fetched_at, errors
  FROM results
  ORDER BY rowid ASC
`).all();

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
db.close();

console.log(`✅ Exportado: ${outPath}  (${rows.length} líneas)`);
