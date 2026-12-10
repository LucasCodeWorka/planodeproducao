/**
 * Serviço para consultas relacionadas ao planejamento de produção
 */

const { buscarProdutoComMedias } = require('./vendasService');
const { calcularEstoqueMinimo } = require('./estoqueMinimo');
const { isExcludedPlanningItem } = require('./planningExclusions');
const { calcularPeriodosPlano, PERIODOS_PLANO } = require('./periodoPlanoService');
const {
  carregarPares,
  parAtivoNoMes,
  referenciasParaBuscar,
  selecionarOrigens,
  selecionarDestinos,
  escolherDestinosParaOrigem,
} = require('./deParaReferencias');

// Um mes so conta como mes de vida comercial se tiver ao menos esta fracao do pico da
// janela. Abaixo disso e venda residual de mostruario, que fingia um mes cheio e mantinha
// o divisor em 3 (ex.: 5 pecas em junho contra 1.684 em agosto).
const MES_VIVO_LIMIAR = 0.10;
// Teto da correcao. No agregado quase nao muda nada (~190 pecas), mas impede que um SKU
// isolado triplique a media de uma vez.
const MES_VIVO_TETO = 1.5;
const PLANO_PERIODOS_DE_PARA = ['MA', 'PX', 'UL', 'QT', 'QU', 'SX'];

function isPt99Size(value) {
  return String(value || '').trim().toUpperCase() === 'PT 99';
}

function normalizeCompare(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

function normalizeStatus(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

// Fonte única em ./periodoPlanoService. Esta função tratava MA como o mês corrente sem a
// regra do último dia — discordava de capacidade.js sobre qual é o MA de hoje.
function calcularPeriodosPlanoDePara(hoje = new Date()) {
  return calcularPeriodosPlano(hoje).meses;
}

function periodosAtivosParaPar(par, periodos = calcularPeriodosPlanoDePara()) {
  return PLANO_PERIODOS_DE_PARA.filter((periodo) => parAtivoNoMes(par, periodos[periodo]));
}

function carregarParesAtivosNoHorizontePlano() {
  const periodos = calcularPeriodosPlanoDePara();
  return carregarPares().filter((par) => periodosAtivosParaPar(par, periodos).length > 0);
}

/**
 * Busca estoque atual de produtos na fábrica
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {Object} options - Opções de consulta
 * @returns {Promise<Array>} Lista de produtos com estoque
 */
async function buscarEstoqueFabrica(pool, options = {}) {
  const {
    limit = 100,
    offset = 0,
    cdProduto = null,
    cdEmpresa = '1',
    apenasComEstoque = false
  } = options;

  let query = `
    SELECT
      cd_produto,
      f_dic_sld_prd_produto(
        $1::TEXT,
        '1'::TEXT,
        cd_produto,
        NULL::TIMESTAMP WITHOUT TIME ZONE
      ) AS estoque,
      CURRENT_DATE as data
    FROM vr_prd_prdgrade
    WHERE cd_produto < 1000000
  `;

  const params = [cdEmpresa];
  let paramIndex = 2;

  if (cdProduto !== null) {
    query += ` AND cd_produto = $${paramIndex}`;
    params.push(cdProduto);
    paramIndex++;
  }

  if (apenasComEstoque) {
    query += ` AND f_dic_sld_prd_produto($1::TEXT, '1'::TEXT, cd_produto, NULL::TIMESTAMP WITHOUT TIME ZONE) > 0`;
  }

  query += ` ORDER BY cd_produto LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return result.rows.map(row => ({
    cd_produto: row.cd_produto,
    estoque: parseFloat(row.estoque) || 0,
    data: row.data
  }));
}

/**
 * Busca produtos em processo de produção
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {Object} options - Opções de consulta
 * @returns {Promise<Array>} Lista de produtos em processo
 */
async function buscarProdutosEmProcesso(pool, options = {}) {
  const {
    limit = 100,
    offset = 0,
    cdProduto = null,
    cdEmpresa = 1
  } = options;

  let query = `
    SELECT
      aa.cd_produto,
      SUM(
        COALESCE(aa.qt_real, 0)::DOUBLE PRECISION
        - COALESCE(aa.qt_finalizada, 0)::DOUBLE PRECISION
      ) AS qt_em_processo
    FROM
      vr_pcp_opi aa,
      vr_pcp_opc bb
    WHERE
      aa.cd_empresa = $1
      AND aa.cd_empresa = bb.cd_empresa
      AND aa.nr_ciclo = bb.nr_ciclo
      AND aa.nr_op = bb.nr_op
      AND COALESCE(bb.cd_categoria, 0)::BIGINT <> 15
      AND aa.tp_situacao = ANY(ARRAY[5, 10, 15, 20]::BIGINT[])
  `;

  const params = [cdEmpresa];
  let paramIndex = 2;

  if (cdProduto !== null) {
    query += ` AND aa.cd_produto = $${paramIndex}`;
    params.push(cdProduto);
    paramIndex++;
  }

  query += ` GROUP BY aa.cd_produto ORDER BY aa.cd_produto LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return result.rows.map(row => ({
    cd_produto: row.cd_produto,
    qt_em_processo: parseFloat(row.qt_em_processo) || 0
  }));
}

/**
 * Busca pedidos pendentes por produto
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {number} cdProduto - Código do produto
 * @param {number} cdEmpresa - Código da empresa
 * @returns {Promise<number>} Quantidade pendente
 */
async function buscarPedidosPendentes(pool, cdProduto, cdEmpresa = 1) {
  const query = `
    SELECT
      COALESCE(SUM(aaa.qt_pendente), 0::DOUBLE PRECISION) AS qt_pendente,
      f_prd_saldo_produto($1::BIGINT, 7::BIGINT, $2::BIGINT, NULL::TIMESTAMP WITHOUT TIME ZONE) AS saldo_adicional
    FROM vr_ped_pedidoi aaa
    WHERE
      aaa.cd_produto = $2
      AND aaa.cd_operacao <> 44::BIGINT
      AND aaa.cd_empresa = $1::BIGINT
      AND aaa.tp_situacao <> 6::BIGINT
  `;

  const result = await pool.query(query, [cdEmpresa, cdProduto]);

  if (result.rows.length === 0) {
    return 0;
  }

  const qtPendente = parseFloat(result.rows[0].qt_pendente) || 0;
  const saldoAdicional = parseFloat(result.rows[0].saldo_adicional) || 0;

  return qtPendente + saldoAdicional;
}

/**
 * Busca catálogo completo de produtos
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {Object} options - Opções de consulta
 * @returns {Promise<Array>} Lista de produtos
 */
async function buscarCatalogoProdutos(pool, options = {}) {
  const {
    limit = 100,
    offset = 0,
    cdProduto = null,
    idFamilia = null,
    status = null,
    continuidade = null,
    campos = "completo",
    referencias = []
  } = options;

  const selectBase = campos === "minimos"
    ? `
      SELECT
        a.cd_produto AS idproduto,
        a.ds_cor AS cor,
        a.ds_tamanho AS tamanho,
        f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint) AS continuidade,
        f_dic_prd_classificacao(a.cd_produto, 'CD'::text, 124::bigint) AS cod_situacao,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint) AS status
      FROM vr_prd_prdgrade a
      WHERE 1=1
        AND UPPER(COALESCE(a.nm_produto, '')) NOT LIKE '%MEIA DE SEDA%'
        AND UPPER(TRIM(COALESCE(a.ds_tamanho, ''))) <> 'PT 99'
    `
    : `
      SELECT
        a.cd_seqgrupo,
        a.cd_produto AS idproduto,
        a.nm_produto AS apresentacao,
        a.ds_cor AS cor,
        a.ds_tamanho AS tamanho,
        f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
        f_dic_prd_nivel(a.cd_produto, 'DS'::bpchar) AS produto,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint) AS status,
        f_dic_prd_classificacao(a.cd_produto, 'CD'::text, 24::bigint) AS idfamilia,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint) AS continuidade,
        f_dic_prd_classificacao(a.cd_produto, 'CD'::text, 124::bigint) AS cod_situacao
      FROM vr_prd_prdgrade a
      WHERE 1=1
        AND UPPER(COALESCE(a.nm_produto, '')) NOT LIKE '%MEIA DE SEDA%'
        AND UPPER(TRIM(COALESCE(a.ds_tamanho, ''))) <> 'PT 99'
    `;

  let query = `
    SELECT *
    FROM (
      ${selectBase}
  `;

  const params = [];
  let paramIndex = 1;

  if (cdProduto !== null) {
    query += ` AND a.cd_produto = $${paramIndex}`;
    params.push(cdProduto);
    paramIndex++;
  }

  query += `
    ) catalogo
    WHERE 1=1
  `;

  if (idFamilia !== null) {
    query += ` AND catalogo.idfamilia = $${paramIndex}`;
    params.push(idFamilia);
    paramIndex++;
  }

  if (status !== null) {
    query += ` AND UPPER(TRIM(catalogo.status)) = UPPER(TRIM($${paramIndex}))`;
    params.push(status);
    paramIndex++;
  }

  if (continuidade !== null) {
    query += ` AND catalogo.continuidade = $${paramIndex}`;
    params.push(continuidade);
    paramIndex++;
  }

  if (Array.isArray(referencias) && referencias.length > 0) {
    query += ` AND catalogo.referencia = ANY($${paramIndex})`;
    params.push(referencias);
    paramIndex++;
  }

  query += ` ORDER BY catalogo.idproduto LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`;
  params.push(limit, offset);

  const result = await pool.query(query, params);

  return result.rows.filter((row) => !isExcludedPlanningItem({
    referencia: row.referencia,
    produto: row.produto,
    apresentacao: row.apresentacao,
  }));
}

/**
 * Busca planejamento completo de produção para um produto
 * Combina: estoque, vendas, pedidos pendentes, em processo
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {number} cdProduto - Código do produto
 * @param {number} cdEmpresa - Código da empresa
 * @returns {Promise<Object>} Dados completos de planejamento
 */
async function buscarPlanejamentoProduto(pool, cdProduto, cdEmpresa = 1) {
  // 1. Buscar informações do produto
  const catalogoQuery = `
    SELECT
      a.cd_seqgrupo,
      a.cd_produto AS idproduto,
      a.nm_produto AS apresentacao,
      a.ds_cor AS cor,
      a.ds_tamanho AS tamanho,
      f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
      f_dic_prd_nivel(a.cd_produto, 'DS'::bpchar) AS produto,
      f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint) AS status,
      f_dic_prd_classificacao(a.cd_produto, 'CD'::text, 24::bigint) AS idfamilia,
      f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint) AS continuidade,
      f_dic_prd_classificacao(a.cd_produto, 'CD'::text, 124::bigint) AS cod_situacao
    FROM vr_prd_prdgrade a
    WHERE a.cd_produto = $1
      AND UPPER(COALESCE(a.nm_produto, '')) NOT LIKE '%MEIA DE SEDA%'
      AND UPPER(TRIM(COALESCE(a.ds_tamanho, ''))) <> 'PT 99'
    LIMIT 1
  `;

  const catalogoResult = await pool.query(catalogoQuery, [cdProduto]);

  if (catalogoResult.rows.length === 0) {
    return null;
  }

  const produto = catalogoResult.rows[0];
  if (isExcludedPlanningItem({
    referencia: produto.referencia,
    produto: produto.produto,
    apresentacao: produto.apresentacao,
  })) {
    return null;
  }

  // 2. Buscar estoque
  const estoqueQuery = `
    SELECT
      f_dic_sld_prd_produto($1::TEXT, '1'::TEXT, $2::BIGINT, NULL::TIMESTAMP WITHOUT TIME ZONE) AS estoque
  `;
  const estoqueResult = await pool.query(estoqueQuery, [cdEmpresa.toString(), cdProduto]);
  const estoque = parseFloat(estoqueResult.rows[0].estoque) || 0;

  // 3. Buscar em processo
  const processoQuery = `
    SELECT
      COALESCE(SUM(
        COALESCE(aa.qt_real, 0)::DOUBLE PRECISION
        - COALESCE(aa.qt_finalizada, 0)::DOUBLE PRECISION
      ), 0) AS qt_em_processo
    FROM vr_pcp_opi aa, vr_pcp_opc bb
    WHERE
      aa.cd_empresa = $1
      AND aa.cd_produto = $2
      AND aa.cd_empresa = bb.cd_empresa
      AND aa.nr_ciclo = bb.nr_ciclo
      AND aa.nr_op = bb.nr_op
      AND COALESCE(bb.cd_categoria, 0)::BIGINT <> 15
      AND aa.tp_situacao = ANY(ARRAY[5, 10, 15, 20]::BIGINT[])
  `;
  const processoResult = await pool.query(processoQuery, [cdEmpresa, cdProduto]);
  const emProcesso = parseFloat(processoResult.rows[0].qt_em_processo) || 0;

  // 4. Buscar pedidos pendentes
  const pedidosPendentes = await buscarPedidosPendentes(pool, cdProduto, cdEmpresa);

  // 5. Calcular médias de vendas
  let dadosVendas = null;
  let estoqueMinimo = null;

  try {
    dadosVendas = await buscarProdutoComMedias(pool, cdProduto, cdEmpresa);

    if (dadosVendas) {
      const calculoEstoque = calcularEstoqueMinimo(
        dadosVendas.media_semestral,
        dadosVendas.media_trimestral
      );
      estoqueMinimo = calculoEstoque;
    }
  } catch (error) {
    // Produto pode não ter histórico de vendas
    console.log(`Produto ${cdProduto} sem histórico de vendas`);
  }

  // 6. Calcular necessidade de produção
  const estoqueDisponivel = estoque + emProcesso;
  const necessidadeTotal = (estoqueMinimo?.estoqueMinimo || 0) + pedidosPendentes;
  const necessidadeProducao = Math.max(0, necessidadeTotal - estoqueDisponivel);

  return {
    produto: {
      ...produto,
      cd_empresa: cdEmpresa
    },
    estoques: {
      estoque_atual: estoque,
      em_processo: emProcesso,
      estoque_disponivel: estoqueDisponivel,
      estoque_minimo: estoqueMinimo?.estoqueMinimo || 0
    },
    demanda: {
      pedidos_pendentes: pedidosPendentes,
      media_vendas_6m: dadosVendas?.media_semestral || 0,
      media_vendas_3m: dadosVendas?.media_trimestral || 0
    },
    planejamento: {
      necessidade_total: necessidadeTotal,
      necessidade_producao: necessidadeProducao,
      situacao: necessidadeProducao > 0 ? 'PRODUZIR' : 'ESTOQUE_OK',
      prioridade: necessidadeProducao > 0
        ? (estoque < (estoqueMinimo?.estoqueMinimo || 0) ? 'ALTA' : 'MEDIA')
        : 'BAIXA'
    },
    calculo_estoque_minimo: estoqueMinimo
  };
}

/**
 * Busca produtos elegiveis para matriz enxuta:
 * - teve venda nos ultimos 12 meses
 * - OU status exatamente "EM LINHA"
 * O filtro de estoque minimo > 0 e aplicado apos calcular planejamento.
 * @param {Object} pool
 * @param {Object} options
 * @returns {Promise<Array>}
 */
async function buscarProdutosElegiveisMatriz(pool, options = {}) {
  const {
    limit = 200,
    offset = 0,
    cdEmpresa = 1
  } = options;

  const query = `
    SELECT *
    FROM (
      SELECT
        a.cd_produto AS idproduto,
        f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint) AS continuidade,
        f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint) AS status,
        EXISTS (
          SELECT 1
          FROM vr_vendas_qtd v
          WHERE v.idproduto = a.cd_produto
            AND v.idempresa = $1
            AND v.data >= (CURRENT_DATE - INTERVAL '12 months')
        ) AS teve_venda_12m
      FROM vr_prd_prdgrade a
      WHERE a.cd_produto < 1000000
    ) x
    WHERE
      x.teve_venda_12m = TRUE
      OR UPPER(TRIM(COALESCE(x.status, ''))) IN ('EM LINHA', 'NOVA COLECAO')
    ORDER BY x.idproduto
    LIMIT $2 OFFSET $3
  `;

  const result = await pool.query(query, [cdEmpresa, limit, offset]);
  return result.rows.filter((row) => !isExcludedPlanningItem({
    referencia: row.referencia,
  }));
}

/**
 * Busca matriz de planejamento usando consultas paralelas.
 *
 * Estratégia em 2 fases:
 *   Fase 1 (paralelas): filtro de marca/refs (lento, ~28s) + em_processo + pedidos (rápidos)
 *   Fase 2 (paralelas): classificações e estoque apenas para os IDs filtrados (rápidos)
 *
 * @param {Object} pool
 * @param {Object} options
 * @returns {Promise<Array>}
 */
async function buscarMatrizPlanejamentoRapida(pool, options = {}) {
  const {
    cdEmpresa = 1,
    marca     = null,
    status    = null,
    referencias = []
  } = options;

  const t0 = Date.now();

  // ── Fase 1: filtrar produtos (lento) + agregações independentes (rápido) ──
  const paramsF1 = [];
  let   whereF1  = `WHERE a.cd_produto < 1000000
    AND UPPER(COALESCE(a.nm_produto, '')) NOT LIKE '%MEIA DE SEDA%'
    AND UPPER(TRIM(COALESCE(a.ds_tamanho, ''))) <> 'PT 99'`;

  if (marca) {
    paramsF1.push(marca);
    whereF1 += ` AND f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 20::bigint) = $${paramsF1.length}`;
  }
  if (status) {
    // Suporta múltiplos status separados por vírgula e variações com/sem acento.
    const statusList = String(status).split(',').map((s) => normalizeStatus(s)).filter(Boolean);
    if (statusList.length === 1) {
      paramsF1.push(statusList[0]);
      whereF1 += ` AND UPPER(TRIM(TRANSLATE(COALESCE(f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint), ''), 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇç', 'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCc'))) = $${paramsF1.length}`;
    } else if (statusList.length > 1) {
      paramsF1.push(statusList);
      whereF1 += ` AND UPPER(TRIM(TRANSLATE(COALESCE(f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint), ''), 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇç', 'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCc'))) = ANY($${paramsF1.length})`;
    }
  }
  if (Array.isArray(referencias) && referencias.length > 0) {
    paramsF1.push(referencias);
    whereF1 += ` AND f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) = ANY($${paramsF1.length})`;
  }

  console.log(`[matriz/paralela] Fase 1 — filtro: marca=${marca}, status=${status}, refs=${referencias}`);

  const [rProdutos, rEmProcesso, rPedidos, rPlano] = await Promise.all([
    // Q1 – Produtos filtrados (1 função por linha — lento)
    pool.query(
      `SELECT a.cd_produto::BIGINT AS idproduto, a.cd_seqgrupo,
              a.nm_produto AS apresentacao, a.ds_cor AS cor, a.ds_tamanho AS tamanho
       FROM vr_prd_prdgrade a ${whereF1}
       ORDER BY a.cd_produto`,
      paramsF1
    ),
    // Q2 – Em processo (sem função — rápido)
    pool.query(
      `SELECT aa.cd_produto::BIGINT AS idproduto,
              COALESCE(SUM(
                COALESCE(aa.qt_real,0)::FLOAT - COALESCE(aa.qt_finalizada,0)::FLOAT
              ), 0)::FLOAT AS qt_em_processo
       FROM vr_pcp_opi aa
       JOIN vr_pcp_opc bb
         ON aa.cd_empresa=bb.cd_empresa AND aa.nr_ciclo=bb.nr_ciclo AND aa.nr_op=bb.nr_op
       WHERE aa.cd_empresa=$1
         AND COALESCE(bb.cd_categoria,0)::BIGINT <> 15
         AND aa.tp_situacao = ANY(ARRAY[5,10,15,20]::BIGINT[])
       GROUP BY aa.cd_produto`,
      [cdEmpresa]
    ),
    // Q3 – Pedidos qt_pendente (sem função — rápido)
    pool.query(
      `SELECT p.cd_produto::BIGINT AS idproduto,
              COALESCE(SUM(p.qt_pendente), 0)::FLOAT AS qt_pendente
       FROM vr_ped_pedidoi p
       WHERE p.cd_empresa=$1
         AND p.cd_operacao <> 44
         AND p.tp_situacao <> 6
       GROUP BY p.cd_produto`,
      [cdEmpresa]
    ),
    // Q4_ph1 – Plano de produção futuro, um período por rótulo de PERIODOS_PLANO.
    // A lista vem do serviço de períodos em vez de escrita aqui: foi assim que ST ficou de
    // fora por tempo indeterminado, com plano lançado no ERP e invisível em toda a aplicação.
    pool.query(
      `SELECT a.cd_produto::BIGINT AS idproduto,
              p.cd_auxiliar,
              COALESCE(SUM(GREATEST(a.qt_lote - COALESCE(a.qt_gerouop, 0), 0)), 0)::FLOAT AS plano,
              COALESCE(SUM(COALESCE(a.qt_lote, 0)), 0)::FLOAT AS plano_original
       FROM vr_pcp_lotepl2 a
       LEFT JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
       WHERE p.tp_situacao = 1
         AND UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) = ANY($1::TEXT[])
       GROUP BY a.cd_produto, p.cd_auxiliar`,
      [PERIODOS_PLANO]
    ),
  ]);

  let ids = rProdutos.rows.map(r => Number(r.idproduto));
  console.log(`[matriz/paralela] Fase 1 concluída em ${((Date.now()-t0)/1000).toFixed(1)}s — ${ids.length} produtos`);

  if (ids.length === 0) return [];

  // ── Incluir IDs das refs antigas do de-para (podem estar em outra marca) ──
  const deParaPreload = carregarParesAtivosNoHorizontePlano();
  const refsAntigasPreload = referenciasParaBuscar(deParaPreload);

  if (refsAntigasPreload.length > 0) {
    const rIdsAntigos = await pool.query(`
      SELECT cd_produto::BIGINT AS idproduto
      FROM vr_prd_prdgrade
      WHERE f_dic_prd_nivel(cd_produto, 'CD'::bpchar)::TEXT = ANY($1::TEXT[])
    `, [refsAntigasPreload]);

    const idsAntigos = rIdsAntigos.rows.map(r => Number(r.idproduto));
    const idsSet = new Set(ids);
    const idsNovos = idsAntigos.filter(id => !idsSet.has(id));
    if (idsNovos.length > 0) {
      ids = [...ids, ...idsNovos];
      console.log(`[de-para] Adicionados ${idsNovos.length} IDs de refs antigas para busca de dados`);
    }
  }

  // ── Períodos fixos para cálculo de estoque mínimo ────────────────────────
  // Semestral: mesmo semestre do ANO ANTERIOR (ex: março/2026 → H1 2025 = jan–jun/2025)
  // 3M: últimos 3 meses FECHADOS, sem o mês corrente (ex: março/2026 → dez/jan/fev)
  const hoje      = new Date();
  const anoAtual  = hoje.getFullYear();
  const mesAtual  = hoje.getMonth();           // 0=jan … 11=dez

  const ehH1      = mesAtual < 6;              // jan–jun = H1, jul–dez = H2
  const anoSem    = anoAtual - 1;
  const inicioSem = new Date(anoSem, ehH1 ? 0 : 6,  1);  // jan ou jul do ano anterior
  const fimSem    = new Date(anoSem, ehH1 ? 6 : 12, 1);  // jul ou jan do ano anterior + 6 meses

  const inicio3m  = new Date(anoAtual, mesAtual - 3, 1);  // 3 meses atrás, dia 1 (JS corrige mês negativo)
  const fim3m     = new Date(anoAtual, mesAtual,     1);  // início do mês corrente (exclusive)

  const inicio12m = new Date(anoAtual, mesAtual - 12, 1); // para filtro "teve vendas nos últimos 12m"

  // A query de vendas precisa cobrir o período mais antigo entre semestral e 12m
  const inicioVendasQuery = new Date(Math.min(inicioSem.getTime(), inicio12m.getTime()));

  console.log(`[períodos] Semestral : ${inicioSem.toISOString().slice(0,10)} → ${new Date(fimSem - 1).toISOString().slice(0,10)}`);
  console.log(`[períodos] 3M fechado: ${inicio3m.toISOString().slice(0,10)} → ${new Date(fim3m - 1).toISOString().slice(0,10)}`);

  async function timedStep(label, fn) {
    const start = Date.now();
    const result = await fn();
    console.log(`[matriz/fase2/${label}] concluida em ${((Date.now() - start) / 1000).toFixed(1)}s`);
    return result;
  }

  // ── Fase 2: dimensões em blocos + fatos isolados (só para os IDs) ─
  const t1 = Date.now();
  console.log(`[matriz/paralela] Fase 2 — ${ids.length} IDs, dimensoes em blocos e fatos isolados`);

  const [rRef, rProd, rStatus] = await timedStep('dim-a-ref-prod-status', () => Promise.all([
    // Q4 – referencia
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_nivel(cd_produto,'CD'::bpchar) AS referencia
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Q5 – nome do produto
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_nivel(cd_produto,'DS'::bpchar) AS produto
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Q6 – status
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,27::bigint) AS status
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
  ]));

  const [rFamilia, rCont] = await timedStep('dim-b-familia-continuidade', () => Promise.all([
    // Q7 – idfamilia
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,24::bigint) AS idfamilia
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Q8 – continuidade
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,802::bigint) AS continuidade
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
  ]));

  const [rLinha, rGrupo] = await timedStep('dim-c-linha-grupo', () => Promise.all([
    // Q8.1 – linha
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,23::bigint) AS linha
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Q8.2 – grupo
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,25::bigint) AS grupo
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
  ]));

  const rSituacao = await timedStep('dim-d-situacao', () =>
    // Q8.3 – código da situação
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'CD'::text,124::bigint) AS cod_situacao
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    )
  );

  const rColecao = await timedStep('dim-e-colecao', () =>
    // Q8.4 – coleção (tipoclas 21: VERAO 19/20, INVERNO 21...), filtro da tela principal
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              f_dic_prd_classificacao(cd_produto,'DS'::text,21::bigint) AS colecao
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    )
  );

  const rEstoque = await timedStep('estoque', () =>
    // Q9 – estoque atual
    pool.query(
      `SELECT p.cd_produto::BIGINT AS idproduto,
              COALESCE(mv.estoque_bruto::FLOAT, 0) AS estoque
       FROM vr_prd_prdgrade p
       LEFT JOIN mv_pcp_estoque_atual mv
         ON mv.cd_produto::BIGINT = p.cd_produto::BIGINT
       WHERE p.cd_produto = ANY($1)`,
      [ids]
    )
  );

  const rSaldo = await timedStep('saldo', () =>
    // Q10 – saldo adicional pedidos
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              COALESCE(f_prd_saldo_produto(
                $1::BIGINT,7::BIGINT,cd_produto,NULL::TIMESTAMP WITHOUT TIME ZONE
              )::FLOAT, 0) AS saldo
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($2)`,
      [cdEmpresa, ids]
    )
  );

  const rVendas = await timedStep('vendas', () =>
    // Q11 – vendas cobrindo semestral + 3m + 12m (filtradas pelos IDs, todas as empresas)
    pool.query(
      `SELECT v.idproduto::BIGINT AS idproduto,
              DATE(v.data) AS dia,
              SUM(v.qt_liquida)::FLOAT AS qtd
       FROM vr_vendas_qtd v
       WHERE v.data >= $2
         AND v.idproduto = ANY($1)
       GROUP BY v.idproduto, DATE(v.data)`,
      [ids, inicioVendasQuery]
    )
  );

  console.log(`[matriz/paralela] Fase 2 concluída em ${((Date.now()-t1)/1000).toFixed(1)}s`);

  // ── Maps de lookup ────────────────────────────────────────────────────────
  const refMap    = new Map(rRef.rows.map(r    => [Number(r.idproduto), r.referencia]));
  const prodMap   = new Map(rProd.rows.map(r   => [Number(r.idproduto), r.produto]));
  const statusMap = new Map(rStatus.rows.map(r => [Number(r.idproduto), r.status]));
  const famMap    = new Map(rFamilia.rows.map(r=> [Number(r.idproduto), r.idfamilia]));
  const contMap   = new Map(rCont.rows.map(r   => [Number(r.idproduto), r.continuidade]));
  const linhaMap  = new Map(rLinha.rows.map(r  => [Number(r.idproduto), r.linha]));
  const grupoMap  = new Map(rGrupo.rows.map(r  => [Number(r.idproduto), r.grupo]));
  const situacaoMap = new Map(rSituacao.rows.map(r => [Number(r.idproduto), r.cod_situacao]));
  const colecaoMap = new Map(rColecao.rows.map(r => [Number(r.idproduto), r.colecao]));
  const estMap    = new Map(rEstoque.rows.map(r=> [Number(r.idproduto), parseFloat(r.estoque) || 0]));
  const saldoMap  = new Map(rSaldo.rows.map(r  => [Number(r.idproduto), parseFloat(r.saldo)  || 0]));
  const emprocMap = new Map(rEmProcesso.rows.map(r => [Number(r.idproduto), parseFloat(r.qt_em_processo) || 0]));
  const pedMap    = new Map(rPedidos.rows.map(r    => [Number(r.idproduto), parseFloat(r.qt_pendente)    || 0]));

  // Plano de produção por período, um campo por rótulo de PERIODOS_PLANO.
  //
  // Antes a lista estava escrita a mão aqui e em mais cinco lugares. Quando o ERP ganhou o
  // sétimo período (ST, produção abr/2027), ele simplesmente sumia: tinha 2.380 peças
  // lançadas que nenhuma tela via. Agora quem manda é PERIODOS_PLANO — acrescentar um
  // período passa a ser mexer num lugar só.
  const periodosValidos = new Set(PERIODOS_PLANO);
  const zeradoPorPeriodo = () => Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0]));
  const planoMap  = new Map();
  const planoOriginalMap = new Map();
  for (const row of rPlano.rows) {
    const id  = Number(row.idproduto);
    const per = String(row.cd_auxiliar || '').trim().toUpperCase();
    if (!planoMap.has(id)) planoMap.set(id, zeradoPorPeriodo());
    if (!planoOriginalMap.has(id)) planoOriginalMap.set(id, zeradoPorPeriodo());
    if (periodosValidos.has(per)) {
      planoMap.get(id)[per] = parseFloat(row.plano) || 0;
      planoOriginalMap.get(id)[per] = parseFloat(row.plano_original) || 0;
    }
  }

  // ── Vendas: stats por produto com períodos fixos ─────────────────────────
  const tInicioSem = inicioSem.getTime();
  const tFimSem    = fimSem.getTime();
  const tInicio3m  = inicio3m.getTime();
  const tFim3m     = fim3m.getTime();
  const tInicio12m = inicio12m.getTime();

  // Limites de cada um dos 3 meses fechados. Guardar o total POR MES, e nao so o total da
  // janela, e o que permite descartar mes em que o produto nem existia.
  const tMes3mIni = [0, 1, 2].map(i => new Date(anoAtual, mesAtual - 3 + i, 1).getTime());
  const tMes3mFim = [1, 2, 3].map(i => new Date(anoAtual, mesAtual - 3 + i, 1).getTime());

  const salesMap = new Map();
  for (const row of rVendas.rows) {
    const id  = Number(row.idproduto);
    const dia = new Date(row.dia).getTime();
    const qtd = parseFloat(row.qtd) || 0;
    let s = salesMap.get(id);
    if (!s) { s = { total12m: 0, sumSem: 0, cntSem: 0, sum3m: 0, cnt3m: 0, m3: [0, 0, 0] }; salesMap.set(id, s); }
    if (dia >= tInicio12m)                          s.total12m++;
    if (dia >= tInicioSem && dia < tFimSem)  { s.sumSem += qtd; s.cntSem++; }
    if (dia >= tInicio3m  && dia < tFim3m)   {
      s.sum3m  += qtd; s.cnt3m++;
      for (let k = 0; k < 3; k++) {
        if (dia >= tMes3mIni[k] && dia < tMes3mFim[k]) { s.m3[k] += qtd; break; }
      }
    }
  }

  // ── Montar resultado ──────────────────────────────────────────────────────
  const dePara = carregarParesAtivosNoHorizontePlano();
  const produtosPorReferencia = new Map();
  for (const row of rProdutos.rows) {
    const id = Number(row.idproduto);
    const referencia = String(refMap.get(id) || '').trim();
    if (!referencia) continue;
    if (!produtosPorReferencia.has(referencia)) produtosPorReferencia.set(referencia, []);
    produtosPorReferencia.get(referencia).push({
      idproduto: id,
      cor: row.cor,
      tamanho: row.tamanho,
    });
  }

  // ── Buscar produtos das refs antigas do de-para (podem estar em outra marca) ──
  const refsAntigasDePara = referenciasParaBuscar(dePara)
    .filter(ref => !produtosPorReferencia.has(ref));

  if (refsAntigasDePara.length > 0) {
    const rProdutosAntigos = await pool.query(`
      SELECT a.cd_produto::BIGINT AS idproduto,
             f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar)::TEXT AS referencia,
             a.ds_cor AS cor, a.ds_tamanho AS tamanho
      FROM vr_prd_prdgrade a
      WHERE f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar)::TEXT = ANY($1::TEXT[])
    `, [refsAntigasDePara]);

    for (const row of rProdutosAntigos.rows) {
      const referencia = String(row.referencia || '').trim();
      if (!referencia) continue;
      if (!produtosPorReferencia.has(referencia)) produtosPorReferencia.set(referencia, []);
      produtosPorReferencia.get(referencia).push({
        idproduto: Number(row.idproduto),
        cor: row.cor,
        tamanho: row.tamanho,
      });
    }
    console.log(`[de-para] Buscou ${rProdutosAntigos.rows.length} produtos de ${refsAntigasDePara.length} refs antigas em outras marcas`);
  }

  // Itera sobre as ORIGENS: cada SKU que sai precisa achar para onde ir. No sentido
  // inverso (cada destino escolhendo uma origem) todo SKU antigo que excedesse a grade
  // nova ficava sem par e reaparecia no plano como linha propria.
  const origensRemovidas = new Set();
  const fontesPorNovoId = new Map();
  const semDestino = [];

  for (const par of dePara) {
    const origens = selecionarOrigens(produtosPorReferencia.get(par.refAntiga) || [], par);
    const destinos = selecionarDestinos(produtosPorReferencia.get(par.refNova) || [], par);

    if (!origens.length || !destinos.length) {
      if (origens.length) {
        semDestino.push(`${par.refNova}${par.corNova ? '/' + par.corNova : ''}: sem SKU cadastrado`);
      }
      continue;
    }

    for (const origem of origens) {
      const idAntigo = Number(origem?.idproduto || 0);
      if (!idAntigo) continue;

      const alvos = escolherDestinosParaOrigem(destinos, origem, par);
      if (!alvos.length) {
        // sem tamanho equivalente no destino: a linha antiga permanece visivel no plano
        semDestino.push(`${par.refAntiga} ${origem.cor}/${origem.tamanho}`);
        continue;
      }

      origensRemovidas.add(idAntigo);
      for (const { destino, peso } of alvos) {
        const idNovo = Number(destino?.idproduto || 0);
        if (!idNovo || idNovo === idAntigo) continue;
        if (!fontesPorNovoId.has(idNovo)) fontesPorNovoId.set(idNovo, []);
        fontesPorNovoId.get(idNovo).push({ id: idAntigo, peso });
      }
    }
  }

  if (semDestino.length) {
    console.log(`[de-para] ${semDestino.length} origem(ns) sem destino seguem visiveis: ${semDestino.slice(0, 5).join(' | ')}${semDestino.length > 5 ? ' ...' : ''}`);
  }

  const resultado = [];

  for (const row of rProdutos.rows) {
    if (isPt99Size(row.tamanho)) continue;
    const id     = Number(row.idproduto);
    if (origensRemovidas.has(id)) continue;
    const referencia = refMap.get(id) || null;
    const produtoNome = prodMap.get(id) || null;
    if (isExcludedPlanningItem({
      referencia,
      produto: produtoNome,
      apresentacao: row.apresentacao,
    })) continue;
    // Sem continuidade cadastrada o SKU nao entra no plano. Destino de de-para herda a
    // continuidade da origem quando o proprio cadastro ainda esta incompleto no ERP; sem
    // isso o produto sumiria do plano junto com a linha antiga (caso da 123019).
    let continuidadeEfetiva = String(contMap.get(id) || '').trim();
    if (!continuidadeEfetiva) {
      for (const fonte of fontesPorNovoId.get(id) || []) {
        const herdada = String(contMap.get(fonte.id) || '').trim();
        if (herdada) { continuidadeEfetiva = herdada; break; }
      }
    }
    if (!continuidadeEfetiva) continue;
    const status = (statusMap.get(id) || '').trim().toUpperCase();
    const emLinha = status === 'EM LINHA' || status === 'NOVA COLECAO';

    const fontes = [{ id, peso: 1 }, ...(fontesPorNovoId.get(id) || [])];
    let diasVenda12m = 0;
    let sumSem = 0;
    let sum3m = 0;
    const vendas3mPorMes = [0, 0, 0];
    let estoqueAtual = 0;
    let emProcesso = 0;
    let qtPendente = 0;
    let saldoAdicional = 0;
    // Acumuladores por periodo, na ordem de PERIODOS_PLANO. Chave em maiusculo (MA, PX...)
    // para casar com o `cd_auxiliar` do ERP.
    const planoPorPeriodo = zeradoPorPeriodo();
    const planoOriginalPorPeriodo = zeradoPorPeriodo();

    // `peso` e 1 para o proprio SKU e fracionado quando uma cor que sai e rateada entre
    // varias cores novas do mesmo tamanho — a soma dos pesos de cada origem da 1, entao os
    // totais da referencia sao preservados.
    for (const { id: idFonte, peso } of fontes) {
      const s = salesMap.get(idFonte);
      diasVenda12m += s ? s.total12m * peso : 0;
      sumSem += s ? s.sumSem * peso : 0;
      sum3m += s ? s.sum3m * peso : 0;
      if (s) for (let k = 0; k < 3; k++) vendas3mPorMes[k] += (s.m3[k] || 0) * peso;
      estoqueAtual += (estMap.get(idFonte) || 0) * peso;
      emProcesso += (emprocMap.get(idFonte) || 0) * peso;
      qtPendente += (pedMap.get(idFonte) || 0) * peso;
      saldoAdicional += (saldoMap.get(idFonte) || 0) * peso;
      for (const per of PERIODOS_PLANO) {
        planoPorPeriodo[per] += (planoMap.get(idFonte)?.[per] || 0) * peso;
        planoOriginalPorPeriodo[per] += (planoOriginalMap.get(idFonte)?.[per] || 0) * peso;
      }
    }

    const mediaSemestral = sumSem / 6;  // média mensal do semestre (total ÷ 6 meses)
    const media3mBruta   = sum3m  / 3;  // média mensal dos 3 meses fechados (total ÷ 3 meses)

    // Produto mais novo que a janela era diluido por meses em que nem existia: o divisor
    // ficava em 3 mesmo com 1 ou 2 meses de vida. Vale so para quem nao tem historico
    // semestral — que e justamente quem nasceu depois do semestre de referencia. Com 3
    // meses cheios os dois calculos coincidem, entao a regra sai de cena sozinha assim que
    // o produto amadurece, sem ninguem precisar lembrar de reverter.
    let media3m = media3mBruta;
    let mesesBase3m = 3;
    if (!mediaSemestral) {
      const pico = Math.max(...vendas3mPorMes);
      const mesesVivos = vendas3mPorMes.filter(v => v > 0 && v >= pico * MES_VIVO_LIMIAR);
      if (mesesVivos.length) {
        mesesBase3m = mesesVivos.length;
        const mediaVida = mesesVivos.reduce((a, b) => a + b, 0) / mesesVivos.length;
        media3m = Math.min(mediaVida, media3mBruta * MES_VIVO_TETO);
      }
    }

    // Filtro: precisa ter vendas nos últimos 12m OU estar em linha/nova coleção
    if (!diasVenda12m && !emLinha) continue;

    const pedidosPendentes = qtPendente + saldoAdicional;
    const estoqueDisponivel = estoqueAtual + emProcesso;

    const calculo             = calcularEstoqueMinimo(mediaSemestral, media3m);
    const estoqueMinimo       = calculo.estoqueMinimo || 0;
    const necessidadeTotal    = estoqueMinimo + pedidosPendentes;
    const necessidadeProducao = Math.max(0, necessidadeTotal - estoqueDisponivel);

    resultado.push({
      produto: {
        cd_seqgrupo:  row.cd_seqgrupo,
        idproduto:    String(id),
        apresentacao: row.apresentacao,
        cor:          row.cor,
        tamanho:      row.tamanho,
        referencia,
        produto:      produtoNome,
        status:       statusMap.get(id) || null,
        idfamilia:    famMap.get(id)  || null,
        continuidade: continuidadeEfetiva || null,
        linha:        linhaMap.get(id) || null,
        grupo:        grupoMap.get(id) || null,
        cod_situacao: situacaoMap.get(id) || null,
        colecao:      colecaoMap.get(id) || null,
        marca:        marca           || null,
        cd_empresa:   cdEmpresa
      },
      estoques: {
        estoque_atual:      estoqueAtual,
        em_processo:        emProcesso,
        estoque_disponivel: estoqueDisponivel,
        estoque_minimo:     estoqueMinimo
      },
      demanda: {
        pedidos_pendentes:   pedidosPendentes,
        media_vendas_6m:     mediaSemestral,   // semestre fixo do ano anterior
        media_vendas_3m:     media3m,          // últimos 3 meses fechados
        media_vendas_3m_bruta: media3mBruta,   // sempre dividido por 3, para auditoria
        meses_base_3m:       mesesBase3m       // quantos meses de vida entraram na média
      },
      // Uma chave minuscula por periodo: ma, px, ul, qt, qu, sx, st, ot, nv.
      plano: Object.fromEntries(PERIODOS_PLANO.map((per) => [per.toLowerCase(), planoPorPeriodo[per]])),
      plano_original: Object.fromEntries(PERIODOS_PLANO.map((per) => [per.toLowerCase(), planoOriginalPorPeriodo[per]])),
      planejamento: {
        necessidade_total:    necessidadeTotal,
        necessidade_producao: necessidadeProducao,
        situacao:   necessidadeProducao > 0 ? 'PRODUZIR' : 'ESTOQUE_OK',
        prioridade: necessidadeProducao > 0
          ? (estoqueAtual < estoqueMinimo ? 'ALTA' : 'MEDIA')
          : 'BAIXA'
      },
      calculo_estoque_minimo: calculo,
      criterios: {
        teve_venda_12m:          diasVenda12m > 0,
        status_em_linha:         emLinha,
        estoque_minimo_positivo: estoqueMinimo > 0
      }
    });
  }

  console.log(`[matriz/paralela] Total: ${((Date.now()-t0)/1000).toFixed(1)}s — ${resultado.length} produtos retornados`);
  return resultado;
}

/**
 * Busca detalhes de produção em processo por local (setor)
 * Mostra em qual local está cada quantidade em processo
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {number} cdProduto - Código do produto
 * @returns {Promise<Array>} Lista de locais com quantidade em processo
 */
async function buscarEmProcessoPorLocal(pool, cdProduto) {
  const query = `
    SELECT
      a.cd_local,
      a.ds_local,
      f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
      a.cd_produto,
      SUM(a.qt_op)::FLOAT AS qtd_op,
      SUM(a.qt_finalizada)::FLOAT AS qtd_finalizada,
      SUM(a.qt_op - COALESCE(a.qt_finalizada, 0))::FLOAT AS qtd_em_processo
    FROM vr_cdf_locop a
    WHERE a.cd_produto = $1
    GROUP BY a.cd_local, a.ds_local, a.cd_produto
    HAVING SUM(a.qt_op - COALESCE(a.qt_finalizada, 0)) > 0
    ORDER BY a.cd_local
  `;

  const result = await pool.query(query, [cdProduto]);

  return result.rows.map((r) => ({
    cd_local: Number(r.cd_local),
    ds_local: String(r.ds_local || '').trim(),
    referencia: String(r.referencia || ''),
    cd_produto: Number(r.cd_produto),
    qtd_op: Math.round(parseFloat(r.qtd_op) || 0),
    qtd_finalizada: Math.round(parseFloat(r.qtd_finalizada) || 0),
    qtd_em_processo: Math.round(parseFloat(r.qtd_em_processo) || 0),
  }));
}

/**
 * Busca visão completa de produção por local
 * Retorna todos os produtos em processo com: local, estoque, est. mín, pedidos, disponível, cobertura
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @param {Object} options - Opções de filtro
 * @returns {Promise<Array>} Lista completa de produção por local
 */
async function buscarProducaoPorLocalCompleta(pool, options = {}) {
  const { cdLocal = null, marca = null } = options;
  const t0 = Date.now();

  // Query principal: todos os produtos em processo agrupados por local
  let whereLocop = 'WHERE 1=1';
  const paramsLocop = [];

  if (cdLocal) {
    paramsLocop.push(cdLocal);
    whereLocop += ` AND a.cd_local = $${paramsLocop.length}`;
  }

  const queryLocop = `
    SELECT
      a.cd_local,
      a.ds_local,
      a.cd_produto,
      f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar) AS referencia,
      f_dic_prd_nivel(a.cd_produto, 'DS'::bpchar) AS produto,
      f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 20::bigint) AS marca,
      f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint) AS status,
      f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint) AS continuidade,
      p.ds_cor AS cor,
      p.ds_tamanho AS tamanho,
      SUM(a.qt_op)::FLOAT AS qtd_op,
      SUM(COALESCE(a.qt_finalizada, 0))::FLOAT AS qtd_finalizada,
      SUM(a.qt_op - COALESCE(a.qt_finalizada, 0))::FLOAT AS qtd_em_processo
    FROM vr_cdf_locop a
    LEFT JOIN vr_prd_prdgrade p ON p.cd_produto = a.cd_produto
    ${whereLocop}
    GROUP BY a.cd_local, a.ds_local, a.cd_produto, p.ds_cor, p.ds_tamanho
    HAVING SUM(a.qt_op - COALESCE(a.qt_finalizada, 0)) > 0
    ORDER BY a.cd_local, a.cd_produto
  `;

  const rLocop = await pool.query(queryLocop, paramsLocop);
  console.log(`[producao-local] Fase 1 (locop): ${rLocop.rows.length} registros em ${((Date.now()-t0)/1000).toFixed(1)}s`);

  if (rLocop.rows.length === 0) return [];

  // Extrair IDs únicos dos produtos
  const ids = [...new Set(rLocop.rows.map(r => Number(r.cd_produto)))];
  const t1 = Date.now();

  // Buscar estoque, pedidos, estoque mínimo em paralelo
  const [rEstoque, rPedidos, rSaldo, rVendas] = await Promise.all([
    // Estoque atual
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              COALESCE(f_dic_sld_prd_produto('1'::TEXT,'1'::TEXT,cd_produto,NULL::TIMESTAMP WITHOUT TIME ZONE)::FLOAT, 0) AS estoque
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Pedidos pendentes
    pool.query(
      `SELECT p.cd_produto::BIGINT AS idproduto,
              COALESCE(SUM(p.qt_pendente), 0)::FLOAT AS qt_pendente
       FROM vr_ped_pedidoi p
       WHERE p.cd_empresa = 1
         AND p.cd_operacao <> 44
         AND p.tp_situacao <> 6
         AND p.cd_produto = ANY($1)
       GROUP BY p.cd_produto`,
      [ids]
    ),
    // Saldo adicional
    pool.query(
      `SELECT cd_produto::BIGINT AS idproduto,
              COALESCE(f_prd_saldo_produto(1::BIGINT,7::BIGINT,cd_produto,NULL::TIMESTAMP WITHOUT TIME ZONE)::FLOAT, 0) AS saldo
       FROM vr_prd_prdgrade WHERE cd_produto = ANY($1)`,
      [ids]
    ),
    // Vendas para cálculo de estoque mínimo (últimos 6 meses)
    pool.query(
      `SELECT v.idproduto::BIGINT AS idproduto,
              SUM(v.qt_liquida)::FLOAT AS total_vendas,
              COUNT(DISTINCT DATE(v.data)) AS dias_venda
       FROM vr_vendas_qtd v
       WHERE v.data >= CURRENT_DATE - INTERVAL '6 months'
         AND v.idproduto = ANY($1)
       GROUP BY v.idproduto`,
      [ids]
    ),
  ]);

  console.log(`[producao-local] Fase 2 (dados): ${((Date.now()-t1)/1000).toFixed(1)}s`);

  // Criar maps de lookup
  const estoqueMap = new Map(rEstoque.rows.map(r => [Number(r.idproduto), parseFloat(r.estoque) || 0]));
  const pedidosMap = new Map(rPedidos.rows.map(r => [Number(r.idproduto), parseFloat(r.qt_pendente) || 0]));
  const saldoMap = new Map(rSaldo.rows.map(r => [Number(r.idproduto), parseFloat(r.saldo) || 0]));
  const vendasMap = new Map(rVendas.rows.map(r => [Number(r.idproduto), {
    total: parseFloat(r.total_vendas) || 0,
    dias: Number(r.dias_venda) || 0
  }]));

  // Montar resultado
  const resultado = [];
  for (const row of rLocop.rows) {
    const id = Number(row.cd_produto);
    const marcaProd = String(row.marca || '').trim().toUpperCase();
    if (isExcludedPlanningItem({
      referencia: row.referencia,
      produto: row.produto,
    })) continue;

    // Filtro por marca se especificado
    if (marca && marcaProd !== marca.toUpperCase()) continue;

    const estoque = estoqueMap.get(id) || 0;
    const pedidos = (pedidosMap.get(id) || 0) + (saldoMap.get(id) || 0);
    const vendas = vendasMap.get(id);
    const mediaMensal = vendas ? vendas.total / 6 : 0;
    const estoqueMinimo = Math.round(mediaMensal);
    const disponivel = estoque - pedidos;
    const disponivelPosProcesso = disponivel + (Math.round(parseFloat(row.qtd_em_processo) || 0));
    const cobertura = estoqueMinimo > 0 ? disponivel / estoqueMinimo : null;

    resultado.push({
      cd_local: Number(row.cd_local),
      ds_local: String(row.ds_local || '').trim(),
      cd_produto: id,
      referencia: String(row.referencia || ''),
      produto: String(row.produto || ''),
      cor: String(row.cor || ''),
      tamanho: String(row.tamanho || ''),
      marca: marcaProd,
      status: String(row.status || '').trim(),
      continuidade: String(row.continuidade || '').trim(),
      qtd_op: Math.round(parseFloat(row.qtd_op) || 0),
      qtd_finalizada: Math.round(parseFloat(row.qtd_finalizada) || 0),
      qtd_em_processo: Math.round(parseFloat(row.qtd_em_processo) || 0),
      estoque: Math.round(estoque),
      estoque_minimo: estoqueMinimo,
      pedidos: Math.round(pedidos),
      disponivel: Math.round(disponivel),
      disponivel_pos_processo: Math.round(disponivelPosProcesso),
      cobertura: cobertura !== null ? Math.round(cobertura * 100) / 100 : null,
    });
  }

  console.log(`[producao-local] Total: ${((Date.now()-t0)/1000).toFixed(1)}s — ${resultado.length} registros`);
  return resultado;
}

/**
 * Busca lista de locais de produção disponíveis
 * @param {Object} pool - Pool de conexão PostgreSQL
 * @returns {Promise<Array>} Lista de locais
 */
async function buscarLocaisProducao(pool) {
  const query = `
    SELECT DISTINCT
      a.cd_local,
      a.ds_local
    FROM vr_cdf_locop a
    WHERE a.qt_op - COALESCE(a.qt_finalizada, 0) > 0
    ORDER BY a.cd_local
  `;

  const result = await pool.query(query);
  return result.rows.map(r => ({
    cd_local: Number(r.cd_local),
    ds_local: String(r.ds_local || '').trim(),
  }));
}

async function buscarExecucaoPlanoResumo(pool, options = {}) {
  const {
    marca = 'LIEBE',
    status = 'EM LINHA',
  } = options;

  const statusList = String(status)
    .split(',')
    .map((item) => String(item || '').trim().toUpperCase())
    .filter(Boolean);

  const query = `
    SELECT
      p.cd_auxiliar,
      TRIM(COALESCE(f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 802::bigint), 'SEM CONTINUIDADE')) AS continuidade,
      SUM(COALESCE(a.qt_lote, 0))::FLOAT AS qtd_lote,
      SUM(COALESCE(a.qt_finalizada, 0))::FLOAT AS qtd_finalizada
    FROM vr_pcp_loteplop a
    LEFT JOIN pcp_lotepv p
      ON a.nr_lote = p.nr_lote
    WHERE UPPER(TRIM(COALESCE(p.cd_auxiliar, ''))) = ANY($3::TEXT[])
      AND UPPER(TRIM(COALESCE(f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 20::bigint), ''))) = UPPER(TRIM($1))
      AND UPPER(TRIM(COALESCE(f_dic_prd_classificacao(a.cd_produto, 'DS'::text, 27::bigint), ''))) = ANY($2)
      AND UPPER(COALESCE(f_dic_prd_nivel(a.cd_produto, 'DS'::bpchar), '')) NOT LIKE '%MEIA DE SEDA%'
      AND UPPER(TRIM(COALESCE(f_dic_prd_nivel(a.cd_produto, 'TM'::bpchar), ''))) <> 'PT 99'
    GROUP BY p.cd_auxiliar, continuidade
  `;

  // Os NOVE periodos, da mesma fonte que o resto do sistema. A lista estava escrita a mao
  // aqui (no SQL, na inicializacao e no laco do percentual) e parava em SX, entao a barra
  // de EXECUCAO dos cards ficava vazia em ST, OT e NV mesmo com lote lancado no ERP.
  const result = await pool.query(query, [marca, statusList, PERIODOS_PLANO]);
  const vazioPorPeriodo = () => Object.fromEntries(PERIODOS_PLANO.map((p) => [p, null]));
  const base = {
    geral: vazioPorPeriodo(),
    continuidade: {},
  };

  for (const row of result.rows) {
    const periodo = String(row.cd_auxiliar || '').trim().toUpperCase();
    const continuidade = String(row.continuidade || 'SEM CONTINUIDADE').trim();
    const qtdLote = parseFloat(row.qtd_lote) || 0;
    const qtdFinalizada = parseFloat(row.qtd_finalizada) || 0;
    const percentual = qtdLote > 0 ? (qtdFinalizada * 100) / qtdLote : null;

    if (base.geral[periodo] === null) {
      base.geral[periodo] = { qtdReal: 0, qtdFinalizada: 0, percentual: null };
    }
    base.geral[periodo].qtdReal += qtdLote;
    base.geral[periodo].qtdFinalizada += qtdFinalizada;

    if (!base.continuidade[continuidade]) {
      base.continuidade[continuidade] = vazioPorPeriodo();
    }
    base.continuidade[continuidade][periodo] = {
      qtdReal: qtdLote,
      qtdFinalizada,
      percentual,
    };
  }

  for (const periodo of PERIODOS_PLANO) {
    const item = base.geral[periodo];
    if (item) {
      item.percentual = item.qtdReal > 0 ? (item.qtdFinalizada * 100) / item.qtdReal : null;
    }
  }

  return base;
}

/**
 * Agenda de entrada e saída do estoque, por SKU e por mês.
 *
 * O `em_processo` e o `pedidos_pendentes` da matriz são números soltos, sem data: dizem
 * QUANTO entra e sai, nunca QUANDO. As duas views carregam essa data e ninguém lia:
 * `vr_pcp_opc.dt_preventrega` (entrega prevista da OP) e `vr_ped_pedidoi.dt_prevbaixa`
 * (baixa prevista do pedido). Com elas dá para projetar estoque com data do ERP, em vez
 * de estimar por lead time médio.
 *
 * Os filtros são os mesmos da Q2 e da Q3 de `buscarMatrizPlanejamentoRapida`, então os
 * totais reconciliam com as colunas da matriz.
 *
 * Sem filtro de marca/status de propósito: o CTE `produtos_filtrados` chama
 * `f_dic_prd_classificacao` por linha e levou 69s (OP) e 138s (pedido) na medição — as
 * mesmas consultas sem ele respondem em segundos. Quem chama cruza por SKU com a
 * população que estiver usando.
 *
 * Previsão vencida entra no mês corrente (está atrasada, é para sair/entrar agora) e o
 * que não tem data nenhuma vai para um balde à parte, para a tela decidir o que fazer.
 */
async function buscarAgendaEstoque(pool, cdEmpresa = 1) {
  // Sequencial, não em paralelo: o banco vive perto do teto de conexões (100 no total, com
  // clientes externos segurando dezenas), e duas queries simultâneas aqui só aumentam a
  // pressão. O ganho de tempo não compensa o risco de a tela inteira falhar por falta de
  // slot.
  const rWip = await pool.query(
      `SELECT aa.cd_produto::BIGINT AS idproduto,
              TO_CHAR(
                GREATEST(
                  DATE_TRUNC('month', bb.dt_preventrega),
                  DATE_TRUNC('month', CURRENT_DATE)
                ), 'YYYY-MM'
              ) AS mes,
              COALESCE(SUM(
                COALESCE(aa.qt_real,0)::FLOAT - COALESCE(aa.qt_finalizada,0)::FLOAT
              ), 0)::FLOAT AS qtd,
              COALESCE(SUM(CASE
                WHEN bb.dt_preventrega < DATE_TRUNC('month', CURRENT_DATE)
                THEN COALESCE(aa.qt_real,0)::FLOAT - COALESCE(aa.qt_finalizada,0)::FLOAT
                ELSE 0 END), 0)::FLOAT AS qtd_vencida
       FROM vr_pcp_opi aa
       JOIN vr_pcp_opc bb
         ON aa.cd_empresa=bb.cd_empresa AND aa.nr_ciclo=bb.nr_ciclo AND aa.nr_op=bb.nr_op
       WHERE aa.cd_empresa=$1
         AND COALESCE(bb.cd_categoria,0)::BIGINT <> 15
         AND aa.tp_situacao = ANY(ARRAY[5,10,15,20]::BIGINT[])
         AND (COALESCE(aa.qt_real,0) - COALESCE(aa.qt_finalizada,0)) > 0
       GROUP BY aa.cd_produto, 2`,
    [cdEmpresa]
  );
  const rPendente = await pool.query(
    `SELECT p.cd_produto::BIGINT AS idproduto,
            TO_CHAR(
              GREATEST(
                DATE_TRUNC('month', COALESCE(p.dt_prevbaixa, p.dt_limbaixa)),
                DATE_TRUNC('month', CURRENT_DATE)
              ), 'YYYY-MM'
            ) AS mes,
            COALESCE(SUM(p.qt_pendente), 0)::FLOAT AS qtd
     FROM vr_ped_pedidoi p
     WHERE p.cd_empresa=$1
       AND p.cd_operacao <> 44
       AND p.tp_situacao <> 6
       AND p.qt_pendente > 0
     GROUP BY p.cd_produto, 2`,
    [cdEmpresa]
  );

  const wip = {};
  const pendente = {};
  const wipSemPrevisao = {};
  const pendenteSemPrevisao = {};
  const totais = { wip: 0, pendente: 0, wipSemPrevisao: 0, pendenteSemPrevisao: 0, wipVencido: 0 };

  const acumular = (destino, semData, totalKey, semDataKey, rows) => {
    for (const row of rows) {
      const sku = String(row.idproduto);
      const qtd = Number(row.qtd || 0);
      if (!qtd) continue;
      if (!row.mes) {
        semData[sku] = (semData[sku] || 0) + qtd;
        totais[semDataKey] += qtd;
        continue;
      }
      destino[sku] = destino[sku] || {};
      destino[sku][row.mes] = (destino[sku][row.mes] || 0) + qtd;
      totais[totalKey] += qtd;
    }
  };

  acumular(wip, wipSemPrevisao, 'wip', 'wipSemPrevisao', rWip.rows);
  acumular(pendente, pendenteSemPrevisao, 'pendente', 'pendenteSemPrevisao', rPendente.rows);
  for (const row of rWip.rows) totais.wipVencido += Number(row.qtd_vencida || 0);

  const hoje = new Date();
  return {
    wip,
    pendente,
    wipSemPrevisao,
    pendenteSemPrevisao,
    meta: {
      mesBase: `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}`,
      totais,
    },
  };
}

module.exports = {
  buscarEstoqueFabrica,
  buscarProdutosEmProcesso,
  buscarPedidosPendentes,
  buscarAgendaEstoque,
  buscarCatalogoProdutos,
  buscarPlanejamentoProduto,
  buscarProdutosElegiveisMatriz,
  buscarMatrizPlanejamentoRapida,
  buscarEmProcessoPorLocal,
  buscarProducaoPorLocalCompleta,
  buscarLocaisProducao,
  buscarExecucaoPlanoResumo
};
