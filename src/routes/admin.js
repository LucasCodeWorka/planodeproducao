const express  = require('express');
const { buscarMatrizPlanejamentoRapida, buscarExecucaoPlanoResumo } = require('../services/producaoService');
const { writeCacheByKey, getCacheStatusByKey, chaveMatrizPorMarca } = require('../cache/matrizCache');
const { calcularCurvaAbcReferencias } = require('../services/curvaAbcService');

const CURVA_ABC_CACHE_KEY = 'curva_abc_referencias';
const MATRIZ_CACHE_SCHEMA = 'de_para_horizonte_v2';

const router = express.Router();

// ── estado do build em memória ────────────────────────────────────────────────
let buildState = {
  marca:      null,
  running:    false,
  startedAt:  null,
  finishedAt: null,
  error:      null,
  count:      null,
  durationMs: null
};

// ── autenticação simples ──────────────────────────────────────────────────────
function auth(req, res, next) {
  const token    = (req.headers.authorization || '').replace('Bearer ', '').trim();
  const expected = (process.env.ADMIN_PASSWORD || '').trim();
  if (!expected) return res.status(500).json({ success: false, error: 'ADMIN_PASSWORD não configurado no servidor' });
  if (token !== expected) return res.status(401).json({ success: false, error: 'Não autorizado' });
  next();
}

// ── POST /api/admin/login ─────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { password } = req.body || {};
  const expected     = (process.env.ADMIN_PASSWORD || '').trim();

  if (!expected) return res.status(500).json({ success: false, error: 'ADMIN_PASSWORD não configurado' });
  if (!password || password.trim() !== expected) {
    return res.status(401).json({ success: false, error: 'Senha incorreta' });
  }

  return res.json({
    success: true,
    token:   expected,
    cache:   await getCacheStatusByKey(chaveMatrizPorMarca(null))
  });
});

// `marca` pode ser uma lista separada por virgula ("LIEBE,LIEBE MOVE"). Vazia = LIEBE.
function listaDeMarcas(valor) {
  const lista = String(valor || '').split(',').map((m) => m.trim()).filter(Boolean);
  return lista.length ? [...new Set(lista)] : [null];
}

// Status de varias marcas: vale o cache mais velho (ou o que nao existe), que e o que
// pede "Atualizar dados".
async function statusDasMarcas(valor) {
  const todos = await Promise.all(listaDeMarcas(valor).map((m) => getCacheStatusByKey(chaveMatrizPorMarca(m))));
  const faltando = todos.find((c) => !c.exists);
  if (faltando) return faltando;
  return todos.reduce((velho, c) => (c.timestamp < velho.timestamp ? c : velho));
}

// ── GET /api/admin/status ─────────────────────────────────────────────────────
// `?marca=` escolhe o cache da(s) marca(s) (sem marca = LIEBE, a chave de sempre).
router.get('/status', auth, async (req, res) => {
  return res.json({ success: true, cache: await statusDasMarcas(req.query.marca) });
});

// ── GET /api/admin/build-status ───────────────────────────────────────────────
router.get('/build-status', auth, async (req, res) => {
  return res.json({ success: true, buildState, cache: await statusDasMarcas(req.query.marca) });
});

// ── POST /api/admin/refresh ───────────────────────────────────────────────────
router.post('/refresh', auth, (req, res) => {
  if (buildState.running) {
    return res.json({ success: true, started: false, alreadyRunning: true });
  }

  const pool  = req.app.get('pool');
  const marcaRaw = req.body && typeof req.body.marca === 'string'
    ? req.body.marca.trim()
    : '';
  const statusRaw = req.body && typeof req.body.status === 'string'
    ? req.body.status.trim()
    : '';
  const marca = marcaRaw || null;
  const status = statusRaw || null;

  buildState = {
    marca,
    running:    true,
    startedAt:  Date.now(),
    finishedAt: null,
    error:      null,
    count:      null,
    durationMs: null
  };

  console.log(`[admin/refresh] Iniciando rebuild em background — marca: ${marca}, status: ${status}`);

  (async () => {
    try {
      // Uma marca por vez, cada uma na sua chave do cache.
      let total = 0;
      for (const umaMarca of listaDeMarcas(marca)) {
        const data = await buscarMatrizPlanejamentoRapida(pool, { marca: umaMarca, status });
        if (data.length === 0) throw new Error(`Rebuild retornou 0 produtos (${umaMarca || 'LIEBE'}) — cache não gravado`);
        const execucaoPlanoResumo = await buscarExecucaoPlanoResumo(pool, {
          marca: umaMarca || 'LIEBE',
          status: status || 'EM LINHA',
        });
        await writeCacheByKey(chaveMatrizPorMarca(umaMarca), {
          rows: data,
          execucaoPlanoResumo,
        }, { marca: umaMarca, status, schema: MATRIZ_CACHE_SCHEMA, geradoPor: 'admin/refresh' });
        // A curva ABC e da LIEBE: so a reconstroi quem atualiza a LIEBE.
        if (chaveMatrizPorMarca(umaMarca) === chaveMatrizPorMarca(null)) {
          const curvaAbc = await calcularCurvaAbcReferencias(pool);
          await writeCacheByKey(CURVA_ABC_CACHE_KEY, curvaAbc, {
            marca: 'LIEBE',
            status: 'EM LINHA',
            geradoPor: 'admin/refresh'
          });
        }
        total += data.length;
      }
      const data = { length: total };

      const ms = Date.now() - buildState.startedAt;
      console.log(`[admin/refresh] Cache reconstruído: ${data.length} produtos em ${ms}ms`);

      buildState = {
        marca:      buildState.marca,
        running:    false,
        startedAt:  buildState.startedAt,
        finishedAt: Date.now(),
        error:      null,
        count:      data.length,
        durationMs: ms
      };
    } catch (err) {
      const ms = Date.now() - buildState.startedAt;
      console.error('[admin/refresh] Erro:', err.message);
      buildState = {
        marca:      buildState.marca,
        running:    false,
        startedAt:  buildState.startedAt,
        finishedAt: Date.now(),
        error:      err.message,
        count:      null,
        durationMs: ms
      };
    }
  })();

  return res.json({ success: true, started: true });
});

module.exports = router;
