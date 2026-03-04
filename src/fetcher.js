import { fetch, Agent } from 'undici';
import { CONFIG }       from './config.js';
import { TokenBucket }  from './ratelimit.js';
import { logger }       from './logger.js';

const BASE_SVC  = `${CONFIG.API_BASE_URL}/EXPEL-CONSULTA-CAUSAS-SERVICE/api/consulta-causas/informacion`;
const URL_BUSCAR = `${BASE_SVC}/buscarCausas`;
const URL_CONTAR = `${BASE_SVC}/contarCausas`;

const COMMON_HEADERS = {
  'Content-Type':   'application/json',
  'Accept':         'application/json, text/plain, */*',
  'Accept-Language':'es-EC,es;q=0.9,en;q=0.8',
  'Origin':         'https://procesosjudiciales.funcionjudicial.gob.ec',
  'Referer':        'https://procesosjudiciales.funcionjudicial.gob.ec/',
  'User-Agent':     'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
};

const agent = new Agent({
  connections:         CONFIG.CONCURRENCY * 4,
  keepAliveTimeout:    15_000,
  keepAliveMaxTimeout: 60_000,
});

export const rateLimiter = new TokenBucket(CONFIG.REQUESTS_PER_SECOND);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => ms * (0.5 + Math.random() * 0.5);

function retryDelay(attempt, retryAfterHeader) {
  if (retryAfterHeader) return Number(retryAfterHeader) * 1000;
  return jitter(Math.min(CONFIG.RETRY_BASE_DELAY_MS * 2 ** attempt, CONFIG.RETRY_MAX_DELAY_MS));
}

function buildBody(cedula, rol, page = 1, size = CONFIG.PAGE_SIZE) {
  return {
    numeroCausa:    '',
    actor: {
      cedulaActor:  rol === 'ACTOR'     ? cedula : '',
      nombreActor:  '',
    },
    demandado: {
      cedulaDemandado: rol === 'DEMANDADO' ? cedula : '',
      nombreDemandado: '',
    },
    provincia:      '',
    canton:         '',
    materia:        '',
    dependencia:    '',
    numeroFiscalia: '',
    recaptcha:      '',
    first:          page,
    pageSize:       size,
  };
}

async function postWithRetry(url, body) {
  let lastErr;

  for (let attempt = 0; attempt <= CONFIG.MAX_RETRIES; attempt++) {
    await rateLimiter.acquire();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.API_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method:     'POST',
        dispatcher: agent,
        signal:     controller.signal,
        headers:    COMMON_HEADERS,
        body:       JSON.stringify(body),
      });

      clearTimeout(timer);

      if (res.status === 429 || res.status >= 500) {
        const delay = retryDelay(attempt, res.headers.get('retry-after'));
        logger.incRetry();
        logger.incErr(`HTTP_${res.status}`);
        logger.warn(`[${attempt + 1}/${CONFIG.MAX_RETRIES + 1}] HTTP ${res.status} → retry ${Math.round(delay)}ms`);
        lastErr = new Error(`HTTP ${res.status}`);
        if (attempt < CONFIG.MAX_RETRIES) { await sleep(delay); continue; }
        break;
      }

      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);

      const text = await res.text();
      if (!text?.trim()) return null;

      try {
        return JSON.parse(text);
      } catch {
        logger.warn(`Respuesta no-JSON: "${text.slice(0, 100)}"`);
        return null;
      }
    } catch (err) {
      clearTimeout(timer);

      if (err.name === 'AbortError') {
        logger.incRetry();
        logger.incErr('TIMEOUT');
        lastErr = new Error(`Timeout (${CONFIG.API_TIMEOUT_MS}ms)`);
      } else if (err instanceof SyntaxError) {
        return null;
      } else {
        logger.incRetry();
        logger.incErr(err.code ?? err.name ?? 'NETWORK');
        lastErr = err;
      }

      if (attempt >= CONFIG.MAX_RETRIES) break;

      const delay = retryDelay(attempt, null);
      logger.warn(`[${attempt + 1}/${CONFIG.MAX_RETRIES + 1}] ${lastErr.message} → retry ${Math.round(delay)}ms`);
      await sleep(delay);
    }
  }

  throw lastErr ?? new Error('Max reintentos alcanzado');
}

async function fetchAllCasesForRole(cedula, rol) {
  const body1 = buildBody(cedula, rol, 1, CONFIG.PAGE_SIZE);
  const page1 = await postWithRetry(`${URL_BUSCAR}?page=1&size=${CONFIG.PAGE_SIZE}`, body1);

  if (!Array.isArray(page1) || page1.length === 0) return [];

  if (page1.length < CONFIG.PAGE_SIZE) return page1;

  const bodyCount = buildBody(cedula, rol);
  const total = await postWithRetry(URL_CONTAR, bodyCount);

  if (!total || Number(total) <= CONFIG.PAGE_SIZE) return page1;

  const totalPages = Math.ceil(Number(total) / CONFIG.PAGE_SIZE);
  logger.warn(`cedula=${cedula} rol=${rol}: ${total} causas (${totalPages} páginas) — paginando...`);

  const allCases = [...page1];

  for (let page = 2; page <= totalPages; page++) {
    const bodyN = buildBody(cedula, rol, page, CONFIG.PAGE_SIZE);
    const pageN = await postWithRetry(`${URL_BUSCAR}?page=${page}&size=${CONFIG.PAGE_SIZE}`, bodyN);
    if (Array.isArray(pageN) && pageN.length > 0) {
      allCases.push(...pageN);
    }
  }

  return allCases;
}

export async function fetchJudicial(cedula) {
  const [actorCases, demandadoCases] = await Promise.all([
    fetchAllCasesForRole(cedula, 'ACTOR'),
    fetchAllCasesForRole(cedula, 'DEMANDADO'),
  ]);

  return {
    actor:     { cases: actorCases,     total: actorCases.length },
    demandado: { cases: demandadoCases, total: demandadoCases.length },
  };
}
