const express = require("express");
const {
  buscarEstoqueFabrica,
  buscarProdutosEmProcesso,
  buscarPedidosPendentes,
  buscarAgendaEstoque,
  buscarCatalogoProdutos,
  buscarPlanejamentoProduto,
  buscarMatrizPlanejamentoRapida,
  buscarEmProcessoPorLocal,
  buscarProducaoPorLocalCompleta,
  buscarLocaisProducao,
  buscarExecucaoPlanoResumo
} = require("../services/producaoService");
const { calcularPeriodosPlano, PERIODOS_PLANO } = require("../services/periodoPlanoService");
const { buscarPedidosPorItem, salvarSnapshotPedidosItem } = require("../services/pedidoItemService");
const { buscarDisponibilidadeVenda, lerUltimaAtualizacaoMvGeo3 } = require("../services/disponibilidadeVendaService");
const { montarMacro, montarLotes, buscarPedidosDoLote } = require("../services/carteiraService");
const { alocarEPersistirProduto } = require("../services/alocacaoPedidosService");
const { calcularEPersistirNegativo } = require("../services/negativoService");
const { buscarHistoriaProduto } = require("../services/historiaProdutoService");

const { readCache, readCacheByKey, chaveMatrizPorMarca, filterCache } = require("../cache/matrizCache");
const {
  carregarPares,
  parAtivoNoMes,
  selecionarOrigens,
  selecionarDestinos,
} = require("../services/deParaReferencias");

const router = express.Router();

// LOGIN (25/11/2026). Este roteador nao pedia login em nada: pela URL publica do Render
// qualquer um podia apagar o cache do orcamento de MP, as fotos salvas ou a tabela de
// exportacao. Agora pede o token em toda rota que GRAVA (POST/PUT/PATCH/DELETE) e em todo o
// orcamento de MP, inclusive leitura (valores de compra). As leituras do plano seguem
// abertas como antes. A tela ja mandava o token em todas essas chamadas (authHeaders).
function exigirLogin(req, res, next) {
  const token = String(req.headers.authorization || "").replace("Bearer ", "").trim();
  const esperado = String(process.env.ADMIN_PASSWORD || "").trim();
  if (!esperado) return res.status(500).json({ success: false, error: "ADMIN_PASSWORD não configurado" });
  if (token !== esperado) return res.status(401).json({ success: false, error: "Não autorizado" });
  return next();
}
router.use((req, res, next) => {
  const grava = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const orcamento = req.path.startsWith("/orcamento-mp");
  return grava || orcamento ? exigirLogin(req, res, next) : next();
});
const catalogoCache = new Map();
const CATALOGO_CACHE_TTL_MS = (Number(process.env.CATALOGO_CACHE_TTL_SECONDS) || 600) * 1000;
const agendaEstoqueCache = { data: null, timestamp: 0 };
const AGENDA_ESTOQUE_TTL_MS = 10 * 60 * 1000;
const ORCAMENTO_MP_CACHE_KEY = "orcamento_mp_liebe";
const PLANO_PERIODOS_DE_PARA = ["MA", "PX", "UL", "QT", "QU"];

async function ensureOrcamentoMpCacheTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.app_orcamento_mp_cache (
      cache_key TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

function buildCatalogoCacheKey(query) {
  const entries = Object.entries(query || {})
    .map(([k, v]) => [k, String(v)])
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([k, v]) => `${k}=${v}`).join("&");
}

// Fonte única em src/services/periodoPlanoService.js. Esta função tratava MA como o mês
// corrente sem a regra do último dia — discordava de capacidade.js sobre qual é o MA de
// hoje. Medido em 30/09/2026: uma dizia MA=setembro, a outra MA=outubro, no mesmo dia.
function calcularPeriodosPlanoDePara(hoje = new Date()) {
  return calcularPeriodosPlano(hoje).meses;
}

function parAtivoNoHorizontePlano(par) {
  const periodos = calcularPeriodosPlanoDePara();
  return PLANO_PERIODOS_DE_PARA.some((periodo) => parAtivoNoMes(par, periodos[periodo]));
}

function ocultarOrigensDeParaNoCache(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return rows;
  const dePara = carregarPares().filter(parAtivoNoHorizontePlano);
  if (!dePara.length) return rows;

  const produtosPorReferencia = new Map();
  for (const row of rows) {
    const produto = row?.produto || {};
    const referencia = String(produto.referencia || "").trim();
    if (!referencia) continue;
    if (!produtosPorReferencia.has(referencia)) produtosPorReferencia.set(referencia, []);
    produtosPorReferencia.get(referencia).push({
      idproduto: String(produto.idproduto || "").trim(),
      cor: produto.cor,
      tamanho: produto.tamanho,
    });
  }

  const origensParaOcultar = new Set();
  for (const par of dePara) {
    const origens = selecionarOrigens(produtosPorReferencia.get(par.refAntiga) || [], par);
    const destinos = selecionarDestinos(produtosPorReferencia.get(par.refNova) || [], par);
    if (!origens.length || !destinos.length) continue;
    for (const origem of origens) {
      if (origem?.idproduto) origensParaOcultar.add(String(origem.idproduto));
    }
  }

  if (!origensParaOcultar.size) return rows;
  return rows.filter((row) => !origensParaOcultar.has(String(row?.produto?.idproduto || "").trim()));
}

/**
 * GET /api/producao/estoque
 * Retorna estoque atual de produtos na fábrica
 *
 * Query params:
 * - limit: número máximo de registros (padrão: 100, máximo: 500)
 * - offset: deslocamento para paginação
 * - cd_produto: filtrar por código do produto
 * - cd_empresa: código da empresa (padrão: 1)
 * - apenas_com_estoque: retornar apenas produtos com estoque > 0 (true/false)
 */
router.get("/estoque", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const cdProduto = req.query.cd_produto ? Number(req.query.cd_produto) : null;
    const cdEmpresa = req.query.cd_empresa || '1';
    const apenasComEstoque = req.query.apenas_com_estoque === 'true';

    const estoque = await buscarEstoqueFabrica(pool, {
      limit,
      offset,
      cdProduto,
      cdEmpresa,
      apenasComEstoque
    });

    return res.status(200).json({
      success: true,
      total: estoque.length,
      limit,
      offset,
      data: estoque
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar estoque",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/em-processo
 * Retorna produtos em processo de produção
 *
 * Query params:
 * - limit: número máximo de registros (padrão: 100, máximo: 500)
 * - offset: deslocamento para paginação
 * - cd_produto: filtrar por código do produto
 * - cd_empresa: código da empresa (padrão: 1)
 */
router.get("/em-processo", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const cdProduto = req.query.cd_produto ? Number(req.query.cd_produto) : null;
    const cdEmpresa = Number(req.query.cd_empresa) || 1;

    const emProcesso = await buscarProdutosEmProcesso(pool, {
      limit,
      offset,
      cdProduto,
      cdEmpresa
    });

    return res.status(200).json({
      success: true,
      total: emProcesso.length,
      limit,
      offset,
      data: emProcesso
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar produtos em processo",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/pedidos-pendentes/:cdProduto
 * Retorna pedidos pendentes de um produto específico
 *
 * Query params:
 * - cd_empresa: código da empresa (padrão: 1)
 */
router.get("/pedidos-pendentes/:cdProduto", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdProduto = Number(req.params.cdProduto);
    const cdEmpresa = Number(req.query.cd_empresa) || 1;

    if (isNaN(cdProduto)) {
      return res.status(400).json({
        success: false,
        error: "Código do produto inválido"
      });
    }

    const qtPendente = await buscarPedidosPendentes(pool, cdProduto, cdEmpresa);

    return res.status(200).json({
      success: true,
      data: {
        cd_produto: cdProduto,
        cd_empresa: cdEmpresa,
        qt_pendente: qtPendente
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar pedidos pendentes",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/catalogo
 * Retorna catálogo de produtos
 *
 * Query params:
 * - limit: número máximo de registros (padrão: 100, máximo: 500)
 * - offset: deslocamento para paginação
 * - cd_produto: filtrar por código do produto
 * - idfamilia: filtrar por família
 * - status: filtrar por status
 * - continuidade: filtrar por continuidade
 */
router.get("/catalogo", async (req, res) => {
  try {
    const forceRefresh = req.query.no_cache === "true";
    const cacheKey = buildCatalogoCacheKey(req.query);
    const now = Date.now();

    if (!forceRefresh) {
      const cached = catalogoCache.get(cacheKey);
      if (cached && cached.expiresAt > now) {
        res.set("X-Cache", "HIT");
        return res.status(200).json(cached.payload);
      }
    }

    const pool = req.app.get("pool");
    const campos = req.query.campos === "minimos" ? "minimos" : "completo";
    const maxLimit = campos === "minimos" ? 2000 : 500;
    const limit = Math.min(Number(req.query.limit) || 100, maxLimit);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const cdProduto = req.query.cd_produto ? Number(req.query.cd_produto) : null;
    const idFamilia = req.query.idfamilia || null;
    const status = req.query.status || null;
    const continuidade = req.query.continuidade || null;
    const referencias = req.query.referencias
      ? String(req.query.referencias)
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean)
      : [];

    const catalogo = await buscarCatalogoProdutos(pool, {
      limit,
      offset,
      cdProduto,
      idFamilia,
      status,
      continuidade,
      campos,
      referencias
    });

    const payload = {
      success: true,
      total: catalogo.length,
      limit,
      offset,
      data: catalogo
    };

    catalogoCache.set(cacheKey, {
      payload,
      expiresAt: now + CATALOGO_CACHE_TTL_MS
    });

    res.set("X-Cache", "MISS");
    return res.status(200).json(payload);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar catálogo",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/planejamento/:cdProduto
 * Retorna planejamento completo de produção para um produto
 * Combina: estoque, vendas, pedidos pendentes, em processo, estoque mínimo
 *
 * Query params:
 * - cd_empresa: código da empresa (padrão: 1)
 */
router.get("/planejamento/:cdProduto", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdProduto = Number(req.params.cdProduto);
    const cdEmpresa = Number(req.query.cd_empresa) || 1;

    if (isNaN(cdProduto)) {
      return res.status(400).json({
        success: false,
        error: "Código do produto inválido"
      });
    }

    const planejamento = await buscarPlanejamentoProduto(pool, cdProduto, cdEmpresa);

    if (!planejamento) {
      return res.status(404).json({
        success: false,
        error: "Produto não encontrado"
      });
    }

    return res.status(200).json({
      success: true,
      data: planejamento
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar planejamento de produção",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/planejamento
 * Retorna planejamento de produção para múltiplos produtos
 *
 * Query params:
 * - limit: número máximo de produtos (padrão: 50, máximo: 200)
 * - offset: deslocamento para paginação
 * - cd_empresa: código da empresa (padrão: 1)
 * - apenas_necessidade: retornar apenas produtos que precisam produzir (true/false)
 * - ordenar_por: prioridade | necessidade | produto (padrão: prioridade)
 */
router.get("/planejamento", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const cdEmpresa = Number(req.query.cd_empresa) || 1;
    const apenasNecessidade = req.query.apenas_necessidade === 'true';
    const ordenarPor = req.query.ordenar_por || 'prioridade';

    // Buscar produtos do catálogo
    const catalogo = await buscarCatalogoProdutos(pool, {
      limit: limit * 2, // Buscar mais para filtrar depois
      offset
    });

    // Buscar planejamento para cada produto
    const planejamentos = [];

    for (const produto of catalogo) {
      try {
        const planejamento = await buscarPlanejamentoProduto(
          pool,
          produto.idproduto,
          cdEmpresa
        );

        if (planejamento) {
          // Filtrar apenas produtos com necessidade de produção se solicitado
          if (!apenasNecessidade || planejamento.planejamento.necessidade_producao > 0) {
            planejamentos.push(planejamento);
          }
        }
      } catch (error) {
        console.log(`Erro ao processar produto ${produto.idproduto}:`, error.message);
      }

      // Limitar ao número solicitado
      if (planejamentos.length >= limit) {
        break;
      }
    }

    // Ordenar resultados
    if (ordenarPor === 'prioridade') {
      const prioridadeOrdem = { ALTA: 1, MEDIA: 2, BAIXA: 3 };
      planejamentos.sort((a, b) => {
        const prioA = prioridadeOrdem[a.planejamento.prioridade] || 999;
        const prioB = prioridadeOrdem[b.planejamento.prioridade] || 999;
        return prioA - prioB;
      });
    } else if (ordenarPor === 'necessidade') {
      planejamentos.sort((a, b) =>
        b.planejamento.necessidade_producao - a.planejamento.necessidade_producao
      );
    } else if (ordenarPor === 'produto') {
      planejamentos.sort((a, b) =>
        a.produto.idproduto - b.produto.idproduto
      );
    }

    return res.status(200).json({
      success: true,
      total: planejamentos.length,
      limit,
      offset,
      filtros: {
        apenas_necessidade: apenasNecessidade,
        ordenar_por: ordenarPor
      },
      data: planejamentos
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar planejamento de produção",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/matriz
 * Matriz de planejamento em query única (CTE agregada, sem N+1).
 *
 * Query params:
 * - limit: máximo de produtos (padrão: 200, máximo: 1000)
 * - offset: paginação
 * - cd_empresa: código da empresa (padrão: 1)
 * - marca: filtrar por marca (ex: "Liebe") — usa classificação 20 DS
 * - status: filtrar por status (ex: "EM LINHA")
 */
router.get("/matriz", async (req, res) => {
  try {
    const limit  = Math.min(Number(req.query.limit)  || 500, 5000);
    const offset = Math.max(Number(req.query.offset) || 0,   0);
    const marca  = req.query.marca ? String(req.query.marca).trim() : null;
    const status = req.query.status ? String(req.query.status).trim() : null;
    const preferCache = req.query.prefer_cache === "true";
    const noCache = req.query.no_cache === "true";
    const referencias = req.query.referencias
      ? String(req.query.referencias).split(',').map((r) => r.trim()).filter(Boolean)
      : [];

    // ── tenta servir do cache ───────────────────────────────────────────────
    // Cada marca tem a sua chave (LIEBE continua em `matriz_planejamento`).
    const cached = await readCacheByKey(chaveMatrizPorMarca(marca));
    const cacheMarca = cached?.meta?.marca ? String(cached.meta.marca).trim().toUpperCase() : null;
    const cacheStatus = cached?.meta?.status ? String(cached.meta.status).trim().toUpperCase() : null;
    const reqMarca   = marca ? marca.toUpperCase() : null;
    const reqStatus  = status ? status.toUpperCase() : null;
    const parseStatusSet = (value) =>
      new Set(
        String(value || '')
          .split(',')
          .map((s) => String(s || '').trim().toUpperCase())
          .filter(Boolean)
      );
    const cacheAtendeMarca =
      !cached
        ? false
        : (
            // cache global (sem marca) atende qualquer filtro de marca
            !cacheMarca ||
            // cache por marca só atende mesma marca
            cacheMarca === reqMarca
          );
    const cacheAtendeStatus =
      !cached
        ? false
        : (
            // cache global (sem status) atende qualquer filtro de status
            !cacheStatus ||
            // request sem status aceita qualquer cache por status
            !reqStatus ||
            // cache por status atende mesmo status ou subconjunto do request
            (() => {
              const cacheSet = parseStatusSet(cacheStatus);
              const reqSet = parseStatusSet(reqStatus);
              if (!cacheSet.size || !reqSet.size) return false;
              for (const st of reqSet) {
                if (!cacheSet.has(st)) return false;
              }
              return true;
            })()
          );

    const cachePayload = cached?.data;
    const cacheRows = Array.isArray(cachePayload)
      ? cachePayload
      : Array.isArray(cachePayload?.rows)
        ? cachePayload.rows
        : [];
    const cacheExecucaoPlanoResumo = !Array.isArray(cachePayload) && cachePayload?.execucaoPlanoResumo
      ? cachePayload.execucaoPlanoResumo
      : null;

    if (!noCache && cached && (cached.fresh || preferCache) && cacheAtendeMarca && cacheAtendeStatus) {
      const cacheRowsEfetivos = ocultarOrigensDeParaNoCache(cacheRows);
      const filtrado = filterCache(cacheRowsEfetivos, { referencias, marca, status });
      const pagina   = filtrado.slice(offset, offset + limit);

      res.set('X-Cache', cached.fresh ? 'HIT' : 'STALE');
      res.set('X-Cache-Age', String(cached.ageHours.toFixed(1)) + 'h');
      return res.status(200).json({
        success: true,
        total:   pagina.length,
        totalAll: filtrado.length,
        fromCache: true,
        cacheUpdatedAt: new Date(cached.timestamp).toLocaleString('pt-BR'),
        limit,
        offset,
        data: pagina,
        execucaoPlanoResumo: cacheExecucaoPlanoResumo
      });
    }

    // ── fallback: consulta direta ao banco ──────────────────────────────────
    const pool      = req.app.get("pool");
    const cdEmpresa = Number(req.query.cd_empresa) || 1;

    const resultados = await buscarMatrizPlanejamentoRapida(pool, {
      limit,
      offset,
      cdEmpresa,
      marca,
      status,
      referencias
    });
    const execucaoPlanoResumo = await buscarExecucaoPlanoResumo(pool, {
      cdEmpresa,
      marca: marca || 'LIEBE',
      status: status || 'EM LINHA',
    });

    res.set('X-Cache', 'MISS');
    return res.status(200).json({
      success: true,
      total:   resultados.length,
      fromCache: false,
      limit,
      offset,
      data: resultados,
      execucaoPlanoResumo
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar matriz"
    });
  }
});

router.get("/plano-execucao-resumo", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdEmpresa = Number(req.query.cd_empresa) || 1;
    const marca = String(req.query.marca || 'LIEBE');
    const status = String(req.query.status || 'EM LINHA');

    const data = await buscarExecucaoPlanoResumo(pool, {
      cdEmpresa,
      marca,
      status,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar execucao do plano"
    });
  }
});

router.post("/plano-original", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const productIds = Array.isArray(req.body?.productIds)
      ? [...new Set(req.body.productIds.map((id) => String(id || "").trim()).filter(Boolean))]
      : [];

    if (!productIds.length) {
      return res.status(200).json({ success: true, data: {} });
    }

    const result = await pool.query(`
      SELECT
        a.cd_produto::TEXT AS idproduto,
        UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) AS periodo,
        COALESCE(SUM(COALESCE(a.qt_lote, 0)), 0)::FLOAT AS plano_original
      FROM vr_pcp_lotepl2 a
      LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
      WHERE p.tp_situacao = 1
        AND UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) = ANY($2::TEXT[])
        AND a.cd_produto::TEXT = ANY($1::TEXT[])
      GROUP BY a.cd_produto, p.cd_auxiliar
    `, [productIds, PERIODOS_PLANO]);

    const data = {};
    for (const id of productIds) {
      data[id] = { ma: 0, px: 0, ul: 0, qt: 0, qu: 0, sx: 0 };
    }
    for (const row of result.rows) {
      const id = String(row.idproduto || "");
      const periodo = String(row.periodo || "").toLowerCase();
      if (!data[id] || !["ma", "px", "ul", "qt", "qu", "sx"].includes(periodo)) continue;
      data[id][periodo] = Number(row.plano_original || 0);
    }

    return res.status(200).json({ success: true, data });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar plano original",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/percentual-finalizado
 * Retorna qtd_lote e qtd_gerouop por periodo, com o % do lote que ja gerou OP.
 * Filtrado por marca LIEBE e status EM LINHA/NOVA COLECAO
 * OTIMIZADO: Usa CTE para pré-filtrar produtos (evita f_dic_prd_classificacao no WHERE)
 *
 * ATENCAO, nao reintroduza qt_finalizada aqui: a vr_pcp_lotepl2 nao tem essa coluna.
 * Ela so traz quantidade de lote (nr_lote, cd_produto, cd_operador, dt_cadastro,
 * qt_lote, qt_gerounec, qt_gerouop). Quem tem qt_finalizada e a vr_pcp_loteplop, que
 * explode uma linha por OP e por isso duplicaria o SUM(qt_lote) — foi justamente por
 * isso que o commit 1b6f1c1 (2026-08-27) trocou a view neste endpoint. A troca levou
 * junto a coluna inexistente e o endpoint passou a responder 500 por 25 dias
 * ("column a.qt_finalizada does not exist"), deixando "Gerou OP" e "% OP" em branco
 * na tela de Orcamento MP — sem erro visivel, porque o front ignora resposta sem
 * success. qtdFinalizada/percentual continuam no retorno zerados, so para preservar o
 * contrato; nenhuma tela os consome. Para medir finalizada de verdade use
 * /api/producao/lotes-execucao-matriz, que le a vr_pcp_loteplop.
 */
router.get("/percentual-finalizado", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const marca = String(req.query.marca || "LIEBE").trim().toUpperCase();
    const statusList = String(req.query.status || "EM LINHA,NOVA COLECAO")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    // `filtrar=false` devolve todos os SKUs, sem o recorte de marca/status. Medido em
    // 30/09/2026: o CTE abaixo leva 125,6s sozinho (a `f_dic_prd_classificacao` roda linha a
    // linha em vr_prd_prdgrade), contra 1,4s da parte que interessa — era ele que estourava
    // o timeout de 120s do front. Quem já tem a matriz em mãos filtra por SKU e pula isso.
    const semFiltro = String(req.query.filtrar || '').trim().toLowerCase() === 'false';

    const result = semFiltro
      ? await pool.query(`
        SELECT
          UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) AS periodo,
          a.cd_produto::TEXT AS idproduto,
          '' AS referencia,
          SUM(COALESCE(a.qt_lote, 0))::FLOAT AS qtd_lote,
          SUM(COALESCE(a.qt_gerouop, 0))::FLOAT AS qtd_gerouop
        FROM vr_pcp_lotepl2 a
        LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
        WHERE p.cd_auxiliar IN ('MA', 'PX', 'UL', 'QT', 'QU')
          AND p.tp_situacao = 1
        GROUP BY p.cd_auxiliar, a.cd_produto
      `)
      : await pool.query(`
        WITH produtos_filtrados AS (
          -- Mesmo recorte de antes (marca = tipoclas 20, status = tipoclas 27), lendo as
          -- tabelas de ligação em vez de chamar f_dic_prd_classificacao linha a linha.
          -- Medido em 30/09/2026: os mesmos 3.193 SKUs em 0,89s contra 125,6s da função.
          SELECT DISTINCT pc.cd_produto
          FROM vr_prd_produtoclas pc
          JOIN vr_prd_classificacao cm
            ON cm.cd_tipoclas = pc.cd_tipoclas AND cm.cd_classificacao = pc.cd_classificacao
          JOIN vr_prd_produtoclas ps
            ON ps.cd_produto = pc.cd_produto AND ps.cd_tipoclas = 27
          JOIN vr_prd_classificacao cs
            ON cs.cd_tipoclas = ps.cd_tipoclas AND cs.cd_classificacao = ps.cd_classificacao
          WHERE pc.cd_tipoclas = 20
            AND UPPER(TRIM(cm.ds_classificacao)) = $1
            AND UPPER(TRIM(cs.ds_classificacao)) = ANY($2)
        )
        SELECT
          UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) AS periodo,
          a.cd_produto::TEXT AS idproduto,
          f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
          SUM(COALESCE(a.qt_lote, 0))::FLOAT AS qtd_lote,
          SUM(COALESCE(a.qt_gerouop, 0))::FLOAT AS qtd_gerouop
        FROM vr_pcp_lotepl2 a
        INNER JOIN produtos_filtrados pf ON pf.cd_produto = a.cd_produto
        LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
        WHERE p.cd_auxiliar IN ('MA', 'PX', 'UL', 'QT', 'QU')
          AND p.tp_situacao = 1
        GROUP BY p.cd_auxiliar, a.cd_produto
      `, [marca, statusList]);

const data = { MA: null, PX: null, UL: null, QT: null, QU: null };
    const detalhes = [];
    for (const row of result.rows) {
      const periodo = String(row.periodo || '').toUpperCase();
      if (!['MA', 'PX', 'UL', 'QT', 'QU'].includes(periodo)) continue;
      const qtdLote = Math.round(Number(row.qtd_lote || 0));
      const qtdGerouOp = Math.round(Number(row.qtd_gerouop || 0));
      if (!data[periodo]) data[periodo] = { qtdLote: 0, qtdGerouOp: 0, percentualGerouOp: 0, qtdFinalizada: 0, percentual: 0 };
      data[periodo].qtdLote += qtdLote;
      data[periodo].qtdGerouOp += qtdGerouOp;
      detalhes.push({ idproduto: String(row.idproduto || ''), referencia: String(row.referencia || '').trim(), periodo, qtdLote, qtdGerouOp });
    }
    for (const periodo of Object.keys(data)) {
      if (!data[periodo]) continue;
      data[periodo].percentualGerouOp = data[periodo].qtdLote > 0 ? Math.round((data[periodo].qtdGerouOp / data[periodo].qtdLote) * 1000) / 10 : 0;
    }    return res.status(200).json({ success: true, data, detalhes });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar percentual finalizado",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/agenda-estoque
 * Quando o estoque se mexe: OP em processo por mês de entrega prevista e pedido pendente
 * por mês de baixa prevista, ambos por SKU. A matriz só diz QUANTO entra e sai; aqui sai
 * o QUANDO, com a data do próprio ERP.
 *
 * Devolve todos os SKUs, sem filtro de marca/status — filtrar por
 * `f_dic_prd_classificacao` aqui custa mais de um minuto por consulta. Quem chama cruza
 * com a população que estiver usando.
 */
/**
 * GET /api/producao/plano-por-mes-real
 *
 * Plano lancado por MES DE VERDADE, lido do nome do lote.
 *
 * O `cd_auxiliar` (MA, PX, UL, QT...) e um rotulo rolante, nao um mes: em 22/10/2026 o
 * balde "MA" carregava os lotes de SETEMBRO (259.465 pecas, 99% ja produzidas) junto com
 * os de outubro (202.762). Somados davam 462 mil, e a tela mostrava outubro como se
 * tivesse planejado 300 mil — mais que o dobro do que a fabrica faz num mes.
 *
 * O mes real esta no `ds_lotepv`, que comeca com "YYYY-MM" ("2026-10 OUTUBRO MA
 * PERMANENTE"). E dele que este endpoint parte.
 *
 * So devolve mes que TEM lote lancado. Dezembro e janeiro ainda nao tem (o plano deles
 * vive na matriz, como planejamento), entao nao aparecem aqui.
 */
// Cache de 10 min por marca/status: a consulta leva ~30 s e o lote so muda quando o PCP
// lanca ou baixa um. `?refresh=true` ignora o cache.
const planoPorMesRealCache = { chave: "", data: null, timestamp: 0 };

router.get("/plano-por-mes-real", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const marca = String(req.query.marca || "LIEBE").trim().toUpperCase();
    const statusList = String(req.query.status || "EM LINHA,NOVA COLECAO")
      .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const chaveCache = `${marca}|${statusList.join(",")}`;
    if (req.query.refresh !== "true" && planoPorMesRealCache.data && planoPorMesRealCache.chave === chaveCache
        && Date.now() - planoPorMesRealCache.timestamp < 10 * 60 * 1000) {
      return res.json({ success: true, data: planoPorMesRealCache.data, fromCache: true });
    }

    // `vr_pcp_lotepl2` e o lote INTEIRO, uma linha por produto. Nao use
    // `vr_pcp_loteplop`: aquela e lote x OP, entao so enxerga o que ja virou ordem — em
    // 22/10/2026 ela mostrava 301 SKUs do lote 36863 contra os 814 que ele tem, e dois
    // lotes de novembro nem apareciam. Novembro saia com 73.540 no lugar de 112.150.
    const result = await pool.query(`
      SELECT SUBSTRING(TRIM(p.ds_lotepv) FROM 1 FOR 7) AS mes,
             SUM(COALESCE(b.qt_lote, 0))::FLOAT AS qt_lote,
             SUM(COALESCE(b.qt_gerouop, 0))::FLOAT AS qt_gerouop,
             COUNT(DISTINCT p.nr_lote)::INT AS lotes,
             SUM(CASE
                   WHEN UPPER(TRIM(COALESCE(f_dic_prd_classificacao(b.cd_produto, 'DS'::text, 20::bigint), ''))) = $1
                    AND UPPER(TRIM(COALESCE(f_dic_prd_classificacao(b.cd_produto, 'DS'::text, 27::bigint), ''))) = ANY($2)
                   THEN COALESCE(b.qt_lote, 0) ELSE 0
                 END)::FLOAT AS qt_lote_no_filtro
        FROM vr_pcp_lotepl2 b
        JOIN pcp_lotepv p ON p.nr_lote = b.nr_lote
       WHERE p.tp_situacao = 1
         AND TRIM(p.ds_lotepv) ~ '^[0-9]{4}-[0-9]{2}'
       GROUP BY 1
       ORDER BY 1
    `, [marca, statusList]);

    // `qtdLote` e o lote CHEIO, sem filtro de marca/status: tudo que esta no lote vai
    // ocupar a fabrica, independente de como o produto esta classificado. O recorte da
    // tela vai junto em `qtdLoteNoFiltro`, para quem precisar comparar populacoes.
    const data = {};
    for (const row of result.rows) {
      data[String(row.mes)] = {
        qtdLote: Math.round(Number(row.qt_lote) || 0),
        qtdGerouOp: Math.round(Number(row.qt_gerouop) || 0),
        qtdLoteNoFiltro: Math.round(Number(row.qt_lote_no_filtro) || 0),
        lotes: Number(row.lotes) || 0,
      };
    }
    planoPorMesRealCache.chave = chaveCache;
    planoPorMesRealCache.data = data;
    planoPorMesRealCache.timestamp = Date.now();
    return res.json({ success: true, data });
  } catch (error) {
    console.error("[producao/plano-por-mes-real] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar plano por mes real",
      details: error.message,
    });
  }
});

/**
 * CURVA INTRA-MES DA VENDA.
 *
 * O mes nao vende parelho: ele carrega para o fim. Medido em 21 meses de venda diaria,
 * quando 71% do mes passou so 64,6% da venda aconteceu — um atraso de 9%. O padrao se
 * repete em 19 dos 21 meses, entao nao e ruido.
 *
 * Isso importa porque projetar o fechamento por ritmo linear ("vendeu 4.550/dia, faltam 9
 * dias, logo faltam 40.948") subestima o mes de forma sistematica. Em out/2026 a diferenca
 * era de 141.044 contra ~155.000.
 *
 * Esta funcao devolve, para uma fracao do mes ja decorrida, quanto da venda do mes
 * costuma ter acontecido. Dai o fechamento sai por regra de tres: total = realizado /
 * fracao_esperada.
 *
 * A medida e sobre a venda TOTAL do BI, nao por populacao filtrada: a forma do mes e um
 * comportamento de calendario (quinzena, fim de mes), nao de produto. Dois anos de janela
 * para pegar o mesmo mes duas vezes sem envelhecer demais.
 */
const curvaMesCache = { data: null, timestamp: 0 };
const CURVA_MES_TTL_MS = 6 * 60 * 60 * 1000;

async function fracaoVendaEsperada(pool, fracaoDecorrida) {
  if (!(fracaoDecorrida > 0) || fracaoDecorrida >= 1) return null;
  if (!curvaMesCache.data || Date.now() - curvaMesCache.timestamp > CURVA_MES_TTL_MS) {
    const { rows } = await pool.query(`
      SELECT EXTRACT(YEAR FROM v.data)::INT AS ano,
             EXTRACT(MONTH FROM v.data)::INT AS mes,
             EXTRACT(DAY FROM v.data)::INT AS dia,
             SUM(v.qt_liquida)::FLOAT AS qt
        FROM public.mv_vendas_qtd v
       WHERE v.data >= (DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '24 months')
         AND v.data < DATE_TRUNC('month', CURRENT_DATE)
       GROUP BY 1, 2, 3
    `);
    const porMes = new Map();
    for (const r of rows) {
      const chave = `${r.ano}-${r.mes}`;
      if (!porMes.has(chave)) {
        porMes.set(chave, { dias: {}, total: 0, diasNoMes: new Date(Number(r.ano), Number(r.mes), 0).getDate() });
      }
      const m = porMes.get(chave);
      m.dias[Number(r.dia)] = Number(r.qt) || 0;
      m.total += Number(r.qt) || 0;
    }
    // Mes sem volume nao entra: um mes quase vazio distorce a forma media.
    curvaMesCache.data = [...porMes.values()].filter((m) => m.total >= 1000);
    curvaMesCache.timestamp = Date.now();
  }
  const amostra = curvaMesCache.data;
  if (!amostra || amostra.length < 6) return null;
  return { fracao: mediaAcumuladaEm(amostra, fracaoDecorrida), meses: amostra.length };
}

/** Fracao media da venda do mes ja ocorrida quando `fracaoDecorrida` do mes passou. */
function mediaAcumuladaEm(amostra, fracaoDecorrida) {
  let soma = 0;
  for (const m of amostra) {
    const corte = Math.max(1, Math.round(m.diasNoMes * fracaoDecorrida));
    let acumulado = 0;
    for (let d = 1; d <= corte; d += 1) acumulado += m.dias[d] || 0;
    soma += acumulado / m.total;
  }
  return soma / amostra.length;
}

/**
 * A curva inteira do mes: fracao da venda ja ocorrida ao fim de cada dia, de 1 a N.
 *
 * Vai junto porque cada tela corta o mes num ponto diferente — a Visao Geral 2 mede sobre
 * os dias FECHADOS (o dia em curso esta pela metade), a tela principal trata o dia de hoje
 * como ja decorrido. Com a curva na mao cada uma escolhe o corte sem precisar de outra
 * rota, e as duas saem da MESMA medicao.
 */
async function curvaDoMes(pool, diasNoMes) {
  if (!(diasNoMes > 0)) return null;
  await fracaoVendaEsperada(pool, 0.5); // garante o cache carregado
  const amostra = curvaMesCache.data;
  if (!amostra || amostra.length < 6) return null;
  const curva = [0];
  for (let d = 1; d <= diasNoMes; d += 1) {
    curva.push(Number(mediaAcumuladaEm(amostra, d / diasNoMes).toFixed(6)));
  }
  return curva;
}

/**
 * GET /api/producao/vendas-mes-atual
 * Venda ja realizada no mes corrente, por SKU, separando os dias FECHADOS do dia em curso.
 *
 * Serve ao mes corrente da Visao Geral. Antes ela pro-rateava a projecao pelos dias que
 * faltavam ("se o mes todo vai vender X, faltam 38% do mes, logo faltam 0,38X"), o que
 * ignora se o mes esta vendendo acima ou abaixo do projetado. Com o realizado na mao da
 * para medir o RITMO do mes e projetar so o que falta por ele.
 *
 * Por que dia de CALENDARIO e nao dia util: a venda nao para no fim de semana. Em
 * out/2026, domingo 18 vendeu 2.186 pecas — mais que varias quartas. Medir o ritmo em dia
 * util jogaria essa venda para fora da conta.
 *
 * `completo` e `parcial` vem separados porque o dia em curso esta pela metade (as 9h ele
 * tem quase nada) e entraria no ritmo puxando a media para baixo. O ritmo sai dos dias
 * fechados; o parcial so abate do que ainda falta vender.
 */
router.get("/vendas-mes-atual", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const hoje = new Date();
    const ano = Number(req.query.ano) || hoje.getFullYear();
    const mes = Number(req.query.mes) || hoje.getMonth() + 1;
    if (!Number.isInteger(ano) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
      return res.status(400).json({ success: false, error: "ano/mes invalidos" });
    }

    const pad = (n) => String(n).padStart(2, "0");
    const inicio = `${ano}-${pad(mes)}-01`;
    const fim = mes === 12 ? `${ano + 1}-01-01` : `${ano}-${pad(mes + 1)}-01`;
    const diasNoMes = new Date(ano, mes, 0).getDate();
    // Dia em curso: so existe se o mes pedido for o mes de hoje. Para um mes passado o
    // mes inteiro esta fechado e nao ha parcial.
    const mesEhOCorrente = ano === hoje.getFullYear() && mes === hoje.getMonth() + 1;
    const diaEmCurso = mesEhOCorrente ? hoje.getDate() : null;
    const corte = diaEmCurso ? `${ano}-${pad(mes)}-${pad(diaEmCurso)}` : fim;

    const result = await pool.query(`
      SELECT v.idproduto::TEXT AS idproduto,
             COALESCE(SUM(v.qt_liquida) FILTER (WHERE v.data < $3::DATE), 0)::FLOAT AS completo,
             COALESCE(SUM(v.qt_liquida) FILTER (WHERE v.data >= $3::DATE), 0)::FLOAT AS parcial,
             MAX(v.data)::TEXT AS ultima
        FROM public.mv_vendas_qtd v
       WHERE v.idproduto IS NOT NULL
         AND v.data >= $1::DATE AND v.data < $2::DATE
       GROUP BY v.idproduto
    `, [inicio, fim, corte]);

    const data = {};
    let ultimaData = null;
    for (const row of result.rows) {
      const completo = Number(row.completo) || 0;
      const parcial = Number(row.parcial) || 0;
      if (completo === 0 && parcial === 0) continue;
      data[String(row.idproduto)] = { completo, parcial };
      if (row.ultima && (!ultimaData || row.ultima > ultimaData)) ultimaData = row.ultima;
    }

    // Dias fechados: ate ontem, mas nunca alem do que a carga do BI ja trouxe — se ela
    // estiver atrasada, medir o ritmo sobre dias sem dado inventaria uma queda de venda.
    const diaUltimaVenda = ultimaData ? Number(String(ultimaData).slice(8, 10)) : 0;
    const diasCompletos = diaEmCurso
      ? Math.max(0, Math.min(diaEmCurso - 1, diaUltimaVenda))
      : diasNoMes;
    const diasFaltantes = Math.max(0, diasNoMes - diasCompletos);

    // Forma do mes: quanto da venda ja costuma ter acontecido quando `diasCompletos` dos
    // `diasNoMes` passaram. O frontend projeta o fechamento com isto em vez de ritmo
    // linear. `null` = sem historico suficiente; ali ele cai no linear de antes.
    const curva = await fracaoVendaEsperada(pool, diasCompletos / diasNoMes);

    return res.json({
      success: true,
      ano,
      mes,
      diasNoMes,
      diasCompletos,
      diasFaltantes,
      fracaoVendaEsperada: curva ? Number(curva.fracao.toFixed(6)) : null,
      curvaMesesAmostra: curva ? curva.meses : 0,
      // Curva completa, indexada pelo dia (curva[0] = 0, curva[d] = fracao ao fim do dia d).
      curvaMesAcumulada: await curvaDoMes(pool, diasNoMes),
      ultimaData,
      skus: Object.keys(data).length,
      data,
    });
  } catch (error) {
    console.error("[producao/vendas-mes-atual] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar venda do mes atual",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/pedidos-item
 * Pedido por item (linha a linha, com cd_lote e cd_cliente), em vez do agregado
 * por produto já exposto em /api/producao/matriz (demanda.pedidos_pendentes).
 * Fase 0 do plano de unificação plano/disponibilidade/atendimento.
 *
 * cd_produto ou cd_pedido é obrigatório: vr_ped_pedidoi tem 7,3 milhões de linhas
 * sem filtro (medido em 2026-11-13) e puxar tudo de uma vez derruba o pool de
 * conexões do banco.
 *
 * Query params:
 *   cd_produto  - lista separada por vírgula (ex: 123,456)
 *   cd_pedido   - lista separada por vírgula (ex: 96816,96817)
 *   snapshot    - opcional, "true" para também persistir em app_pedido_item_snapshot
 */
router.get("/pedidos-item", async (req, res) => {
  const parseLista = (v) => (v ? String(v).split(",").map((x) => x.trim()).filter(Boolean) : undefined);
  const cdProduto = parseLista(req.query.cd_produto);
  const cdPedido = parseLista(req.query.cd_pedido);

  if (!cdProduto && !cdPedido) {
    return res.status(400).json({
      success: false,
      error: "Informe cd_produto ou cd_pedido (vr_ped_pedidoi tem 7,3M de linhas sem filtro)",
    });
  }

  try {
    const pool = req.app.get("pool");
    const itens = await buscarPedidosPorItem(pool, { cdProduto, cdPedido });

    let snapshot = null;
    if (req.query.snapshot === "true") {
      snapshot = await salvarSnapshotPedidosItem(pool, itens);
    }

    return res.json({ success: true, data: itens, total: itens.length, snapshot });
  } catch (error) {
    console.error("[producao/pedidos-item] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar pedidos por item",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/disponibilidade-venda
 * Lê mv_geo3 diretamente (estoque + produção + lotes MA/MG/PX/UL), a mesma
 * fonte já usada pela área comercial para oferecer venda. Mesma query do
 * dashboard-disponibilidade isolado, agora pelo backend principal.
 * Fase 1 do plano de unificação plano/disponibilidade/atendimento.
 *
 * Query params:
 *   idproduto - opcional, lista separada por vírgula; omitido = toda a mv_geo3 (cache 1h)
 *   refresh   - opcional, "true" para ignorar o cache (só válido sem idproduto)
 */
router.get("/disponibilidade-venda", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const idproduto = req.query.idproduto
      ? String(req.query.idproduto).split(",").map((v) => v.trim()).filter(Boolean)
      : undefined;

    const data = await buscarDisponibilidadeVenda(pool, {
      idproduto,
      forceRefresh: req.query.refresh === "true",
    });

    return res.json({ success: true, data, total: data.length });
  } catch (error) {
    console.error("[producao/disponibilidade-venda] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar mv_geo3",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/alocacao-pedidos?idproduto=
 * Motor de alocação (ATP): ordena os pedidos pendentes daquele produto por
 * cd_lote (mais antigo primeiro) e consome a oferta disponível (estoque+processo
 * hoje, depois os baldes do plano MA/PX/UL...), período a período. Mostra quem
 * fica sem atender e por quê — não grava nada no ERP, só diagnóstico.
 * Fase 2 do plano de unificação plano/disponibilidade/atendimento.
 */
router.get("/alocacao-pedidos", async (req, res) => {
  const idproduto = req.query.idproduto ? String(req.query.idproduto).trim() : "";
  if (!idproduto) {
    return res.status(400).json({ success: false, error: "Informe idproduto" });
  }

  try {
    const pool = req.app.get("pool");
    const pedidos = await buscarPedidosPorItem(pool, { cdProduto: [idproduto] });
    const pendentes = pedidos.filter((p) => Number(p.qt_pendente || 0) > 0);

    const resultado = await alocarEPersistirProduto(pool, {
      cdProduto: idproduto,
      pedidos: pendentes,
    });

    return res.json({ success: true, idproduto, ...resultado });
  } catch (error) {
    console.error("[producao/alocacao-pedidos] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao alocar pedidos",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/negativo-causa?idproduto=
 * Saldo projetado por período (igual ao calcularDisp de recuperar-negativos)
 * com causa-raiz classificada e persistida em app_negativo_causa. Fase 3 do
 * plano de unificação plano/disponibilidade/atendimento. Ver nota no topo de
 * negativoService.js sobre a simplificação do fator de mês corrente.
 */
router.get("/negativo-causa", async (req, res) => {
  const idproduto = req.query.idproduto ? String(req.query.idproduto).trim() : "";
  if (!idproduto) {
    return res.status(400).json({ success: false, error: "Informe idproduto" });
  }

  try {
    const pool = req.app.get("pool");
    const resultado = await calcularEPersistirNegativo(pool, idproduto);
    return res.json({ success: true, idproduto, ...resultado });
  } catch (error) {
    console.error("[producao/negativo-causa] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao calcular causa de negativo",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/historia-produto?idproduto=
 * Agregador de leitura: identidade do produto + plano/OP/estoque/pedidos/causa
 * de negativo, para a tela "história do produto" (Fase 4). Nada é escrito no
 * ERP aqui; é só composição do que as Fases 0-3 já calculam.
 */
router.get("/historia-produto", async (req, res) => {
  const idproduto = req.query.idproduto ? String(req.query.idproduto).trim() : "";
  if (!idproduto) {
    return res.status(400).json({ success: false, error: "Informe idproduto" });
  }

  try {
    const pool = req.app.get("pool");
    const catalogo = await buscarCatalogoProdutos(pool, { cdProduto: idproduto, limit: 1 });
    const produto = catalogo[0] || null;
    const historia = await buscarHistoriaProduto(pool, idproduto);

    return res.json({ success: true, idproduto, produto, ...historia });
  } catch (error) {
    console.error("[producao/historia-produto] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao montar história do produto",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/carteira/macro
 * Operação Integrada, nível 1: a carteira de pedidos inteira (sem precisar de
 * SKU) confrontada contra a oferta bruta (estoque, produção, plano MA/PX, UL,
 * fora do horizonte GEO). Nenhum número aqui é "alocação" — isso é a
 * Entrega 2. Fontes reaproveitadas: cache da matriz oficial, mv_geo3.
 */
router.get("/carteira/macro", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const macro = await montarMacro(pool, {});
    const mvGeo3Atualizacao = lerUltimaAtualizacaoMvGeo3();
    return res.json({ success: true, ...macro, mvGeo3Atualizacao });
  } catch (error) {
    console.error("[producao/carteira/macro] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao montar visão macro da carteira", details: error.message });
  }
});

/**
 * GET /api/producao/carteira/lotes
 * Nível 2: carteira agrupada por cd_lote (lote comercial), ordenada
 * cronologicamente (não é a prioridade oficial — ainda não validada).
 */
router.get("/carteira/lotes", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const resultado = await montarLotes(pool, {});
    return res.json({ success: true, ...resultado });
  } catch (error) {
    console.error("[producao/carteira/lotes] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao montar lotes comerciais", details: error.message });
  }
});

/**
 * GET /api/producao/carteira/lotes/:cdLote/pedidos
 * Nível 3: pedidos de um lote comercial, com seus itens. Use "(sem lote)"
 * (ou vazio) para ver os pedidos sem cd_lote.
 */
router.get("/carteira/lotes/:cdLote/pedidos", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdLote = decodeURIComponent(req.params.cdLote || "");
    const pedidos = await buscarPedidosDoLote(pool, cdLote, {});
    return res.json({ success: true, cdLote, pedidos });
  } catch (error) {
    console.error("[producao/carteira/lotes/:cdLote/pedidos] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao buscar pedidos do lote", details: error.message });
  }
});

router.get("/agenda-estoque", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const forceRefresh = req.query.refresh === "true";
    if (!forceRefresh && agendaEstoqueCache.data && (Date.now() - agendaEstoqueCache.timestamp) < AGENDA_ESTOQUE_TTL_MS) {
      return res.json({ success: true, fromCache: true, ...agendaEstoqueCache.data });
    }

    const resultado = await buscarAgendaEstoque(pool);
    agendaEstoqueCache.data = { data: resultado, meta: resultado.meta };
    agendaEstoqueCache.timestamp = Date.now();
    return res.json({ success: true, fromCache: false, data: resultado, meta: resultado.meta });
  } catch (error) {
    console.error("[producao/agenda-estoque] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao montar agenda de estoque",
      details: error.message,
    });
  }
});

/**
 * GET /api/producao/lotes-execucao-matriz
 * Matriz operacional dos lotes: gerado, em processo e finalizado.
 */
router.get("/lotes-execucao-matriz", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const marca = String(req.query.marca || "LIEBE").trim().toUpperCase();
    const statusList = String(req.query.status || "EM LINHA,NOVA COLECAO")
      .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);

    const result = await pool.query(`
      WITH lotes AS (
        SELECT
          a.cd_produto::TEXT AS sku,
          UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) AS periodo,
          a.nr_lote::TEXT AS nr_lote,
          SUM(COALESCE(a.qt_lote, 0))::FLOAT AS qtd_lote,
          SUM(COALESCE(a.qt_gerouop, 0))::FLOAT AS qtd_gerouop,
          SUM(COALESCE(a.qt_real, 0))::FLOAT AS qtd_real,
          SUM(COALESCE(a.qt_finalizada, 0))::FLOAT AS qtd_finalizada,
          ARRAY_AGG(DISTINCT a.nr_op::TEXT) FILTER (WHERE a.nr_op IS NOT NULL) AS ops
        FROM vr_pcp_loteplop a
        JOIN pcp_lotepv p ON p.nr_lote = a.nr_lote
        WHERE p.tp_situacao = 1
          AND UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) = ANY(ARRAY[${PERIODOS_PLANO.map((x) => `'${x}'`).join(',')}]::TEXT[])
        GROUP BY a.cd_produto, p.cd_auxiliar, a.nr_lote
      ),
      consolidados AS (
        SELECT
          l.sku,
          l.periodo,
          SUM(l.qtd_lote)::FLOAT AS qtd_lote,
          SUM(l.qtd_gerouop)::FLOAT AS qtd_gerouop,
          SUM(l.qtd_real)::FLOAT AS qtd_real,
          SUM(l.qtd_finalizada)::FLOAT AS qtd_finalizada,
          ARRAY_AGG(DISTINCT l.nr_lote) AS lotes,
          ARRAY(SELECT DISTINCT op FROM lotes lx CROSS JOIN LATERAL unnest(lx.ops) op WHERE lx.sku = l.sku AND lx.periodo = l.periodo) AS ops
        FROM lotes l
        GROUP BY l.sku, l.periodo
      )
      SELECT
        c.*,
        f_dic_prd_nivel(c.sku::BIGINT, 'CD'::bpchar) AS referencia,
        f_dic_prd_nivel(c.sku::BIGINT, 'DS'::bpchar) AS produto,
        g.ds_cor AS cor,
        g.ds_tamanho AS tamanho,
        f_dic_prd_classificacao(c.sku::BIGINT, 'DS'::text, 802::bigint) AS continuidade,
        CASE
          WHEN c.qtd_real > 0 AND c.qtd_finalizada >= c.qtd_real THEN 'FINALIZADO'
          WHEN c.qtd_real > c.qtd_finalizada THEN 'EM_PROCESSO'
          WHEN c.qtd_gerouop > 0 THEN 'GERADO'
          ELSE 'PLANEJADO'
        END AS situacao
      FROM consolidados c
      LEFT JOIN vr_prd_prdgrade g ON g.cd_produto::TEXT = c.sku
      WHERE UPPER(TRIM(COALESCE(f_dic_prd_classificacao(c.sku::BIGINT, 'DS'::text, 20::bigint), ''))) = $1
        AND UPPER(TRIM(COALESCE(f_dic_prd_classificacao(c.sku::BIGINT, 'DS'::text, 27::bigint), ''))) = ANY($2)
      ORDER BY referencia, c.sku, c.periodo
    `, [marca, statusList]);

    return res.json({
      success: true,
      data: result.rows.map((row) => ({
        sku: String(row.sku || ''),
        referencia: String(row.referencia || 'SEM REFERENCIA').trim(),
        produto: String(row.produto || '').trim(),
        cor: String(row.cor || '').trim(),
        tamanho: String(row.tamanho || '').trim(),
        continuidade: String(row.continuidade || 'SEM CONTINUIDADE').trim(),
        periodo: String(row.periodo || '').trim().toUpperCase(),
        qtdLote: Math.round(Number(row.qtd_lote || 0)),
        qtdGerouOp: Math.round(Number(row.qtd_gerouop || 0)),
        qtdReal: Math.round(Number(row.qtd_real || 0)),
        qtdFinalizada: Math.round(Number(row.qtd_finalizada || 0)),
        qtdProcesso: Math.max(0, Math.round(Number(row.qtd_real || 0) - Number(row.qtd_finalizada || 0))),
        lotes: Array.isArray(row.lotes) ? row.lotes.map(String) : [],
        ops: Array.isArray(row.ops) ? row.ops.filter(Boolean).map(String) : [],
        situacao: String(row.situacao || 'PLANEJADO'),
      }))
    });
  } catch (error) {
    console.error("[lotes-execucao-matriz] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao consultar execucao dos lotes", details: error.message });
  }
});

/**
 * GET /api/producao/estoque-minimo-fechamentos
 * Reconstrói o estoque mínimo dos três últimos meses fechados.
 */
router.all("/estoque-minimo-fechamentos", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const marca = String(req.query.marca || "LIEBE").trim().toUpperCase();
    const statusList = String(req.query.status || "EM LINHA,NOVA COLECAO")
      .split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
    const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.map((id) => String(id || '').trim()).filter(Boolean))] : [];
    const hoje = new Date();
    const fechamentos = [3, 2, 1].map((voltar) => {
      const d = new Date(hoje.getFullYear(), hoje.getMonth() - voltar, 1);
      return { ano: d.getFullYear(), mes: d.getMonth() + 1, label: d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '') };
    });
    const primeiro = fechamentos[0];
    const inicio = new Date(primeiro.ano - 1, primeiro.mes <= 6 ? 0 : 6, 1);
    const inicioIso = inicio.toISOString().slice(0, 10);
    const anosVendas = [...new Set([primeiro.ano - 1, primeiro.ano])];

    if (!ids.length) return res.json({ success: true, fechamentos, data: [] });
    const idsNumericos = ids.map((id) => Number(id)).filter(Number.isFinite);
    const result = await pool.query(`
      SELECT v.idproduto::TEXT AS sku, EXTRACT(YEAR FROM v.data)::INT AS ano, EXTRACT(MONTH FROM v.data)::INT AS mes, SUM(v.qt_liquida)::FLOAT AS qtd
      FROM vr_vendas_qtd v
      WHERE v.idproduto = ANY($1::BIGINT[])
        AND EXTRACT(YEAR FROM v.data)::INT = ANY($2::INT[])
      GROUP BY v.idproduto, EXTRACT(YEAR FROM v.data), EXTRACT(MONTH FROM v.data)
    `, [idsNumericos, anosVendas]);

    const vendas = new Map();
    for (const row of result.rows) {
      const sku = String(row.sku);
      const mes = `${row.ano}-${String(row.mes).padStart(2, '0')}`;
      if (!vendas.has(sku)) vendas.set(sku, new Map());
      vendas.get(sku).set(mes, Number(row.qtd || 0));
    }
    const calcular = (sku, fechamento) => {
      const mapa = vendas.get(sku) || new Map();
      const semInicio = new Date(fechamento.ano - 1, fechamento.mes <= 6 ? 0 : 6, 1);
      const semFim = new Date(semInicio.getFullYear(), semInicio.getMonth() + 6, 1);
      let sem = 0;
      for (let d = new Date(semInicio); d < semFim; d.setMonth(d.getMonth() + 1)) sem += mapa.get(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) || 0;
      let tri = 0;
      for (let offset = 3; offset >= 1; offset -= 1) {
        const d = new Date(fechamento.ano, fechamento.mes - offset, 1);
        tri += mapa.get(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`) || 0;
      }
      const mediaSem = sem / 6;
      const mediaTri = tri / 3;
      let variacao = mediaSem ? ((mediaTri - mediaSem) / mediaSem) * 100 : null;
      let minimo = !mediaSem ? mediaTri : !mediaTri ? mediaSem : (variacao >= 49 || variacao <= -50) ? mediaTri : (mediaSem + mediaTri) / 2;
      return { minimo, variacao, mediaSem, mediaTri };
    };

    const data = Array.from(vendas.keys()).map((sku) => {
      const valores = fechamentos.map((fechamento) => calcular(sku, fechamento));
      // Venda mes a mes do periodo consultado. O endpoint ja tinha isso em memoria e
      // descartava; sem ele nao da para auditar de onde sai cada media.
      const mapa = vendas.get(sku) || new Map();
      const vendasMensais = Array.from(mapa.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([mes, qtd]) => ({ mes, qtd }));
      return {
        sku,
        vendasMensais,
        fechamentos: fechamentos.map((fechamento, index) => ({ ...fechamento, ...valores[index], minimo: Math.round(valores[index].minimo * 100) / 100 })),
        variacao12: valores[0].minimo ? ((valores[1].minimo - valores[0].minimo) / valores[0].minimo) * 100 : null,
        variacao23: valores[1].minimo ? ((valores[2].minimo - valores[1].minimo) / valores[1].minimo) * 100 : null,
      };
    });
    return res.json({ success: true, fechamentos, data });
  } catch (error) {
    console.error("[estoque-minimo-fechamentos] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao reconstruir estoque mínimo", details: error.message });
  }
});

/**
 * GET /api/producao/consumo-mp-lotes
 * Calcula o consumo de MP baseado nos lotes reais (qt_lote), não na matriz
 */
router.get("/consumo-mp-lotes", async (req, res) => {
  try {
    const pool = req.app.get("pool");

    console.log(`[consumo-mp-lotes] Iniciando calculo...`);
    const t0 = Date.now();

    // 1. Buscar lotes por produto/período (todos os lotes ativos)
    const lotesResult = await pool.query(`
      SELECT
        a.cd_produto,
        UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) AS periodo,
        SUM(COALESCE(a.qt_lote, 0))::FLOAT AS qt_lote,
        SUM(COALESCE(a.qt_gerouop, 0))::FLOAT AS qt_gerouop
      FROM vr_pcp_lotepl2 a
      LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
      WHERE p.cd_auxiliar IN ('MA', 'PX', 'UL', 'QT', 'QU')
        AND p.tp_situacao = 1
      GROUP BY a.cd_produto, p.cd_auxiliar
    `);

    console.log(`[consumo-mp-lotes] Encontrados ${lotesResult.rows.length} registros de lotes`);

    // Agrupar lotes por produto
    const lotesPorProduto = {};
    for (const row of lotesResult.rows) {
      const cdProduto = String(row.cd_produto || '').trim();
      const periodo = String(row.periodo || '').toUpperCase();
      if (!cdProduto || !['MA', 'PX', 'UL', 'QT', 'QU'].includes(periodo)) continue;

      if (!lotesPorProduto[cdProduto]) {
        lotesPorProduto[cdProduto] = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0, gerouOp: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 } };
      }
      lotesPorProduto[cdProduto][periodo] = Number(row.qt_lote || 0);
      lotesPorProduto[cdProduto].gerouOp[periodo] = Number(row.qt_gerouop || 0);
    }

    const produtosComLote = Object.keys(lotesPorProduto);
    console.log(`[consumo-mp-lotes] ${produtosComLote.length} produtos com lotes`);

    if (produtosComLote.length === 0) {
      return res.json({
        success: true,
        data: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 },
        gerouOp: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 },
        pendente: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 },
        qtdLote: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 },
        qtdGerouOp: { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 },
      });
    }

    // 2. Buscar estrutura de MP para os produtos (primeiro nível)
    let estruturaResult;
    try {
      estruturaResult = await pool.query(`
        SELECT
          c.cd_produtopa::TEXT AS cd_produto,
          c.cd_produtomp::TEXT AS cd_componente,
          SUM(COALESCE(c.qt_consumo, 0))::FLOAT AS qt_utilizada
        FROM vr_pcp_fccconsumo c
        WHERE c.cd_produtopa::TEXT = ANY($1::TEXT[])
        GROUP BY c.cd_produtopa, c.cd_produtomp
      `, [produtosComLote]);
    } catch {
      estruturaResult = await pool.query(`
        SELECT
          c.cd_produtopa::TEXT AS cd_produto,
          c.cd_produtomp::TEXT AS cd_componente,
          SUM(COALESCE(c.qt_consumo, 0))::FLOAT AS qt_utilizada
        FROM vr_pcp_fcconsumo c
        WHERE c.cd_produtopa::TEXT = ANY($1::TEXT[])
        GROUP BY c.cd_produtopa, c.cd_produtomp
      `, [produtosComLote]);
    }

    console.log(`[consumo-mp-lotes] Encontrados ${estruturaResult.rows.length} registros de estrutura`);

    const componentesMp = Array.from(new Set(
      estruturaResult.rows
        .map((row) => String(row.cd_componente || '').trim())
        .filter(Boolean)
    ));

    const custoPorMp = {};
    if (componentesMp.length > 0) {
      const custosResult = await pool.query(`
        SELECT
          c.cd_produtomp::TEXT AS cd_componente,
          MAX(COALESCE(
            f_prd_valor_produto2(
              '1'::bigint,
              '1'::bigint,
              'C'::bpchar,
              '2'::bigint,
              c.cd_produtomp,
              NULL::timestamp
            ), 0
          ))::FLOAT AS custo_mp
        FROM vr_pcp_fcconsumo c
        WHERE c.cd_produtomp::TEXT = ANY($1::TEXT[])
        GROUP BY c.cd_produtomp
      `, [componentesMp]);

      for (const row of custosResult.rows) {
        const cdComponente = String(row.cd_componente || '').trim();
        const custo = Number(row.custo_mp || 0);
        if (cdComponente && custo > 0) custoPorMp[cdComponente] = custo;
      }
    }

    console.log(`[consumo-mp-lotes] MPs com custo=${Object.keys(custoPorMp).length}/${componentesMp.length}`);

    // Agrupar estrutura por produto
    const estruturaPorProduto = {};
    for (const row of estruturaResult.rows) {
      const cdProduto = String(row.cd_produto || '').trim();
      const cdComponente = String(row.cd_componente || '').trim();
      if (!cdProduto) continue;

      if (!estruturaPorProduto[cdProduto]) {
        estruturaPorProduto[cdProduto] = [];
      }
      estruturaPorProduto[cdProduto].push({
        cdComponente,
        qtUtilizada: Number(row.qt_utilizada || 0),
        custoMp: Number(custoPorMp[cdComponente] || 0),
      });
    }

    // 3. Calcular consumo de MP por período
    const consumoPorPeriodo = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
    const consumoGerouOp = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
    const consumoPendente = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
    const qtdLotePorPeriodo = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
    const qtdGerouOpPorPeriodo = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };

    for (const cdProduto of produtosComLote) {
      const lotes = lotesPorProduto[cdProduto];
      const estrutura = estruturaPorProduto[cdProduto] || [];

      // Calcular custo de MP por unidade do produto
      let custoMpPorUnidade = 0;
      for (const comp of estrutura) {
        custoMpPorUnidade += comp.qtUtilizada * comp.custoMp;
      }

      // Calcular consumo por período
      for (const periodo of ['MA', 'PX', 'UL', 'QT', 'QU']) {
        const qtLote = lotes[periodo] || 0;
        const qtGerouOp = lotes.gerouOp[periodo] || 0;
        const qtPendente = Math.max(0, qtLote - qtGerouOp);

        qtdLotePorPeriodo[periodo] += qtLote;
        qtdGerouOpPorPeriodo[periodo] += qtGerouOp;
        consumoPorPeriodo[periodo] += qtLote * custoMpPorUnidade;
        consumoGerouOp[periodo] += qtGerouOp * custoMpPorUnidade;
        consumoPendente[periodo] += qtPendente * custoMpPorUnidade;
      }
    }

    console.log(`[consumo-mp-lotes] Calculo concluido em ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log(`[consumo-mp-lotes] Consumo MA=${consumoPorPeriodo.MA.toFixed(2)}, PX=${consumoPorPeriodo.PX.toFixed(2)}`);

    return res.json({
      success: true,
      data: consumoPorPeriodo,
      gerouOp: consumoGerouOp,
      pendente: consumoPendente,
      qtdLote: qtdLotePorPeriodo,
      qtdGerouOp: qtdGerouOpPorPeriodo,
    });
  } catch (error) {
    console.error("[consumo-mp-lotes] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao calcular consumo de MP por lotes",
      details: error.message
    });
  }
});

router.get("/orcamento-mp-rotina", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const solicitado = Number(req.query.limite);
    const limite = Number.isFinite(solicitado) && solicitado > 0
      ? Math.min(52, Math.max(1, Math.trunc(solicitado))) : 12;
    const resultado = await pool.query(`
      SELECT id, executado_em, status, pasta, resumo, erro
      FROM public.app_orcamento_rotina ORDER BY id DESC LIMIT $1
    `, [limite]);
    const historico = resultado.rows;
    let itens = [];
    try {
      const ultima = await pool.query(`
        SELECT itens FROM public.app_orcamento_rotina
        WHERE status = 'OK' ORDER BY id DESC LIMIT 1
      `);
      itens = Array.isArray(ultima.rows[0]?.itens) ? ultima.rows[0].itens : [];
    } catch (error) {
      if (error.code !== "42703") throw error;
    }
    return res.json({ success: true, historico, ultima: historico.find((h) => h.status === "OK") || null, itens });
  } catch (error) {
    if (error.code === "42P01") return res.json({ success: true, historico: [], itens: [] });
    return res.status(500).json({ success: false, error: "Erro ao consultar rotina do orçamento MP", details: error.message });
  }
});

router.get("/orcamento-mp-cache", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const key = String(req.query.key || ORCAMENTO_MP_CACHE_KEY);
    await ensureOrcamentoMpCacheTable(pool);

    const result = await pool.query(`
      SELECT payload, updated_at
      FROM public.app_orcamento_mp_cache
      WHERE cache_key = $1
      LIMIT 1
    `, [key]);

    if (!result.rows.length) {
      return res.status(200).json({ success: true, exists: false, data: null });
    }

    return res.status(200).json({
      success: true,
      exists: true,
      updatedAt: result.rows[0].updated_at,
      data: result.rows[0].payload,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar cache do orcamento MP",
      details: error.message
    });
  }
});

router.post("/orcamento-mp-cache", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const key = String(req.body?.key || ORCAMENTO_MP_CACHE_KEY);
    const payload = req.body?.payload;

    if (!payload || typeof payload !== "object") {
      return res.status(400).json({ success: false, error: "Payload de cache invalido" });
    }

    await ensureOrcamentoMpCacheTable(pool);
    const result = await pool.query(`
      INSERT INTO public.app_orcamento_mp_cache (cache_key, payload, updated_at)
      VALUES ($1, $2::jsonb, NOW())
      ON CONFLICT (cache_key)
      DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
      RETURNING updated_at
    `, [key, JSON.stringify(payload)]);

    return res.status(200).json({
      success: true,
      updatedAt: result.rows[0]?.updated_at || new Date().toISOString(),
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao salvar cache do orcamento MP",
      details: error.message
    });
  }
});

/**
 * DELETE /api/producao/orcamento-mp-cache
 * Limpa o cache do orçamento MP para forçar recarga dos dados
 */
router.delete("/orcamento-mp-cache", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const key = String(req.query?.key || ORCAMENTO_MP_CACHE_KEY);

    await ensureOrcamentoMpCacheTable(pool);
    await pool.query(`DELETE FROM public.app_orcamento_mp_cache WHERE cache_key = $1`, [key]);

    return res.status(200).json({
      success: true,
      message: "Cache do orcamento MP limpo com sucesso",
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao limpar cache do orcamento MP",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/em-processo-local/:cdProduto
 * Retorna detalhes de produção em processo por local (setor)
 * Mostra em qual local está cada quantidade em processo
 *
 * Path params:
 * - cdProduto: código do produto
 */
router.get("/em-processo-local/:cdProduto", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdProduto = Number(req.params.cdProduto);

    if (isNaN(cdProduto)) {
      return res.status(400).json({
        success: false,
        error: "Código do produto inválido"
      });
    }

    const locais = await buscarEmProcessoPorLocal(pool, cdProduto);

    const totalEmProcesso = locais.reduce((acc, l) => acc + l.qtd_em_processo, 0);

    return res.status(200).json({
      success: true,
      cd_produto: cdProduto,
      total_em_processo: totalEmProcesso,
      total_locais: locais.length,
      data: locais
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar produção por local",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/producao-por-local
 * Retorna visão completa de produção por local com estoque, pedidos, cobertura
 *
 * Query params:
 * - cd_local: filtrar por local específico
 * - marca: filtrar por marca (ex: "LIEBE")
 */
router.get("/producao-por-local", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const cdLocal = req.query.cd_local ? Number(req.query.cd_local) : null;
    const marca = req.query.marca ? String(req.query.marca).trim() : null;

    const dados = await buscarProducaoPorLocalCompleta(pool, { cdLocal, marca });

    return res.status(200).json({
      success: true,
      total: dados.length,
      data: dados
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar produção por local",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/locais
 * Retorna lista de locais de produção com produção ativa
 */
router.get("/locais", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const locais = await buscarLocaisProducao(pool);

    return res.status(200).json({
      success: true,
      total: locais.length,
      data: locais
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar locais de produção",
      details: error.message
    });
  }
});

/**
 * POST /api/producao/mp-cadastro
 * Salva cadastro de MPs (codigo e descricao) em tabela dedicada
 */
async function ensureMpCadastroTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.app_mp_cadastro (
      codigo TEXT PRIMARY KEY,
      descricao TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

router.post("/mp-cadastro", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const mps = req.body?.mps;

    if (!Array.isArray(mps) || mps.length === 0) {
      return res.status(400).json({ success: false, error: "Lista de MPs invalida" });
    }

    await ensureMpCadastroTable(pool);

    // Upsert em batch
    const values = mps.map((mp, i) => `($${i * 2 + 1}, $${i * 2 + 2}, NOW())`).join(", ");
    const params = mps.flatMap(mp => [String(mp.codigo || mp.idmateriaprima || ""), String(mp.descricao || mp.nome_materiaprima || "")]);

    await pool.query(`
      INSERT INTO public.app_mp_cadastro (codigo, descricao, updated_at)
      VALUES ${values}
      ON CONFLICT (codigo)
      DO UPDATE SET descricao = EXCLUDED.descricao, updated_at = NOW()
    `, params);

    return res.status(200).json({
      success: true,
      count: mps.length,
      message: `${mps.length} MPs salvos com sucesso`
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao salvar cadastro de MPs",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/ops-antigas
 * Retorna OPs em processo há mais de X dias (default 20)
 * Query params:
 * - dias: número de dias (padrão: 20)
 * - marca: filtrar por marca (padrão: LIEBE)
 * - status: filtrar por status (padrão: EM LINHA,NOVA COLECAO)
 * OTIMIZADO: Filtra OPs primeiro, depois aplica filtro de produtos
 */
router.get("/ops-antigas", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const diasMinimo = Number(req.query.dias) || 20;
    const marca = String(req.query.marca || "LIEBE").trim().toUpperCase();
    const statusParam = String(req.query.status || "EM LINHA,NOVA COLECAO").trim().toUpperCase();
    const statusList = statusParam.split(",").map(s => s.trim()).filter(Boolean);

    // OTIMIZADO: Primeiro pega as OPs antigas (rápido), depois filtra por marca/status
    const result = await pool.query(`
      WITH ops_em_processo AS (
        SELECT
          opi.cd_produto,
          opi.nr_op,
          opi.nr_ciclo,
          opc.dt_inicio,
          CURRENT_DATE - opc.dt_inicio::DATE AS dias_em_processo,
          SUM(opi.qt_real - COALESCE(opi.qt_finalizada, 0)) AS qtd_em_processo
        FROM vr_pcp_opi opi
        JOIN vr_pcp_opc opc
          ON opi.cd_empresa = opc.cd_empresa
          AND opi.nr_ciclo = opc.nr_ciclo
          AND opi.nr_op = opc.nr_op
        WHERE opi.cd_empresa = 1
          AND opc.dt_encerramento IS NULL
          AND opc.dt_inicio IS NOT NULL
          AND opc.dt_inicio::DATE >= DATE '2026-01-01'
          AND opc.dt_inicio::DATE < DATE '2027-01-01'
          AND opc.dt_inicio::DATE < CURRENT_DATE - $1::INTEGER
          AND opi.tp_situacao IN (5, 10, 15, 20)
          AND COALESCE(opc.cd_categoria, 0) <> 15
          AND (opi.qt_real - COALESCE(opi.qt_finalizada, 0)) > 0
        GROUP BY opi.cd_produto, opi.nr_op, opi.nr_ciclo, opc.dt_inicio
      ),
      grade_por_produto AS (
        SELECT
          g.cd_produto,
          MAX(g.nm_produto) AS descricao,
          MAX(g.cd_seqgrupo) AS referencia
        FROM vr_prd_prdgrade g
        GROUP BY g.cd_produto
      ),
      ops_com_grade AS (
        SELECT
          op.*,
          g.descricao,
          g.referencia,
          UPPER(TRIM(COALESCE(f_dic_prd_classificacao(op.cd_produto, 'DS'::text, 20::bigint), ''))) AS marca,
          UPPER(TRIM(COALESCE(f_dic_prd_classificacao(op.cd_produto, 'DS'::text, 27::bigint), ''))) AS status
        FROM ops_em_processo op
        LEFT JOIN grade_por_produto g ON g.cd_produto = op.cd_produto
      )
      SELECT cd_produto, nr_op, nr_ciclo, dt_inicio, dias_em_processo, qtd_em_processo, descricao, referencia
      FROM ops_com_grade
      WHERE marca = $2 AND status = ANY($3)
      ORDER BY dias_em_processo DESC, qtd_em_processo DESC
    `, [diasMinimo, marca, statusList]);

    // Calcular totais
    const totais = result.rows.reduce((acc, row) => {
      acc.qtdTotal += Number(row.qtd_em_processo || 0);
      acc.opKeys.add(`${row.cd_empresa || 1}|${row.nr_ciclo}|${row.nr_op}`);
      return acc;
    }, { qtdTotal: 0, opsCount: 0, opKeys: new Set() });
    totais.opsCount = totais.opKeys.size;
    delete totais.opKeys;

    // Agrupar por faixa de dias
    const porFaixa = {
      "20-30 dias": { qtd: 0, ops: 0 },
      "31-45 dias": { qtd: 0, ops: 0 },
      "46-60 dias": { qtd: 0, ops: 0 },
      "60+ dias": { qtd: 0, ops: 0 },
    };
    const opsPorFaixa = {
      "20-30 dias": new Set(),
      "31-45 dias": new Set(),
      "46-60 dias": new Set(),
      "60+ dias": new Set(),
    };
    for (const row of result.rows) {
      const dias = Number(row.dias_em_processo || 0);
      const qtd = Number(row.qtd_em_processo || 0);
      const opKey = `${row.cd_empresa || 1}|${row.nr_ciclo}|${row.nr_op}`;
      if (dias <= 30) {
        porFaixa["20-30 dias"].qtd += qtd;
        opsPorFaixa["20-30 dias"].add(opKey);
      } else if (dias <= 45) {
        porFaixa["31-45 dias"].qtd += qtd;
        opsPorFaixa["31-45 dias"].add(opKey);
      } else if (dias <= 60) {
        porFaixa["46-60 dias"].qtd += qtd;
        opsPorFaixa["46-60 dias"].add(opKey);
      } else {
        porFaixa["60+ dias"].qtd += qtd;
        opsPorFaixa["60+ dias"].add(opKey);
      }
    }
    for (const faixa of Object.keys(porFaixa)) {
      porFaixa[faixa].ops = opsPorFaixa[faixa].size;
    }

    return res.status(200).json({
      success: true,
      diasMinimo,
      marca,
      status: statusList,
      totais,
      porFaixa,
      data: result.rows.map(row => ({
        cdProduto: row.cd_produto,
        nrOp: row.nr_op,
        nrCiclo: row.nr_ciclo,
        dtInicio: row.dt_inicio,
        diasEmProcesso: Number(row.dias_em_processo || 0),
        qtdEmProcesso: Number(row.qtd_em_processo || 0),
        descricao: row.descricao,
        referencia: row.referencia,
      }))
    });
  } catch (error) {
    console.error("[producao/ops-antigas] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar OPs antigas",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/plano-ops-geradas
 * Analisa a diferenca entre plano original e restante (OPs ja geradas)
 * Mostra quais SKUs tiveram OPs geradas por periodo
 */
router.get("/plano-ops-geradas", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const periodo = String(req.query.periodo || 'PX').toUpperCase();

    if (!['MA', 'PX', 'UL', 'QT', 'QU'].includes(periodo)) {
      return res.status(400).json({ success: false, error: "Periodo invalido" });
    }

    // Buscar SKUs com OPs geradas no periodo
    const result = await pool.query(`
      SELECT
        a.cd_produto::TEXT AS idproduto,
        f_dic_prd_nivel(a.cd_produto, 'DS'::bpchar) AS produto,
        p.cd_auxiliar AS periodo,
        SUM(COALESCE(a.qt_lote, 0))::FLOAT AS plano_original,
        SUM(COALESCE(a.qt_gerouop, 0))::FLOAT AS qt_gerou_op,
        SUM(GREATEST(a.qt_lote - COALESCE(a.qt_gerouop, 0), 0))::FLOAT AS plano_restante
      FROM vr_pcp_lotepl2 a
      LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
      WHERE p.tp_situacao = 1
        AND UPPER(p.cd_auxiliar) = $1
        AND COALESCE(a.qt_gerouop, 0) > 0
      GROUP BY a.cd_produto, p.cd_auxiliar
      ORDER BY SUM(COALESCE(a.qt_gerouop, 0)) DESC
      LIMIT 100
    `, [periodo]);

    // Calcular totais
    const totais = result.rows.reduce((acc, row) => {
      acc.planoOriginal += Number(row.plano_original || 0);
      acc.qtGerouOp += Number(row.qt_gerou_op || 0);
      acc.planoRestante += Number(row.plano_restante || 0);
      return acc;
    }, { planoOriginal: 0, qtGerouOp: 0, planoRestante: 0 });

    return res.status(200).json({
      success: true,
      periodo,
      totais: {
        planoOriginal: Math.round(totais.planoOriginal),
        qtGerouOp: Math.round(totais.qtGerouOp),
        planoRestante: Math.round(totais.planoRestante),
        skusComOp: result.rows.length
      },
      data: result.rows.map(row => ({
        idproduto: row.idproduto,
        referencia: row.referencia,
        produto: row.produto,
        planoOriginal: Math.round(Number(row.plano_original || 0)),
        qtGerouOp: Math.round(Number(row.qt_gerou_op || 0)),
        planoRestante: Math.round(Number(row.plano_restante || 0)),
        percentualGerado: Number(row.plano_original || 0) > 0
          ? Math.round((Number(row.qt_gerou_op || 0) / Number(row.plano_original || 0)) * 100)
          : 0
      }))
    });
  } catch (error) {
    console.error("[plano-ops-geradas] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar OPs geradas",
      details: error.message
    });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// VERSIONAMENTO DO ORCAMENTO MP
// ══════════════════════════════════════════════════════════════════════════════

async function ensureOrcamentoSnapshotsTable(pool) {
  // Verificar se a tabela existe primeiro para evitar erro de sequence duplicada
  const check = await pool.query(`
    SELECT EXISTS (
      SELECT FROM information_schema.tables
      WHERE table_schema = 'public'
      AND table_name = 'app_orcamento_mp_snapshots'
    )
  `);

  if (check.rows[0].exists) {
    // Tabela ja existe, mas pode ser de antes da coluna `payload`. Ela guarda a FOTO
    // COMPLETA da tela (linhas de MP cruas com todos os campos de periodo, dados vindos
    // do backend que nao derivam dessas linhas, configuracoes em vigor e os totais ja
    // calculados). As colunas antigas continuam alimentando a listagem e a comparacao.
    // ADD COLUMN IF NOT EXISTS e idempotente, entao rodar a cada chamada e barato.
    await pool.query(`
      ALTER TABLE public.app_orcamento_mp_snapshots
      ADD COLUMN IF NOT EXISTS payload JSONB NOT NULL DEFAULT '{}'::jsonb
    `);
    return;
  }

  await pool.query(`
    CREATE TABLE public.app_orcamento_mp_snapshots (
      id SERIAL PRIMARY KEY,
      descricao TEXT NOT NULL,
      marca TEXT NOT NULL DEFAULT 'LIEBE',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

      -- Totais gerais
      total_plano_original NUMERIC(15,2) NOT NULL DEFAULT 0,
      total_plano_atual NUMERIC(15,2) NOT NULL DEFAULT 0,
      total_diferenca NUMERIC(15,2) NOT NULL DEFAULT 0,

      -- Totais por periodo (JSONB: {MA: valor, PX: valor, ...})
      plano_original_por_periodo JSONB NOT NULL DEFAULT '{}',
      plano_atual_por_periodo JSONB NOT NULL DEFAULT '{}',

      -- Pecas PA por periodo
      pecas_pa_original_por_periodo JSONB NOT NULL DEFAULT '{}',
      pecas_pa_atual_por_periodo JSONB NOT NULL DEFAULT '{}',

      -- Detalhes por MP (array de objetos com idmp, artigo, valores)
      detalhes_mps JSONB NOT NULL DEFAULT '[]',

      -- Foto completa da tela, para reabrir exatamente como estava
      payload JSONB NOT NULL DEFAULT '{}',

      -- Metadata
      qtd_mps INTEGER NOT NULL DEFAULT 0,
      qtd_skus INTEGER NOT NULL DEFAULT 0
    )
  `);
}

/**
 * POST /api/producao/orcamento-mp-snapshot
 * Salva uma versao/snapshot do orcamento MP atual
 */
router.post("/orcamento-mp-snapshot", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoSnapshotsTable(pool);

    const {
      descricao,
      marca = 'LIEBE',
      totalPlanoOriginal = 0,
      totalPlanoAtual = 0,
      planoOriginalPorPeriodo = {},
      planoAtualPorPeriodo = {},
      pecasPaOriginalPorPeriodo = {},
      pecasPaAtualPorPeriodo = {},
      detalhesMps = [],
      qtdMps = 0,
      qtdSkus = 0,
      // Foto completa da tela. Os campos acima continuam sendo gravados porque a
      // listagem e a comparacao de snapshots leem deles; o payload e o que permite
      // reabrir a tela inteira exatamente como estava.
      payload = {},
    } = req.body;

    if (!descricao || !descricao.trim()) {
      return res.status(400).json({
        success: false,
        error: "Descricao e obrigatoria"
      });
    }

    const totalDiferenca = totalPlanoAtual - totalPlanoOriginal;

    const result = await pool.query(`
      INSERT INTO public.app_orcamento_mp_snapshots (
        descricao, marca, total_plano_original, total_plano_atual, total_diferenca,
        plano_original_por_periodo, plano_atual_por_periodo,
        pecas_pa_original_por_periodo, pecas_pa_atual_por_periodo,
        detalhes_mps, qtd_mps, qtd_skus, payload
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING id, created_at
    `, [
      descricao.trim(),
      marca,
      totalPlanoOriginal,
      totalPlanoAtual,
      totalDiferenca,
      JSON.stringify(planoOriginalPorPeriodo),
      JSON.stringify(planoAtualPorPeriodo),
      JSON.stringify(pecasPaOriginalPorPeriodo),
      JSON.stringify(pecasPaAtualPorPeriodo),
      JSON.stringify(detalhesMps),
      qtdMps,
      qtdSkus,
      JSON.stringify(payload)
    ]);

    return res.status(201).json({
      success: true,
      data: {
        id: result.rows[0].id,
        createdAt: result.rows[0].created_at,
        descricao: descricao.trim()
      }
    });
  } catch (error) {
    console.error("[orcamento-mp-snapshot] Erro ao salvar:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao salvar snapshot do orcamento",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/orcamento-mp-snapshots
 * Lista todos os snapshots salvos
 */
router.get("/orcamento-mp-snapshots", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoSnapshotsTable(pool);

    const marca = String(req.query.marca || 'LIEBE').trim().toUpperCase();

    const result = await pool.query(`
      SELECT
        id, descricao, marca, created_at,
        total_plano_original, total_plano_atual, total_diferenca,
        qtd_mps, qtd_skus
      FROM public.app_orcamento_mp_snapshots
      WHERE UPPER(marca) = $1
      ORDER BY created_at DESC
      LIMIT 100
    `, [marca]);

    return res.status(200).json({
      success: true,
      data: result.rows.map(row => ({
        id: row.id,
        descricao: row.descricao,
        marca: row.marca,
        createdAt: row.created_at,
        totalPlanoOriginal: Number(row.total_plano_original || 0),
        totalPlanoAtual: Number(row.total_plano_atual || 0),
        totalDiferenca: Number(row.total_diferenca || 0),
        qtdMps: Number(row.qtd_mps || 0),
        qtdSkus: Number(row.qtd_skus || 0),
      }))
    });
  } catch (error) {
    console.error("[orcamento-mp-snapshots] Erro ao listar:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao listar snapshots",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/orcamento-mp-snapshot/:id
 * Busca detalhes de um snapshot especifico
 */
router.get("/orcamento-mp-snapshot/:id", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoSnapshotsTable(pool);

    const id = Number(req.params.id);
    if (!id || isNaN(id)) {
      return res.status(400).json({ success: false, error: "ID invalido" });
    }

    const result = await pool.query(`
      SELECT * FROM public.app_orcamento_mp_snapshots WHERE id = $1
    `, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, error: "Snapshot nao encontrado" });
    }

    const row = result.rows[0];
    return res.status(200).json({
      success: true,
      data: {
        id: row.id,
        descricao: row.descricao,
        marca: row.marca,
        createdAt: row.created_at,
        totalPlanoOriginal: Number(row.total_plano_original || 0),
        totalPlanoAtual: Number(row.total_plano_atual || 0),
        totalDiferenca: Number(row.total_diferenca || 0),
        planoOriginalPorPeriodo: row.plano_original_por_periodo || {},
        planoAtualPorPeriodo: row.plano_atual_por_periodo || {},
        pecasPaOriginalPorPeriodo: row.pecas_pa_original_por_periodo || {},
        pecasPaAtualPorPeriodo: row.pecas_pa_atual_por_periodo || {},
        detalhesMps: row.detalhes_mps || [],
        qtdMps: Number(row.qtd_mps || 0),
        qtdSkus: Number(row.qtd_skus || 0),
        // Foto completa. Vem vazia em snapshots gravados antes desta coluna existir —
        // o frontend precisa tratar isso e avisar que a foto e antiga e incompleta,
        // em vez de montar uma tela pela metade fingindo estar certa.
        payload: row.payload || {},
      }
    });
  } catch (error) {
    console.error("[orcamento-mp-snapshot/:id] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao buscar snapshot",
      details: error.message
    });
  }
});

/**
 * GET /api/producao/orcamento-mp-snapshots/comparar
 * Compara dois snapshots
 */
router.get("/orcamento-mp-snapshots/comparar", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoSnapshotsTable(pool);

    const idA = Number(req.query.idA);
    const idB = Number(req.query.idB);

    if (!idA || !idB || isNaN(idA) || isNaN(idB)) {
      return res.status(400).json({ success: false, error: "IDs invalidos" });
    }

    const result = await pool.query(`
      SELECT * FROM public.app_orcamento_mp_snapshots WHERE id = ANY($1)
    `, [[idA, idB]]);

    if (result.rows.length !== 2) {
      return res.status(404).json({ success: false, error: "Um ou ambos snapshots nao encontrados" });
    }

    const snapA = result.rows.find(r => r.id === idA);
    const snapB = result.rows.find(r => r.id === idB);

    // Comparar totais
    const diferencaTotal = Number(snapB.total_plano_atual || 0) - Number(snapA.total_plano_atual || 0);

    // Comparar por periodo
    const periodosA = snapA.plano_atual_por_periodo || {};
    const periodosB = snapB.plano_atual_por_periodo || {};
    const diferencaPorPeriodo = {};
    for (const p of ['MA', 'PX', 'UL', 'QT', 'QU']) {
      diferencaPorPeriodo[p] = Number(periodosB[p] || 0) - Number(periodosA[p] || 0);
    }

    // Comparar MPs (simplificado - mostra MPs que mudaram)
    const mpsA = new Map((snapA.detalhes_mps || []).map(m => [m.idmp, m]));
    const mpsB = new Map((snapB.detalhes_mps || []).map(m => [m.idmp, m]));

    const mpsAlteradas = [];
    const mpsAdicionadas = [];
    const mpsRemovidas = [];

    for (const [idmp, mpB] of mpsB.entries()) {
      const mpA = mpsA.get(idmp);
      if (!mpA) {
        mpsAdicionadas.push({ idmp, ...mpB });
      } else {
        const diffValor = Number(mpB.valorTotal || 0) - Number(mpA.valorTotal || 0);
        if (Math.abs(diffValor) > 0.01) {
          mpsAlteradas.push({
            idmp,
            artigo: mpB.artigo,
            valorAntes: Number(mpA.valorTotal || 0),
            valorDepois: Number(mpB.valorTotal || 0),
            diferenca: diffValor
          });
        }
      }
    }

    for (const [idmp, mpA] of mpsA.entries()) {
      if (!mpsB.has(idmp)) {
        mpsRemovidas.push({ idmp, ...mpA });
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        snapshotA: {
          id: snapA.id,
          descricao: snapA.descricao,
          createdAt: snapA.created_at,
          totalPlanoAtual: Number(snapA.total_plano_atual || 0)
        },
        snapshotB: {
          id: snapB.id,
          descricao: snapB.descricao,
          createdAt: snapB.created_at,
          totalPlanoAtual: Number(snapB.total_plano_atual || 0)
        },
        comparacao: {
          diferencaTotal,
          diferencaPorPeriodo,
          mpsAdicionadas: mpsAdicionadas.length,
          mpsRemovidas: mpsRemovidas.length,
          mpsAlteradas: mpsAlteradas.length,
          detalhesAlteracoes: {
            adicionadas: mpsAdicionadas.slice(0, 20),
            removidas: mpsRemovidas.slice(0, 20),
            alteradas: mpsAlteradas
              .sort((a, b) => Math.abs(b.diferenca) - Math.abs(a.diferenca))
              .slice(0, 20)
          }
        }
      }
    });
  } catch (error) {
    console.error("[orcamento-mp-snapshots/comparar] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao comparar snapshots",
      details: error.message
    });
  }
});

/**
 * DELETE /api/producao/orcamento-mp-snapshot/:id
 * Remove um snapshot
 */
router.delete("/orcamento-mp-snapshot/:id", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const id = Number(req.params.id);

    if (!id || isNaN(id)) {
      return res.status(400).json({ success: false, error: "ID invalido" });
    }

    await pool.query(`DELETE FROM public.app_orcamento_mp_snapshots WHERE id = $1`, [id]);

    return res.status(200).json({ success: true });
  } catch (error) {
    console.error("[orcamento-mp-snapshot DELETE] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao remover snapshot",
      details: error.message
    });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// EXPORTACAO DO ORCAMENTO MP (codigo + valores, para o sistema externo consultar)
// ══════════════════════════════════════════════════════════════════════════════
// Tabela enxuta, so codigo da MP + os 3 valores em R$ que o PCP leva para fora do
// app. Diferente do snapshot (que guarda a foto completa versionada em JSONB), esta
// tabela e um espelho unico e atual: cada exportacao substitui o conteudo anterior
// inteiro, porque o sistema externo deve ler sempre o estado vigente, nao historico.

// Conexao para transacao, sem deixar a falha escapar: um `await pool.connect()` fora do try
// numa rota async do Express 4 vira rejeicao sem tratamento e derruba o processo (25/11/2026).
async function conectarOu500(pool, res, rota) {
  try {
    return await pool.connect();
  } catch (error) {
    console.error(`[${rota}] Sem conexao com o banco:`, error.message);
    res.status(500).json({ success: false, error: "Sem conexao com o banco", details: error.message });
    return null;
  }
}

async function ensureOrcamentoExportacaoTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.app_orcamento_mp_exportacao (
      idmateriaprima TEXT PRIMARY KEY,
      valor_necessidade_total NUMERIC(15,2) NOT NULL DEFAULT 0,
      valor_folga NUMERIC(15,2) NOT NULL DEFAULT 0,
      valor_orcamento NUMERIC(15,2) NOT NULL DEFAULT 0,
      atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

/**
 * POST /api/producao/orcamento-mp-exportacao
 * Substitui o conteudo da tabela de exportacao pelos itens enviados (codigo + valores).
 */
router.post("/orcamento-mp-exportacao", async (req, res) => {
  const pool = req.app.get("pool");
  const client = await conectarOu500(pool, res, "orcamento-mp-exportacao");
  if (!client) return;
  try {
    const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];

    await ensureOrcamentoExportacaoTable(pool);

    await client.query("BEGIN");
    await client.query("DELETE FROM public.app_orcamento_mp_exportacao");

    for (const item of itens) {
      const idmateriaprima = String(item?.idmateriaprima || "").trim();
      if (!idmateriaprima) continue;
      await client.query(
        `INSERT INTO public.app_orcamento_mp_exportacao
          (idmateriaprima, valor_necessidade_total, valor_folga, valor_orcamento)
         VALUES ($1, $2, $3, $4)`,
        [
          idmateriaprima,
          Number(item?.valorNecessidadeTotal) || 0,
          Number(item?.valorFolgaOrcamentoTotal) || 0,
          Number(item?.valorOrcamentoTotal) || 0,
        ]
      );
    }

    await client.query("COMMIT");

    return res.status(200).json({ success: true, qtd: itens.length });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[orcamento-mp-exportacao] Erro ao salvar:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao salvar exportacao do orcamento",
      details: error.message
    });
  } finally {
    client.release();
  }
});

/**
 * GET /api/producao/orcamento-mp-exportacao
 * Lista o conteudo atual da tabela de exportacao (para conferencia ou consulta externa).
 */
router.get("/orcamento-mp-exportacao", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoExportacaoTable(pool);

    const result = await pool.query(`
      SELECT idmateriaprima, valor_necessidade_total, valor_folga, valor_orcamento, atualizado_em
      FROM public.app_orcamento_mp_exportacao
      ORDER BY idmateriaprima
    `);

    return res.status(200).json({ success: true, data: result.rows });
  } catch (error) {
    console.error("[orcamento-mp-exportacao GET] Erro:", error);
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar exportacao do orcamento",
      details: error.message
    });
  }
});

// ============================================================================
// DESPESAS DO ORCAMENTO MP PARA CONFERENCIA FUTURA NO TOTVS
// Esta tabela e interna ao projeto: preparar uma despesa nao envia nada ao TOTVS.
// ============================================================================

async function ensureOrcamentoDespesasTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.app_orcamento_mp_despesas_totvs (
      id BIGSERIAL PRIMARY KEY,
      marca TEXT NOT NULL DEFAULT 'LIEBE',
      idmateriaprima TEXT NOT NULL,
      artigo TEXT,
      descricao TEXT,
      unidade TEXT,
      quantidade_necessidade NUMERIC(15,4) NOT NULL DEFAULT 0,
      valor_unitario NUMERIC(15,4) NOT NULL DEFAULT 0,
      valor_necessidade NUMERIC(15,2) NOT NULL DEFAULT 0,
      valor_folga NUMERIC(15,2) NOT NULL DEFAULT 0,
      valor_orcamento NUMERIC(15,2) NOT NULL DEFAULT 0,
      periodo_ate TEXT NOT NULL DEFAULT 'QU',
      origem_valor TEXT,
      status TEXT NOT NULL DEFAULT 'PENDENTE',
      observacao TEXT,
      dados_origem JSONB NOT NULL DEFAULT '{}'::jsonb,
      preparado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      conferido_em TIMESTAMPTZ,
      UNIQUE (marca, idmateriaprima),
      CONSTRAINT app_orcamento_mp_despesas_status_ck
        CHECK (status IN ('PENDENTE', 'CONFERIDO', 'IGNORADO'))
    )
  `);
}

router.post("/orcamento-mp-despesas/preparar", async (req, res) => {
  const pool = req.app.get("pool");
  const client = await conectarOu500(pool, res, "orcamento-mp-despesas/preparar");
  if (!client) return;
  try {
    const marca = String(req.body?.marca || 'LIEBE').trim() || 'LIEBE';
    const periodoAte = String(req.body?.periodoAte || 'QU').trim() || 'QU';
    const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];
    await ensureOrcamentoDespesasTable(pool);

    await client.query("BEGIN");
    let qtd = 0;
    for (const item of itens) {
      const idmateriaprima = String(item?.idmateriaprima || '').trim();
      if (!idmateriaprima) continue;
      await client.query(`
        INSERT INTO public.app_orcamento_mp_despesas_totvs (
          marca, idmateriaprima, artigo, descricao, unidade,
          quantidade_necessidade, valor_unitario, valor_necessidade,
          valor_folga, valor_orcamento, periodo_ate, origem_valor,
          dados_origem, preparado_em
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
        ON CONFLICT (marca, idmateriaprima) DO UPDATE SET
          artigo = EXCLUDED.artigo,
          descricao = EXCLUDED.descricao,
          unidade = EXCLUDED.unidade,
          quantidade_necessidade = EXCLUDED.quantidade_necessidade,
          valor_unitario = EXCLUDED.valor_unitario,
          valor_necessidade = EXCLUDED.valor_necessidade,
          valor_folga = EXCLUDED.valor_folga,
          valor_orcamento = EXCLUDED.valor_orcamento,
          periodo_ate = EXCLUDED.periodo_ate,
          origem_valor = EXCLUDED.origem_valor,
          dados_origem = EXCLUDED.dados_origem,
          preparado_em = NOW()
      `, [
        marca,
        idmateriaprima,
        String(item?.artigo || '').trim() || null,
        String(item?.descricao || item?.nome_materiaprima || '').trim() || null,
        String(item?.unidade || item?.unidade_compra || '').trim() || null,
        Number(item?.quantidadeNecessidade) || 0,
        Number(item?.valorUnitario) || 0,
        Number(item?.valorNecessidade) || 0,
        Number(item?.valorFolga) || 0,
        Number(item?.valorOrcamento) || 0,
        periodoAte,
        String(item?.origemValor || '').trim() || null,
        JSON.stringify({
          cor: item?.cor || null,
          consumoAte: Number(item?.consumoAte) || 0,
          comprasTotal: Number(item?.comprasTotal) || 0,
        }),
      ]);
      qtd += 1;
    }
    await client.query("COMMIT");
    return res.status(200).json({ success: true, qtd });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[orcamento-mp-despesas/preparar] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao preparar despesas do orcamento MP", details: error.message });
  } finally {
    client.release();
  }
});

router.get("/orcamento-mp-despesas", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoDespesasTable(pool);
    const marca = String(req.query?.marca || 'LIEBE').trim() || 'LIEBE';
    const status = String(req.query?.status || '').trim();
    const params = [marca];
    const where = ['marca = $1'];
    if (['PENDENTE', 'CONFERIDO', 'IGNORADO'].includes(status)) {
      params.push(status);
      where.push(`status = $${params.length}`);
    }
    const result = await pool.query(`
      SELECT id, marca, idmateriaprima, artigo, descricao, unidade,
             quantidade_necessidade, valor_unitario, valor_necessidade,
             valor_folga, valor_orcamento, periodo_ate, origem_valor,
             status, observacao, preparado_em, conferido_em
      FROM public.app_orcamento_mp_despesas_totvs
      WHERE ${where.join(' AND ')}
      ORDER BY valor_orcamento DESC, idmateriaprima
    `, params);
    return res.status(200).json({ success: true, data: result.rows });
  } catch (error) {
    console.error("[orcamento-mp-despesas GET] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao consultar despesas do orcamento MP", details: error.message });
  }
});

router.patch("/orcamento-mp-despesas/:id", async (req, res) => {
  try {
    const pool = req.app.get("pool");
    await ensureOrcamentoDespesasTable(pool);
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').trim();
    const observacao = req.body?.observacao == null ? null : String(req.body.observacao).trim();
    if (!id || !['PENDENTE', 'CONFERIDO', 'IGNORADO'].includes(status)) {
      return res.status(400).json({ success: false, error: "ID ou status invalido" });
    }
    const result = await pool.query(`
      UPDATE public.app_orcamento_mp_despesas_totvs
      SET status = $2, observacao = $3,
          conferido_em = CASE WHEN $2 = 'PENDENTE' THEN NULL ELSE NOW() END
      WHERE id = $1
      RETURNING id, status, observacao, conferido_em
    `, [id, status, observacao || null]);
    if (!result.rowCount) return res.status(404).json({ success: false, error: "Despesa nao encontrada" });
    return res.status(200).json({ success: true, data: result.rows[0] });
  } catch (error) {
    console.error("[orcamento-mp-despesas PATCH] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao atualizar despesa", details: error.message });
  }
});

module.exports = router;
