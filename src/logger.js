import { CONFIG } from './config.js';

class Logger {
  #start    = Date.now();
  #total    = 0;
  #done     = 0;
  #skipped  = 0;
  #retries  = 0;
  #errTypes = new Map();
  #timer    = null;

  setTotal(n)  { this.#total = n; }
  incDone()    { this.#done++; }
  incSkipped() { this.#skipped++; }
  incRetry()   { this.#retries++; }
  incErr(type) { this.#errTypes.set(type, (this.#errTypes.get(type) ?? 0) + 1); }

  startStats() {
    this.#timer = setInterval(() => this.printStats(), CONFIG.LOG_INTERVAL_MS);
    this.#timer.unref();
  }

  stopStats() {
    clearInterval(this.#timer);
    this.printStats();
  }

  printStats() {
    const elapsedS   = (Date.now() - this.#start) / 1000;
    const throughput  = this.#done / Math.max(elapsedS, 0.001);
    const remaining   = Math.max(0, this.#total - this.#done - this.#skipped);
    const etaS        = throughput > 0 ? remaining / throughput : Infinity;
    const errSummary  = [...this.#errTypes.entries()]
      .map(([k, v]) => `${k}=${v}`)
      .join(' ') || 'none';

    console.log(
      `[STATS] ${ts()} | ` +
      `total=${this.#total} done=${this.#done} skip=${this.#skipped} | ` +
      `${throughput.toFixed(2)} rec/s  ETA=${fmtMs(etaS * 1000)} | ` +
      `retries=${this.#retries}  errors={${errSummary}}`
    );
  }

  info(msg) { console.log(`[INFO]  ${ts()} ${msg}`); }
  warn(msg) { console.warn(`[WARN]  ${ts()} ${msg}`); }
  err(msg)  { console.error(`[ERROR] ${ts()} ${msg}`); }
}

const ts = () => new Date().toISOString();

function fmtMs(ms) {
  if (!isFinite(ms) || ms < 0) return '?';
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${hh}h${String(mm).padStart(2, '0')}m${String(ss).padStart(2, '0')}s`;
}

export const logger = new Logger();
