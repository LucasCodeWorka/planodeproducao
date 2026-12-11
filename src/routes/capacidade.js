const express = require("express");
const fs = require("fs");
const path = require("path");
const { calcularPeriodosPlano, PERIODOS_PLANO } = require("../services/periodoPlanoService");
const { entradaSimulada, planoEfetivo, lancadosDe } = require("../lib/planoEfetivo");
const { montarOpcoesCostura } = require('../services/preferenciasCostura');
const { diasDeFabricaRestantes, diasDisponiveisDoPeriodo, diasDisponiveisDaData, jornadaMediaNoMes, fatorJornadaNoMes, feriadosDoAno, JORNADA_BASE } = require("../lib/diasUteis");

const router = express.Router();

const DATA_DIR = path.join(__dirname, "../../data");
const GRUPOS_FILE = path.join(DATA_DIR, "capacidade_grupos.json");
const GRUPO_REFS_FILE = path.join(DATA_DIR, "capacidade_grupo_refs.json");
const DIAS_FILE = path.join(DATA_DIR, "capacidade_dias.json");
const DEFAULT_REAL_GROUP_IDS = [82, 83, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 421, 681, 722, 1241, 1402, 1422];

// Grupos descontinuados em 2026-10-14 (commit "Desativa grupos de capacidade
// descontinuados"). Mantidos aqui so para o comparativo "cenario anterior";
// capacidade_grupos.json e a unica fonte da capacidade ATIVA.
// CELULAS QUE NAO RODAM MAIS. Ficam aqui, e nao apagadas do banco, por tres razoes: o
// `capacidadeDiariaTotalAnterior` precisa delas para mostrar o "antes"; a desativacao
// sobrevive a um "salvar" da tela de capacidade, que reescreve a tabela inteira; e voltar
// uma celula e apagar uma linha daqui, sem mexer em dado nenhum.
//
// MARCELO FREITAS e PAULO BRUNO entraram em 04/11/2026, informados pelo PCP: so Gledson e
// Iana seguem costurando. Juntas somavam 4.360 min/dia medidos — 7,9% da capacidade — e
// estavam infladas duas vezes: a media sai de `minutos / dias COM movimento`, e as duas
// tiveram movimento em 23 de ~63 dias da janela (contra 62-64 das celulas internas). Ou
// seja, o sistema pegava o ritmo dos dias em que elas ainda rodavam e o aplicava a todos os
// dias do horizonte.
const GRUPOS_DESATIVADOS = [
  { grupo: "08 - PROGRESSO SO BASICO", tipo: "", capacidade_diaria: 303603 },
  { grupo: "OFICINA - ATILA", tipo: "", capacidade_diaria: 701748 },
  { grupo: "OFICINA - MARCELO FREITAS", tipo: "", capacidade_diaria: 701705 },
  { grupo: "OFICINA - PAULO BRUNO", tipo: "", capacidade_diaria: 701748 },
  // Cadastrada e sem producao nenhuma em ago-out/2026 — zero minutos nos tres meses. Ja
  // somava zero na capacidade (a medicao manda), mas cadastrada ela recebia rateio de carga
  // na ocupacao por grupo: uma celula com carga e sem capacidade distorce a leitura.
  { grupo: "03 - EXCELENCIA SU BASICO", tipo: "", capacidade_diaria: 303603 },
  // IANA saiu em 09/11/2026, informada pelo PCP. Com ela, acabam as oficinas externas: de
  // Gledson, Iana, Marcelo Freitas, Paulo Bruno e Atila nao sobra nenhuma, e a Liebe passa a
  // costurar so nas celulas internas. Valia 2.534 min/dia medidos, e como as outras estava
  // inflada pela media sobre dias COM movimento: 39 de ~63 dias na janela.
  { grupo: "OFICINA - IANA", tipo: "", capacidade_diaria: 701748 },
];
const NOMES_DESATIVADOS = new Set(GRUPOS_DESATIVADOS.map((g) => g.grupo));

// CELULAS QUE PRODUZEM E NAO ESTAVAM NO CADASTRO.
//
// O contrario do caso acima, e mais perigoso: a celula roda, o ERP registra, e o sistema
// nao enxerga — entao a fabrica parece menor do que e. `08 - ESPERANCA CA BASICO` (cd 101)
// costurou nos TRES meses da janela, 21 dias em cada, 2.252 min/dia de media, e estava fora
// da capacidade por nao constar na tabela.
//
// Entra aqui, no fonte, pelo mesmo motivo das desativadas: sobrevive ao "salvar" da tela e
// ao disco efemero do Render. O `capacidade_diaria` abaixo e so fallback — havendo medicao
// do ERP, e ela que vale.
//
// 23/11/2026: o PCP (Fagner) trocou a descricao do local 101 no ERP de "CA BASICO" para
// "08 - ESPERANCA SO BASICO" — ela passa a ser grupo de sutia basico. A medicao vem pelo
// codigo (cdGrupo 101), entao o historico inteiro ja chega com o nome novo; com o nome antigo
// aqui ela sumia da capacidade e da distribuicao (15 grupos em vez de 16).
const GRUPOS_EXTRA = [
  { grupo: "08 - ESPERANCA SO BASICO", tipo: "", capacidade_diaria: 2252 },
];
const realCapacityCache = { data: null, timestamp: 0 };

// Cache para dias-resumo (evita recalcular a cada requisição)
const diasResumoCache = { data: null, timestamp: 0, comParada: false };
const DIAS_RESUMO_CACHE_TTL = 5 * 60 * 1000; // 5 minutos

function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace("Bearer ", "").trim();
  const expected = (process.env.ADMIN_PASSWORD || "").trim();
  if (!expected) {
    return res.status(500).json({ success: false, error: "ADMIN_PASSWORD não configurado" });
  }
  if (token !== expected) {
    return res.status(401).json({ success: false, error: "Não autorizado" });
  }
  next();
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(file, payload) {
  ensureDataDir();
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf-8");
}

// ── capacidade diaria por grupo ─────────────────────────────────────────────
//
// Vive no BANCO (app_capacidade_grupos), pelo mesmo motivo que o mapeamento de referencias:
// o disco do Render e efemero e nao ha disco persistente declarado no render.yaml. Enquanto
// isto gravava so em arquivo, TODA capacidade cadastrada pela tela sumia no deploy seguinte
// e o painel voltava para a versao commitada do repositorio — foi o que o Fagner viu como
// "o painel perdeu as informacoes que subi". O arquivo continua como SEMENTE, para a
// primeira carga e para rodar local sem banco.

function normalizarGrupos(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((r) => ({
      grupo: String(r.grupo || "").trim().toUpperCase(),
      tipo: String(r.tipo || "").trim().toUpperCase(),
      capacidade_diaria: Number(r.capacidade_diaria || 0),
    }))
    // Celula desativada sai aqui, no unico funil por onde todo mundo le os grupos — assim
    // nao ha caminho (banco, arquivo, cache) que a traga de volta por engano.
    .filter((r) => r.grupo && !NOMES_DESATIVADOS.has(r.grupo) && Number.isFinite(r.capacidade_diaria) && r.capacidade_diaria > 0)
    .sort((a, b) => a.grupo.localeCompare(b.grupo));
}

// Acrescenta as celulas do fonte que o cadastro nao tem, sem duplicar as que ja vieram.
// Fica junto de `normalizarGrupos` de proposito: os dois ajustes — tirar a desativada e pôr
// a que faltava — precisam valer em TODO caminho de leitura, nao so no do banco.
function comGruposExtra(linhas) {
  const vistos = new Set(linhas.map((g) => g.grupo));
  const faltantes = GRUPOS_EXTRA.filter((g) => !vistos.has(g.grupo));
  return faltantes.length ? normalizarGrupos([...linhas, ...faltantes]) : linhas;
}

function readGruposDoArquivo() {
  return comGruposExtra(normalizarGrupos(readJson(GRUPOS_FILE, { data: [] })?.data));
}

const gruposCache = { data: null, timestamp: 0 };
const GRUPOS_TTL_MS = 60 * 1000;

async function readGrupos(pool) {
  if (gruposCache.data && Date.now() - gruposCache.timestamp < GRUPOS_TTL_MS) {
    return gruposCache.data;
  }
  if (!pool) return readGruposDoArquivo();
  try {
    const r = await pool.query("SELECT grupo, tipo, capacidade_diaria FROM app_capacidade_grupos");
    const linhas = comGruposExtra(normalizarGrupos(r.rows));
    if (linhas.length === 0) {
      const doArquivo = readGruposDoArquivo();
      if (doArquivo.length > 0) await writeGrupos(pool, doArquivo);
      gruposCache.data = doArquivo;
      gruposCache.timestamp = Date.now();
      return doArquivo;
    }
    gruposCache.data = linhas;
    gruposCache.timestamp = Date.now();
    return linhas;
  } catch (err) {
    // Tabela ainda nao existe: e o estado normal ate o primeiro "salvar" da tela, e nao e
    // erro. De proposito NAO semeamos o banco a partir do arquivo aqui — o arquivo commitado
    // esta com codigo de referencia de produto no lugar de minutos (soma 7.671.414 contra
    // 55.433 medidos no ERP), e semear tornaria esse lixo permanente em vez de descartavel.
    // Ate alguem salvar a capacidade correta pela tela, segue valendo o arquivo, como antes.
    if (err.code !== "42P01") {
      console.error("[capacidade] grupos do banco falhou, usando arquivo:", err.message);
    }
    return readGruposDoArquivo();
  }
}

async function writeGrupos(pool, data) {
  const linhas = normalizarGrupos(data);
  if (!pool) {
    writeJson(GRUPOS_FILE, { timestamp: Date.now(), total: linhas.length, data: linhas });
    return linhas;
  }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`
      CREATE TABLE IF NOT EXISTS app_capacidade_grupos (
        grupo            TEXT PRIMARY KEY,
        tipo             TEXT NOT NULL DEFAULT '',
        capacidade_diaria NUMERIC NOT NULL,
        atualizado_em    TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    // A tela manda a lista inteira: trocar o conteudo faz um grupo REMOVIDO sumir de fato.
    await c.query("DELETE FROM app_capacidade_grupos");
    for (const r of linhas) {
      await c.query(
        "INSERT INTO app_capacidade_grupos (grupo, tipo, capacidade_diaria) VALUES ($1, $2, $3) ON CONFLICT (grupo) DO UPDATE SET tipo = EXCLUDED.tipo, capacidade_diaria = EXCLUDED.capacidade_diaria, atualizado_em = NOW()",
        [r.grupo, r.tipo, r.capacidade_diaria]
      );
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
  gruposCache.data = linhas;
  gruposCache.timestamp = Date.now();
  return linhas;
}

// ── mapeamento referencia -> grupo de capacidade ────────────────────────────
//
// Vive no BANCO (app_capacidade_grupo_refs). Antes era so o arquivo do repositorio, e o
// disco do Render e efemero: todo mapeamento feito pela tela sumia no deploy seguinte,
// voltando para a versao commitada (a ultima era de 11/06/2026). O arquivo continua
// existindo como SEMENTE — serve para a primeira carga e para rodar local sem banco.

const normalizarGrupoRefs = (rows) => rows
  .map((r) => ({
    grupo: String(r.grupo || "").trim().toUpperCase(),
    referencia: String(r.referencia || "").trim().toUpperCase(),
  }))
  .filter((r) => r.grupo && r.referencia)
  .sort((a, b) => (a.grupo + a.referencia).localeCompare(b.grupo + b.referencia));

function readGrupoRefsDoArquivo() {
  const parsed = readJson(GRUPO_REFS_FILE, { data: [] });
  return normalizarGrupoRefs(Array.isArray(parsed?.data) ? parsed.data : []);
}

// O mapeamento muda raramente e e lido em todo calculo de capacidade; sem cache seriam
// varias idas ao banco por request.
const grupoRefsCache = { data: null, timestamp: 0 };
const GRUPO_REFS_TTL_MS = 60 * 1000;

async function readGrupoRefs(pool) {
  if (grupoRefsCache.data && Date.now() - grupoRefsCache.timestamp < GRUPO_REFS_TTL_MS) {
    return grupoRefsCache.data;
  }
  if (!pool) return readGrupoRefsDoArquivo();
  try {
    const r = await pool.query("SELECT grupo, referencia FROM app_capacidade_grupo_refs");
    const linhas = normalizarGrupoRefs(r.rows);
    // Banco vazio (primeira subida): semeia com o arquivo para nao comecar sem nada.
    if (linhas.length === 0) {
      const doArquivo = readGrupoRefsDoArquivo();
      if (doArquivo.length > 0) await writeGrupoRefs(pool, doArquivo);
      grupoRefsCache.data = doArquivo;
      grupoRefsCache.timestamp = Date.now();
      return doArquivo;
    }
    grupoRefsCache.data = linhas;
    grupoRefsCache.timestamp = Date.now();
    return linhas;
  } catch (err) {
    // Banco fora do ar nao pode derrubar a tela de capacidade.
    console.error("[capacidade] grupo-refs do banco falhou, usando arquivo:", err.message);
    return readGrupoRefsDoArquivo();
  }
}

async function writeGrupoRefs(pool, data) {
  const linhas = normalizarGrupoRefs(data);
  if (!pool) {
    writeJson(GRUPO_REFS_FILE, { timestamp: Date.now(), total: linhas.length, data: linhas });
    return linhas;
  }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`
      CREATE TABLE IF NOT EXISTS app_capacidade_grupo_refs (
        id            SERIAL PRIMARY KEY,
        grupo         TEXT NOT NULL,
        referencia    TEXT NOT NULL,
        atualizado_em TIMESTAMP NOT NULL DEFAULT NOW(),
        UNIQUE (grupo, referencia)
      )
    `);
    // A tela sempre manda a lista inteira, entao o jeito honesto e trocar o conteudo —
    // assim uma referencia REMOVIDA no cadastro some mesmo.
    await c.query("DELETE FROM app_capacidade_grupo_refs");
    for (const r of linhas) {
      await c.query(
        "INSERT INTO app_capacidade_grupo_refs (grupo, referencia) VALUES ($1, $2) ON CONFLICT (grupo, referencia) DO NOTHING",
        [r.grupo, r.referencia]
      );
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
  grupoRefsCache.data = linhas;
  grupoRefsCache.timestamp = Date.now();
  return linhas;
}

// Mesma lista do serviço de períodos: MA..NV. Estava congelada em cinco aqui, então o
// em-processo de SX em diante nunca era atribuído ao período certo.
const PERIODOS_LOTE = PERIODOS_PLANO;
// Campos minusculos do plano, como a matriz os entrega (`plano.ma`, `plano.qz`).
const CAMPOS_PLANO = PERIODOS_PLANO.map((p) => p.toLowerCase());
/** Objeto de plano zerado, com TODOS os periodos. */
const planoZerado = () => Object.fromEntries(CAMPOS_PLANO.map((c) => [c, 0]));

/**
 * Em processo por REFERENCIA e por PERIODO do plano.
 *
 * A matriz so sabe o total em processo de cada SKU, sem dizer a que periodo ele pertence.
 * Por isso a carga de processo ia inteira para o MA, enquanto as PECAS ja eram
 * distribuidas — e os dois lados contavam populacoes diferentes.
 *
 * O periodo sai do MES DO LOTE (`ds_lotepv` comeca com "YYYY-MM"), nao do `cd_auxiliar`:
 * aquele rotulo e rolante e mistura meses (em out/2026 o balde MA carregava setembro).
 * Mes anterior ao corrente cai no MA, porque e trabalho atrasado sendo feito agora.
 */
// As duas rotas de capacidade pedem a mesma abertura no mesmo request da tela; sem cache
// a consulta roda duas vezes e o gap-mensal passava de 100s.
const processoPeriodoCache = { data: null, timestamp: 0 };
const PROCESSO_PERIODO_TTL_MS = 60 * 1000;

async function carregarProcessoPorRefPeriodo(pool, matrizRows, periodos, hoje = new Date()) {
  if (processoPeriodoCache.data && Date.now() - processoPeriodoCache.timestamp < PROCESSO_PERIODO_TTL_MS) {
    return processoPeriodoCache.data;
  }
  const mapa = new Map();
  if (!pool) return { mapa, ok: false };

  // ANO-MES -> periodo, nao mes -> periodo.
  //
  // O lote traz o ano no proprio rotulo ("2026-11"), e a chave precisa usa-lo. Com nove
  // periodos o mes era unico e a simplificacao passava; com CATORZE, novembro aparece duas
  // vezes (MA = nov/26 e DT = nov/27) e o ultimo sobrescrevia o primeiro no mapa — os lotes
  // de novembro e dezembro DESTE ano iam parar em DT e QZ, do ano que vem, e os periodos do
  // meio ficavam zerados. Medido em 05/11/2026 antes do conserto: DT com 5,9 dias de carga
  // e MA com a carga de dois meses faltando.
  // Aceita o objeto inteiro de `calcularPeriodosPlano` ou so o mapa de meses — neste caso
  // as datas sao recalculadas aqui, para nenhum chamador ficar com a chave sem ano.
  const datasPer = periodos?.datas || calcularPeriodosPlano(hoje).datas;
  const periodoDoAnoMes = new Map();
  for (const p of PERIODOS_LOTE) {
    const d = datasPer?.[p];
    if (d instanceof Date) {
      periodoDoAnoMes.set(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, p);
    }
  }

  try {
    const result = await pool.query(`
      SELECT a.cd_produto::TEXT AS sku,
             SUBSTRING(TRIM(p.ds_lotepv) FROM 1 FOR 7) AS mes_lote,
             SUM(GREATEST(COALESCE(a.qt_real, 0) - COALESCE(a.qt_finalizada, 0), 0))::FLOAT AS processo
        FROM vr_pcp_loteplop a
        JOIN pcp_lotepv p ON p.nr_lote = a.nr_lote
       WHERE p.tp_situacao = 1
         AND TRIM(p.ds_lotepv) ~ '^[0-9]{4}-[0-9]{2}'
       GROUP BY 1, 2
      HAVING SUM(GREATEST(COALESCE(a.qt_real, 0) - COALESCE(a.qt_finalizada, 0), 0)) > 0
    `);

    // Mesma populacao do resto do calculo: marca, status e sem meia de seda.
    const itemPorSku = new Map();
    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || "").trim().toUpperCase();
      const status = String(item?.produto?.status || "").trim().toUpperCase();
      const descricao = String(item?.produto?.produto || "").trim().toUpperCase();
      if (marca !== "LIEBE") continue;
      if (!["EM LINHA", "NOVA COLECAO"].includes(status)) continue;
      if (descricao.includes("MEIA DE SEDA")) continue;
      const sku = String(item?.produto?.idproduto || "").trim();
      if (sku) itemPorSku.set(sku, item);
    }

    const anoHoje = hoje.getFullYear();
    const mesHoje = hoje.getMonth() + 1;
    for (const row of result.rows) {
      const item = itemPorSku.get(String(row.sku || "").trim());
      if (!item) continue;
      const qtd = Number(row.processo || 0);
      if (!qtd) continue;

      const [anoLote, mesLote] = String(row.mes_lote || "").split("-").map(Number);
      if (!anoLote || !mesLote) continue;
      // Lote de mes ja passado: o trabalho esta sendo feito AGORA, entao pesa no mes corrente.
      const atrasado = anoLote < anoHoje || (anoLote === anoHoje && mesLote < mesHoje);
      const periodo = atrasado ? "MA" : periodoDoAnoMes.get(`${anoLote}-${String(mesLote).padStart(2, '0')}`);
      if (!periodo) continue;

      for (const chave of [
        String(item?.produto?.referencia || "").trim().toUpperCase(),
        String(item?.produto?.cd_seqgrupo || "").trim().toUpperCase(),
      ]) {
        if (!chave) continue;
        const atual = mapa.get(chave) || { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
        atual[periodo] = (atual[periodo] || 0) + qtd;
        mapa.set(chave, atual);
      }
    }
    const saida = { mapa, ok: mapa.size > 0 };
    processoPeriodoCache.data = saida;
    processoPeriodoCache.timestamp = Date.now();
    return saida;
  } catch (err) {
    // Sem a abertura o calculo segue valendo, so volta ao comportamento antigo (tudo no
    // MA). Melhor um numero conservador do que a tela em branco.
    console.error("[capacidade] em processo por periodo falhou:", err.message);
    return { mapa, ok: false };
  }
}

function buildDefaultDias() {
  return {
    "1": 22, "2": 20, "3": 22, "4": 22, "5": 22, "6": 22,
    "7": 22, "8": 22, "9": 22, "10": 22, "11": 22, "12": 22,
  };
}

// ── dias uteis por mes ──────────────────────────────────────────────────────
// Mesma historia dos grupos: ia so para arquivo e voltava no deploy. Era por isso que o
// arquivo commitado dizia que outubro tinha 12 dias uteis no dia 27 — o valor certo que a
// operacao digitou tinha sido descartado no ultimo deploy.

function normalizarDias(src) {
  const base = src && typeof src === "object" ? src : {};
  const out = {};
  for (let mes = 1; mes <= 12; mes += 1) {
    const key = String(mes);
    const value = Number(base[key] || 0);
    out[key] = Number.isFinite(value) && value >= 0 ? value : 0;
  }
  return out;
}

function readDiasDoArquivo() {
  const parsed = readJson(DIAS_FILE, { data: buildDefaultDias() });
  return normalizarDias(parsed?.data && typeof parsed.data === "object" ? parsed.data : buildDefaultDias());
}

const diasCache = { data: null, timestamp: 0 };
const DIAS_TTL_MS = 60 * 1000;

async function readDias(pool) {
  if (diasCache.data && Date.now() - diasCache.timestamp < DIAS_TTL_MS) {
    return diasCache.data;
  }
  if (!pool) return readDiasDoArquivo();
  try {
    const r = await pool.query("SELECT mes, dias FROM app_capacidade_dias");
    if (r.rows.length === 0) {
      const doArquivo = readDiasDoArquivo();
      await writeDias(pool, doArquivo);
      diasCache.data = doArquivo;
      diasCache.timestamp = Date.now();
      return doArquivo;
    }
    const bruto = {};
    for (const row of r.rows) bruto[String(row.mes)] = Number(row.dias || 0);
    const linhas = normalizarDias(bruto);
    diasCache.data = linhas;
    diasCache.timestamp = Date.now();
    return linhas;
  } catch (err) {
    // 42P01 = tabela ainda nao criada; e o estado ate o primeiro salvar, nao e falha.
    if (err.code !== "42P01") {
      console.error("[capacidade] dias do banco falhou, usando arquivo:", err.message);
    }
    return readDiasDoArquivo();
  }
}

async function writeDias(pool, data) {
  const dias = normalizarDias(data);
  if (!pool) {
    writeJson(DIAS_FILE, { timestamp: Date.now(), data: dias });
    return dias;
  }
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`
      CREATE TABLE IF NOT EXISTS app_capacidade_dias (
        mes           INTEGER PRIMARY KEY,
        dias          INTEGER NOT NULL,
        atualizado_em TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    for (let mes = 1; mes <= 12; mes += 1) {
      await c.query(
        "INSERT INTO app_capacidade_dias (mes, dias) VALUES ($1, $2) ON CONFLICT (mes) DO UPDATE SET dias = EXCLUDED.dias, atualizado_em = NOW()",
        [mes, dias[String(mes)]]
      );
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
  diasCache.data = dias;
  diasCache.timestamp = Date.now();
  return dias;
}

function parseNumericLikePowerBi(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function resolveTempoLikePowerBi(hrTempoRaw, hrTempoPadraoRaw) {
  const hrTempo = parseNumericLikePowerBi(hrTempoRaw);
  const hrTempoPadrao = parseNumericLikePowerBi(hrTempoPadraoRaw);
  // In the source model, zero behaves like an empty measured time and must
  // fall back to the standard time, otherwise several references stay far
  // below the benchmark load.
  if (hrTempo === null || hrTempo === 0) {
    return (hrTempoPadrao || 0) * 1440;
  }
  return hrTempo;
}

function parseListQuery(raw) {
  return String(raw || "")
    .split(",")
    .map((item) => String(item || "").trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 2000);
}

async function queryTempoBaseRows(pool, filters = {}) {
  const params = [];
  const where = [];
  if (filters.idreferencia) {
    params.push(String(filters.idreferencia).trim().toUpperCase());
    where.push(`so.cd_seqgrupopa::TEXT = $${params.length}`);
  }
  if (filters.referencia) {
    params.push(String(filters.referencia).trim().toUpperCase());
    where.push(`COALESCE(refmap.referencia_padrao, '')::TEXT = $${params.length}`);
  }
  if (Array.isArray(filters.idreferencias) && filters.idreferencias.length) {
    params.push(filters.idreferencias);
    where.push(`so.cd_seqgrupopa::TEXT = ANY($${params.length}::text[])`);
  }
  if (Array.isArray(filters.referencias) && filters.referencias.length) {
    params.push(filters.referencias);
    where.push(`COALESCE(refmap.referencia_padrao, '')::TEXT = ANY($${params.length}::text[])`);
  }

  const sql = `
    WITH refmap AS (
      SELECT
        pg.cd_seqgrupo::TEXT AS idreferencia,
        MAX(COALESCE(f_dic_prd_nivel(pg.cd_produto, 'CD'::bpchar), ''))::TEXT AS referencia_padrao
      FROM public.vr_prd_prdgrade AS pg
      GROUP BY pg.cd_seqgrupo::TEXT
    )
    SELECT
      so.cd_seqgrupopa::TEXT AS idreferencia,
      COALESCE(refmap.referencia_padrao, '')::TEXT AS referencia_padrao,
      COALESCE(so.hr_tempo::TEXT, '') AS hr_tempo,
      COALESCE(op.hr_tempopadrao::TEXT, '') AS hr_tempopadrao,
      COALESCE(so.qt_operacao, 1)::FLOAT AS qt_operacao,
      UPPER(COALESCE(op.ds_tipooperacao, ''))::TEXT AS ds_tipooperacao,
      COALESCE(op.cd_tipooperacao::TEXT, '') AS cd_tipooperacao,
      COALESCE(so.cd_operacao::TEXT, '') AS cd_operacao,
      COALESCE(so.ds_operacao, '')::TEXT AS ds_operacao
    FROM public.vr_cdf_seqope AS so
    INNER JOIN public.vr_cdf_operac AS op ON so.cd_operacao = op.cd_operacao
    LEFT JOIN refmap ON refmap.idreferencia = so.cd_seqgrupopa::TEXT
    ${where.length ? `WHERE ${where.join(" OR ")}` : ""}
    ORDER BY so.cd_seqgrupopa::TEXT, op.cd_tipooperacao, so.cd_operacao
  `;

  return pool.query(sql, params);
}

async function queryRealCapacityReferences(pool) {
  if (realCapacityCache.data && Date.now() - realCapacityCache.timestamp < 5 * 60 * 1000) {
    return realCapacityCache.data;
  }

  const result = await pool.query(`
    WITH grupos_filtro (cd_local) AS (
      SELECT unnest($1::text[])
    ),
    cache_base AS (
      SELECT
        e.cd_grupo::text AS cd_grupo,
        DATE_TRUNC('month', e.dt_ref)::date AS mes,
        SUM(COALESCE(e.tempo_produzido_min, 0))::float AS minutos,
        COUNT(DISTINCT e.dt_ref) FILTER (WHERE COALESCE(e.tempo_produzido_min, 0) > 0)::int AS dias
      FROM pcp_cache_eficiencia_dia e
      JOIN grupos_filtro gf ON gf.cd_local = e.cd_grupo::text
      WHERE e.dt_ref >= DATE_TRUNC('month', CURRENT_DATE - INTERVAL '11 months')::date
        AND e.dt_ref < DATE_TRUNC('month', CURRENT_DATE)::date
      GROUP BY e.cd_grupo, DATE_TRUNC('month', e.dt_ref)
    ),
    movimentos_atual AS (
      SELECT
        m.cd_localorigem::text AS cd_grupo,
        m.dt_movimento::date AS dt_ref,
        m.cd_produto,
        COALESCE(m.qt_movimento, 0)::float AS qt_movimento
      FROM vr_cdf_movopi m
      JOIN grupos_filtro gf ON gf.cd_local = m.cd_localorigem::text
      WHERE m.tp_historicomov = 51
        AND m.in_estorno = 'F'
        AND m.dt_movimento::date >= DATE_TRUNC('month', CURRENT_DATE)::date
        AND m.dt_movimento::date < CURRENT_DATE
    ),
    tempo_padrao_atual AS (
      SELECT
        p.cd_produto,
        SUM(COALESCE(NULLIF(s.hr_tempo, 0), o.hr_tempopadrao * 1440))::float AS minutos
      FROM mv_prd_referencia_produto p
      JOIN vr_cdf_seqope s ON s.cd_seqgrupo = p.cd_seqgrupo
      JOIN vr_cdf_operac o ON o.cd_operacao = s.cd_operacao
      WHERE o.cd_tipooperacao IN (1, 3, 4)
        AND p.cd_produto IN (SELECT DISTINCT cd_produto FROM movimentos_atual)
      GROUP BY p.cd_produto
    ),
    atual_base AS (
      SELECT
        mv.cd_grupo,
        DATE_TRUNC('month', mv.dt_ref)::date AS mes,
        SUM(mv.qt_movimento * COALESCE(tp.minutos, 0))::float AS minutos,
        COUNT(DISTINCT mv.dt_ref) FILTER (WHERE mv.qt_movimento > 0)::int AS dias
      FROM movimentos_atual mv
      LEFT JOIN tempo_padrao_atual tp ON tp.cd_produto = mv.cd_produto
      GROUP BY mv.cd_grupo, DATE_TRUNC('month', mv.dt_ref)
    ),
    base AS (
      SELECT * FROM cache_base
      UNION ALL
      SELECT * FROM atual_base
    ),
    por_mes AS (
      SELECT cd_grupo, mes, SUM(minutos)::float AS minutos, SUM(dias)::int AS dias
      FROM base
      GROUP BY cd_grupo, mes
    ),
    ultimo AS (
      SELECT DISTINCT ON (cd_grupo)
        cd_grupo, minutos AS minutos_ultimo_mes, dias AS dias_ultimo_mes, mes AS ultimo_mes
      FROM por_mes
      ORDER BY cd_grupo, mes DESC
    )
    SELECT
      pm.cd_grupo,
      SUM(pm.minutos)::float AS minutos_12m,
      SUM(pm.dias)::int AS dias_12m,
      u.minutos_ultimo_mes,
      u.dias_ultimo_mes,
      u.ultimo_mes
    FROM por_mes pm
    JOIN ultimo u ON u.cd_grupo = pm.cd_grupo
    GROUP BY pm.cd_grupo, u.minutos_ultimo_mes, u.dias_ultimo_mes, u.ultimo_mes
  `, [DEFAULT_REAL_GROUP_IDS.map(String)]);

  const data = result.rows.map((row) => ({
    cdGrupo: String(row.cd_grupo || '').trim(),
    media12m: Number(row.minutos_12m || 0) / Math.max(1, Number(row.dias_12m || 0)),
    ultimoMes: Number(row.minutos_ultimo_mes || 0) / Math.max(1, Number(row.dias_ultimo_mes || 0)),
    ultimoMesData: row.ultimo_mes,
  }));
  realCapacityCache.data = data;
  realCapacityCache.timestamp = Date.now();
  return data;
}

router.get("/grupos", auth, async (req, res) => {
  const data = await readGrupos(req.app.get("pool"));
  return res.json({ success: true, total: data.length, data });
});

router.post("/grupos", auth, async (req, res) => {
  const rows = Array.isArray(req.body?.data) ? req.body.data : [];
  if (!rows.length) {
    return res.status(400).json({ success: false, error: "data é obrigatório" });
  }
  const map = new Map();
  for (const row of rows) {
    const grupo = String(row?.grupo || "").trim().toUpperCase();
    const tipo = String(row?.tipo || "").trim().toUpperCase();
    const capacidade_diaria = Number(row?.capacidade_diaria || 0);
    if (!grupo || !Number.isFinite(capacidade_diaria) || capacidade_diaria <= 0) continue;
    map.set(grupo, { grupo, tipo, capacidade_diaria });
  }
  const data = Array.from(map.values()).sort((a, b) => a.grupo.localeCompare(b.grupo));
  if (!data.length) {
    return res.status(400).json({ success: false, error: "Nenhum grupo válido para salvar" });
  }
  try {
    await writeGrupos(req.app.get("pool"), data);
  } catch (err) {
    console.error("[capacidade/grupos] gravacao falhou:", err.message);
    return res.status(500).json({ success: false, error: "Nao foi possivel salvar os grupos", details: err.message });
  }
  return res.status(201).json({ success: true, total: data.length, data });
});

router.get("/grupo-refs", auth, async (req, res) => {
  const data = await readGrupoRefs(req.app.get("pool"));
  return res.json({ success: true, total: data.length, data });
});

router.post("/grupo-refs", auth, async (req, res) => {
  const rows = Array.isArray(req.body?.data) ? req.body.data : [];
  if (!rows.length) {
    return res.status(400).json({ success: false, error: "data é obrigatório" });
  }
  const map = new Map();
  for (const row of rows) {
    const grupo = String(row?.grupo || "").trim().toUpperCase();
    const referencia = String(row?.referencia || row?.ref || "").trim().toUpperCase();
    if (!grupo || !referencia) continue;
    map.set(`${grupo}__${referencia}`, { grupo, referencia });
  }
  const data = Array.from(map.values()).sort((a, b) => (a.grupo + a.referencia).localeCompare(b.grupo + b.referencia));
  if (!data.length) {
    return res.status(400).json({ success: false, error: "Nenhum vínculo grupo/ref válido para salvar" });
  }
  try {
    await writeGrupoRefs(req.app.get("pool"), data);
  } catch (err) {
    console.error("[capacidade/grupo-refs] gravacao falhou:", err.message);
    return res.status(500).json({ success: false, error: "Nao foi possivel salvar o mapeamento", details: err.message });
  }
  return res.status(201).json({ success: true, total: data.length, data });
});

router.get("/dias", auth, async (req, res) => {
  return res.json({ success: true, data: await readDias(req.app.get("pool")) });
});

router.post("/dias", auth, async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const data = {};
  for (let mes = 1; mes <= 12; mes += 1) {
    const key = String(mes);
    const value = Number(body[key] || 0);
    data[key] = Number.isFinite(value) && value >= 0 ? value : 0;
  }
  try {
    await writeDias(req.app.get("pool"), data);
  } catch (err) {
    console.error("[capacidade/dias] gravacao falhou:", err.message);
    return res.status(500).json({ success: false, error: "Nao foi possivel salvar os dias", details: err.message });
  }
  return res.status(201).json({ success: true, data });
});

router.get("/tempos-ref", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const referenciaFiltro = String(req.query.idreferencia || req.query.referencia || "").trim().toUpperCase();
    const idreferencias = parseListQuery(req.query.idreferencias);
    const referencias = parseListQuery(req.query.referencias);
    const includeDiagnostico = req.query.diagnostico === "true";
    const result = await queryTempoBaseRows(pool, referenciaFiltro
      ? { idreferencia: referenciaFiltro }
      : { idreferencias, referencias });

    const map = new Map();
    const debugMap = includeDiagnostico ? new Map() : null;
    for (const row of result.rows || []) {
      const idreferencia = String(row.idreferencia || "").trim().toUpperCase();
      const referenciaPadrao = String(row.referencia_padrao || "").trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      const total = Number.isFinite(base) ? base : 0;
      const atual = map.get(idreferencia) || { idreferencia, referencia_padrao: referenciaPadrao, tempo_segundos: 0 };
      atual.tempo_segundos += total;
      if (!atual.referencia_padrao && referenciaPadrao) atual.referencia_padrao = referenciaPadrao;
      map.set(idreferencia, atual);
      if (!debugMap) continue;
      if (!debugMap.has(idreferencia)) {
        debugMap.set(idreferencia, {
          idreferencia,
          referencia_padrao: referenciaPadrao,
          operacoes: 0,
          operacoes_com_tempo: 0,
          tipos_operacao: new Set(),
        });
      }
      const dbg = debugMap.get(idreferencia);
      if (!dbg.referencia_padrao && referenciaPadrao) dbg.referencia_padrao = referenciaPadrao;
      dbg.operacoes += 1;
      if (total > 0) dbg.operacoes_com_tempo += 1;
      if (row.ds_tipooperacao) dbg.tipos_operacao.add(String(row.ds_tipooperacao || '').trim().toUpperCase());
    }

    const data = Array.from(map.values())
      .sort((a, b) => a.idreferencia.localeCompare(b.idreferencia));

    const payload = { success: true, total: data.length, data };
    if (debugMap) {
      payload.diagnostico = Array.from(debugMap.values()).map((row) => ({
        idreferencia: row.idreferencia,
        referencia_padrao: row.referencia_padrao || '',
        operacoes: row.operacoes,
        operacoes_com_tempo: row.operacoes_com_tempo,
        tipos_operacao: Array.from(row.tipos_operacao).sort(),
      }));
    }

    return res.json(payload);
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar tempos por referência",
      details: error.message,
    });
  }
});

/**
 * GET /api/capacidade/tempos-por-grupo
 *
 * Tempo de costura MEDIDO, agregado por grupo de produto (SUTIA, CALCA, TOP, ...).
 *
 * Existe para um problema concreto: produto que a fabrica ainda nao faz nao tem tempo
 * cadastrado, e sem tempo nao da para dizer se ele cabe na capacidade. A saida que estava
 * em uso era digitar um minuto por peca no olho — e a dispersao medida aqui mostra por que
 * isso e frageil: CALCA da 5,48 min/peca e SUTIA da 10,78, o dobro. Errar o grupo erra a
 * resposta inteira.
 *
 * Com esta rota, em vez de inventar o minuto, aponta-se o produto novo para um grupo que a
 * fabrica JA produz e usa-se o tempo dele. Vira premissa rastreavel ("igual a um TOP, 8,61
 * min/peca medido em 7 referencias") em vez de um numero sem origem.
 *
 * O grupo sai da matriz de planejamento (`produto.grupo`) e o tempo da mesma resolucao que
 * todo o resto da tela de capacidade usa (`resolveTempoLikePowerBi`), para nao nascer uma
 * segunda verdade sobre tempo no sistema.
 */
router.get('/tempos-por-grupo', auth, async (req, res) => {
  try {
    const pool = req.app.get('pool');
    const { readCache } = require('../cache/matrizCache');

    const matrizCache = await readCache();
    const matrizRows = Array.isArray(matrizCache?.data?.rows) ? matrizCache.data.rows : [];

    // idreferencia -> grupo. Primeira ocorrencia vence: a referencia e a mesma peca em
    // varias cores e tamanhos, e todas compartilham grupo.
    const grupoPorIdRef = new Map();
    for (const item of matrizRows) {
      const idref = String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase();
      if (!idref || grupoPorIdRef.has(idref)) continue;
      const grupo = String(item?.produto?.grupo || '').trim().toUpperCase();
      grupoPorIdRef.set(idref, grupo || '(SEM GRUPO)');
    }
    if (!grupoPorIdRef.size) {
      return res.json({ success: true, total: 0, data: [], aviso: 'Matriz vazia no cache.' });
    }

    const temposResult = await queryTempoBaseRows(pool, { idreferencias: [...grupoPorIdRef.keys()] });
    const tempoPorIdRef = new Map();
    for (const row of temposResult.rows || []) {
      const idref = String(row.idreferencia || '').trim().toUpperCase();
      if (!idref) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      tempoPorIdRef.set(idref, (tempoPorIdRef.get(idref) || 0) + (Number.isFinite(base) ? base : 0));
    }

    const porGrupo = new Map();
    for (const [idref, tempo] of tempoPorIdRef) {
      // Referencia sem tempo nao entra na media: ela puxaria o grupo para baixo dizendo
      // "esta peca leva zero minuto", quando o que houve foi falta de cadastro.
      if (!(tempo > 0)) continue;
      const grupo = grupoPorIdRef.get(idref) || '(SEM GRUPO)';
      const acc = porGrupo.get(grupo) || { grupo, referencias: 0, soma: 0, tempos: [] };
      acc.referencias += 1;
      acc.soma += tempo;
      acc.tempos.push(tempo);
      porGrupo.set(grupo, acc);
    }

    const data = [...porGrupo.values()]
      .map((g) => {
        const ordenados = g.tempos.slice().sort((a, b) => a - b);
        return {
          grupo: g.grupo,
          referencias: g.referencias,
          min_peca_medio: Number((g.soma / g.referencias).toFixed(2)),
          min_peca_mediana: Number(ordenados[Math.floor(ordenados.length / 2)].toFixed(2)),
          min_peca_minimo: Number(ordenados[0].toFixed(2)),
          min_peca_maximo: Number(ordenados[ordenados.length - 1].toFixed(2)),
        };
      })
      .sort((a, b) => b.referencias - a.referencias);

    const totalRefs = data.reduce((acc, g) => acc + g.referencias, 0);
    const somaGeral = data.reduce((acc, g) => acc + g.min_peca_medio * g.referencias, 0);

    return res.json({
      success: true,
      total: data.length,
      referencias: totalRefs,
      min_peca_geral: totalRefs > 0 ? Number((somaGeral / totalRefs).toFixed(2)) : 0,
      data,
    });
  } catch (error) {
    console.error('[capacidade/tempos-por-grupo] Erro:', error);
    return res.status(500).json({ success: false, error: 'Erro ao agregar tempos por grupo', details: error.message });
  }
});

router.get("/tempo-debug", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const idreferencia = String(req.query.idreferencia || "").trim().toUpperCase();
    const referencia = String(req.query.referencia || "").trim().toUpperCase();
    if (!idreferencia && !referencia) {
      return res.status(400).json({ success: false, error: "Informe idreferencia ou referencia" });
    }

    const result = await queryTempoBaseRows(pool, { idreferencia, referencia });

    let total = 0;
    const data = (result.rows || []).map((row) => {
      const tempo_resolvido = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      total += tempo_resolvido;
      return {
        idreferencia: String(row.idreferencia || "").trim().toUpperCase(),
        referencia_padrao: String(row.referencia_padrao || "").trim().toUpperCase(),
        cd_operacao: String(row.cd_operacao || "").trim(),
        ds_operacao: String(row.ds_operacao || "").trim(),
        cd_tipooperacao: String(row.cd_tipooperacao || "").trim(),
        ds_tipooperacao: String(row.ds_tipooperacao || "").trim().toUpperCase(),
        qt_operacao: Number(row.qt_operacao || 0),
        hr_tempo: String(row.hr_tempo || "").trim(),
        hr_tempopadrao: String(row.hr_tempopadrao || "").trim(),
        tempo_resolvido,
      };
    });

    return res.json({
      success: true,
      total: data.length,
      tempo_total: total,
      data,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      error: "Erro ao consultar depuração do tempo",
      details: error.message,
    });
  }
});

router.get("/config", auth, async (req, res) => {
  return res.json({
    success: true,
    data: {
      grupos: await readGrupos(req.app.get("pool")),
      grupo_refs: await readGrupoRefs(req.app.get("pool")),
      dias: await readDias(req.app.get("pool")),
    },
  });
});

// Minutos realmente produzidos por grupo. Meses fechados usam o cache diário;
// o mês atual usa os movimentos do ERP até ontem.
// ── GET /api/capacidade/min-peca-medido ─────────────────────────────────────────
// MINUTOS POR PECA QUE A FABRICA DE FATO GASTA.
//
// A capacidade em PECAS saia de `cargaDemanda / demanda` — o mix da projecao de cada mes.
// Isso fazia o teto da fabrica andar junto com a projecao: medido em 05/11/2026, a tela
// usava 7,13 min/peca em dez/26 e 5,86 no MESMO mes de 2027, e 5,60 em fev/27. A faixa que
// a fabrica realmente pratica e 6,38 a 6,68. Ou seja, a "capacidade" variava 27% por causa
// do que se planeja VENDER, e os dois extremos estavam fora de tudo que ela ja entregou.
//
// Aqui o numero e medido, pelas MESMAS duas fontes que ja sustentam o resto da conta:
//   minutos — `pcp_cache_eficiencia_dia`, a mesma do nivel de capacidade
//   pecas   — `vr_cdf_movopi` com tp_historicomov = 51, a mesma que a rota /real usa para
//             o mes corrente (ali o campo `pecas` existe; nos meses fechados vinha zerado)
//
// Janela: os meses FECHADOS mais recentes (3 por padrao), nas mesmas celulas de capacidade.
// Medido em 05/11/2026 sobre ago-out: 3.359.751 min / 512.422 pecas = 6,56 min/peca.
// Cache longo de proposito: a janela sao meses FECHADOS, entao o numero so muda na virada
// do mes. Sem ele a consulta levava 22s em cada carregamento da Visao Geral 2 — e como o
// frontend busca isto na abertura, a tela inteira esperava. `?refresh=true` forca.
const minPecaCache = { porMeses: new Map() };
const MIN_PECA_TTL = 6 * 60 * 60 * 1000;

async function calcularMinPecaMedido(pool, mesesPedido = 3, refresh = false) {
    const meses = Math.min(12, Math.max(1, Number(mesesPedido) || 3));
    const cacheado = minPecaCache.porMeses.get(meses);
    if (!refresh && cacheado && Date.now() - cacheado.timestamp < MIN_PECA_TTL) {
      return { ...cacheado.data, fromCache: true };
    }
    const ids = DEFAULT_REAL_GROUP_IDS.map(String);
    const r = await pool.query(`
      WITH janela AS (
        SELECT DATE_TRUNC('month', CURRENT_DATE)::date AS fim,
               (DATE_TRUNC('month', CURRENT_DATE) - ($2::int || ' months')::interval)::date AS ini
      ),
      min_mes AS (
        SELECT DATE_TRUNC('month', e.dt_ref)::date AS mes,
               SUM(COALESCE(e.tempo_produzido_min, 0))::float AS minutos
          FROM pcp_cache_eficiencia_dia e, janela j
         WHERE e.cd_grupo::text = ANY($1::text[])
           AND e.dt_ref >= j.ini AND e.dt_ref < j.fim
         GROUP BY 1
      ),
      pc_mes AS (
        SELECT DATE_TRUNC('month', m.dt_movimento)::date AS mes,
               SUM(COALESCE(m.qt_movimento, 0))::float AS pecas
          FROM vr_cdf_movopi m, janela j
         WHERE m.tp_historicomov = 51 AND m.in_estorno = 'F'
           AND m.cd_localorigem::text = ANY($1::text[])
           AND m.dt_movimento >= j.ini AND m.dt_movimento < j.fim
         GROUP BY 1
      )
      SELECT mm.mes, mm.minutos, COALESCE(pm.pecas, 0)::float AS pecas
        FROM min_mes mm LEFT JOIN pc_mes pm USING (mes)
       ORDER BY mm.mes
    `, [ids, meses]);

    const porMes = r.rows.map((x) => ({
      mes: (x.mes instanceof Date ? x.mes.toISOString() : String(x.mes)).slice(0, 7),
      minutos: Number(x.minutos) || 0,
      pecas: Number(x.pecas) || 0,
      minPeca: Number(x.pecas) > 0 ? Number((Number(x.minutos) / Number(x.pecas)).toFixed(4)) : null,
    }));
    const minutos = porMes.reduce((s, x) => s + x.minutos, 0);
    const pecas = porMes.reduce((s, x) => s + x.pecas, 0);
    // Razao das SOMAS, nao media das razoes: o mes grande tem que pesar mais que o pequeno.
    const minPeca = pecas > 0 ? Number((minutos / pecas).toFixed(4)) : null;
    const resposta = { success: true, minPeca, minutos, pecas, meses: porMes };
    minPecaCache.porMeses.set(meses, { data: resposta, timestamp: Date.now() });
    return resposta;
}

router.get("/min-peca-medido", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    res.json(await calcularMinPecaMedido(pool, req.query.meses, req.query.refresh === 'true'));
  } catch (err) {
    console.error("[capacidade] min-peca-medido:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /api/capacidade/min-peca-move ───────────────────────────────────────────
// MINUTOS POR PECA DA LIEBE MOVE, pelos tempos dela.
//
// A tela usava a media das referencias que a fabrica JA produz (8,97 min) como procuracao,
// porque a Move era estudo e nao tinha tempo cadastrado. Agora tem — 176 dos 252 SKUs —,
// entao o numero passa a sair dos tempos dela mesma.
//
// SKU SEM TEMPO CONTA ZERO, por decisao do PCP (06/11/2026). E conservador no sentido
// errado: subestima a carga e faz a fabrica parecer mais folgada do que esta. Por isso a
// rota devolve os tres numeros — com os faltantes como zero, so dos medidos, e quantos
// faltam — e a tela mostra a cobertura ao lado, para ninguem ler o valor sem saber que
// 30% dos SKUs entraram como se nao dessem trabalho nenhum.
// ── GET /api/capacidade/estoque-liebe ───────────────────────────────────────────
// ESTOQUE FISICO DE TODA A LIEBE, nao so do recorte planejavel.
//
// A matriz trabalha com EM LINHA + NOVA COLECAO, que e o universo que se planeja. Mas o
// armazem tem mais: medido em 06/11/2026, 27.881 pecas em status que a tela ignorava —
// 17.108 de EM LINHA NAO COMPRAR MP e 9.910 de OPORTUNIDADE ATE 1 ANO, principalmente.
// Quem olha a linha de estoque fisico quer o armazem inteiro, nao o recorte do plano.
//
// Esse excedente NAO e projetado: produto sem plano e sem projecao nao tem como caminhar
// pela regra `+ producao - venda`, porque os dois termos sao zero para ele. Entra como
// parcela fixa, e desce sozinho conforme for vendido — a rota le o estoque de hoje a cada
// chamada, entao a venda daqueles SKUs aparece na proxima carga sem ninguem fazer nada.
// Cache longo: mesmo com o filtro de estoque antes da classificacao a consulta leva ~80s,
// porque f_dic_prd_classificacao custa ~12ms por chamada e sao duas por SKU com estoque.
// Sem cache, cada carregamento da Visao Geral 2 paga isso de novo e corre o risco de
// estourar o tempo do navegador — e quando estoura, a linha do estoque fisico perde a
// ancora e volta a mostrar a posicao projetada, calada. `?refresh=true` forca.
const estoqueLiebeCache = { data: null, timestamp: 0 };
const ESTOQUE_LIEBE_TTL = 30 * 60 * 1000;

router.get("/estoque-liebe", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    if (req.query.refresh !== "true" && estoqueLiebeCache.data
        && Date.now() - estoqueLiebeCache.timestamp < ESTOQUE_LIEBE_TTL) {
      return res.json({ ...estoqueLiebeCache.data, fromCache: true });
    }
    const r = await pool.query(`
      WITH base AS (
        SELECT p.cd_produto,
               UPPER(TRIM(TRANSLATE(COALESCE(f_dic_prd_classificacao(p.cd_produto,'DS'::text,27::bigint),''),
                 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇç',
                 'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCc'))) AS status,
               COALESCE(mv.estoque_bruto::FLOAT, 0) AS estoque
          FROM vr_prd_prdgrade p
          -- JOIN, nao LEFT JOIN, e com o estoque filtrado ANTES de classificar.
          -- f_dic_prd_classificacao e cara e era chamada duas vezes para CADA produto do
          -- cadastro, inclusive os milhares com estoque zero que nao mudam o resultado (o
          -- GROUP BY ja os descartava no fim). A rota levava 124s — o frontend aborta em
          -- 120, entao ela nunca chegava, a tela caia no caminho antigo e o estoque fisico
          -- aparecia sem a parcela de fora. Os numeros sao os mesmos: quem tem estoque zero
          -- nao soma nada.
          JOIN mv_pcp_estoque_atual mv ON mv.cd_produto::BIGINT = p.cd_produto::BIGINT
         WHERE COALESCE(mv.estoque_bruto, 0) <> 0
           AND p.cd_produto < 1000000
           AND UPPER(COALESCE(p.nm_produto,'')) NOT LIKE '%MEIA DE SEDA%'
           AND UPPER(TRIM(COALESCE(p.ds_tamanho,''))) <> 'PT 99'
           AND f_dic_prd_classificacao(p.cd_produto,'DS'::text,20::bigint) = 'LIEBE'
      )
      SELECT COALESCE(NULLIF(status,''),'(sem status)') AS status,
             COUNT(*) FILTER (WHERE estoque <> 0)::int AS skus,
             SUM(estoque)::float AS estoque
        FROM base GROUP BY 1 HAVING SUM(estoque) <> 0 ORDER BY 3 DESC`);

    const PLANEJAVEL = new Set(["EM LINHA", "NOVA COLECAO"]);
    let total = 0;
    let planejavel = 0;
    const porStatus = r.rows.map((x) => {
      const v = Number(x.estoque) || 0;
      total += v;
      if (PLANEJAVEL.has(x.status)) planejavel += v;
      return { status: x.status, skus: x.skus, estoque: Math.round(v) };
    });
    const payload = {
      success: true,
      total: Math.round(total),
      planejavel: Math.round(planejavel),
      // O que a tela de planejamento nao enxerga e precisa somar na linha de estoque.
      fora: Math.round(total - planejavel),
      porStatus,
    };
    estoqueLiebeCache.data = payload;
    estoqueLiebeCache.timestamp = Date.now();
    res.json(payload);
  } catch (err) {
    console.error("[capacidade] estoque-liebe:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Cache de 30 min: a consulta leva ~50 s (classificacao por produto em toda a base) e o
// tempo da Move so muda quando alguem cadastra operacao nova. `?refresh=true` ignora.
// Uma consulta por vez (11/12/2026): sem isso, cada tela aberta com o cache frio disparava
// outra copia; no Render ficaram 8 rodando 16 min, segurando o pool e as vagas do banco.
const minPecaMoveCache = { data: null, timestamp: 0, emAndamento: null };

router.get("/min-peca-move", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    if (req.query.refresh !== "true" && minPecaMoveCache.data && Date.now() - minPecaMoveCache.timestamp < 30 * 60 * 1000) {
      return res.json({ ...minPecaMoveCache.data, fromCache: true });
    }
    if (!minPecaMoveCache.emAndamento) {
      minPecaMoveCache.emAndamento = calcularMinPecaMove(pool).finally(() => { minPecaMoveCache.emAndamento = null; });
    }
    res.json(await minPecaMoveCache.emAndamento);
  } catch (err) {
    console.error("[capacidade] min-peca-move:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

async function calcularMinPecaMove(pool) {
    const r = await pool.query(`
      WITH move AS (
        SELECT a.cd_produto FROM vr_prd_produto a
         WHERE a.cd_produto < 1000000
           AND UPPER(TRIM(COALESCE(f_dic_prd_classificacao(a.cd_produto,'DS'::text,20::bigint),''))) = 'LIEBE MOVE'
      ),
      t AS (
        SELECT m.cd_produto,
               COALESCE((
                 SELECT SUM(COALESCE(NULLIF(s.hr_tempo,0), o.hr_tempopadrao*1440))::float
                   FROM mv_prd_referencia_produto p
                   JOIN vr_cdf_seqope s ON s.cd_seqgrupo = p.cd_seqgrupo
                   JOIN vr_cdf_operac o ON o.cd_operacao = s.cd_operacao
                  WHERE p.cd_produto = m.cd_produto AND o.cd_tipooperacao IN (1,3,4)
               ), 0)::float AS min
          FROM move m
      )
      SELECT COUNT(*)::int AS skus,
             COUNT(*) FILTER (WHERE min > 0)::int AS com_tempo,
             COALESCE(AVG(min), 0)::float AS media_com_zero,
             COALESCE(AVG(min) FILTER (WHERE min > 0), 0)::float AS media_medidos
        FROM t`);
    const x = r.rows[0];
    minPecaMoveCache.timestamp = Date.now();
    return (minPecaMoveCache.data = {
      success: true,
      skus: x.skus,
      comTempo: x.com_tempo,
      semTempo: x.skus - x.com_tempo,
      cobertura: x.skus > 0 ? Number((x.com_tempo / x.skus).toFixed(4)) : 0,
      // O que a tela usa: faltante entra como zero.
      minPeca: Number(Number(x.media_com_zero).toFixed(4)),
      // Para conferencia: so os que tem tempo.
      minPecaMedidos: Number(Number(x.media_medidos).toFixed(4)),
    });
}

router.get("/real", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const hoje = new Date();
    const inicioPadrao = new Date(hoje.getFullYear(), hoje.getMonth() - 11, 1).toISOString().slice(0, 10);
    const de = String(req.query.de || inicioPadrao).slice(0, 10);
    const ate = String(req.query.ate || hoje.toISOString().slice(0, 10)).slice(0, 10);
    const grupos = parseListQuery(req.query.grupos).filter((value) => /^\d+$/.test(value));
    const gruposIds = (grupos.length ? grupos : DEFAULT_REAL_GROUP_IDS.map(String));

    const result = await pool.query(`
      WITH grupos_filtro (cd_local) AS (
        SELECT unnest($3::text[])
      ),
      cache_base AS (
        SELECT
          e.cd_grupo::text AS cd_grupo,
          DATE_TRUNC('month', e.dt_ref)::date AS mes,
          SUM(COALESCE(e.tempo_produzido_min, 0))::float AS minutos,
          COUNT(DISTINCT e.dt_ref) FILTER (WHERE COALESCE(e.tempo_produzido_min, 0) > 0)::int AS dias_com_movimento,
          0::float AS pecas
        FROM pcp_cache_eficiencia_dia e
        JOIN grupos_filtro gf ON gf.cd_local = e.cd_grupo::text
        WHERE e.dt_ref >= $1::date
          AND e.dt_ref < $2::date
          AND e.dt_ref < DATE_TRUNC('month', CURRENT_DATE)::date
        GROUP BY e.cd_grupo, DATE_TRUNC('month', e.dt_ref)
      ),
      movimentos_atual AS (
        SELECT
          m.cd_localorigem::text AS cd_grupo,
          m.dt_movimento::date AS dt_ref,
          m.cd_produto,
          COALESCE(m.qt_movimento, 0)::float AS qt_movimento
        FROM vr_cdf_movopi m
        JOIN grupos_filtro gf ON gf.cd_local = m.cd_localorigem::text
        WHERE m.tp_historicomov = 51
          AND m.in_estorno = 'F'
          AND m.dt_movimento::date >= GREATEST($1::date, DATE_TRUNC('month', CURRENT_DATE)::date)
          AND m.dt_movimento::date < LEAST($2::date, CURRENT_DATE)
      ),
      tempo_padrao_atual AS (
        SELECT
          p.cd_produto,
          SUM(COALESCE(NULLIF(s.hr_tempo, 0), o.hr_tempopadrao * 1440))::float AS minutos
        FROM mv_prd_referencia_produto p
        JOIN vr_cdf_seqope s ON s.cd_seqgrupo = p.cd_seqgrupo
        JOIN vr_cdf_operac o ON o.cd_operacao = s.cd_operacao
        WHERE o.cd_tipooperacao IN (1, 3, 4)
          AND p.cd_produto IN (SELECT DISTINCT cd_produto FROM movimentos_atual)
        GROUP BY p.cd_produto
      ),
      atual_base AS (
        SELECT
          mv.cd_grupo,
          DATE_TRUNC('month', mv.dt_ref)::date AS mes,
          SUM(mv.qt_movimento * COALESCE(tp.minutos, 0))::float AS minutos,
          COUNT(DISTINCT mv.dt_ref) FILTER (WHERE mv.qt_movimento > 0)::int AS dias_com_movimento,
          SUM(mv.qt_movimento)::float AS pecas
        FROM movimentos_atual mv
        LEFT JOIN tempo_padrao_atual tp ON tp.cd_produto = mv.cd_produto
        GROUP BY mv.cd_grupo, DATE_TRUNC('month', mv.dt_ref)
      ),
      base AS (
        SELECT * FROM cache_base
        UNION ALL
        SELECT * FROM atual_base
      )
      SELECT
        COALESCE(l.ds_local, b.cd_grupo)::text AS grupo,
        b.cd_grupo,
        b.mes,
        ROUND(SUM(b.minutos)::numeric, 2)::float AS minutos_trabalhados,
        SUM(b.dias_com_movimento)::int AS dias_com_movimento,
        SUM(b.pecas)::float AS pecas
      FROM base b
      LEFT JOIN pcp_cache_locais l ON l.cd_local::text = b.cd_grupo
      GROUP BY l.ds_local, b.cd_grupo, b.mes
      ORDER BY b.mes, grupo
    `, [de, ate, gruposIds]);

    return res.json({
      success: true,
      de,
      ate,
      grupos: gruposIds,
      data: result.rows.map((row) => ({
        grupo: String(row.grupo || '').trim(),
        cdGrupo: String(row.cd_grupo || '').trim(),
        mes: row.mes,
        minutosTrabalhados: Number(row.minutos_trabalhados || 0),
        diasComMovimento: Number(row.dias_com_movimento || 0),
        pecas: Number(row.pecas || 0),
      })),
    });
  } catch (error) {
    console.error('[capacidade/real] Erro:', error);
    return res.status(500).json({ success: false, error: 'Erro ao consultar capacidade real', details: error.message });
  }
});

// ── GET /api/capacidade/matriz ─────────────────────────────────────────────────
// Endpoint otimizado que retorna a matriz de capacidade já calculada
// Faz todos os cálculos no backend para melhor performance
router.get("/matriz", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    const { readCache } = require('../cache/matrizCache');
    const projecoesService = require('../services/projecoesService');

    // 1. Carregar todas as configurações em paralelo
    const grupos = await readGrupos(req.app.get("pool"));
    const grupoRefs = await readGrupoRefs(pool);
    const dias = await readDias(req.app.get("pool"));
    const fonteCapacidade = ['planilha', 'ultimo_mes', 'media_12_meses'].includes(String(req.query.fonte_capacidade || '').toLowerCase())
      ? String(req.query.fonte_capacidade).toLowerCase()
      : 'planilha';
    const capacidadeReal = fonteCapacidade === 'planilha' ? [] : await queryRealCapacityReferences(pool);
    const locaisResult = capacidadeReal.length > 0
      ? await pool.query(`SELECT cd_local::text AS cd_local, ds_local::text AS ds_local FROM pcp_cache_locais WHERE cd_local::text = ANY($1::text[])`, [capacidadeReal.map((row) => row.cdGrupo)])
      : { rows: [] };
    const nomePorLocal = new Map(locaisResult.rows.map((row) => [String(row.cd_local).trim(), String(row.ds_local || '').trim().toUpperCase()]));
    const capacidadeRealPorGrupo = new Map();
    for (const row of capacidadeReal) {
      const valor = fonteCapacidade === 'ultimo_mes' ? row.ultimoMes : row.media12m;
      const nome = nomePorLocal.get(row.cdGrupo);
      if (nome && valor > 0) capacidadeRealPorGrupo.set(nome, valor);
    }

    // 2. Carregar tempos por referência
    const temposResult = await queryTempoBaseRows(pool, {});
    const tempoPorRef = new Map();
    for (const row of temposResult.rows || []) {
      const idreferencia = String(row.idreferencia || "").trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      const total = Number.isFinite(base) ? base : 0;
      const atual = tempoPorRef.get(idreferencia) || 0;
      tempoPorRef.set(idreferencia, atual + total);
    }

    // 3. Carregar matriz da cache
    const matrizCache = await readCache();
    const matrizRows = Array.isArray(matrizCache?.data?.rows)
      ? matrizCache.data.rows
      : (Array.isArray(matrizCache?.data?.data) ? matrizCache.data.data : []);

    // 4. Carregar projeções
    const anoAtual = new Date().getFullYear();
    let projecoes = {};
    try {
      projecoes = await projecoesService.lerProjecoesMultiplosAnos(pool, [anoAtual, anoAtual + 1]);
    } catch { /* silencioso */ }

    // 5. Calcular períodos
    const periodos = calcularPeriodosPlano().meses;

    // 6. Criar mapa de planos por referência (agregado da matriz)
    const planoPorRefMap = new Map();
    const processoPorRefMap = new Map();
    const seqgrupoPorRefMap = new Map();

    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || '').trim().toUpperCase();
      const status = String(item?.produto?.status || '').trim().toUpperCase();
      const descricao = String(item?.produto?.produto || '').trim().toUpperCase();

      // Filtro de marca e status
      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;

      const refPadrao = String(item?.produto?.referencia || '').trim().toUpperCase();
      const refSistema = String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase();
      const emProcesso = Number(item?.estoques?.em_processo || 0);
      const planoMA = Number(item?.plano?.ma || 0);
      const planoPX = Number(item?.plano?.px || 0);
      const planoUL = Number(item?.plano?.ul || 0);
      const planoQT = Number(item?.plano?.qt || 0);
      const planoQU = Number(item?.plano?.qu || 0);
      const planoSX = Number(item?.plano?.sx || 0);

      // Agregar por referência
      for (const chave of [refPadrao, refSistema]) {
        if (!chave) continue;
        const atual = planoPorRefMap.get(chave) || planoZerado();
        atual.ma += planoMA;
        atual.px += planoPX;
        atual.ul += planoUL;
        atual.qt += planoQT;
        atual.qu += planoQU;
        atual.sx += planoSX;
        planoPorRefMap.set(chave, atual);

        const processoAtual = processoPorRefMap.get(chave) || 0;
        processoPorRefMap.set(chave, processoAtual + emProcesso);
      }

      // Mapear seqgrupo
      if (refPadrao && refSistema && !seqgrupoPorRefMap.has(refPadrao)) {
        seqgrupoPorRefMap.set(refPadrao, refSistema);
      }
    }

    // 7. Criar mapa de capacidade por grupo
    const capacidadePorGrupo = new Map();
    for (const g of grupos) {
      capacidadePorGrupo.set(g.grupo.toUpperCase(), g.capacidade_diaria);
    }

    // 8. Criar mapa de grupos por referência (para rateio)
    const gruposPorRef = new Map();
    for (const row of grupoRefs) {
      const ref = row.referencia.toUpperCase();
      const grupo = row.grupo.toUpperCase();
      const atual = gruposPorRef.get(ref) || [];
      if (!atual.includes(grupo)) atual.push(grupo);
      gruposPorRef.set(ref, atual);
    }

    // 9. Calcular detalhes por referência dentro de cada grupo
    const detalhesPorGrupo = new Map();

    for (const row of grupoRefs) {
      const referencia = row.referencia.toUpperCase();
      const grupo = row.grupo.toUpperCase();
      const idreferencia = seqgrupoPorRefMap.get(referencia) || '';
      const planoBase = planoPorRefMap.get(referencia) || planoZerado();
      const tempo = tempoPorRef.get(idreferencia) || 0;
      const processoBase = processoPorRefMap.get(referencia) || 0;
      const gruposDaRef = gruposPorRef.get(referencia) || [];

      // Calcular rateio
      const capacidadeTotalRateio = gruposDaRef.reduce((acc, g) => acc + (capacidadePorGrupo.get(g) || 0), 0);
      const capacidadeGrupoAtual = capacidadePorGrupo.get(grupo) || 0;
      const rateio = gruposDaRef.length <= 1
        ? 1
        : (capacidadeTotalRateio > 0 ? (capacidadeGrupoAtual / capacidadeTotalRateio) : (1 / gruposDaRef.length));

      // Aplicar rateio aos planos
      const plano = {
        ma: planoBase.ma * rateio,
        px: planoBase.px * rateio,
        ul: planoBase.ul * rateio,
        qt: planoBase.qt * rateio,
        qu: planoBase.qu * rateio,
        sx: planoBase.sx * rateio,
      };
      const processoPecas = processoBase * rateio;
      const processoCarga = tempo * processoPecas;

      const detalhe = {
        referencia,
        idreferencia,
        rateio: Number((rateio * 100).toFixed(2)),
        tempo: Number(tempo.toFixed(2)),
        processoPecas: Math.round(processoPecas),
        processoCarga: Number(processoCarga.toFixed(2)),
        planoMA: Math.round(plano.ma),
        planoPX: Math.round(plano.px),
        planoUL: Math.round(plano.ul),
        planoQT: Math.round(plano.qt),
        planoQU: Math.round(plano.qu),
        planoSX: Math.round(plano.sx),
        cargaMA: Number((tempo * plano.ma).toFixed(2)),
        cargaPX: Number((tempo * plano.px).toFixed(2)),
        cargaUL: Number((tempo * plano.ul).toFixed(2)),
        cargaQT: Number((tempo * plano.qt).toFixed(2)),
        cargaQU: Number((tempo * plano.qu).toFixed(2)),
        cargaSX: Number((tempo * plano.sx).toFixed(2)),
        cargaTotal: Number((processoCarga + tempo * (plano.ma + plano.px + plano.ul + plano.qt + plano.qu + plano.sx)).toFixed(2)),
      };

      if (!detalhesPorGrupo.has(grupo)) detalhesPorGrupo.set(grupo, []);
      detalhesPorGrupo.get(grupo).push(detalhe);
    }

    // 10. Calcular análise por grupo
    const gruposAnalise = [];
    let totalGeral = {
      grupos: 0,
      refs: 0,
      refsComTempo: 0,
      capacidadeDiaria: 0,
      processoPecas: 0,
      processoCarga: 0,
      planoMA: 0, planoPX: 0, planoUL: 0, planoQT: 0, planoQU: 0, planoSX: 0,
      cargaMA: 0, cargaPX: 0, cargaUL: 0, cargaQT: 0, cargaQU: 0, cargaSX: 0,
      capacidadeMA: 0, capacidadePX: 0, capacidadeUL: 0, capacidadeQT: 0, capacidadeQU: 0, capacidadeSX: 0,
    };

    for (const g of grupos) {
      const grupo = g.grupo.toUpperCase();
      const refs = detalhesPorGrupo.get(grupo) || [];
      const capacidadeDiaria = capacidadeRealPorGrupo.get(grupo) || g.capacidade_diaria;

      // Capacidades por mês
      const capacidadeMA = capacidadeDiaria * (dias[String(periodos.MA)] || 0);
      const capacidadePX = capacidadeDiaria * (dias[String(periodos.PX)] || 0);
      const capacidadeUL = capacidadeDiaria * (dias[String(periodos.UL)] || 0);
      const capacidadeQT = capacidadeDiaria * (dias[String(periodos.QT)] || 0);
      const capacidadeQU = capacidadeDiaria * (dias[String(periodos.QU)] || 0);
      const capacidadeSX = capacidadeDiaria * (dias[String(periodos.SX)] || 0);

      // Somar referências
      const processoPecas = refs.reduce((acc, r) => acc + r.processoPecas, 0);
      const processoCarga = refs.reduce((acc, r) => acc + r.processoCarga, 0);
      const planoMA = refs.reduce((acc, r) => acc + r.planoMA, 0);
      const planoPX = refs.reduce((acc, r) => acc + r.planoPX, 0);
      const planoUL = refs.reduce((acc, r) => acc + r.planoUL, 0);
      const planoQT = refs.reduce((acc, r) => acc + r.planoQT, 0);
      const planoQU = refs.reduce((acc, r) => acc + r.planoQU, 0);
      const planoSX = refs.reduce((acc, r) => acc + r.planoSX, 0);
      const cargaMAPlano = refs.reduce((acc, r) => acc + r.cargaMA, 0);
      const cargaMA = cargaMAPlano + processoCarga; // Processo entra em MA
      const cargaPX = refs.reduce((acc, r) => acc + r.cargaPX, 0);
      const cargaUL = refs.reduce((acc, r) => acc + r.cargaUL, 0);
      const cargaQT = refs.reduce((acc, r) => acc + r.cargaQT, 0);
      const cargaQU = refs.reduce((acc, r) => acc + r.cargaQU, 0);
      const cargaSX = refs.reduce((acc, r) => acc + r.cargaSX, 0);
      const refsComTempo = refs.filter(r => r.tempo > 0).length;

      // Saldos
      const saldoMA = capacidadeMA - cargaMA;
      const saldoPX = capacidadePX - cargaPX;
      const saldoUL = capacidadeUL - cargaUL;
      const saldoQT = capacidadeQT - cargaQT;
      const saldoQU = capacidadeQU - cargaQU;
      const saldoSX = capacidadeSX - cargaSX;

      // Saldos acumulados
      const saldoAcumMA = saldoMA;
      const saldoAcumPX = saldoAcumMA + saldoPX;
      const saldoAcumUL = saldoAcumPX + saldoUL;
      const saldoAcumQT = saldoAcumUL + saldoQT;
      const saldoAcumQU = saldoAcumQT + saldoQU;
      const saldoAcumSX = saldoAcumQU + saldoSX;

      // Atendimento (%)
      const atendimentoMA = cargaMA > 0 ? Math.min(100, (capacidadeMA / cargaMA) * 100) : 100;
      const atendimentoPX = cargaPX > 0 ? Math.min(100, ((Math.max(0, saldoAcumMA) + capacidadePX) / cargaPX) * 100) : 100;
      const atendimentoUL = cargaUL > 0 ? Math.min(100, ((Math.max(0, saldoAcumPX) + capacidadeUL) / cargaUL) * 100) : 100;
      const atendimentoQT = cargaQT > 0 ? Math.min(100, ((Math.max(0, saldoAcumUL) + capacidadeQT) / cargaQT) * 100) : 100;
      const atendimentoQU = cargaQU > 0 ? Math.min(100, ((Math.max(0, saldoAcumQT) + capacidadeQU) / cargaQU) * 100) : 100;
      const atendimentoSX = cargaSX > 0 ? Math.min(100, ((Math.max(0, saldoAcumQU) + capacidadeSX) / cargaSX) * 100) : 100;

      // Dias necessários
      const diasNecMA = capacidadeDiaria > 0 ? cargaMA / capacidadeDiaria : 0;
      const diasNecPX = capacidadeDiaria > 0 ? cargaPX / capacidadeDiaria : 0;
      const diasNecUL = capacidadeDiaria > 0 ? cargaUL / capacidadeDiaria : 0;
      const diasNecQT = capacidadeDiaria > 0 ? cargaQT / capacidadeDiaria : 0;
      const diasNecQU = capacidadeDiaria > 0 ? cargaQU / capacidadeDiaria : 0;
      const diasNecSX = capacidadeDiaria > 0 ? cargaSX / capacidadeDiaria : 0;

      // Dias faltantes
      const diasFaltMA = Math.max(0, diasNecMA - (dias[String(periodos.MA)] || 0));
      const diasFaltPX = Math.max(0, diasNecPX - (dias[String(periodos.PX)] || 0) - Math.max(0, saldoAcumMA / Math.max(1, capacidadeDiaria)));
      const diasFaltUL = Math.max(0, diasNecUL - (dias[String(periodos.UL)] || 0) - Math.max(0, saldoAcumPX / Math.max(1, capacidadeDiaria)));
      const diasFaltQT = Math.max(0, diasNecQT - (dias[String(periodos.QT)] || 0) - Math.max(0, saldoAcumUL / Math.max(1, capacidadeDiaria)));
      const diasFaltQU = Math.max(0, diasNecQU - (dias[String(periodos.QU)] || 0) - Math.max(0, saldoAcumQT / Math.max(1, capacidadeDiaria)));
      const diasFaltSX = Math.max(0, diasNecSX - (dias[String(periodos.SX)] || 0) - Math.max(0, saldoAcumQU / Math.max(1, capacidadeDiaria)));

      const cargaTotal = cargaMA + cargaPX + cargaUL + cargaQT + cargaQU + cargaSX;
      const capacidadeTotal = capacidadeMA + capacidadePX + capacidadeUL + capacidadeQT + capacidadeQU + capacidadeSX;

      gruposAnalise.push({
        grupo,
        tipo: g.tipo || '-',
        capacidadeDiaria,
        refs: refs.length,
        refsComTempo,
        referencias: refs, // Incluir detalhes das referências
        processoPecas,
        processoCarga: Number(processoCarga.toFixed(2)),
        planoMA, planoPX, planoUL, planoQT, planoQU, planoSX,
        cargaMA: Number(cargaMA.toFixed(2)),
        cargaPX: Number(cargaPX.toFixed(2)),
        cargaUL: Number(cargaUL.toFixed(2)),
        cargaQT: Number(cargaQT.toFixed(2)),
        cargaQU: Number(cargaQU.toFixed(2)),
        cargaSX: Number(cargaSX.toFixed(2)),
        cargaTotal: Number(cargaTotal.toFixed(2)),
        capacidadeMA, capacidadePX, capacidadeUL, capacidadeQT, capacidadeQU, capacidadeSX,
        capacidadeTotal,
        saldoMA: Number(saldoMA.toFixed(2)),
        saldoPX: Number(saldoPX.toFixed(2)),
        saldoUL: Number(saldoUL.toFixed(2)),
        saldoQT: Number(saldoQT.toFixed(2)),
        saldoQU: Number(saldoQU.toFixed(2)),
        saldoSX: Number(saldoSX.toFixed(2)),
        saldoAcumMA: Number(saldoAcumMA.toFixed(2)),
        saldoAcumPX: Number(saldoAcumPX.toFixed(2)),
        saldoAcumUL: Number(saldoAcumUL.toFixed(2)),
        saldoAcumQT: Number(saldoAcumQT.toFixed(2)),
        saldoAcumQU: Number(saldoAcumQU.toFixed(2)),
        saldoAcumSX: Number(saldoAcumSX.toFixed(2)),
        atendimentoMA: Number(atendimentoMA.toFixed(1)),
        atendimentoPX: Number(atendimentoPX.toFixed(1)),
        atendimentoUL: Number(atendimentoUL.toFixed(1)),
        atendimentoQT: Number(atendimentoQT.toFixed(1)),
        atendimentoQU: Number(atendimentoQU.toFixed(1)),
        atendimentoSX: Number(atendimentoSX.toFixed(1)),
        diasNecMA: Number(diasNecMA.toFixed(2)),
        diasNecPX: Number(diasNecPX.toFixed(2)),
        diasNecUL: Number(diasNecUL.toFixed(2)),
        diasNecQT: Number(diasNecQT.toFixed(2)),
        diasNecQU: Number(diasNecQU.toFixed(2)),
        diasNecSX: Number(diasNecSX.toFixed(2)),
        diasFaltMA: Number(diasFaltMA.toFixed(2)),
        diasFaltPX: Number(diasFaltPX.toFixed(2)),
        diasFaltUL: Number(diasFaltUL.toFixed(2)),
        diasFaltQT: Number(diasFaltQT.toFixed(2)),
        diasFaltQU: Number(diasFaltQU.toFixed(2)),
        diasFaltSX: Number(diasFaltSX.toFixed(2)),
        estourado: saldoAcumMA < 0 || saldoAcumPX < 0 || saldoAcumUL < 0 || saldoAcumQT < 0 || saldoAcumQU < 0 || saldoAcumSX < 0,
      });

      // Atualizar totais
      totalGeral.grupos++;
      totalGeral.refs += refs.length;
      totalGeral.refsComTempo += refsComTempo;
      totalGeral.capacidadeDiaria += capacidadeDiaria;
      totalGeral.processoPecas += processoPecas;
      totalGeral.processoCarga += processoCarga;
      totalGeral.planoMA += planoMA;
      totalGeral.planoPX += planoPX;
      totalGeral.planoUL += planoUL;
      totalGeral.planoQT += planoQT;
      totalGeral.planoQU += planoQU;
      totalGeral.planoSX += planoSX;
      totalGeral.cargaMA += cargaMA;
      totalGeral.cargaPX += cargaPX;
      totalGeral.cargaUL += cargaUL;
      totalGeral.cargaQT += cargaQT;
      totalGeral.cargaQU += cargaQU;
      totalGeral.cargaSX += cargaSX;
      totalGeral.capacidadeMA += capacidadeMA;
      totalGeral.capacidadePX += capacidadePX;
      totalGeral.capacidadeUL += capacidadeUL;
      totalGeral.capacidadeQT += capacidadeQT;
      totalGeral.capacidadeQU += capacidadeQU;
      totalGeral.capacidadeSX += capacidadeSX;
    }

    // Ordenar por grupo
    gruposAnalise.sort((a, b) => a.grupo.localeCompare(b.grupo));

    // Arredondar totais
    totalGeral.processoCarga = Number(totalGeral.processoCarga.toFixed(2));
    totalGeral.cargaMA = Number(totalGeral.cargaMA.toFixed(2));
    totalGeral.cargaPX = Number(totalGeral.cargaPX.toFixed(2));
    totalGeral.cargaUL = Number(totalGeral.cargaUL.toFixed(2));
    totalGeral.cargaQT = Number(totalGeral.cargaQT.toFixed(2));
    totalGeral.cargaQU = Number(totalGeral.cargaQU.toFixed(2));
    totalGeral.cargaSX = Number(totalGeral.cargaSX.toFixed(2));

    return res.json({
      success: true,
      periodos,
      dias,
      fonteCapacidade,
      grupos: gruposAnalise,
      resumo: totalGeral,
    });
  } catch (error) {
    console.error('[capacidade/matriz] Erro:', error);
    return res.status(500).json({
      success: false,
      error: "Erro ao calcular matriz de capacidade",
      details: error.message,
    });
  }
});

// Capacidade diaria REAL por grupo, medida no ERP: minutos trabalhados / dias com movimento.
// O `capacidade_diaria` do arquivo de config esta em outra escala (soma 8,6 milhoes contra
// ~58 mil medidos) e so serve de fallback quando nao ha medicao no periodo. A tela de
// Capacidade ja decide assim; este helper existe para o backend nao divergir dela.
// fonte 'ultimo_mes' (padrao da tela) usa so o ultimo mes fechado; 'media' usa todo o periodo.
async function consultarCapacidadeRealPorGrupo(pool, de, ate, fonte = 'ultimo_mes') {
  const real = await pool.query(`
    WITH grupos_filtro (cd_local) AS (SELECT unnest($3::text[])),
    cache_base AS (
      SELECT e.cd_grupo::text AS cd_grupo,
             DATE_TRUNC('month', e.dt_ref)::date AS mes,
             SUM(COALESCE(e.tempo_produzido_min, 0))::float AS minutos,
             COUNT(DISTINCT e.dt_ref) FILTER (WHERE COALESCE(e.tempo_produzido_min, 0) > 0)::int AS dias_com_movimento
        FROM pcp_cache_eficiencia_dia e
        JOIN grupos_filtro gf ON gf.cd_local = e.cd_grupo::text
       WHERE e.dt_ref >= $1::date AND e.dt_ref < $2::date
         AND e.dt_ref < DATE_TRUNC('month', CURRENT_DATE)::date
       GROUP BY e.cd_grupo, DATE_TRUNC('month', e.dt_ref)
    )
    SELECT COALESCE(l.ds_local, b.cd_grupo)::text AS grupo,
           b.mes,
           SUM(b.minutos)::float AS minutos,
           SUM(b.dias_com_movimento)::int AS dias_com_movimento
      FROM cache_base b
      LEFT JOIN pcp_cache_locais l ON l.cd_local::text = b.cd_grupo
     GROUP BY l.ds_local, b.cd_grupo, b.mes
  `, [de, ate, DEFAULT_REAL_GROUP_IDS.map(String)]);

  const linhas = real.rows || [];
  const ultimoMes = linhas
    .map((row) => String(row.mes || '').slice(0, 10))
    .sort()
    .pop() || '';
  const consideradas = fonte === 'ultimo_mes'
    ? linhas.filter((row) => String(row.mes || '').slice(0, 10) === ultimoMes)
    : linhas;

  const acumulado = new Map();
  for (const row of consideradas) {
    const nome = String(row.grupo || '').trim().toUpperCase();
    if (!nome) continue;
    const atual = acumulado.get(nome) || { minutos: 0, dias: 0 };
    atual.minutos += Number(row.minutos || 0);
    atual.dias += Number(row.dias_com_movimento || 0);
    acumulado.set(nome, atual);
  }

  const mapa = new Map();
  acumulado.forEach((valores, nome) => {
    const media = valores.dias > 0 ? valores.minutos / valores.dias : 0;
    if (media > 0) mapa.set(nome, media);
  });
  return { porGrupo: mapa, ultimoMes };
}

// Soma a capacidade diaria dos grupos configurados, preferindo a medida real.
function somarCapacidadeDiaria(grupos, capacidadeRealPorGrupo) {
  const temMedicao = capacidadeRealPorGrupo.size > 0;
  let total = 0;
  for (const g of grupos) {
    const nome = String(g?.grupo || '').trim().toUpperCase();
    total += temMedicao
      ? Number(capacidadeRealPorGrupo.get(nome) || 0)
      : Number(g?.capacidade_diaria || 0);
  }
  return total;
}


// CARGA EXTRA, em minutos por periodo.
//
// Move, edicao limitada e plano previsto nascem no NAVEGADOR: a Move e simulacao da tela, a
// EL vem da projecao propria e o previsto e necessidade calculada ali. A rota so conhece o
// plano do ERP, entao a tabela de cima media "plano + Move + EL + previsto" e a de baixo
// media so o plano — as duas nunca fechavam, e o rodape promete que fecham.
//
// Em vez de ensinar a rota a calcular tudo de novo (tres fontes, duas delas fora do banco),
// a tela manda o que ela ja sabe, em MINUTOS, no formato `MA:0,PX:0,NV:812345`. Minuto e a
// unidade da rota; converter aqui so criaria uma quarta versao do min/peca.
function parseCargaExtra(texto) {
  const mapa = {};
  for (const parte of String(texto || '').split(',')) {
    const [per, valor] = parte.split(':');
    const chave = String(per || '').trim().toUpperCase();
    const min = Number(valor);
    if (chave && Number.isFinite(min) && min > 0) mapa[chave] = (mapa[chave] || 0) + min;
  }
  return mapa;
}

// ── GET /api/capacidade/dias-resumo ─────────────────────────────────────────────
// Endpoint otimizado com cache de 5 minutos (sem autenticacao para uso no dashboard)
router.get("/dias-resumo", async (req, res) => {
  try {
    // Verificar cache (válido por 5 minutos)
    const forceRefresh = req.query.refresh === 'true';
    // PARADA DE FABRICA como CENARIO: `?ferias=1` desconta as ferias coletivas declaradas
    // em PARADAS dos dias disponiveis. O cache e por cenario — sem a chave, ligar o botao
    // devolvia a resposta sem ferias que ja estava guardada.
    const comParada = req.query.ferias === '1' || req.query.ferias === 'true';
    const simulacao = cenarioCapacidade(req.query);
    if (!forceRefresh && diasResumoCache.data && diasResumoCache.comParada === comParada
        && diasResumoCache.eficiencia === simulacao.eficiencia
        && diasResumoCache.jornada42 === simulacao.jornada42
        && diasResumoCache.sabados === JSON.stringify(simulacao.sabados)
        && diasResumoCache.sabadosFamilia === simulacao.sabadosFamilia
        && diasResumoCache.grupoSimulado === chaveGrupoSimulado(simulacao.grupoSimulado)
        && (Date.now() - diasResumoCache.timestamp) < DIAS_RESUMO_CACHE_TTL) {
      return res.json({ ...diasResumoCache.data, fromCache: true });
    }

    const pool = req.app.get("pool");
    const { readCache } = require('../cache/matrizCache');

    // 1. Carregar configurações
    const grupos = await readGrupos(req.app.get("pool"));
    const grupoRefs = await readGrupoRefs(pool);
    const dias = await readDias(req.app.get("pool"));

    // 2. Carregar tempos por referência
    const temposResult = await queryTempoBaseRows(pool, {});
    const tempoPorRef = new Map();
    for (const row of temposResult.rows || []) {
      const idreferencia = String(row.idreferencia || "").trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      const total = Number.isFinite(base) ? base : 0;
      const atual = tempoPorRef.get(idreferencia) || 0;
      tempoPorRef.set(idreferencia, atual + total);
    }

    // 3. Carregar matriz da cache
    const matrizCache = await readCache();
    const matrizRows = Array.isArray(matrizCache?.data?.rows)
      ? matrizCache.data.rows
      : (Array.isArray(matrizCache?.data?.data) ? matrizCache.data.data : []);

    // 4. Calcular períodos
    const periodos = calcularPeriodosPlano().meses;

    // 5. Criar mapa de planos por referência (agregado da matriz)
    const planoPorRefMap = new Map();
    const processoPorRefMap = new Map();
    const seqgrupoPorRefMap = new Map();

    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || '').trim().toUpperCase();
      const status = String(item?.produto?.status || '').trim().toUpperCase();
      const descricao = String(item?.produto?.produto || '').trim().toUpperCase();

      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;

      const refPadrao = String(item?.produto?.referencia || '').trim().toUpperCase();
      const refSistema = String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase();
      const emProcesso = Number(item?.estoques?.em_processo || 0);
      // Todos os campos do plano, nao os cinco primeiros. Esta leitura parava em QU: a
      // matriz entregava o plano de SX em diante e ele era descartado aqui, entao a carga
      // daqueles periodos saia zero e a tela mostrava mes com dia disponivel e nada para
      // fazer — como se a fabrica estivesse livre de abril em diante.
      for (const chave of [refPadrao, refSistema]) {
        if (!chave) continue;
        const atual = planoPorRefMap.get(chave) || planoZerado();
        for (const campo of CAMPOS_PLANO) atual[campo] += Number(item?.plano?.[campo] || 0);
        planoPorRefMap.set(chave, atual);

        const processoAtual = processoPorRefMap.get(chave) || 0;
        processoPorRefMap.set(chave, processoAtual + emProcesso);
      }

      if (refPadrao && refSistema && !seqgrupoPorRefMap.has(refPadrao)) {
        seqgrupoPorRefMap.set(refPadrao, refSistema);
      }
    }

    // 5b. Em processo POR PERIODO, pelo mes do lote. Sem isto a carga de processo ia
    // inteira para o MA enquanto as PECAS ja eram distribuidas, e os dois lados contavam
    // coisas diferentes: novembro ganhava pecas sem os minutos delas.
    const { mapa: processoPorRefPeriodo, ok: processoPorPeriodoOk } =
      await carregarProcessoPorRefPeriodo(pool, matrizRows, periodos);

    // 6. Criar mapa de capacidade por grupo
    const capacidadePorGrupo = new Map();
    for (const g of grupos) {
      capacidadePorGrupo.set(g.grupo.toUpperCase(), g.capacidade_diaria);
    }

    // 7. Criar mapa de grupos por referência
    const gruposPorRef = new Map();
    for (const row of grupoRefs) {
      const ref = row.referencia.toUpperCase();
      const grupo = row.grupo.toUpperCase();
      const atual = gruposPorRef.get(ref) || [];
      if (!atual.includes(grupo)) atual.push(grupo);
      gruposPorRef.set(ref, atual);
    }

    // 8. Calcular cargas totais
    // `processo` guarda o total (para o resumo) e `processoPorPeriodo` a abertura que vai
    // para os dias. Sem a abertura, tudo cai no MA, como era antes.
    // Os baldes nascem da LISTA. Escritos a mao, eles paravam em QU: do sexto periodo em
    // diante a carga caia num campo `undefined` e os dias necessarios saiam zero — a tela
    // mostrava meses com dia disponivel e nenhuma carga, como se a fabrica estivesse livre.
    let cargaTotal = {
      processo: 0,
      processoPorPeriodo: Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0])),
      ...Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0])),
    };
    const somarProcesso = (referencia, tempo, totalDaRef) => {
      cargaTotal.processo += tempo * totalDaRef;
      const abertura = processoPorPeriodoOk ? processoPorRefPeriodo.get(referencia) : null;
      if (!abertura) {
        cargaTotal.processoPorPeriodo.MA += tempo * totalDaRef;
        return;
      }
      for (const p of PERIODOS_LOTE) cargaTotal.processoPorPeriodo[p] += tempo * (abertura[p] || 0);
    };

    // Mesma janela padrao da tela de Capacidade (2 meses atras, dia 1 -> hoje), para o
    // "ultimo mes fechado" ser o mesmo dos dois lados.
    const hojeCap = new Date();
    const deCap = new Date(hojeCap.getFullYear(), hojeCap.getMonth() - 2, 1).toISOString().slice(0, 10);
    const ateCap = hojeCap.toISOString().slice(0, 10);
    const { porGrupo: capacidadeRealGrupos } = await consultarCapacidadeRealPorGrupo(pool, deCap, ateCap, 'ultimo_mes');
    const capacidadeDiariaTotal = somarCapacidadeDiaria(grupos, capacidadeRealGrupos);
    const fatiaFamiliaSabados = simulacao.sabadosFamilia === 'TODOS' ? 1
      : fatiaSabados((await capacidadeMensal(pool, { comParada, ...simulacao })).capDiaria, simulacao.sabadosFamilia);
    // Cenario anterior: os grupos descontinuados de volta na soma. O nivel/sazonalidade
    // correspondente sai do indice-mensal com ?cenario=anterior.
    const capacidadeDiariaTotalAnterior = somarCapacidadeDiaria([...grupos, ...GRUPOS_DESATIVADOS], capacidadeRealGrupos);
    // Grupo simulado: a capacidade do modelo NESTA base (ultimo mes) x o fator de pessoas.
    const simuladoDias = simulacao.grupoSimulado
      ? (await capacidadeMensal(pool, { comParada, ...simulacao })).simulado : null;
    const capModeloDias = simuladoDias ? Number(capacidadeRealGrupos.get(simuladoDias.modelo) || 0) : 0;

    for (const row of grupoRefs) {
      const referencia = row.referencia.toUpperCase();
      const idreferencia = seqgrupoPorRefMap.get(referencia) || '';
      const planoBase = planoPorRefMap.get(referencia) || planoZerado();
      const tempo = tempoPorRef.get(idreferencia) || 0;
      const processoBase = processoPorRefMap.get(referencia) || 0;
      const gruposDaRef = gruposPorRef.get(referencia) || [];

      // Calcular rateio
      const capacidadeTotalRateio = gruposDaRef.reduce((acc, g) => acc + (capacidadePorGrupo.get(g) || 0), 0);
      const rateio = gruposDaRef.length <= 1 ? 1 : (capacidadeTotalRateio > 0 ? 1 : (1 / gruposDaRef.length));
      // Para evitar duplicação, só contar uma vez (quando é o primeiro grupo)
      const primeiroGrupo = gruposDaRef[0] === row.grupo.toUpperCase();
      if (!primeiroGrupo) continue;

      somarProcesso(referencia, tempo, processoBase);
      for (const per of PERIODOS_PLANO) cargaTotal[per] += tempo * Number(planoBase[per.toLowerCase()] || 0);
    }

    // Referencias sem grupo de capacidade mapeado tambem ocupam fabrica. A tela de Capacidade
    // soma elas (bloco "nao mapeadas"); sem isso o acumulado sai ~16 dias curto.
    const refsMapeadas = new Set(grupoRefs.map((row) => String(row.referencia || '').toUpperCase()));
    const refsComCarga = new Set([...planoPorRefMap.keys(), ...processoPorRefMap.keys()]);
    for (const referencia of refsComCarga) {
      if (refsMapeadas.has(referencia)) continue;
      const idreferencia = seqgrupoPorRefMap.get(referencia) || '';
      const tempo = tempoPorRef.get(idreferencia) || 0;
      if (!tempo) continue;
      const planoBase = planoPorRefMap.get(referencia) || planoZerado();
      somarProcesso(referencia, tempo, processoPorRefMap.get(referencia) || 0);
      for (const per of PERIODOS_PLANO) cargaTotal[per] += tempo * Number(planoBase[per.toLowerCase()] || 0);
    }

    // 9. Calcular dias necessários e acumulados, dada uma capacidade diária total.
    // Reaproveitada para o cenario atual e para o cenario anterior (grupos descontinuados
    // de volta), que dividem a MESMA carga por uma capacidade diferente.
    function calcularDias(capacidadeDiaria) {
      // Cada periodo leva a carga do SEU em-processo, nao o MA levando a de todos.
      const proc = cargaTotal.processoPorPeriodo;
      // Derivados da LISTA, nao escritos periodo a periodo. Esta funcao parava em QU: a
      // tela recebia `periodos` com os catorze e `diasNecessarios` com cinco, entao do
      // sexto em diante nao havia denominador nenhum para a ocupacao.
      const diasNecessarios = {};
      const diasAcumulado = {};
      let acum = 0;
      // Jornada: depois de 16/12/2026 o dia tem 42 h/semana e rende 42/44 — a mesma carga
      // pede mais dias. Mes corrente pelo que falta dele, como na capacidade unica.
      const agora = new Date();
      const datasPer = calcularPeriodosPlano(agora).datas;
      const fatorDoPer = (p) => {
        const dt = datasPer[p];
        if (!dt) return 1;
        const corrente = dt.getFullYear() === agora.getFullYear() && dt.getMonth() === agora.getMonth();
        return simulacao.jornada42 ? fatorJornadaNoMes(dt.getFullYear(), dt.getMonth() + 1, corrente ? agora.getDate() : 1) : 1;
      };
      for (const p of PERIODOS_PLANO) {
        const capDia = (capacidadeDiaria + capDiaGrupoSimulado(simuladoDias, capModeloDias, datasPer[p])) * fatorDoPer(p) * (1 + simulacao.eficiencia);
        const d = capDia > 0 ? ((proc[p] || 0) + (cargaTotal[p] || 0)) / capDia : 0;
        diasNecessarios[p] = d;
        acum += d;
        diasAcumulado[p] = acum;
      }
      return { diasNecessarios, diasAcumulado };
    }

    const { diasNecessarios, diasAcumulado } = calcularDias(capacidadeDiariaTotal);
    const { diasNecessarios: diasNecessariosAnterior, diasAcumulado: diasAcumuladoAnterior } =
      calcularDias(capacidadeDiariaTotalAnterior);

    // 11. Calcular dias disponíveis por período
    //
    // MA é o mês em CURSO: "dias que ainda faltam", um número que muda todo dia. Ele não
    // pode sair de `capacidade_dias.json`, que é mantido à mão e envelhece dentro do mês —
    // em 22/10/2026 o arquivo dizia 12 quando faltavam 7, e isso inflava o denominador da
    // ocupação: outubro aparecia em 157% quando o real era 270%, e o acumulado até janeiro
    // em 84,4% quando era 90,8%. Os demais períodos são meses inteiros e seguem na config,
    // que é onde a operação cadastra coletiva e paradas.
    const hojeDias = new Date();
    const maCalculado = diasDisponiveisDoPeriodo(periodos.MA, hojeDias, comParada);
    const maConfig = Number(dias[String(periodos.MA)] || 0);
    // Pela DATA do periodo, nao pelo numero do mes: com catorze posicoes novembro aparece
    // duas vezes (MA = nov/26, DT = nov/27) e a deducao pelo mes dava 2026 para os dois.
    const datasPeriodo = calcularPeriodosPlano(hojeDias).datas;
    const diasDisponiveis = Object.fromEntries(
      PERIODOS_PLANO.map((p) => [p, (p === 'MA' ? maCalculado : diasDisponiveisDaData(datasPeriodo[p], hojeDias, comParada))
        + diasSabadoEquivalentes(datasPeriodo[p], hojeDias, sabadosDoPeriodo(simulacao, p)) * fatiaFamiliaSabados])
    );

    // Preparar resposta e salvar no cache
    const responseData = {
      success: true,
      capacidadeDiaria: capacidadeDiariaTotal,
      diasNecessarios: Object.fromEntries(PERIODOS_PLANO.map((p) => [p, Number((diasNecessarios[p] || 0).toFixed(1))])),
      diasAcumulado: Object.fromEntries(PERIODOS_PLANO.map((p) => [p, Number((diasAcumulado[p] || 0).toFixed(1))])),
      diasDisponiveis,
      // De onde saiu o MA, para quem for conferir: o calendario manda, mas o que estava
      // cadastrado continua visivel. Divergencia grande aqui e sinal de config esquecida.
      diasMesCorrente: { mes: Number(periodos.MA), calculado: maCalculado, configurado: maConfig },
      periodos,
      // Cenario anterior: capacidade com os grupos descontinuados (Progresso, Oficina
      // Atila) somados de volta, para comparar com o atual na Visao Geral 2.
      capacidadeDiariaAnterior: capacidadeDiariaTotalAnterior,
      diasNecessariosAnterior: Object.fromEntries(PERIODOS_PLANO.map((p) => [p, Number((diasNecessariosAnterior[p] || 0).toFixed(1))])),
      diasAcumuladoAnterior: Object.fromEntries(PERIODOS_PLANO.map((p) => [p, Number((diasAcumuladoAnterior[p] || 0).toFixed(1))])),
      gruposDesativados: GRUPOS_DESATIVADOS.map((g) => g.grupo),
    };

    // Salvar no cache
    diasResumoCache.data = responseData;
    diasResumoCache.comParada = comParada;
    diasResumoCache.eficiencia = simulacao.eficiencia;
    diasResumoCache.jornada42 = simulacao.jornada42;
    diasResumoCache.sabados = JSON.stringify(simulacao.sabados);
    diasResumoCache.sabadosFamilia = simulacao.sabadosFamilia;
    diasResumoCache.grupoSimulado = chaveGrupoSimulado(simulacao.grupoSimulado);
    diasResumoCache.timestamp = Date.now();

    return res.json(responseData);
  } catch (error) {
    console.error('[capacidade/dias-resumo] Erro:', error);
    return res.status(500).json({
      success: false,
      error: "Erro ao calcular dias resumo",
      details: error.message,
    });
  }
});

// ── GET /api/capacidade/gap-mensal ─────────────────────────────────────────────
// Gap de dias ACUMULADO por mês, na mesma regra da tela de Capacidade:
//   dias necessários = (processo + cargas até o mês) / capacidade diária total
//   gap              = dias necessários − dias produtivos acumulados
// Rota própria de propósito: não altera /matriz, que outras telas consomem.
const gapMensalCache = { chave: '', data: null, timestamp: 0 };
const GAP_CACHE_TTL = 5 * 60 * 1000;

// Simulacoes APROVADAS que carregam o plano por SKU, para sobrepor ao plano da matriz.
//
// Vinha de `data/analises_plano.json`, que parou em marco/2026: as simulacoes migraram para
// `app_simulacoes` no Postgres e o disco do Render e efemero. Na pratica
// `gap-mensal?aplicar_aprovadas=true` nao aplicava mais nada — lia um arquivo congelado.
// O arquivo segue como fallback para rodar local sem banco.
function aprovadasComPlano(lista) {
  return (Array.isArray(lista) ? lista : [])
    .filter((a) => a?.parametros?.statusAprovacao === 'APROVADA' && Array.isArray(a?.parametros?.planos));
}

function lerAprovadasDoArquivo() {
  const parsed = readJson(path.join(DATA_DIR, 'analises_plano.json'), { data: [] });
  return aprovadasComPlano(Array.isArray(parsed) ? parsed : parsed?.data);
}

async function lerAprovadas(pool) {
  if (!pool) return lerAprovadasDoArquivo();
  try {
    const r = await pool.query(
      `SELECT created_at, parametros
         FROM app_simulacoes
        WHERE UPPER(COALESCE(parametros::jsonb ->> 'statusAprovacao', 'PENDENTE')) = 'APROVADA'
        ORDER BY created_at`
    );
    const lista = r.rows.map((row) => {
      let parametros = {};
      try { parametros = row.parametros ? JSON.parse(row.parametros) : {}; } catch { parametros = {}; }
      return { createdAt: Number(row.created_at || 0), parametros };
    });
    return aprovadasComPlano(lista);
  } catch (err) {
    // 42P01 = tabela ainda nao criada; nada aprovado e um estado valido, nao uma falha.
    if (err.code !== '42P01') {
      console.error('[capacidade] aprovadas do banco falharam, usando arquivo:', err.message);
    }
    return lerAprovadasDoArquivo();
  }
}

// Simulacoes de um LOTE especifico, aprovadas ou nao.
//
// O `aplicar_aprovadas` so enxerga o que ja passou pela aprovacao, e o PCP precisa ver o
// efeito do lote ANTES disso — e justamente a conferencia que decide se aprova. Como as
// simulacoes de um lote guardam o plano completo dos nove periodos por SKU, basta a mais
// recente: as outras sao a mesma foto, mudando so qual periodo cada uma assume como alvo.
async function lerSimulacoesDoLote(pool, loteId) {
  const alvo = String(loteId || '').trim();
  if (!pool || !alvo) return [];
  try {
    const r = await pool.query(
      `SELECT created_at, parametros
         FROM app_simulacoes
        WHERE parametros::jsonb ->> 'loteId' = $1
        ORDER BY created_at DESC
        LIMIT 1`,
      [alvo]
    );
    return r.rows.map((row) => {
      let parametros = {};
      try { parametros = row.parametros ? JSON.parse(row.parametros) : {}; } catch { parametros = {}; }
      return { createdAt: Number(row.created_at || 0), parametros };
    }).filter((a) => Array.isArray(a?.parametros?.planos));
  } catch (err) {
    if (err.code !== '42P01') console.error('[capacidade] lote do banco falhou:', err.message);
    return [];
  }
}

// mesma chave usada pela tela ao casar simulação com a linha da matriz
function chaveDaLinha(item) {
  const id = Number(item?.produto?.idproduto);
  if (Number.isFinite(id)) return `ID-${id}`;
  return `REF-${item?.produto?.referencia || ''}-${item?.produto?.cor || ''}-${item?.produto?.tamanho || ''}`;
}

router.get('/gap-mensal', auth, async (req, res) => {
  try {
    const hoje = new Date();
    // últimos 3 meses FECHADOS: do 1º dia de 3 meses atrás até o 1º dia do mês corrente
    const dePadrao = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1).toISOString().slice(0, 10);
    const atePadrao = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
    const de = String(req.query.de || dePadrao).slice(0, 10);
    const ate = String(req.query.ate || atePadrao).slice(0, 10);
    // padrão false: é assim que a tela de Capacidade calcula o gap que serve de referência
    const aplicarAprovadas = String(req.query.aplicar_aprovadas ?? 'false') === 'true';
    // Lote de simulacao a sobrepor, aprovado ou nao. Entra na chave do cache para a tela
    // com e sem simulacao nao se contaminarem.
    const loteId = String(req.query.lote_id || '').trim();
    // PARADA DE FABRICA, mesmo parametro do dias-resumo. Sem isto a linha "Plano (completo)"
    // seguia mostrando 97% e -2,12d em fevereiro com as ferias ligadas: o percentual e o gap
    // saem DAQUI, nao do calculo da tela, entao ligar o botao mudava a capacidade em pecas e
    // deixava a ocupacao do plano intacta — dois numeros contando historias diferentes na
    // mesma linha. Entra na chave do cache, senao o cenario anterior volta.
    const comParada = req.query.ferias === '1' || req.query.ferias === 'true';
    const cargaExtra = parseCargaExtra(req.query.extra);
    const chaveExtra = Object.entries(cargaExtra).map(([k, v]) => `${k}:${Math.round(v)}`).sort().join(',');
    const simulacao = cenarioCapacidade(req.query);
    const chaveCache = `${de}|${ate}|${aplicarAprovadas}|${loteId}|${comParada}|${chaveExtra}|${simulacao.jornada42}|${simulacao.eficiencia}|${JSON.stringify(simulacao.sabados)}|${simulacao.sabadosFamilia}|${chaveGrupoSimulado(simulacao.grupoSimulado)}`;

    if (gapMensalCache.data && gapMensalCache.chave === chaveCache && (Date.now() - gapMensalCache.timestamp) < GAP_CACHE_TTL) {
      return res.json({ ...gapMensalCache.data, fromCache: true });
    }

    const pool = req.app.get('pool');
    const { readCache } = require('../cache/matrizCache');

    const grupos = await readGrupos(req.app.get("pool"));
    const grupoRefs = await readGrupoRefs(pool);
    const dias = await readDias(req.app.get("pool"));
    const nomesGrupos = new Set(grupos.map((g) => g.grupo));

    // capacidade diária real por grupo no período (minutos ÷ dias com movimento)
    const { porGrupo: capacidadeRealPorGrupo } = await consultarCapacidadeRealPorGrupo(pool, de, ate, 'media');

    // tempos de costura por referência
    const temposResult = await queryTempoBaseRows(pool, {});
    const tempoPorRef = new Map();
    for (const row of temposResult.rows || []) {
      const idreferencia = String(row.idreferencia || '').trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      tempoPorRef.set(idreferencia, (tempoPorRef.get(idreferencia) || 0) + (Number.isFinite(base) ? base : 0));
    }

    // plano da matriz, com a simulação aprovada por cima quando pedido
    const planosAprovados = new Map();
    if (aplicarAprovadas) {
      const aprovadas = await lerAprovadas(pool);
      for (const a of aprovadas.sort((x, y) => Number(x.createdAt || 0) - Number(y.createdAt || 0))) {
        for (const p of a.parametros.planos) {
          const k = String(p?.chave || '').trim();
          if (k) planosAprovados.set(k, entradaSimulada(p, a.parametros, a.createdAt));
        }
      }
    }
    // O lote entra DEPOIS das aprovadas: e a foto mais recente e deve prevalecer.
    if (loteId) {
      for (const a of await lerSimulacoesDoLote(pool, loteId)) {
        for (const p of a.parametros.planos) {
          const k = String(p?.chave || '').trim();
          if (k) planosAprovados.set(k, entradaSimulada(p, a.parametros, a.createdAt));
        }
      }
    }

    const matrizCache = await readCache();
    const matrizRows = Array.isArray(matrizCache?.data?.rows) ? matrizCache.data.rows : [];
    const planoPorRef = new Map();
    const processoPorRef = new Map();
    const seqgrupoPorRef = new Map();

    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || '').trim().toUpperCase();
      const status = String(item?.produto?.status || '').trim().toUpperCase();
      const descricao = String(item?.produto?.produto || '').trim().toUpperCase();
      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;

      const aprovado = planosAprovados.get(chaveDaLinha(item));
      const fonte = planoEfetivo(item, aprovado, lancadosDe(matrizRows)).plano;
      const plano = Object.fromEntries(PERIODOS_PLANO.map((per) => {
        const campo = per.toLowerCase();
        return [campo, Number(fonte[campo] || 0)];
      }));

      const refPadrao = String(item?.produto?.referencia || '').trim().toUpperCase();
      const refSistema = String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase();
      const emProcesso = Number(item?.estoques?.em_processo || 0);

      for (const chave of [refPadrao, refSistema]) {
        if (!chave) continue;
        const atual = planoPorRef.get(chave) || Object.fromEntries(PERIODOS_PLANO.map((per) => [per.toLowerCase(), 0]));
        for (const per of PERIODOS_PLANO) { const campo = per.toLowerCase(); atual[campo] += plano[campo]; }
        planoPorRef.set(chave, atual);
        processoPorRef.set(chave, (processoPorRef.get(chave) || 0) + emProcesso);
      }
      if (refPadrao && refSistema && !seqgrupoPorRef.has(refPadrao)) seqgrupoPorRef.set(refPadrao, refSistema);
    }

    const capacidadeConfigPorGrupo = new Map(grupos.map((g) => [g.grupo, Number(g.capacidade_diaria || 0)]));
    const gruposPorRef = new Map();
    for (const row of grupoRefs) {
      if (!nomesGrupos.has(row.grupo)) continue;
      const atual = gruposPorRef.get(row.referencia) || [];
      if (!atual.includes(row.grupo)) atual.push(row.grupo);
      gruposPorRef.set(row.referencia, atual);
    }

    const periodos = calcularPeriodosPlano(hoje).meses;

    // Em processo aberto por periodo, pelo mes do lote. Sem isto a carga de processo ia
    // inteira para o inicio do horizonte (ver `tempoAcumulado` abaixo), e outubro
    // carregava sozinho os minutos de novembro: 4,9 dias de diferenca contra o
    // dias-resumo, que ja distribuia.
    const { mapa: processoPorRefPeriodo, ok: processoPorPeriodoOk } =
      await carregarProcessoPorRefPeriodo(pool, matrizRows, periodos, hoje);

    // carga por mês, com rateio quando a referência pertence a mais de um grupo
    // Um acumulador por periodo de PERIODOS_PLANO (ma..nv), em vez da lista escrita a mao:
    // era assim que ST ficava de fora da carga mesmo tendo plano lancado no ERP.
    const carga = Object.fromEntries(PERIODOS_PLANO.map((p) => [p.toLowerCase(), 0]));
    const cargaProcesso = Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0]));
    let processoCarga = 0;
    const somarProcessoGap = (referencia, tempo, totalDaRef, rateio) => {
      const total = tempo * totalDaRef * rateio;
      processoCarga += total;
      const abertura = processoPorPeriodoOk ? processoPorRefPeriodo.get(referencia) : null;
      if (!abertura) { cargaProcesso.MA += total; return; }
      for (const p of PERIODOS_LOTE) cargaProcesso[p] += tempo * (abertura[p] || 0) * rateio;
    };
    for (const row of grupoRefs) {
      if (!nomesGrupos.has(row.grupo)) continue;
      const idreferencia = seqgrupoPorRef.get(row.referencia) || '';
      const tempo = Number(tempoPorRef.get(idreferencia) || 0);
      if (!tempo) continue;
      const base = planoPorRef.get(row.referencia) || planoZerado();
      const gruposDaRef = gruposPorRef.get(row.referencia) || [];
      const totalRateio = gruposDaRef.reduce((acc, g) => acc + (capacidadeConfigPorGrupo.get(g) || 0), 0);
      const rateio = gruposDaRef.length <= 1
        ? 1
        : (totalRateio > 0 ? ((capacidadeConfigPorGrupo.get(row.grupo) || 0) / totalRateio) : (1 / gruposDaRef.length));

      for (const p of PERIODOS_PLANO) carga[p.toLowerCase()] += tempo * Number(base[p.toLowerCase()] || 0) * rateio;
      somarProcessoGap(row.referencia, tempo, Number(processoPorRef.get(row.referencia) || 0), rateio);
    }

    // Referencia sem grupo de capacidade TAMBEM ocupa a fabrica. O laco acima so percorre
    // `grupoRefs`, entao tudo que nao esta mapeado sumia da conta: em 22/10/2026 eram 60
    // referencias, 100.707 pecas, 16,9 dias de trabalho — 22% do total. Era a maior parte
    // da "folga" que esta tela prometia (janeiro aparecia com 30 dias sobrando quando
    // sobravam 4). O dias-resumo ja fazia isso; aqui faltava.
    const refsComGrupo = new Set(grupoRefs.map((row) => String(row.referencia || '').toUpperCase()));
    const refsComCarga = new Set([...planoPorRef.keys(), ...processoPorRef.keys()]);
    for (const referencia of refsComCarga) {
      if (refsComGrupo.has(referencia)) continue;
      const idreferencia = seqgrupoPorRef.get(referencia) || '';
      const tempo = Number(tempoPorRef.get(idreferencia) || 0);
      if (!tempo) continue;
      const base = planoPorRef.get(referencia) || {};
      for (const p of PERIODOS_PLANO) carga[p.toLowerCase()] += tempo * Number(base[p.toLowerCase()] || 0);
      somarProcessoGap(referencia, tempo, Number(processoPorRef.get(referencia) || 0), 1);
    }

    // Igual à tela: havendo medição real, grupo sem medição vale zero (não cai na planilha)
    const capacidadeDiariaTotal = grupos.reduce((total, g) => total + (capacidadeRealPorGrupo.size > 0
      ? (capacidadeRealPorGrupo.get(g.grupo) || 0)
      : Number(g.capacidade_diaria || 0)), 0);
    const fatiaFamiliaSabados = simulacao.sabadosFamilia === 'TODOS' ? 1
      : fatiaSabados((await capacidadeMensal(pool, { comParada, ...simulacao })).capDiaria, simulacao.sabadosFamilia);
    const simuladoGap = simulacao.grupoSimulado
      ? (await capacidadeMensal(pool, { comParada, ...simulacao })).simulado : null;
    const capModeloGap = simuladoGap ? Number((capacidadeRealPorGrupo.size > 0
      ? capacidadeRealPorGrupo.get(simuladoGap.modelo) : grupos.find((g) => g.grupo === simuladoGap.modelo)?.capacidade_diaria) || 0) : 0;


    // Cada periodo leva a carga do SEU em-processo, em vez de tudo cair no inicio.
    let tempoAcumulado = 0;
    let diasAcumulados = 0;
    let diasNecessariosAcum = 0;
    const meses = [];
    for (const chave of PERIODOS_PLANO) {
      const cargaPer = carga[chave.toLowerCase()] + (cargaProcesso[chave] || 0) + (cargaExtra[chave] || 0);
      tempoAcumulado += cargaPer;
      // Dias do calendario, nao da config: o mes em curso entra so com o que falta, e os
      // feriados de cada mes sao descontados no ano certo.
      const dataPer = calcularPeriodosPlano(hoje).datas[chave];
      diasAcumulados += diasDisponiveisDaData(dataPer, hoje, comParada)
        + diasSabadoEquivalentes(dataPer, hoje, sabadosDoPeriodo(simulacao, chave)) * fatiaFamiliaSabados;
      // Jornada: depois de 16/12/2026 o dia rende 42/44, a carga do mes pede mais dias.
      const correntePer = dataPer.getFullYear() === hoje.getFullYear() && dataPer.getMonth() === hoje.getMonth();
      const capDiaPer = (capacidadeDiariaTotal + capDiaGrupoSimulado(simuladoGap, capModeloGap, dataPer)) * (simulacao.jornada42 ? fatorJornadaNoMes(dataPer.getFullYear(), dataPer.getMonth() + 1, correntePer ? hoje.getDate() : 1) : 1)
        * (1 + simulacao.eficiencia);
      diasNecessariosAcum += capDiaPer > 0 ? cargaPer / capDiaPer : 0;
      const diasNecessarios = diasNecessariosAcum;
      // PERIODO SEM PLANO EMITIDO, marcado na FONTE.
      //
      // Esta rota so conhece o plano lancado. Num periodo que ninguem emitiu, a carga nao
      // cresce e os dias continuam somando — entao a ocupacao cai e o gap infla sozinhos,
      // sem que nada tenha acontecido na fabrica. Medido em 05/11/2026 com o horizonte em
      // catorze: jul a dez/27 saiam com 65%, 58%, 52%, 48%, 44%, 41% e gap indo a -81 dias,
      // numeros que nao mediam plano nenhum — mediam a ausencia dele.
      //
      // A marca vem daqui, e nao de cada tela, porque sao tres consumidores (o grafico, a
      // tabela e os cards da tela principal) e cada um inventaria a sua regra.
      const cargaDoPeriodo = carga[chave.toLowerCase()] + (cargaProcesso[chave] || 0) + (cargaExtra[chave] || 0);
      meses.push({
        periodo: chave,
        mes: periodos[chave],
        tempoAcumulado: Number(tempoAcumulado.toFixed(1)),
        diasNecessarios: Number(diasNecessarios.toFixed(2)),
        diasDisponiveis: diasAcumulados,
        gap: Number((diasNecessarios - diasAcumulados).toFixed(2)),
        semPlano: cargaDoPeriodo <= 0,
      });
    }

    const payload = {
      success: true,
      de,
      ate,
      aplicarAprovadas,
      capacidadeDiariaTotal: Number(capacidadeDiariaTotal.toFixed(2)),
      processoCarga: Number(processoCarga.toFixed(1)),
      periodos,
      meses,
    };
    gapMensalCache.chave = chaveCache;
    gapMensalCache.data = payload;
    gapMensalCache.timestamp = Date.now();
    return res.json(payload);
  } catch (error) {
    console.error('[capacidade/gap-mensal] Erro:', error);
    return res.status(500).json({ success: false, error: 'Erro ao calcular gap mensal', details: error.message });
  }
});

// Cache proprio, mesma vida do gap-mensal: a consulta de tempos e a leitura da matriz sao
// as partes caras e sao exatamente as mesmas.
let ocupGrupoCache = { chave: null, data: null, timestamp: 0 };

// Mix de producao no ERP: `prd_classificacao`, `cd_tipoclas = 29`.
const MIX_PRODUCAO_TIPOCLAS = 29;

// AGRUPAMENTO DOS GRUPOS DE PRODUTO EM FAMILIAS DE PRODUCAO.
//
// Definido pelo Fagner em 03/11/2026, olhando a planilha de analise de capacidade que ele
// mantem: sem costura e short entram em CALCA, top entra em SUTIA, camisola e short doll
// formam NOITE. E como a fabrica pensa a alocacao, e nao como o ERP classifica o produto.
//
// Grupo que nao esta aqui permanece com o proprio nome, de proposito: BODY, CINTA, ROBE,
// MACAQUINHO e os outros nao foram citados, e enfia-los num "outros" esconderia carga que
// hoje da para ver. Quando o PCP decidir onde eles entram, e so acrescentar a linha.
const FAMILIA_POR_GRUPO_PRODUTO = {
  'CALCA': 'CALCA',
  'SEM COSTURA': 'CALCA',
  'SHORT': 'CALCA',
  'SUTIA': 'SUTIA',
  'TOP': 'SUTIA',
  'CAMISOLA': 'NOITE',
  'SHORT DOLL': 'NOITE',
};

// ANATOMIC nao e grupo de produto, e LINHA (`produto.linha`) — ela atravessa calca, sutia,
// short, body e macaquinho. As proprias celulas de capacidade refletem isso: ha "CA
// ANATOMIC" e "SO ANATOMIC", e a celula "09 - LIDERANCA ANATOMIC" e dedicada a ela.
//
// Por isso a linha tem PRECEDENCIA sobre o grupo: um short anatomic nao e short comum, e a
// fabrica o trata separado. Medido em 03/11/2026: 31 SKUs, 9.120 pecas (1,1% do plano),
// distribuidas entre SHORT 3.390, BODY 1.950, CALCA 1.770, MACAQUINHO 1.350 e SUTIA 660 —
// que sao exatamente as pecas que saem dessas familias quando ANATOMIC vira linha propria.
const LINHAS_COM_FAMILIA_PROPRIA = new Set(['ANATOMIC']);

const familiaDoProduto = (produto) => {
  const linha = String(produto?.linha || '').trim().toUpperCase();
  if (LINHAS_COM_FAMILIA_PROPRIA.has(linha)) return linha;
  const g = String(produto?.grupo || '').trim().toUpperCase();
  return FAMILIA_POR_GRUPO_PRODUTO[g] || g || 'SEM GRUPO';
};

// Familias que o PCP nomeou. Aparecem sempre, mesmo pequenas: ANATOMIC e 1,1% do plano e
// cairia no "outros" pelo corte de 3%, que e justamente o oposto do pedido.
const FAMILIAS_NOMEADAS = new Set([...Object.values(FAMILIA_POR_GRUPO_PRODUTO), ...LINHAS_COM_FAMILIA_PROPRIA]);

/**
 * GET /api/capacidade/ocupacao-por-grupo-produto
 *
 * A Capacidade x Venda diz se o plano cabe NO CONJUNTO da fabrica. Nao diz ONDE aperta.
 * Esta rota abre a mesma conta por grupo de produto (CALCA, SUTIA, CAMISOLA...), que e a
 * leitura que o PCP mantinha numa planilha a parte.
 *
 * O PONTO DIFICIL: carga e por PRODUTO, capacidade e por CELULA.
 *
 * A carga sai exata — `plano x tempo` somado por `produto.grupo`, cobrindo 100% do plano.
 * A capacidade nao: ela e medida por celula de producao, e uma celula faz referencias de
 * mais de um grupo. Entao cada celula distribui a capacidade dela entre os grupos na mesma
 * proporcao em que eles a carregam:
 *
 *   fatia(grupo, celula) = carga do grupo naquela celula / carga total da celula
 *   capacidadeDiaria(grupo) = SOMA_celulas  capacidadeDiaria(celula) x fatia(grupo, celula)
 *
 * A fatia usa o horizonte ACUMULADO, nao periodo a periodo: um mes em que a celula nao tem
 * carga produziria uma divisao sem sentido.
 *
 * E auto-consistente (a soma por grupo devolve a capacidade da fabrica) e preserva o sinal
 * que interessa: celula sobrecarregada puxa para cima a ocupacao de quem a usa.
 *
 * O QUE NAO FAZER, e por que: ratear a capacidade TOTAL pela carga de cada grupo daria a
 * mesma ocupacao para todos, por construcao, e a tela nao diria nada.
 *
 * REFERENCIA SEM CELULA (13,4% do plano medido em 30/10/2026) tem carga e nao tem
 * capacidade. Ela entra na carga do grupo e sai tambem em `cargaSemCelulaMin`, em vez de
 * ser diluida: quando essa coluna e alta, a ocupacao do grupo esta superestimada, e quem
 * le precisa enxergar isso em vez de receber um numero limpo e errado.
 */
router.get('/ocupacao-por-grupo-produto', auth, async (req, res) => {
  try {
    const hoje = new Date();
    const dePadrao = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1).toISOString().slice(0, 10);
    const atePadrao = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
    const de = String(req.query.de || dePadrao).slice(0, 10);
    const ate = String(req.query.ate || atePadrao).slice(0, 10);
    const aplicarAprovadas = String(req.query.aplicar_aprovadas ?? 'false') === 'true';
    const loteId = String(req.query.lote_id || '').trim();
    // COMO A CARGA ENCONTRA A CELULA. Duas leituras, de proposito:
    //
    //   cadastro (padrao) — pelo `app_capacidade_grupo_refs`, o cadastro manual de
    //     referencia -> celula, com heranca por tipo de produto para quem nao esta la.
    //   mix — pela classificacao 29 do ERP (mix de producao): o produto tem um mix, e a
    //     carga vai para as celulas que comprovadamente produzem aquele mix.
    //
    // Nenhuma das duas e obviamente certa. O cadastro carrega erros de digitacao e
    // defasagem; o mix depende de quais referencias ja foram cadastradas para revelar o
    // que cada celula faz. Medido em 03/11/2026, elas discordam em 886.188 minutos — 19,3%
    // da carga esta hoje numa celula que, pelo mix, nao deveria fazer aquele produto. Por
    // isso as duas ficam disponiveis lado a lado, em vez de uma ser escolhida no escuro.
    // LISTA (padrao desde 18/11/2026): decisao do PCP — cadastro e mix nao valem mais; vale a
    // lista referencia -> grupo da Distribuicao sugerida. Os outros dois modos ficam so para
    // conferencia (?alocacao=cadastro|mix).
    const alocacaoPedida = String(req.query.alocacao || 'lista').trim().toLowerCase();
    if (alocacaoPedida === 'lista') {
      const d = await calcularDistribuicao(req.app, {
        meses: '6',
        lote_id: req.query.lote_id || '',
        extra: req.query.extra || '',
        extra_grupo: req.query.extra_grupo || '',
        ferias: req.query.ferias || '',
      });
      const capTotal = Number(d.capacidadeDiariaTotal || 0);
      const hojeL = new Date();
      const periodosL = calcularPeriodosPlano(hojeL).meses;
      const dados = (d.familias || []).map((f) => ({
        grupo: f.familia.toUpperCase() === 'SUTIÃ' ? 'SUTIA' : f.familia.toUpperCase().replace('CALCINHA', 'CALCA'),
        capacidadeDiaria: f.capacidadeDiaria,
        fatiaCapacidade: capTotal > 0 ? Number((f.capacidadeDiaria / capTotal).toFixed(4)) : 0,
        pecasHorizonte: f.meses.length ? f.meses[f.meses.length - 1].pecasAcum : 0,
        nomeada: true,
        celulas: (d.grupos || []).filter((g) => g.familia === f.familia).map((g) => ({
          celula: g.grupo,
          capacidadeDiaria: g.capacidadeDiaria,
          cargaFamiliaMin: g.alocadoMin,
          cargaCelulaMin: g.alocadoMin,
          fatiaDaFamilia: 1,
          ocupacaoCelula: g.ocupacao,
          semCapacidade: !(g.capacidadeDiaria > 0),
        })),
        fatiaSemCelula: 0,
        refsSemCelula: [],
        meses: f.meses.map((m) => ({ ...m, mes: periodosL[m.periodo], cargaSemCelulaMin: 0 })),
      })).sort((a, b) => b.capacidadeDiaria - a.capacidadeDiaria);
      return res.json({
        success: true,
        alocacao: 'lista',
        loteId: d.loteId,
        temMedida: d.temMedida,
        capacidadeDiariaTotal: capTotal,
        periodos: periodosL,
        dados,
      });
    }
    const alocacao = alocacaoPedida === 'mix' ? 'mix' : 'cadastro';
    // PARADA DE FABRICA, o mesmo parametro das outras duas rotas de capacidade. Sem ele
    // esta tabela ficava intacta enquanto a de cima e o grafico ja reagiam ao botao — e o
    // rodape dela promete "tem que bater com a ocupacao da tabela acima".
    const comParada = req.query.ferias === '1' || req.query.ferias === 'true';
    const cargaExtra = parseCargaExtra(req.query.extra);
    const chaveExtra = Object.entries(cargaExtra).map(([k, v]) => `${k}:${Math.round(v)}`).sort().join(',');
    // CARGA EXTRA DIRECIONADA A UMA FAMILIA: `extra_familia=ANATOMIC>PER:min,...;...`. A Liebe
    // Move e anatomic pelo mix do ERP, entao a carga dela vai para a familia ANATOMIC em vez
    // de ser rateada entre todas (18/11/2026).
    const extraPorFamilia = new Map();
    for (const parte of String(req.query.extra_familia || '').split(';')) {
      const [familiaBruta, lista] = parte.split('>');
      const familia = String(familiaBruta || '').trim().toUpperCase();
      if (!familia || !lista) continue;
      const mapa = parseCargaExtra(lista);
      if (Object.keys(mapa).length) extraPorFamilia.set(familia, mapa);
    }
    const chaveCache = `${de}|${ate}|${aplicarAprovadas}|${loteId}|${alocacao}|${comParada}|${chaveExtra}|${req.query.extra_familia || ''}`;

    if (ocupGrupoCache.data && ocupGrupoCache.chave === chaveCache && (Date.now() - ocupGrupoCache.timestamp) < GAP_CACHE_TTL) {
      return res.json({ ...ocupGrupoCache.data, fromCache: true });
    }

    const pool = req.app.get('pool');
    const { readCache } = require('../cache/matrizCache');

    const grupos = await readGrupos(pool);
    const grupoRefs = await readGrupoRefs(pool);
    const nomesGrupos = new Set(grupos.map((g) => g.grupo));
    const { porGrupo: capacidadeRealPorGrupo } = await consultarCapacidadeRealPorGrupo(pool, de, ate, 'media');

    // Capacidade diaria efetiva de cada celula. Igual a tela: havendo medicao real, celula
    // sem medicao vale ZERO — nao cai no numero do arquivo, que esta corrompido.
    const temMedida = capacidadeRealPorGrupo.size > 0;
    const capDiariaCelula = new Map(grupos.map((g) => [
      g.grupo,
      temMedida ? Number(capacidadeRealPorGrupo.get(g.grupo) || 0) : Number(g.capacidade_diaria || 0),
    ]));
    const capacidadeDiariaTotal = [...capDiariaCelula.values()].reduce((a, b) => a + b, 0);

    const temposResult = await queryTempoBaseRows(pool, {});
    const tempoPorRef = new Map();
    for (const row of temposResult.rows || []) {
      const idreferencia = String(row.idreferencia || '').trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      tempoPorRef.set(idreferencia, (tempoPorRef.get(idreferencia) || 0) + (Number.isFinite(base) ? base : 0));
    }

    // Simulacao por cima do plano, exatamente como o gap-mensal faz, para a quebra reagir
    // ao lote junto com o total em vez de contar outra historia.
    const planosAprovados = new Map();
    if (aplicarAprovadas) {
      const aprovadas = await lerAprovadas(pool);
      for (const a of aprovadas.sort((x, y) => Number(x.createdAt || 0) - Number(y.createdAt || 0))) {
        for (const p of a.parametros.planos) {
          const k = String(p?.chave || '').trim();
          if (k) planosAprovados.set(k, entradaSimulada(p, a.parametros, a.createdAt));
        }
      }
    }
    if (loteId) {
      for (const a of await lerSimulacoesDoLote(pool, loteId)) {
        for (const p of a.parametros.planos) {
          const k = String(p?.chave || '').trim();
          if (k) planosAprovados.set(k, entradaSimulada(p, a.parametros, a.createdAt));
        }
      }
    }

    const matrizCache = await readCache();
    const matrizRows = Array.isArray(matrizCache?.data?.rows) ? matrizCache.data.rows : [];

    // Celulas de cada referencia, e o rateio entre elas pela capacidade — mesmo criterio do
    // gap-mensal, para as duas telas dividirem a carga do mesmo jeito.
    const celulasPorRef = new Map();
    for (const row of grupoRefs) {
      if (!nomesGrupos.has(row.grupo)) continue;
      const ref = String(row.referencia || '').trim().toUpperCase();
      if (!ref) continue;
      const atual = celulasPorRef.get(ref) || [];
      if (!atual.includes(row.grupo)) atual.push(row.grupo);
      celulasPorRef.set(ref, atual);
    }

    // ── HERANCA DE CELULA POR TIPO DE PRODUTO ────────────────────────────────────────
    //
    // Mesma regra que a Sugestao de Plano ja aplica (`gruposDaReferencia`, em
    // frontend/app/sugestao-plano/page.tsx). Sem ela, referencia nao cadastrada ficava com
    // carga e NENHUMA capacidade, e a ocupacao do grupo inflava — as duas maiores sem
    // celula aqui, 123606 e 123019, sao as mesmas que o motor do plano ja herdava ha
    // tempos. Duas telas respondendo diferente sobre a mesma referencia e pior do que
    // qualquer uma das duas respostas.
    //
    // A heranca e pelo `grupo` do produto (SUTIA, CALCA, CAMISOLA...), que e o que de fato
    // determina onde a peca pode ser costurada — os proprios nomes das celulas trazem isso
    // (SU, CA, SO). Entram so as celulas DOMINANTES do tipo, com pelo menos metade da
    // frequencia da mais comum: senao um SUTIA herdaria toda celula que ja costurou algum
    // sutia alguma vez, inclusive excecao.
    const tipoPorRef = new Map();
    for (const item of matrizRows) {
      const ref = String(item?.produto?.referencia || '').trim().toUpperCase();
      const tipo = String(item?.produto?.grupo || '').trim().toUpperCase();
      if (ref && tipo && !tipoPorRef.has(ref)) tipoPorRef.set(ref, tipo);
    }
    const contagemPorTipo = new Map();
    for (const [ref, celulas] of celulasPorRef) {
      const tipo = tipoPorRef.get(ref);
      if (!tipo) continue;
      const cont = contagemPorTipo.get(tipo) || new Map();
      for (const c of celulas) cont.set(c, (cont.get(c) || 0) + 1);
      contagemPorTipo.set(tipo, cont);
    }
    const dominantesPorTipo = new Map();
    for (const [tipo, cont] of contagemPorTipo) {
      let maior = 0;
      for (const n of cont.values()) if (n > maior) maior = n;
      if (!(maior > 0)) continue;
      const dominantes = [];
      for (const [c, n] of cont) if (n >= maior * 0.5) dominantes.push(c);
      dominantesPorTipo.set(tipo, dominantes);
    }
    // Quem herdou, para a tela poder dizer que a capacidade veio de palpite e nao de
    // cadastro. Herdado e melhor que nada, mas nao e a mesma coisa que cadastrado.
    const refsHerdaram = new Set();
    const celulasPorCadastro = (ref) => {
      const proprio = celulasPorRef.get(ref);
      if (proprio && proprio.length) return proprio;
      const herdado = dominantesPorTipo.get(tipoPorRef.get(ref));
      if (herdado && herdado.length) {
        refsHerdaram.add(ref);
        return herdado;
      }
      return [];
    };

    // ── ALOCACAO PELO MIX DE PRODUCAO (classificacao 29) ────────────────────────────
    //
    // O ERP classifica cada produto num mix (CA BASICO, SO LUXE, SC BASICO, SO ANATOMIC...).
    // Cruzando isso com as referencias ja cadastradas em cada celula, o proprio sistema diz
    // o que cada celula faz — e o resultado reproduz o relatorio "Locais de estoque e mix
    // de classificacao" do TOTVS sem precisar dele: a CONQUISTA aparece fazendo SC BASICO e
    // a ALEGRIA fazendo SO LINHA NOITE, que e o que o relatorio diz, apesar dos nomes delas
    // sugerirem outra coisa.
    //
    // A leitura vem de `vr_prd_produtoclas` e nao de `f_dic_prd_classificacao`: a view e
    // uma tabela indexada, a funcao e chamada por linha.
    let mixPorRef = new Map();
    let celulasPorMix = new Map();
    if (alocacao === 'mix') {
      const r = await pool.query(
        `SELECT cd_produto::TEXT AS id, UPPER(TRIM(ds_classificacao)) AS mix
           FROM public.vr_prd_produtoclas
          WHERE cd_tipoclas::int = $1 AND COALESCE(ds_classificacao, '') <> ''`,
        [MIX_PRODUCAO_TIPOCLAS]
      );
      const mixPorProduto = new Map(r.rows.map((x) => [String(x.id), String(x.mix)]));
      for (const item of matrizRows) {
        const ref = String(item?.produto?.referencia || '').trim().toUpperCase();
        const mix = mixPorProduto.get(String(item?.produto?.idproduto || ''));
        if (ref && mix && !mixPorRef.has(ref)) mixPorRef.set(ref, mix);
      }
      // Celula -> mixes que ela comprovadamente produz, pelas referencias cadastradas nela.
      for (const [ref, celulas] of celulasPorRef) {
        const mix = mixPorRef.get(ref);
        if (!mix) continue;
        for (const celula of celulas) {
          const atual = celulasPorMix.get(mix) || new Set();
          atual.add(celula);
          celulasPorMix.set(mix, atual);
        }
      }
    }

    const celulasDaRef = (ref) => {
      if (alocacao !== 'mix') return celulasPorCadastro(ref);
      const mix = mixPorRef.get(ref);
      const porMix = mix ? celulasPorMix.get(mix) : null;
      if (porMix && porMix.size) return [...porMix];
      // Sem mix, ou mix que nenhuma celula cadastrada produz: cai no cadastro, para a carga
      // nao desaparecer da conta so porque a classificacao falta.
      return celulasPorCadastro(ref);
    };

    // EM PROCESSO tambem ocupa a fabrica, e por isso entra no `tempoAcumulado` do
    // gap-mensal. Sem ele aqui a quebra por grupo ficava 771.409 minutos abaixo do total —
    // medido — e as duas telas nunca reconciliariam.
    //
    // Indexado por REFERENCIA, nao por SKU: o mapa de abertura e por referencia, e varios
    // SKUs dividem a mesma. Somar por SKU contaria o processo tantas vezes quantas forem as
    // cores e tamanhos daquela referencia.
    const { mapa: processoPorRefPeriodo, ok: processoPorPeriodoOk } =
      await carregarProcessoPorRefPeriodo(pool, matrizRows, calcularPeriodosPlano(hoje), hoje);
    const processoPorRef = new Map();
    const grupoDaRef = new Map();
    const tempoDaRef = new Map();
    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || '').trim().toUpperCase();
      const status = String(item?.produto?.status || '').trim().toUpperCase();
      const descricao = String(item?.produto?.produto || '').trim().toUpperCase();
      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;
      const ref = String(item?.produto?.referencia || '').trim().toUpperCase();
      if (!ref) continue;
      processoPorRef.set(ref, (processoPorRef.get(ref) || 0) + Number(item?.estoques?.em_processo || 0));
      if (!grupoDaRef.has(ref)) {
        grupoDaRef.set(ref, familiaDoProduto(item?.produto));
        tempoDaRef.set(ref, Number(tempoPorRef.get(String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase()) || 0));
      }
    }

    const zerado = () => Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0]));
    const porGrupoProduto = new Map(); // grupo -> { pecas, carga, cargaSemCelula } por periodo
    const cargaCelulaGrupo = new Map(); // celula -> Map(grupo -> carga do horizonte)

    const doGrupo = (nome) => {
      if (!porGrupoProduto.has(nome)) {
        porGrupoProduto.set(nome, { pecas: zerado(), carga: zerado(), cargaSemCelula: zerado() });
      }
      return porGrupoProduto.get(nome);
    };

    // QUEM esta sem celula, nao so QUANTO. A tela marcava o grupo como pouco confiavel e
    // parava ai — o PCP via o aviso e nao tinha o que fazer com ele. Com a referencia
    // nomeada, o aviso vira uma lista de cadastro para o Fagner.
    const semCelulaPorRef = new Map(); // `grupo|referencia` -> { ..., minutos }
    const anotarSemCelula = (grupoProduto, referencia, descricao, pecas, minutos) => {
      if (!referencia || !(minutos > 0)) return;
      const k = `${grupoProduto}|${referencia}`;
      const atual = semCelulaPorRef.get(k) || { grupo: grupoProduto, referencia, produto: descricao, pecas: 0, minutos: 0 };
      atual.pecas += pecas;
      atual.minutos += minutos;
      if (!atual.produto && descricao) atual.produto = descricao;
      semCelulaPorRef.set(k, atual);
    };

    for (const item of matrizRows) {
      const marca = String(item?.produto?.marca || '').trim().toUpperCase();
      const status = String(item?.produto?.status || '').trim().toUpperCase();
      const descricao = String(item?.produto?.produto || '').trim().toUpperCase();
      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;

      const grupoProduto = familiaDoProduto(item?.produto);
      const refPadrao = String(item?.produto?.referencia || '').trim().toUpperCase();
      const idreferencia = String(item?.produto?.cd_seqgrupo || '').trim().toUpperCase();
      const tempo = Number(tempoPorRef.get(idreferencia) || 0);

      const aprovado = planosAprovados.get(chaveDaLinha(item));
      const fonte = planoEfetivo(item, aprovado, lancadosDe(matrizRows)).plano;

      const alvo = doGrupo(grupoProduto);
      const celulas = celulasDaRef(refPadrao);
      const totalRateio = celulas.reduce((acc, c) => acc + Math.max(0, Number(capDiariaCelula.get(c) || 0)), 0);

      for (const per of PERIODOS_PLANO) {
        const pecas = Number(fonte[per.toLowerCase()] || 0);
        if (!pecas) continue;
        alvo.pecas[per] += pecas;
        const cargaMin = pecas * tempo;
        if (!cargaMin) continue;
        alvo.carga[per] += cargaMin;
        if (!celulas.length) {
          alvo.cargaSemCelula[per] += cargaMin;
          anotarSemCelula(grupoProduto, refPadrao, descricao, pecas, cargaMin);
          continue;
        }
        for (const celula of celulas) {
          const fatia = celulas.length === 1
            ? 1
            : (totalRateio > 0 ? Math.max(0, Number(capDiariaCelula.get(celula) || 0)) / totalRateio : 1 / celulas.length);
          const mapa = cargaCelulaGrupo.get(celula) || new Map();
          mapa.set(grupoProduto, (mapa.get(grupoProduto) || 0) + cargaMin * fatia);
          cargaCelulaGrupo.set(celula, mapa);
        }
      }
    }

    // Carga do EM PROCESSO, pela mesma estrada: abertura por periodo quando o ERP tem a
    // data, tudo em MA quando nao tem — identico ao gap-mensal, para os totais fecharem.
    for (const [ref, pecasProcesso] of processoPorRef) {
      if (!(pecasProcesso > 0)) continue;
      const tempo = Number(tempoDaRef.get(ref) || 0);
      if (!tempo) continue;
      const grupoProduto = grupoDaRef.get(ref) || 'SEM GRUPO';
      const alvo = doGrupo(grupoProduto);
      const celulas = celulasDaRef(ref);
      const totalRateio = celulas.reduce((acc, c) => acc + Math.max(0, Number(capDiariaCelula.get(c) || 0)), 0);
      const abertura = processoPorPeriodoOk ? processoPorRefPeriodo.get(ref) : null;

      for (const per of PERIODOS_PLANO) {
        const pecas = abertura ? Number(abertura[per] || 0) : (per === 'MA' ? pecasProcesso : 0);
        if (!pecas) continue;
        const cargaMin = pecas * tempo;
        alvo.carga[per] += cargaMin;
        if (!celulas.length) {
          alvo.cargaSemCelula[per] += cargaMin;
          continue;
        }
        for (const celula of celulas) {
          const fatia = celulas.length === 1
            ? 1
            : (totalRateio > 0 ? Math.max(0, Number(capDiariaCelula.get(celula) || 0)) / totalRateio : 1 / celulas.length);
          const mapa = cargaCelulaGrupo.get(celula) || new Map();
          mapa.set(grupoProduto, (mapa.get(grupoProduto) || 0) + cargaMin * fatia);
          cargaCelulaGrupo.set(celula, mapa);
        }
      }
    }

    // Capacidade diaria de cada grupo de produto, pela fatia que ele ocupa em cada celula.
    const capDiariaGrupo = new Map();
    for (const [celula, mapa] of cargaCelulaGrupo) {
      const capCelula = Math.max(0, Number(capDiariaCelula.get(celula) || 0));
      if (!capCelula) continue;
      const totalCelula = [...mapa.values()].reduce((a, b) => a + b, 0);
      if (!(totalCelula > 0)) continue;
      for (const [grupoProduto, cargaDoGrupo] of mapa) {
        capDiariaGrupo.set(grupoProduto, (capDiariaGrupo.get(grupoProduto) || 0) + capCelula * (cargaDoGrupo / totalCelula));
      }
    }

    const periodos = calcularPeriodosPlano(hoje).meses;
    const diasPorPeriodo = {};
    let diasAcum = 0;
    for (const per of PERIODOS_PLANO) {
      diasAcum += diasDisponiveisDaData(calcularPeriodosPlano(hoje).datas[per], hoje, comParada);
      diasPorPeriodo[per] = diasAcum;
    }

    // GRUPOS DE COSTURA de cada familia.
    //
    // Abrir a familia mostrava a conta (pecas, carga, capacidade) e nao mostrava a FABRICA.
    // O que o PCP quer ver ao abrir SUTIA e QUAIS celulas costuram sutia e qual delas esta
    // estourada — porque e nela que se age, nao na familia inteira.
    //
    // A ocupacao aqui e da CELULA, somando todas as familias que passam por ela, nao so a
    // que esta aberta: uma celula pode estar cheia por causa de outra familia, e esconder
    // isso faria a tela sugerir folga onde nao ha.
    const diasHorizonte = diasPorPeriodo[PERIODOS_PLANO[PERIODOS_PLANO.length - 1]] || 0;
    const cargaTotalDaCelula = new Map();
    for (const [celula, mapa] of cargaCelulaGrupo) {
      cargaTotalDaCelula.set(celula, [...mapa.values()].reduce((a, b) => a + b, 0));
    }
    const celulasDaFamilia = (familia) => {
      const saida = [];
      for (const [celula, mapa] of cargaCelulaGrupo) {
        const cargaFamilia = Number(mapa.get(familia) || 0);
        if (!(cargaFamilia > 0)) continue;
        const cargaCelula = Number(cargaTotalDaCelula.get(celula) || 0);
        const capCelula = Math.max(0, Number(capDiariaCelula.get(celula) || 0));
        const capHorizonte = capCelula * diasHorizonte;
        saida.push({
          celula,
          capacidadeDiaria: Number(capCelula.toFixed(2)),
          cargaFamiliaMin: Math.round(cargaFamilia),
          cargaCelulaMin: Math.round(cargaCelula),
          // Quanto desta celula e consumido pela familia aberta.
          fatiaDaFamilia: cargaCelula > 0 ? Number((cargaFamilia / cargaCelula).toFixed(4)) : 0,
          // Ocupacao da CELULA no horizonte, com todas as familias dentro.
          ocupacaoCelula: capHorizonte > 0 ? Number((cargaCelula / capHorizonte).toFixed(4)) : null,
          // Capacidade medida zero = celula desativada ou sem medicao no periodo.
          semCapacidade: !(capCelula > 0),
        });
      }
      return saida.sort((a, b) => b.cargaFamiliaMin - a.cargaFamiliaMin);
    };

    // A CARGA EXTRA entra rateada entre as familias pela participacao de CADA PERIODO.
    //
    // Move, edicao limitada e previsto vem da tela como um numero so por periodo, sem
    // familia — a Move e simulacao agregada, a EL e projecao por canal e o previsto e
    // necessidade somada. Nao da para saber a familia de cada peca, entao o rateio segue a
    // mesma logica que ja divide a CAPACIDADE das celulas: quem carrega mais, recebe mais.
    //
    // Pela participacao do PERIODO e nao do horizonte, porque a Move e a EL tem estacao: a
    // Move e forte no primeiro semestre, a EL some em junho. Ratear pela media do horizonte
    // espalharia uma carga de verao por meses de inverno.
    const cargaTotalPorPeriodo = {};
    for (const per of PERIODOS_PLANO) {
      cargaTotalPorPeriodo[per] = [...porGrupoProduto.values()].reduce((t, v) => t + (v.carga[per] || 0), 0);
    }
    const extraDaFamilia = (v, per) => {
      const extra = cargaExtra[per] || 0;
      if (!extra) return 0;
      const total = cargaTotalPorPeriodo[per];
      // Periodo sem carga nenhuma: divide igualmente, senao a carga extra sumiria — e e
      // justamente nos periodos sem plano emitido que o previsto e a EL existem.
      if (!(total > 0)) return extra / Math.max(1, porGrupoProduto.size);
      return extra * ((v.carga[per] || 0) / total);
    };

    const dados = [...porGrupoProduto.entries()]
      .map(([grupo, v]) => {
        const capDiaria = Number(capDiariaGrupo.get(grupo) || 0);
        let cargaAcum = 0;
        let semCelulaAcum = 0;
        let pecasAcum = 0;
        const meses = PERIODOS_PLANO.map((per) => {
          cargaAcum += v.carga[per] + extraDaFamilia(v, per) + Math.max(0, Number(extraPorFamilia.get(grupo)?.[per] || 0));
          semCelulaAcum += v.cargaSemCelula[per];
          pecasAcum += v.pecas[per];
          const capacidadeMin = capDiaria * diasPorPeriodo[per];
          const diasNecessarios = capDiaria > 0 ? cargaAcum / capDiaria : 0;
          return {
            periodo: per,
            mes: periodos[per],
            pecas: Math.round(v.pecas[per]),
            pecasAcum: Math.round(pecasAcum),
            cargaMin: Number(v.carga[per].toFixed(1)),
            cargaAcumMin: Number(cargaAcum.toFixed(1)),
            cargaSemCelulaMin: Number(semCelulaAcum.toFixed(1)),
            capacidadeMin: Number(capacidadeMin.toFixed(1)),
            diasNecessarios: Number(diasNecessarios.toFixed(2)),
            diasDisponiveis: diasPorPeriodo[per],
            // Ocupacao e gap ACUMULADOS, como no resto do sistema: o que nao cabe num mes
            // transborda para o seguinte.
            ocupacao: capacidadeMin > 0 ? Number((cargaAcum / capacidadeMin).toFixed(4)) : null,
            gapDias: Number((diasNecessarios - diasPorPeriodo[per]).toFixed(2)),
          };
        });
        // Fatia sem celula do HORIZONTE INTEIRO, nao de cada periodo. Por periodo ela
        // oscila (SUTIA cruzava os 30% em dez e jan e voltava em fev), e o grupo piscava
        // entre cinza e colorido ao longo da linha. Confiabilidade e propriedade do
        // CADASTRO do grupo, nao do mes.
        const fatiaSemCelula = cargaAcum > 0 ? Number((semCelulaAcum / cargaAcum).toFixed(4)) : 0;
        return {
          grupo,
          capacidadeDiaria: Number(capDiaria.toFixed(2)),
          // Fatia do grupo na fabrica, para a tela saber o que vale a pena abrir.
          fatiaCapacidade: capacidadeDiariaTotal > 0 ? Number((capDiaria / capacidadeDiariaTotal).toFixed(4)) : 0,
          pecasHorizonte: Math.round(pecasAcum),
          // Nomeada pelo PCP: a tela mostra sempre, sem passar pelo corte de tamanho.
          nomeada: FAMILIAS_NOMEADAS.has(grupo),
          celulas: celulasDaFamilia(grupo),
          fatiaSemCelula,
          refsSemCelula: [...semCelulaPorRef.values()]
            .filter((x) => x.grupo === grupo)
            .sort((a, b) => b.minutos - a.minutos)
            .slice(0, 12)
            .map((x) => ({
              referencia: x.referencia,
              produto: x.produto,
              pecas: Math.round(x.pecas),
              minutos: Math.round(x.minutos),
            })),
          meses,
        };
      })
      .sort((a, b) => b.pecasHorizonte - a.pecasHorizonte);

    const payload = {
      success: true,
      de,
      ate,
      aplicarAprovadas,
      loteId: loteId || null,
      alocacao,
      temMedida,
      capacidadeDiariaTotal: Number(capacidadeDiariaTotal.toFixed(2)),
      periodos,
      dados,
    };
    ocupGrupoCache.chave = chaveCache;
    ocupGrupoCache.data = payload;
    ocupGrupoCache.timestamp = Date.now();
    return res.json(payload);
  } catch (error) {
    console.error('[capacidade/ocupacao-por-grupo-produto] Erro:', error);
    return res.status(500).json({ success: false, error: 'Erro ao calcular ocupacao por grupo de produto', details: error.message });
  }
});

/**
 * GET /api/capacidade/indice-mensal
 *
 * Perfil sazonal da produtividade diaria, por mes do calendario. A capacidade que o
 * dias-resumo entrega e de UM mes so (o ultimo fechado) e vale para o horizonte inteiro;
 * este indice diz o quanto cada mes historicamente rende acima ou abaixo da media.
 *
 * Duas decisoes que explicam o numero:
 *
 * 1) E por dia TRABALHADO, nao por dia util do calendario. O modelo da tela ja multiplica
 *    pela quantidade de dias disponiveis (sem feriado, sem coletiva), entao um indice por
 *    dia util contaria o efeito do calendario duas vezes — dezembro cairia para 0,665 so
 *    por causa da coletiva que ja foi descontada nos dias.
 *
 * 2) E DESTENDENCIADO: cada mes e dividido pela media do proprio ano antes de entrar. A
 *    fabrica ficou ~5% mais produtiva de 2025 para 2026, e out/nov/dez so tem observacao
 *    de 2025 — sem isso eles herdariam a produtividade antiga e apareceriam piores por
 *    falta de dado, nao por sazonalidade.
 *
 * Cuidado conhecido: dias_com_movimento conta sabado, que rende menos que um dia cheio.
 * Mes com mais sabado trabalhado puxa a media para baixo sem que a fabrica tenha piorado,
 * entao parte da amplitude de 14% e esse efeito, nao estacao.
 */
async function calcularIndiceMensal(pool, { desde: desdePedido, anterior = false, detalhe: comDetalhe = false } = {}) {
    const desde = String(desdePedido || '2025-07-01');
    // cenario=anterior reproduz a conta de antes da desativacao: todos os locais do ERP,
    // sem filtrar pelos nomes ativos (inclui Progresso e Oficina Atila).
    const gruposAtivos = anterior ? null : (await readGrupos(pool)).map((grupo) => grupo.grupo);
    const { rows } = await pool.query(`
      SELECT to_char(DATE_TRUNC('month', e.dt_ref),'YYYY-MM') AS competencia,
             EXTRACT(YEAR FROM e.dt_ref)::INT AS ano,
             EXTRACT(MONTH FROM e.dt_ref)::INT AS mes,
             SUM(COALESCE(e.tempo_produzido_min, 0))::FLOAT AS minutos,
             COUNT(DISTINCT e.dt_ref)::INT AS dias
        FROM pcp_cache_eficiencia_dia e
        LEFT JOIN pcp_cache_locais l ON l.cd_local::text = e.cd_grupo::text
       WHERE e.cd_grupo::text = ANY($2::text[])
         AND ($3::text[] IS NULL OR UPPER(TRIM(l.ds_local)) = ANY($3::text[]))
         AND e.dt_ref >= $1::date AND e.dt_ref < DATE_TRUNC('month', CURRENT_DATE)::date
         AND EXTRACT(ISODOW FROM e.dt_ref) BETWEEN 1 AND 5
         AND COALESCE(e.tempo_produzido_min, 0) > 0
       GROUP BY 1, 2, 3
       ORDER BY 1
    `, [desde, DEFAULT_REAL_GROUP_IDS.map(String), gruposAtivos]);

    // JORNADA (25/11/2026): o min/dia de cada mes e levado para a jornada de 44 h antes de
    // virar nivel e sazonalidade. Mes rodado com 42 h rende menos por ser mais curto, nao por
    // sazonalidade — sem isto dez/26 em diante puxaria o indice para baixo e a reducao seria
    // cobrada duas vezes (aqui e no fator da capacidade). Antes de 16/12/2026 o fator e 1.
    const obs = rows
      .map((r) => ({ competencia: r.competencia, ano: Number(r.ano), mes: Number(r.mes),
                     minutos: Number(r.minutos), dias: Number(r.dias),
                     porDia: Number(r.dias) > 0
                       ? (Number(r.minutos) / Number(r.dias)) * (JORNADA_BASE / jornadaMediaNoMes(Number(r.ano), Number(r.mes)))
                       : 0 }))
      .filter((o) => o.porDia > 0);
    if (!obs.length) return { success: true, desde, nivel: 0, data: {} };

    const media = (v) => v.reduce((s, x) => s + x, 0) / v.length;
    const mediaDoAno = new Map();
    for (const o of obs) {
      const a = mediaDoAno.get(o.ano) || { soma: 0, n: 0 };
      a.soma += o.porDia; a.n += 1;
      mediaDoAno.set(o.ano, a);
    }
    const baseDoAno = (ano) => { const a = mediaDoAno.get(ano); return a && a.n ? a.soma / a.n : 1; };

    const data = {};
    const detalhe = [];
    for (let mes = 1; mes <= 12; mes += 1) {
      const doMes = obs.filter((o) => o.mes === mes);
      const indice = doMes.length ? media(doMes.map((o) => o.porDia / baseDoAno(o.ano))) : 1;
      data[String(mes)] = Number(indice.toFixed(4));
      detalhe.push({ mes, indice: Number(indice.toFixed(4)), observacoes: doMes.length,
                     competencias: doMes.map((o) => o.competencia) });
    }

    // Nivel: media dos tres ultimos meses fechados, na mesma formula.
    const ultimos = obs.slice(-3);
    const nivel = Math.round(media(ultimos.map((o) => o.porDia)));

    return {
      success: true,
      desde,
      nivel,
      nivelBase: ultimos.map((o) => o.competencia),
      base: 'minutos produzidos somados, divididos pelos dias em que a fabrica rodou (seg-sex)',
      data,
      ...(comDetalhe ? { detalhe, serie: obs } : {}),
    };
}

router.get('/indice-mensal', auth, async (req, res) => {
  try {
    const pool = req.app.get('pool');
    if (!pool) return res.status(500).json({ success: false, error: 'Pool de conexao nao disponivel' });
    res.json(await calcularIndiceMensal(pool, {
      desde: req.query.desde,
      anterior: req.query.cenario === 'anterior',
      detalhe: req.query.detalhe === '1',
    }));
  } catch (err) {
    console.error('[capacidade/indice-mensal] Erro:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * CAPACIDADE UNICA — a mesma para o grafico da Visao Geral, a Ocupacao por grupo, a
 * Distribuicao e o Laboratorio (decisao do PCP em 18/11/2026: "tem que fazer sentido junto").
 *
 * Fabrica, por periodo: NIVEL (`indice-mensal`: media dos 3 ultimos meses fechados, min/dia
 * seg-sex, em jornada de 44 h) x SAZONALIDADE amortecida em 50% (a mesma `idx` da Visao Geral)
 * x JORNADA (42/44 a partir de 16/12/2026, `fatorJornadaNoMes`) x DIAS do periodo.
 * Grupo: a fatia dele na fabrica pelo min/dia medido de cada um (`consultarCapacidadeRealPorGrupo`,
 * janela dos 3 ultimos meses fechados) — a soma dos grupos e a fabrica, mes a mes.
 * Pecas: minutos / min/peca MEDIDO (memoria "capacidade em pecas vem do medido").
 *
 * Sem reserva de 3% nos meses projetados: a capacidade e uma so; incerteza da simulacao, se
 * houver, se mostra na carga, nao escondida na capacidade.
 */
const AMORTECIMENTO_INDICE = 0.5;
const capacidadeMensalCache = new Map(); // comParada -> { data, timestamp }
const capacidadeMensalEmAndamento = new Map();

function cenarioCapacidade(query) {
  const sabados = {};
  const bruto = String(query.sabados || '').trim();
  if (/^[0-5]$/.test(bruto)) {
    // Compatibilidade com chamadas antigas de um unico numero.
    for (const per of PERIODOS_PLANO) sabados[per] = Number(bruto);
  } else {
    for (const parte of bruto.split(',')) {
      const match = /^([A-Z]{2}):([0-5])$/i.exec(parte.trim());
      if (match && PERIODOS_PLANO.includes(match[1].toUpperCase()))
        sabados[match[1].toUpperCase()] = Number(match[2]);
    }
  }
  return {
    jornada42: query.jornada !== '44',
    eficiencia: query.eficiencia === '2' ? 0.02 : 0,
    sabados,
    sabadosFamilia: ['SUTIA', 'CALCINHA'].includes(String(query.sabados_familia || '').toUpperCase())
      ? String(query.sabados_familia).toUpperCase() : 'TODOS',
    grupoSimulado: lerGrupoSimulado(query),
  };
}
const sabadosDoPeriodo = (cenario, per) => Number(cenario.sabados[per] || 0);

// GRUPO SIMULADO (PCP, 03/12/2026): um grupo de sutia que ainda nao existe, para medir quanto
// ele melhora a capacidade. `grupo_simulado=PESSOAS@AAAA-MM` (ex.: `10@2027-02`) — copia o
// perfil de `grupo_simulado_modelo` (padrao a POSITIVO): faz as referencias dela, logo depois
// dela, com a capacidade MEDIDA dela por pessoa vezes as pessoas do grupo novo. Antes do mes
// escolhido vale zero. O mes e de calendario, nao codigo de periodo (MA/PX rolam todo mes).
// Nada e gravado: e cenario, como sabado e jornada.
const GRUPO_SIMULADO_NOME = '99 - SIMULADO SU BASICO';
const GRUPO_SIMULADO_MODELO = '05 - POSITIVO SU BASICO';
function lerGrupoSimulado(query) {
  const m = /^(\d+(?:[.,]\d+)?)@(\d{4})-(\d{2})$/.exec(String(query.grupo_simulado || '').trim());
  if (!m) return null;
  const pessoas = Number(m[1].replace(',', '.'));
  const mesNum = Number(m[3]);
  if (!(pessoas > 0) || pessoas > 200 || mesNum < 1 || mesNum > 12) return null;
  const modelo = String(query.grupo_simulado_modelo || GRUPO_SIMULADO_MODELO).trim().toUpperCase();
  return { grupo: GRUPO_SIMULADO_NOME, modelo, pessoas, desde: `${m[2]}-${m[3]}` };
}
const chaveGrupoSimulado = (sim) => (sim ? `${sim.pessoas}@${sim.desde}>${sim.modelo}` : '');
const grupoSimuladoAtivo = (sim, data) => Boolean(sim && data
  && `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}` >= sim.desde);

// Pessoas MEDIDAS do grupo modelo na mesma janela da capacidade: a capacidade medida e de
// uma equipe, e o grupo novo e proporcional a ela. `pcp_cache_eficiencia_dia.qt_pessoas`
// (POSITIVO, ago-nov/26: 8,7 a 9,1 pessoas).
async function pessoasMediasDoGrupo(pool, grupo, de, ate) {
  const r = await pool.query(`
    SELECT AVG(e.qt_pessoas)::float AS pessoas
      FROM pcp_cache_eficiencia_dia e
      JOIN pcp_cache_locais l ON l.cd_local::text = e.cd_grupo::text
     WHERE UPPER(TRIM(l.ds_local::text)) = $1
       AND e.dt_ref >= $2::date AND e.dt_ref < $3::date
       AND COALESCE(e.qt_pessoas, 0) > 0`, [grupo, de, ate]);
  return Number(r.rows[0]?.pessoas || 0);
}

// Minutos/dia que o grupo simulado acrescenta num periodo, dada a capacidade diaria do modelo
// na base da rota que pergunta (cada rota mede a fabrica na janela dela).
function capDiaGrupoSimulado(simulado, capModeloDia, data) {
  if (!simulado || !(simulado.fator > 0) || !grupoSimuladoAtivo(simulado, data)) return 0;
  return Number(capModeloDia || 0) * simulado.fator;
}

// Perfil principal da célula na configuração atual. ALEGRIA e FUTURO são Noite
// apesar do nome SU; LIDERANCA é Anatomic. Grupo sem perfil conhecido não recebe
// sábado quando o PCP seleciona somente uma família.
function familiaDoGrupoCapacidade(grupo) {
  const nome = String(grupo || '').toUpperCase();
  if (nome.includes('LIDERANCA ANATOMIC')) return 'ANATOMIC';
  if (nome.includes('ALEGRIA') || nome.includes('FUTURO')) return 'NOITE';
  // ESPERANCA ainda aparece em Calcinha pelo perfil medido na distribuicao;
  // o nome do local foi trocado para SO antes da mudanca do relacionamento.
  if (nome.includes('ESPERANCA')) return 'CALCINHA';
  if (nome.includes(' SO ') || nome.includes(' SU ')) return 'SUTIA';
  if (nome.includes(' CA ') || nome.includes('GLEDSON')) return 'CALCINHA';
  return 'OUTROS';
}
const grupoRecebeSabado = (grupo, familia) => familia === 'TODOS' || familiaDoGrupoCapacidade(grupo) === familia;
function fatiaSabados(porGrupo, familia) {
  if (familia === 'TODOS') return 1;
  const valores = [...porGrupo.entries()].filter(([, v]) => Number(v) > 0);
  const total = valores.reduce((s, [, v]) => s + Number(v), 0);
  return total > 0 ? valores.reduce((s, [g, v]) => s + (grupoRecebeSabado(g, familia) ? Number(v) : 0), 0) / total : 0;
}

// Sabado trabalhado rende metade de um dia padrao. No mes corrente, so conta
// sabados que ainda virao; nunca acrescenta capacidade ao realizado.
function diasSabadoEquivalentes(data, hoje, quantidade) {
  if (!quantidade) return 0;
  const ano = data.getFullYear();
  const mes = data.getMonth();
  const feriados = new Set(feriadosDoAno(ano).filter((f) => f.getUTCMonth() === mes).map((f) => f.getUTCDate()));
  let disponiveis = 0;
  for (let dia = 1; dia <= new Date(ano, mes + 1, 0).getDate(); dia += 1) {
    if (new Date(ano, mes, dia).getDay() !== 6 || feriados.has(dia)) continue;
    if (ano === hoje.getFullYear() && mes === hoje.getMonth() && dia < hoje.getDate()) continue;
    disponiveis += 1;
  }
  return Math.min(quantidade, disponiveis) * 0.5;
}

async function capacidadeMensal(pool, { comParada = false, refresh = false, jornada42 = true, eficiencia = 0, sabados = {}, sabadosFamilia = 'TODOS', grupoSimulado = null } = {}) {
  const chave = `${comParada ? 'parada' : 'normal'}|${jornada42}|${eficiencia}|${JSON.stringify(sabados)}|${sabadosFamilia}|${chaveGrupoSimulado(grupoSimulado)}`;
  const cacheado = capacidadeMensalCache.get(chave);
  if (!refresh && cacheado && Date.now() - cacheado.timestamp < 15 * 60 * 1000) return cacheado.data;
  if (!refresh && capacidadeMensalEmAndamento.has(chave)) return capacidadeMensalEmAndamento.get(chave);

  const calculo = (async () => {
  const hoje = new Date();
  const grupos = await readGrupos(pool);
  const de = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1).toISOString().slice(0, 10);
  const ate = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
  const [{ porGrupo: capacidadeReal }, indice, medido] = await Promise.all([
    consultarCapacidadeRealPorGrupo(pool, de, ate, 'media'),
    calcularIndiceMensal(pool),
    calcularMinPecaMedido(pool, 3),
  ]);
  const temMedida = capacidadeReal.size > 0;
  const capDiaria = new Map();
  for (const g of grupos) {
    const v = temMedida ? Number(capacidadeReal.get(g.grupo) || 0) : Number(g.capacidade_diaria || 0);
    if (v > 0) capDiaria.set(g.grupo, v);
  }
  const somaGrupos = [...capDiaria.values()].reduce((a, b) => a + b, 0);
  const fatiaFamiliaSabados = fatiaSabados(capDiaria, sabadosFamilia);
  const nivel = Number(indice.nivel || 0) > 0 ? Number(indice.nivel) : somaGrupos;
  const minPeca = Number(medido?.minPeca || 0);
  const periodos = calcularPeriodosPlano(hoje);

  const listaPeriodos = PERIODOS_PLANO.map((per) => {
    const data = periodos.datas[per];
    const mes = data.getMonth() + 1;
    const diasBase = diasDisponiveisDaData(data, hoje, comParada);
    const sabadosEquivalentes = diasSabadoEquivalentes(data, hoje, Number(sabados[per] || 0)) * fatiaFamiliaSabados;
    const dias = diasBase + sabadosEquivalentes;
    const bruto = Number(indice.data?.[String(mes)] ?? 1) || 1;
    const idx = 1 + (bruto - 1) * AMORTECIMENTO_INDICE;
    // Jornada: o nivel e de 44 h; dias depois de 16/12/2026 rendem 42/44. No mes corrente
    // conta so o que falta dele, como os dias.
    const ehCorrente = data.getFullYear() === hoje.getFullYear() && mes === hoje.getMonth() + 1;
    const fatorLegal = fatorJornadaNoMes(data.getFullYear(), mes, ehCorrente ? hoje.getDate() : 1);
    const fatorJornada = jornada42 ? fatorLegal : 1;
    const minDia = nivel * idx * fatorJornada * (1 + eficiencia);
    const minutos = minDia * dias;
    return {
      periodo: per,
      mes: `${data.getFullYear()}-${String(mes).padStart(2, '0')}`,
      dias,
      sabadosEquivalentes,
      indice: Number(idx.toFixed(4)),
      jornadaHoras: Number((fatorJornada * JORNADA_BASE).toFixed(2)),
      fatorJornada: Number(fatorJornada.toFixed(4)),
      minDia: Math.round(minDia),
      minutos: Math.round(minutos),
      pecas: minPeca > 0 ? Math.round(minutos / minPeca) : null,
      pecasBase: minPeca > 0 ? Math.round(nivel * idx * fatorJornada * diasBase / minPeca) : null,
      perdaJornadaPecas: minPeca > 0 ? Math.round(nivel * idx * (1 - fatorLegal) * diasBase / minPeca) : null,
    };
  });
  // Minutos de cada grupo por periodo: a fatia dele na fabrica.
  const porGrupo = new Map();
  for (const [grupo, v] of capDiaria) {
    const fatia = somaGrupos > 0 ? v / somaGrupos : 0;
    porGrupo.set(grupo, Object.fromEntries(listaPeriodos.map((p) => [p.periodo,
      (p.dias > 0 ? p.minutos / p.dias : 0) * (diasDisponiveisDaData(periodos.datas[p.periodo], hoje, comParada)
        + (grupoRecebeSabado(grupo, sabadosFamilia)
          ? diasSabadoEquivalentes(periodos.datas[p.periodo], hoje, Number(sabados[p.periodo] || 0)) : 0)) * fatia])));
  }
  // Grupo simulado: os minutos do modelo em cada periodo x (pessoas novas / pessoas medidas
  // do modelo), so a partir do mes escolhido. Soma no total do periodo (o grafico ve) e entra
  // em `porGrupo` (a distribuicao ve). Fica FORA de `capDiaria`/`somaGrupos`: nao muda a fatia
  // dos grupos reais nem o rateio de sabados.
  let simulado = null;
  if (grupoSimulado) {
    const pessoasModelo = await pessoasMediasDoGrupo(pool, grupoSimulado.modelo, de, ate);
    const capModelo = Number(capDiaria.get(grupoSimulado.modelo) || 0);
    const minModelo = porGrupo.get(grupoSimulado.modelo);
    const fator = pessoasModelo > 0 && capModelo > 0 ? grupoSimulado.pessoas / pessoasModelo : 0;
    simulado = {
      ...grupoSimulado,
      pessoasModelo: Number(pessoasModelo.toFixed(2)),
      fator: Number(fator.toFixed(4)),
      capDiariaModelo: Math.round(capModelo),
      capDiaria: Math.round(capModelo * fator),
      erro: fator > 0 ? null : `sem medição de pessoas ou de capacidade para ${grupoSimulado.modelo}`,
    };
    const minSim = {};
    for (const p of listaPeriodos) {
      const v = fator > 0 && minModelo && grupoSimuladoAtivo(simulado, periodos.datas[p.periodo])
        ? Number(minModelo[p.periodo] || 0) * fator : 0;
      minSim[p.periodo] = v;
      p.simuladoMinutos = Math.round(v);
      if (v > 0) {
        p.minutos = Math.round(p.minutos + v);
        p.minDia = p.dias > 0 ? Math.round(p.minutos / p.dias) : p.minDia;
        p.pecas = minPeca > 0 ? Math.round(p.minutos / minPeca) : null;
        p.simuladoPecas = minPeca > 0 ? Math.round(v / minPeca) : null;
      }
    }
    if (fator > 0) porGrupo.set(grupoSimulado.grupo, minSim);
  }
  const data = {
    nivel,
    somaGruposMedidos: Math.round(somaGrupos),
    minPeca,
    sabadosFamilia,
    gruposComSabados: [...capDiaria.keys()].filter((g) => grupoRecebeSabado(g, sabadosFamilia)),
    capDiaria,
    periodos: listaPeriodos,
    porGrupo,
    simulado,
  };
  capacidadeMensalCache.set(chave, { data, timestamp: Date.now() });
  return data;
  })();
  capacidadeMensalEmAndamento.set(chave, calculo);
  try { return await calculo; }
  finally { if (capacidadeMensalEmAndamento.get(chave) === calculo) capacidadeMensalEmAndamento.delete(chave); }
}

router.get('/capacidade-mensal', auth, async (req, res) => {
  try {
    const pool = req.app.get('pool');
    if (!pool) return res.status(500).json({ success: false, error: 'Pool de conexao nao disponivel' });
    const comParada = req.query.ferias === '1' || req.query.ferias === 'true';
    const simulacao = cenarioCapacidade(req.query);
    const c = await capacidadeMensal(pool, { comParada, refresh: req.query.refresh === 'true', ...simulacao });
    res.json({
      success: true,
      nivel: c.nivel,
      somaGruposMedidos: c.somaGruposMedidos,
      minPeca: c.minPeca,
      sabadosFamilia: c.sabadosFamilia,
      gruposComSabados: c.gruposComSabados,
      periodos: c.periodos,
      grupoSimulado: c.simulado,
      grupos: [...c.porGrupo.entries()].map(([grupo, porPer]) => ({
        grupo,
        simulado: c.simulado?.grupo === grupo || undefined,
        minDiaMedido: Math.round(c.capDiaria.get(grupo) || (c.simulado?.grupo === grupo ? c.simulado.capDiaria : 0)),
        fatia: c.somaGruposMedidos > 0 ? Number(((c.capDiaria.get(grupo) || 0) / c.somaGruposMedidos).toFixed(4)) : 0,
        minutos: Object.fromEntries(Object.entries(porPer).map(([k, v]) => [k, Math.round(v)])),
      })),
    });
  } catch (err) {
    console.error('[capacidade/capacidade-mensal] Erro:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── CENARIOS SALVOS ─────────────────────────────────────────────────────────────
// FOTO DA LEITURA DE UM DIA, para comparar depois.
//
// O horizonte rola, o plano e emitido aos poucos, lotes sao baixados e a capacidade e
// remedida: a mesma tela, amanha, conta outra historia. Em 04/11/2026 um lote de outubro foi
// baixado com 96.067 pecas e a carga caiu 588 mil minutos de um dia para o outro — e nao
// havia como provar o que a tela dizia antes. Sem foto, "estava 75%" vira discussao.
//
// E FOTO, nao cenario reeditavel: guarda o que a tela mostrava, com os parametros que a
// produziram ao lado, para a comparacao ser honesta (ocupacao de 70% com 53.300 min/dia nao
// se compara com 70% a 57.660). Reabrir e continuar editando e outra coisa, e nao e esta.
async function garantirTabelaCenarios(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_cenarios (
      id          BIGSERIAL PRIMARY KEY,
      nome        TEXT NOT NULL,
      observacao  TEXT NOT NULL DEFAULT '',
      criado_em   TIMESTAMP NOT NULL DEFAULT NOW(),
      parametros  JSONB NOT NULL DEFAULT '{}'::jsonb,
      leitura     JSONB NOT NULL DEFAULT '{}'::jsonb
    )
  `);
  await pool.query("CREATE INDEX IF NOT EXISTS app_cenarios_criado_em ON app_cenarios (criado_em DESC)");
}

// Lista as fotos, SEM a leitura: ela e grande e a lista so precisa do cabecalho.
router.get("/cenarios", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    await garantirTabelaCenarios(pool);
    const limite = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const r = await pool.query(
      "SELECT id, nome, observacao, criado_em, parametros FROM app_cenarios ORDER BY criado_em DESC LIMIT $1",
      [limite]
    );
    res.json({ success: true, data: r.rows });
  } catch (err) {
    console.error("[capacidade] cenarios lista:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get("/cenarios/:id", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    await garantirTabelaCenarios(pool);
    const r = await pool.query("SELECT * FROM app_cenarios WHERE id = $1", [Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: "Cenário não encontrado" });
    res.json({ success: true, data: r.rows[0] });
  } catch (err) {
    console.error("[capacidade] cenario:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post("/cenarios", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    const nome = String(req.body?.nome || "").trim();
    if (!nome) return res.status(400).json({ success: false, error: "nome é obrigatório" });
    const parametros = req.body?.parametros && typeof req.body.parametros === "object" ? req.body.parametros : {};
    const leitura = req.body?.leitura && typeof req.body.leitura === "object" ? req.body.leitura : {};
    await garantirTabelaCenarios(pool);
    const r = await pool.query(
      "INSERT INTO app_cenarios (nome, observacao, parametros, leitura) VALUES ($1, $2, $3, $4) RETURNING id, nome, criado_em",
      [nome.slice(0, 200), String(req.body?.observacao || "").slice(0, 2000), parametros, leitura]
    );
    res.json({ success: true, data: r.rows[0] });
  } catch (err) {
    console.error("[capacidade] salvar cenario:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// Apagar e explicito e so por id. Foto errada se apaga; foto velha NAO — ela e justamente
// o que permite dizer o que a tela mostrava naquele dia.
router.delete("/cenarios/:id", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    await garantirTabelaCenarios(pool);
    const r = await pool.query("DELETE FROM app_cenarios WHERE id = $1 RETURNING id", [Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, error: "Cenário não encontrado" });
    res.json({ success: true, data: r.rows[0] });
  } catch (err) {
    console.error("[capacidade] apagar cenario:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── GET /api/capacidade/lista-vs-producao ──────────────────────────────────────
//
// A LISTA CONTRA O QUE A FABRICA FEZ.
//
// `app_capacidade_grupo_refs` responde "onde esta peca PODE ser feita" — e esta certa
// nisso, e cadastro de capacidade. O resto do sistema a le como "onde esta peca VAI ser
// feita" e divide a carga entre todos os grupos cadastrados. Sao perguntas diferentes, e a
// diferenca nao e pequena: medido em 09/11/2026, 54% dos vinculos nunca produziram aquela
// referencia em 6 meses, e o grupo que de fato a costura concentra 85% da producao dela.
//
// Esta rota poe as duas lado a lado, sem opiniao: para cada referencia, quem a lista diz
// que faz e quem o ERP registra que fez. Nao altera nada e nao entra em nenhuma outra conta
// — e instrumento de diagnostico do cadastro.
//
// Janela: meses FECHADOS. O mes corrente esta pela metade e puniria quem ainda vai produzir.
const listaVsProducaoCache = { data: null, timestamp: 0, meses: 0 };
const LISTA_VS_PRODUCAO_TTL = 30 * 60 * 1000;

router.get("/lista-vs-producao", auth, async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    const meses = Math.min(24, Math.max(1, Number(req.query.meses) || 6));
    const cache = listaVsProducaoCache;
    if (req.query.refresh !== "true" && cache.data && cache.meses === meses
        && Date.now() - cache.timestamp < LISTA_VS_PRODUCAO_TTL) {
      return res.json({ ...cache.data, fromCache: true });
    }

    const ids = DEFAULT_REAL_GROUP_IDS.map(String);

    // 1. O que cada grupo FINALIZOU, por referencia, nos meses fechados.
    //    `tp_historicomov = 51` e a baixa de peca acabada; sem o filtro de locais a consulta
    //    traz movimento entre depositos e infla ~10x.
    const producao = await pool.query(`
      SELECT m.cd_localorigem::text AS cd_local,
             UPPER(TRIM(COALESCE(f_dic_prd_nivel(m.cd_produto, 'CD'::bpchar), '')))::text AS referencia,
             SUM(COALESCE(m.qt_movimento, 0))::float AS pecas
        FROM vr_cdf_movopi m
       WHERE m.tp_historicomov = 51
         AND m.in_estorno = 'F'
         AND m.cd_localorigem::text = ANY($1::text[])
         AND m.dt_movimento >= DATE_TRUNC('month', CURRENT_DATE - ($2::int || ' months')::interval)::date
         AND m.dt_movimento <  DATE_TRUNC('month', CURRENT_DATE)::date
       GROUP BY 1, 2
    `, [ids, meses]);

    // 2. Nome de cada local, que e como o cadastro chama o grupo.
    const locais = await pool.query(
      `SELECT cd_local::text AS cd_local, UPPER(TRIM(ds_local::text)) AS ds_local
         FROM pcp_cache_locais WHERE cd_local::text = ANY($1::text[])`, [ids]);
    const nomeDoLocal = new Map(locais.rows.map((r) => [r.cd_local, r.ds_local]));

    // 3. Plano lancado por referencia, para pesar a divergencia em pecas.
    const plano = await pool.query(`
      SELECT UPPER(TRIM(COALESCE(f_dic_prd_nivel(a.cd_produto, 'CD'::bpchar), '')))::text AS referencia,
             SUM(COALESCE(a.qt_lote, 0))::float AS pecas
        FROM vr_pcp_lotepl2 a
        JOIN pcp_lotepv p ON a.nr_lote = p.nr_lote
       WHERE p.tp_situacao = 1
         AND UPPER(p.cd_auxiliar) = ANY($1::text[])
       GROUP BY 1
    `, [PERIODOS_PLANO]);
    const planoPorRef = new Map(plano.rows.map((r) => [r.referencia, Number(r.pecas || 0)]));

    const cadastro = await readGrupoRefs(pool);
    const gruposDaRef = new Map();   // referencia -> Set(grupo)
    const refsDoGrupo = new Map();   // grupo -> Set(referencia)
    for (const { grupo, referencia } of cadastro) {
      if (!gruposDaRef.has(referencia)) gruposDaRef.set(referencia, new Set());
      gruposDaRef.get(referencia).add(grupo);
      if (!refsDoGrupo.has(grupo)) refsDoGrupo.set(grupo, new Set());
      refsDoGrupo.get(grupo).add(referencia);
    }

    const produzidoPorRef = new Map(); // referencia -> Map(grupo -> pecas)
    for (const row of producao.rows) {
      const ref = row.referencia;
      if (!ref) continue;
      const grupo = nomeDoLocal.get(row.cd_local) || row.cd_local;
      if (!produzidoPorRef.has(ref)) produzidoPorRef.set(ref, new Map());
      const porGrupo = produzidoPorRef.get(ref);
      porGrupo.set(grupo, (porGrupo.get(grupo) || 0) + Number(row.pecas || 0));
    }

    // 4. Uma linha por referencia: o que a lista diz, o que a fabrica fez.
    const referencias = [];
    for (const ref of new Set([...gruposDaRef.keys(), ...produzidoPorRef.keys()])) {
      const feito = produzidoPorRef.get(ref) || new Map();
      const listada = gruposDaRef.get(ref) || new Set();
      const total = Array.from(feito.values()).reduce((a, b) => a + b, 0);
      let dono = null;
      for (const [g, p] of feito) if (dono === null || p > feito.get(dono)) dono = g;
      referencias.push({
        referencia: ref,
        pecasProduzidas: Math.round(total),
        pecasPlano: Math.round(planoPorRef.get(ref) || 0),
        dono,
        pecasDono: dono ? Math.round(feito.get(dono)) : 0,
        concentracaoDono: total > 0 && dono ? feito.get(dono) / total : null,
        donoEstaNaLista: dono ? listada.has(dono) : null,
        gruposNaLista: Array.from(listada).sort(),
        gruposQueProduziram: Array.from(feito.entries())
          .map(([grupo, pecas]) => ({ grupo, pecas: Math.round(pecas), naLista: listada.has(grupo) }))
          .sort((a, b) => b.pecas - a.pecas),
      });
    }
    referencias.sort((a, b) => b.pecasProduzidas - a.pecasProduzidas);

    // 5. Uma linha por grupo: quantos vinculos a producao confirma.
    const grupos = [];
    for (const grupo of new Set([...refsDoGrupo.keys(), ...nomeDoLocal.values()])) {
      const listadas = refsDoGrupo.get(grupo) || new Set();
      let confirmados = 0;
      for (const ref of listadas) {
        if ((produzidoPorRef.get(ref)?.get(grupo) || 0) > 0) confirmados += 1;
      }
      const produzidas = [];
      let pecas = 0;
      for (const [ref, porGrupo] of produzidoPorRef) {
        const p = porGrupo.get(grupo) || 0;
        if (p > 0) { produzidas.push(ref); pecas += p; }
      }
      const foraDaLista = produzidas.filter((ref) => !listadas.has(ref));
      let pecasForaDaLista = 0;
      for (const ref of foraDaLista) pecasForaDaLista += produzidoPorRef.get(ref).get(grupo);
      grupos.push({
        grupo,
        ativo: !NOMES_DESATIVADOS.has(grupo),
        vinculos: listadas.size,
        confirmados,
        fantasmas: listadas.size - confirmados,
        refsProduzidas: produzidas.length,
        pecasProduzidas: Math.round(pecas),
        refsForaDaLista: foraDaLista.length,
        pecasForaDaLista: Math.round(pecasForaDaLista),
        planoForaDaLista: Math.round(foraDaLista.reduce((s, r) => s + (planoPorRef.get(r) || 0), 0)),
      });
    }
    grupos.sort((a, b) => b.pecasProduzidas - a.pecasProduzidas);

    // 6. Os numeros que resumem a divergencia.
    const comProducao = referencias.filter((r) => r.pecasProduzidas > 0);
    let confirmados = 0;
    for (const { grupo, referencia } of cadastro) {
      if ((produzidoPorRef.get(referencia)?.get(grupo) || 0) > 0) confirmados += 1;
    }
    const concentracoes = comProducao.map((r) => r.concentracaoDono).filter((x) => x !== null);
    const distribuicaoPlano = {};
    for (const [ref, pecas] of planoPorRef) {
      const quantos = (gruposDaRef.get(ref) || new Set()).size;
      const faixa = quantos === 0 ? "0" : quantos >= 6 ? "6+" : String(quantos);
      distribuicaoPlano[faixa] = (distribuicaoPlano[faixa] || 0) + pecas;
    }
    for (const faixa of Object.keys(distribuicaoPlano)) {
      distribuicaoPlano[faixa] = Math.round(distribuicaoPlano[faixa]);
    }

    const resumo = {
      meses,
      vinculos: cadastro.length,
      referenciasNaLista: gruposDaRef.size,
      gruposPorReferencia: gruposDaRef.size > 0 ? cadastro.length / gruposDaRef.size : 0,
      vinculosConfirmados: confirmados,
      vinculosFantasmas: cadastro.length - confirmados,
      pctFantasmas: cadastro.length > 0 ? (cadastro.length - confirmados) / cadastro.length : 0,
      referenciasProduzidas: comProducao.length,
      concentracaoMediaDono: concentracoes.length
        ? concentracoes.reduce((a, b) => a + b, 0) / concentracoes.length
        : null,
      donoForaDaLista: comProducao.filter((r) => r.donoEstaNaLista === false).length,
      planoTotal: Math.round(Array.from(planoPorRef.values()).reduce((a, b) => a + b, 0)),
      distribuicaoPlano,
    };

    const payload = { success: true, resumo, grupos, referencias };
    listaVsProducaoCache.data = payload;
    listaVsProducaoCache.timestamp = Date.now();
    listaVsProducaoCache.meses = meses;
    return res.json(payload);
  } catch (error) {
    console.error("[capacidade/lista-vs-producao] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao comparar lista e produção", details: error.message });
  }
});

// ── GET /api/capacidade/distribuicao-sugerida ──────────────────────────────────
//
// PARA ONDE CADA REFERENCIA DEVERIA IR.
//
// A Lista x Producao mostra que o cadastro nao descreve a producao: 59% dos vinculos
// nunca rodaram, e 55% da carga acaba num grupo que nao a executou. Diagnosticar o erro
// nao diz o que fazer. Esta rota diz: uma linha por referencia, com ate quatro grupos em
// ordem de preferencia.
//
//   Grupo A = quem mais produziu a referencia nos meses fechados (a regra do PCP)
//   B, C, D = para onde ela vai quando o A nao tem capacidade
//
// A distribuicao respeita a capacidade MEDIDA de cada celula: nenhuma passa de 100%. O que
// nao couber em lugar nenhum sai nomeado em `naoCoube` — e sinal de que a fabrica nao
// comporta o plano, e esconder isso faria a tela mentir.
//
// O MIX NAO VEM DO CADASTRO. A rota de ocupacao, no modo "por mix", descobre quais celulas
// fazem cada mix olhando as referencias ja CADASTRADAS nelas (celulasPorMix, ~linha 2550) —
// entao ela herda o erro que a Lista x Producao denuncia. Aqui a celula ganha o mix que ela
// comprovadamente COSTUROU, lido de vr_cdf_movopi. Medido em 12/11/2026: 86,8% do plano tem
// historico proprio e os 13,2% restantes sao cobertos pelo mix, sem nenhuma referencia orfa.
//
// Nada e gravado. E leitura.
const distribuicaoCache = { data: null, timestamp: 0, chave: '' };
const DISTRIBUICAO_TTL = 30 * 60 * 1000;

// LEITURAS DE BASE DA DISTRIBUICAO, guardadas (23/11/2026). Medido: a primeira leitura leva
// ~29 s e a conta em si 0,2 s — o resto e banco (capacidade 8,9 s, tempos 5,9 s, mix 4,6 s,
// matriz 4,6 s, producao 3,2 s). Nada disso depende do cenario (ESPERANCA, lista, Move,
// ferias), entao trocar o cenario nao pode pagar de novo. Pedidos simultaneos esperam a
// mesma consulta; `refresh=true` esvazia tudo.
const baseDistribuicao = new Map(); // chave -> { em, ttl, promessa }
function lerBase(chave, ttlMs, fn) {
  const e = baseDistribuicao.get(chave);
  if (e && Date.now() - e.em < e.ttl) return e.promessa;
  const promessa = Promise.resolve().then(fn);
  baseDistribuicao.set(chave, { em: Date.now(), ttl: ttlMs, promessa });
  promessa.catch(() => { if (baseDistribuicao.get(chave)?.promessa === promessa) baseDistribuicao.delete(chave); });
  return promessa;
}

const MAX_GRUPOS_POR_REF = 4;
const ORDEM_GRUPO = ['A', 'B', 'C', 'D'];

const handlerDistribuicao = async (req, res) => {
  try {
    const pool = req.app.get("pool");
    if (!pool) return res.status(500).json({ success: false, error: "Pool de conexão não disponível" });
    const meses = Math.min(24, Math.max(1, Number(req.query.meses) || 6));
    const comParada = req.query.ferias === '1' || req.query.ferias === 'true';
    // Carga extra que a Visao Geral 2 calcula no navegador (Liebe Move, edicao limitada,
    // plano previsto dos meses sem lote) e manda em minutos por periodo. Ela nao tem
    // abertura por referencia, entao nao da para distribui-la: entra como OCUPACAO PREVIA
    // de cada celula, proporcional ao tamanho dela, reduzindo a capacidade livre. Sem isso
    // a proposta reparte uma fabrica mais vazia do que ela estara.
    const cargaExtra = parseCargaExtra(req.query.extra);
    const loteId = String(req.query.lote_id || '').trim();
    const revisaoPcp = readJson(path.join(DATA_DIR, 'revisao_pcp_preferencias.json'), { referencias: {} }).referencias || {};
    // CORINGA (simulacao, nada gravado): `coringa=GRUPO>MODELO;...` faz GRUPO copiar o perfil
    // de MODELO — vira candidato em toda referencia em que MODELO e candidato, logo depois
    // dele, sem perder as referencias proprias. Pedido do PCP em 17/11/2026: a ESPERANCA
    // (calcinha basico) copiando a POSITIVO (sutia basico), andando entre os dois perfis.
    const coringas = String(req.query.coringa || '')
      .split(';')
      .map((par) => par.split('>').map((x) => String(x || '').trim().toUpperCase()))
      .filter(([g, m]) => g && m && g !== m)
      .map(([grupo, modelo]) => ({ grupo, modelo }));
    // Onde o coringa entra (18/11/2026, pedido do PCP): `coringa_pos=topo` poe o grupo logo
    // depois do grupo A da referencia ("subir na lista"); padrao = logo depois do modelo.
    const coringaTopo = String(req.query.coringa_pos || '').trim().toLowerCase() === 'topo';
    // CONVERSAO: `coringa_desde=PER` — a partir desse periodo o grupo VIRA o perfil do modelo:
    // deixa de fazer as referencias proprias (a ESPERANCA larga a calcinha em dez/26) e so
    // entra como coringa dali em diante. Antes dele, segue so com as proprias.
    // `coringa_desde=JA` (24/11/2026): conversao REAL, ja feita — vale desde o 1o periodo do
    // horizonte, qualquer que seja o mes (com um codigo fixo, quando o mes vira o codigo sai do
    // horizonte e a conversao sumiria sem aviso). Nesse caso ela e TOTAL: o grupo sai das
    // referencias proprias (elas passam a ter como grupo A o seguinte da lista — os grupos que
    // assumem) e entra na familia nova desde o inicio, sem "virou" nem "largou" na tela.
    const desdeBruto = String(req.query.coringa_desde || '').trim().toUpperCase();
    const coringaDesdeIdx = desdeBruto === 'JA' ? 0 : PERIODOS_PLANO.indexOf(desdeBruto);
    const conversaoTotal = coringaDesdeIdx === 0;
    // CORINGA POR REFERENCIA: `coringa_refs=GRUPO>REF,REF,...` poe GRUPO logo depois do grupo A
    // so nessas referencias. Para grupo que nunca costurou o perfil (a ESPERANCA no sutia), o
    // criterio e necessidade, nao semelhanca: ele recebe o que mais trava os grupos lotados.
    const coringaRefs = String(req.query.coringa_refs || '')
      .split(';')
      .map((parte) => parte.split('>'))
      .map(([g, lista]) => ({ grupo: String(g || '').trim().toUpperCase(), refs: new Set(String(lista || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) }))
      .filter((c) => c.grupo && c.refs.size);
    const gruposCoringa = new Set([...coringas.map((c) => c.grupo), ...coringaRefs.map((c) => c.grupo)]);
    // APONTAMENTO: `apontar=GRUPO>REF,REF;...` — o grupo passa a poder fazer essas referencias,
    // como ULTIMA opcao (pega so o que os grupos atuais nao dao conta), sem largar as proprias.
    // E a lista de rebalanceamento para SUPERACAO (P26, 19/11/2026).
    const apontamentos = String(req.query.apontar || '')
      .split(';')
      .map((parte) => parte.split('>'))
      .map(([g, lista]) => ({ grupo: String(g || '').trim().toUpperCase(), refs: new Set(String(lista || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)) }))
      .filter((c) => c.grupo && c.refs.size);
    // CARGA EXTRA DIRECIONADA: `extra_grupo=GRUPO>PER:min,PER:min;...`. Carga sem SKU que tem
    // dono conhecido — a Liebe Move e anatomic pelo mix do ERP (304 SKUs CA ANATOMIC, 8 SO
    // ANATOMIC, medido em 18/11/2026), entao ocupa a LIDERANCA e nao a fabrica inteira. O
    // que nao couber no grupo passa para o mes seguinte DELE, como qualquer atraso.
    const extraDirecionado = new Map(); // grupo -> { PER: minutos }
    for (const parte of String(req.query.extra_grupo || '').split(';')) {
      const [grupoBruto, lista] = parte.split('>');
      const grupo = String(grupoBruto || '').trim().toUpperCase();
      if (!grupo || !lista) continue;
      const mapa = parseCargaExtra(lista);
      if (Object.keys(mapa).length) extraDirecionado.set(grupo, mapa);
    }
    // A Move ocupa primeiro a LIDERANCA. O que nao couber nela pode usar apenas a
    // folga da linha Noite, depois que as referencias da propria linha forem atendidas.
    const moveNoite = req.query.move_noite === '1';
    const grupoAnatomicMove = '09 - LIDERANCA ANATOMIC';
    const simulacaoCapacidade = cenarioCapacidade(req.query);
    // REFORCO DE EQUIPE: `reforco=GRUPO>FATOR@PER;...` multiplica a capacidade medida do grupo
    // a partir do periodo. A ESPERANCA tem 6 pessoas e passa a 10 quando vira sutia (PCP,
    // 19/11/2026): fator 10/6 desde PX. A capacidade medida reflete a equipe de hoje.
    const reforcos = new Map(); // grupo -> { fator, desdeIdx }
    for (const parte of String(req.query.reforco || '').split(';')) {
      const m = /^(.+)>([\d.]+)(?:@([A-Z]{2}))?$/i.exec(parte.trim());
      if (!m) continue;
      const fator = Number(m[2]);
      if (!(fator > 0)) continue;
      // `@JA` = desde ja (1o periodo do horizonte), como em coringa_desde.
      const desdeIdx = m[3] && m[3].toUpperCase() !== 'JA' ? PERIODOS_PLANO.indexOf(m[3].toUpperCase()) : 0;
      reforcos.set(m[1].trim().toUpperCase(), { fator, desdeIdx: Math.max(0, desdeIdx) });
    }
    // PUXAR DA FRENTE (PCP, 23/11/2026): `antecipar=N`. Depois que o mes esta resolvido — o
    // plano dele, o atraso e a ajuda aos grupos lotados pela lista —, a capacidade que ainda
    // sobrou parada puxa o plano dos N meses seguintes, so de referencias que estao na lista
    // daquele grupo. A peca puxada fica ADIANTADA: o mes dela ja a recebe pronta. 0 = desligado.
    const anteciparMeses = Math.max(0, Math.min(13, Math.floor(Number(req.query.antecipar) || 0)));
    const chave = `v6|${anteciparMeses}|${meses}|${comParada}|${req.query.extra || ''}|${loteId}|${coringas.map((c) => `${c.grupo}>${c.modelo}`).join(';')}|${coringaTopo ? 'topo' : ''}|${coringaDesdeIdx}|${req.query.coringa_refs || ''}|${req.query.extra_grupo || ''}|${moveNoite}|${simulacaoCapacidade.jornada42}|${simulacaoCapacidade.eficiencia}|${JSON.stringify(simulacaoCapacidade.sabados)}|${simulacaoCapacidade.sabadosFamilia}|${req.query.reforco || ''}|${req.query.apontar || ''}|${chaveGrupoSimulado(simulacaoCapacidade.grupoSimulado)}`;
    const cache = distribuicaoCache;
    if (req.query.refresh !== "true" && cache.data && cache.chave === chave
        && Date.now() - cache.timestamp < DISTRIBUICAO_TTL) {
      return res.json({ ...cache.data, fromCache: true });
    }

    // Tempo de cada etapa, numa linha só no log: diz onde a primeira leitura gasta.
    const t0 = Date.now(); let tAnt = t0; const tempos = [];
    const marca = (nome) => { const t = Date.now(); tempos.push(`${nome} ${t - tAnt}ms`); tAnt = t; };
    const hoje = new Date();
    const ids = DEFAULT_REAL_GROUP_IDS.map(String);
    if (req.query.refresh === 'true') baseDistribuicao.clear();
    const dia = hoje.toISOString().slice(0, 10);
    const MIN_BASE = 60 * 1000;
    const { readCache } = require('../cache/matrizCache');

    // ── 1. Celulas ativas e a capacidade medida de cada uma ────────────────────
    // `readGrupos` ja passa por `normalizarGrupos`, que descarta as desativadas e as de
    // capacidade <= 0. Celula sem medicao no periodo fica com zero e NAO pode ser candidata:
    // receberia carga sem ter capacidade, que foi o defeito da EXCELENCIA.
    const grupos = await readGrupos(pool);
    const de = new Date(hoje.getFullYear(), hoje.getMonth() - 3, 1).toISOString().slice(0, 10);
    const ate = new Date(hoje.getFullYear(), hoje.getMonth(), 1).toISOString().slice(0, 10);
    const { porGrupo: capacidadeReal } = await lerBase(`capreal|${de}|${ate}`, 60 * MIN_BASE, () => consultarCapacidadeRealPorGrupo(pool, de, ate, 'media'));
    const temMedida = capacidadeReal.size > 0;
    const capDiaria = new Map();
    for (const g of grupos) {
      const v = temMedida ? Number(capacidadeReal.get(g.grupo) || 0) : Number(g.capacidade_diaria || 0);
      if (v > 0) capDiaria.set(g.grupo, v);
    }
    const capacidadeDiariaTotal = [...capDiaria.values()].reduce((a, b) => a + b, 0);
    // CAPACIDADE UNICA (nivel x sazonalidade x dias, repartida pela fatia de cada grupo): a
    // mesma do grafico da Visao Geral. Sem ela a distribuicao media ~10% mais capacidade que o
    // grafico e as duas telas nunca batiam.
    const capUnica = await lerBase(`capunica|${comParada}|${dia}|${simulacaoCapacidade.jornada42}|${simulacaoCapacidade.eficiencia}|${JSON.stringify(simulacaoCapacidade.sabados)}|${simulacaoCapacidade.sabadosFamilia}|${chaveGrupoSimulado(simulacaoCapacidade.grupoSimulado)}`, 30 * MIN_BASE,
      () => capacidadeMensal(pool, { comParada, ...simulacaoCapacidade }));
    marca('capacidade');
    // GRUPO SIMULADO: vira uma celula a mais, com a capacidade do periodo que a capacidade
    // unica ja calculou (zero antes do mes de inicio). Entra DEPOIS de `capacidadeDiariaTotal`
    // e nao recebe carga extra rateada: a fatia dos grupos reais continua somando 1.
    const simulado = capUnica.simulado && capUnica.simulado.fator > 0 && capDiaria.has(capUnica.simulado.modelo)
      ? capUnica.simulado : null;
    if (simulado) capDiaria.set(simulado.grupo, capDiaria.get(simulado.modelo) * simulado.fator);
    const ehSimulado = (celula) => Boolean(simulado && celula === simulado.grupo);
    // Carga extra rateada: o grupo simulado entra no rateio so nos meses em que existe; a soma
    // das fatias continua 1 em todo periodo.
    const simuladoNoPeriodo = (per) => Boolean(simulado && capMes(simulado.grupo, per) > 0);
    const fatiaRateio = (celula, per) => {
      const total = capacidadeDiariaTotal + (simuladoNoPeriodo(per) ? capDiaria.get(simulado.grupo) : 0);
      if (!(total > 0) || (ehSimulado(celula) && !simuladoNoPeriodo(per))) return 0;
      return Number(capDiaria.get(celula) || 0) / total;
    };
    const diasPorPeriodoCapacidade = new Map(capUnica.periodos.map((p) => [p.periodo, p.dias]));
    const diasEfetivosPeriodo = (per) => Number(diasPorPeriodoCapacidade.get(per) || 0);
    const capMes = (celula, per) => {
      const v = capUnica.porGrupo.get(celula)?.[per];
      const dataPer = calcularPeriodosPlano(hoje).datas[per];
      const base = v !== undefined ? v : Number(capDiaria.get(celula) || 0)
        * (diasDisponiveisDaData(dataPer, hoje, comParada) + (grupoRecebeSabado(celula, simulacaoCapacidade.sabadosFamilia)
          ? diasSabadoEquivalentes(dataPer, hoje, sabadosDoPeriodo(simulacaoCapacidade, per)) : 0))
        * (simulacaoCapacidade.jornada42 ? fatorJornadaNoMes(dataPer.getFullYear(), dataPer.getMonth() + 1) : 1) * (1 + simulacaoCapacidade.eficiencia);
      const ref = reforcos.get(celula);
      return ref && PERIODOS_PLANO.indexOf(per) >= ref.desdeIdx ? base * ref.fator : base;
    };

    // ── 2. Dias do horizonte: os 14 periodos somados ───────────────────────────
    const periodos = calcularPeriodosPlano(hoje);
    let diasHorizonte = 0;
    for (const per of PERIODOS_PLANO) {
      diasHorizonte += diasEfetivosPeriodo(per);
    }

    // ── 3. Quem produziu o que, nos meses FECHADOS ─────────────────────────────
    // Mesma consulta da Lista x Producao: tp_historicomov 51 e a baixa de peca acabada, e
    // sem o filtro de locais `vr_cdf_movopi` traz movimento entre depositos (~10x).
    const producao = await lerBase(`producao|${meses}|${dia}`, 6 * 60 * MIN_BASE, () => pool.query(`
      SELECT m.cd_localorigem::text AS cd_local,
             UPPER(TRIM(COALESCE(f_dic_prd_nivel(m.cd_produto, 'CD'::bpchar), '')))::text AS referencia,
             SUM(COALESCE(m.qt_movimento, 0))::float AS pecas
        FROM vr_cdf_movopi m
       WHERE m.tp_historicomov = 51
         AND m.in_estorno = 'F'
         AND m.cd_localorigem::text = ANY($1::text[])
         AND m.dt_movimento >= DATE_TRUNC('month', CURRENT_DATE - ($2::int || ' months')::interval)::date
         AND m.dt_movimento <  DATE_TRUNC('month', CURRENT_DATE)::date
       GROUP BY 1, 2
    `, [ids, meses]));
    marca('producao');

    const locais = await lerBase('locais', 6 * 60 * MIN_BASE, () => pool.query(
      `SELECT cd_local::text AS cd_local, UPPER(TRIM(ds_local::text)) AS ds_local
         FROM pcp_cache_locais WHERE cd_local::text = ANY($1::text[])`, [ids]));
    const nomeDoLocal = new Map(locais.rows.map((r) => [r.cd_local, r.ds_local]));

    const produzidoPorRef = new Map();   // referencia -> Map(celula -> pecas), com capacidade para simular
    const historicoAtivoPorRef = new Map(); // inclui grupos ativos sem capacidade medida
    const nomesAtivos = new Set(grupos.map((g) => g.grupo));
    for (const row of producao.rows) {
      const ref = row.referencia;
      if (!ref) continue;
      const celula = nomeDoLocal.get(row.cd_local) || row.cd_local;
      const pecas = Number(row.pecas || 0);
      if (!(pecas > 0)) continue;
      if (nomesAtivos.has(celula)) {
        if (!historicoAtivoPorRef.has(ref)) historicoAtivoPorRef.set(ref, new Map());
        const hist = historicoAtivoPorRef.get(ref);
        hist.set(celula, (hist.get(celula) || 0) + pecas);
      }
      if (!capDiaria.has(celula)) continue;   // celula parada ou sem medicao: nao e destino
      if (!produzidoPorRef.has(ref)) produzidoPorRef.set(ref, new Map());
      const m = produzidoPorRef.get(ref);
      m.set(celula, (m.get(celula) || 0) + pecas);
    }

    // ── 4. Mix de producao (classificacao 29), por SKU ─────────────────────────
    // A view indexada, nao a funcao: `f_dic_prd_classificacao` custa ~12ms por chamada.
    const mixRows = await lerBase('mix', 6 * 60 * MIN_BASE, () => pool.query(
      `SELECT cd_produto::TEXT AS id, UPPER(TRIM(ds_classificacao)) AS mix
         FROM public.vr_prd_produtoclas
        WHERE cd_tipoclas::int = $1 AND COALESCE(ds_classificacao, '') <> ''`,
      [MIX_PRODUCAO_TIPOCLAS]));
    const mixPorSku = new Map(mixRows.rows.map((r) => [String(r.id), String(r.mix)]));
    marca('mix');

    // ── 5. Tempo padrao e plano dos 14 periodos, da matriz ─────────────────────
    const temposResult = await lerBase('tempos', 60 * MIN_BASE, () => queryTempoBaseRows(pool, {}));
    marca('tempos');
    const tempoPorIdRef = new Map();
    // Roteiro COM costura: ao menos uma operacao de COSTURA (1) ou TRANS/MOLDADO (2) com
    // tempo. Medido em 18/11/2026: a linha KISS ME (503001, 503303, 503400, 503805, 703402),
    // 101704, 413400, 703302 e outras so tem "SETOR DE ALCA" (0,62 min) no roteiro.
    const idRefComCostura = new Set();
    for (const row of temposResult.rows || []) {
      const idreferencia = String(row.idreferencia || '').trim().toUpperCase();
      if (!idreferencia) continue;
      const base = resolveTempoLikePowerBi(row.hr_tempo, row.hr_tempopadrao);
      tempoPorIdRef.set(idreferencia, (tempoPorIdRef.get(idreferencia) || 0) + (Number.isFinite(base) ? base : 0));
      const tipo = String(row.cd_tipooperacao || '').trim();
      if ((tipo === '1' || tipo === '2') && Number.isFinite(base) && base > 0) idRefComCostura.add(idreferencia);
    }

    // MIN/PECA MEDIDO DE CADA GRUPO (cache de eficiencia, 12 meses fechados). Substitui o tempo
    // da referencia que nao tem roteiro de costura: sem isso ela entra quase sem carga e o
    // grupo dela parece vago. Conferido em 18/11/2026: a PERSEVERANCA aparecia a 22-38% em
    // abr-dez/27 e produziu 5,5-9 mil pecas/mes a 8,9-10,4 min/peca em 2026.
    const minPecaMedidoGrupo = new Map();
    let minPecaMedidoFabrica = 0;
    try {
      const med = await lerBase(`minpecagrupo|${dia}`, 6 * 60 * MIN_BASE, () => pool.query(`
        SELECT UPPER(TRIM(l.ds_local::text)) AS grupo,
               SUM(COALESCE(e.tempo_produzido_min, 0))::float AS minutos,
               SUM(COALESCE(e.qt_movimento_total, 0))::float AS pecas
          FROM pcp_cache_eficiencia_dia e
          JOIN pcp_cache_locais l ON l.cd_local::text = e.cd_grupo::text
         WHERE e.cd_grupo::text = ANY($1::text[])
           AND e.dt_ref >= DATE_TRUNC('month', CURRENT_DATE - INTERVAL '12 months')::date
           AND e.dt_ref < DATE_TRUNC('month', CURRENT_DATE)::date
         GROUP BY 1`, [DEFAULT_REAL_GROUP_IDS.map(String)]));
      let somaMin = 0; let somaPc = 0;
      for (const r of med.rows) {
        if (r.pecas > 0 && r.minutos > 0) minPecaMedidoGrupo.set(r.grupo, r.minutos / r.pecas);
        somaMin += Number(r.minutos || 0); somaPc += Number(r.pecas || 0);
      }
      minPecaMedidoFabrica = somaPc > 0 ? somaMin / somaPc : 0;
    } catch (e) {
      console.warn('[distribuicao-sugerida] min/peca medido por grupo indisponivel:', e.message);
    }

    marca('minpeca');
    const matrizCache = await lerBase('matriz', 10 * MIN_BASE, () => readCache());
    const matrizRows = matrizCache?.data?.rows || matrizCache?.data?.data || matrizCache?.data || [];
    marca('matriz');
    const linhasMatriz = Array.isArray(matrizRows) ? matrizRows : [];

    // EM PROCESSO tambem ocupa celula. A rota de ocupacao ja o soma; sem ele esta aqui
    // mediria 5.682.425 min contra os 6.300.104 de la — os 617.679 de diferenca sao
    // exatamente a OP aberta. Uma proposta que ignora o que ja esta na maquina reparte uma
    // fabrica mais vazia do que ela esta.
    const { mapa: processoPorRefPeriodo, ok: processoOk } =
      await lerBase(`processo|${dia}`, 10 * MIN_BASE, () => carregarProcessoPorRefPeriodo(pool, linhasMatriz, periodos, hoje));
    marca('processo');

    // ATENCAO A CHAVE: o tempo e indexado por `cd_seqgrupo`; producao e mix usam
    // `produto.referencia`. Sao espacos distintos, e o laco carrega os dois.
    const planosSimulados = new Map();
    if (loteId) {
      for (const simulacao of await lerBase(`lote|${loteId}`, 10 * MIN_BASE, () => lerSimulacoesDoLote(pool, loteId))) {
        for (const plano of simulacao.parametros.planos) {
          const chavePlano = String(plano?.chave || '').trim();
          if (chavePlano) planosSimulados.set(chavePlano, entradaSimulada(plano, simulacao.parametros, simulacao.createdAt));
        }
      }
      if (!planosSimulados.size) {
        return res.status(404).json({ success: false, error: 'Não foi possível carregar os planos do lote de simulação informado.' });
      }
    }
    marca('lote');
    const planoPorRef = new Map();     // referencia -> pecas por periodo
    const processoPorRef = new Map();  // referencia -> pecas em OP aberta
    const tempoPorRef = new Map();     // referencia -> min/peca
    const refComCostura = new Set();   // referencia cujo roteiro tem costura
    const mixPorRef = new Map();       // referencia -> mix
    const familiaPorRef = new Map();
    const campos = PERIODOS_PLANO.map((p) => p.toLowerCase());
    for (const item of linhasMatriz) {
      const produto = item?.produto || {};
      const marca = String(produto.marca || '').trim().toUpperCase();
      const status = String(produto.status || '').trim().toUpperCase();
      const descricao = String(produto.produto || '').trim().toUpperCase();
      if (marca !== 'LIEBE') continue;
      if (!['EM LINHA', 'NOVA COLECAO'].includes(status)) continue;
      if (descricao.includes('MEIA DE SEDA')) continue;
      const ref = String(produto.referencia || '').trim().toUpperCase();
      if (!ref) continue;
      if (!familiaPorRef.has(ref)) familiaPorRef.set(ref, familiaDoProduto(produto));

      // Plano PERIODO A PERIODO. O total do horizonte nao serve: a capacidade do
      // horizonte inteiro (13,7 milhoes de min) e 2,4x a carga (5,7 milhoes), entao no
      // agregado tudo cabe no Grupo A e o rateio nunca acontece. O aperto e mensal — a
      // tela de ocupacao mostra SUTIA a 234% em novembro.
      const atual = planoPorRef.get(ref) || Object.fromEntries(PERIODOS_PLANO.map((x) => [x, 0]));
      let pecas = 0;
      const fontePlano = planoEfetivo(item, planosSimulados.get(chaveDaLinha(item)), lancadosDe(linhasMatriz)).plano;
      PERIODOS_PLANO.forEach((per, i) => {
        const v = Number(fontePlano[campos[i]] || 0);
        atual[per] += v;
        pecas += v;
      });
      if (pecas > 0) planoPorRef.set(ref, atual);
      // O em processo e por REFERENCIA e entra depois do laco: somar aqui, que roda por
      // SKU, multiplicaria a OP aberta pelo numero de SKUs da referencia.
      processoPorRef.set(ref, (processoPorRef.get(ref) || 0) + Number(item?.estoques?.em_processo || 0));

      if (!tempoPorRef.has(ref)) {
        const id = String(produto.cd_seqgrupo || '').trim().toUpperCase();
        tempoPorRef.set(ref, Number(tempoPorIdRef.get(id) || 0));
        if (idRefComCostura.has(id)) refComCostura.add(ref);
      }
      if (!mixPorRef.has(ref)) {
        const mix = mixPorSku.get(String(produto.idproduto || ''));
        if (mix) mixPorRef.set(ref, mix);
      }
    }

    // EM PROCESSO, uma vez por referencia, TODO no primeiro periodo (PCP, 25/11/2026): a
    // conta parte do processo — o que ja virou OP e feito primeiro, antes de janeiro
    // comecar — e depois vem o plano pendente de cada mes. Espalhar pelo mes do lote fazia
    // janeiro carregar 15 mil pecas de OP aberta alem do pendente dele (122.200).
    let processoTotalPecas = 0;
    processoPorRef.forEach((pecas, ref) => {
      if (!(pecas > 0)) return;
      const base = planoPorRef.get(ref) || Object.fromEntries(PERIODOS_PLANO.map((x) => [x, 0]));
      const abertura = processoOk ? processoPorRefPeriodo.get(ref) : null;
      const total = abertura ? PERIODOS_PLANO.reduce((t, per) => t + Number(abertura[per] || 0), 0) : pecas;
      base.MA += total;
      processoTotalPecas += total;
      planoPorRef.set(ref, base);
    });

    // ── 6. Celula -> mixes que ela COSTUROU, e quanto ──────────────────────────
    // Derivado da producao, nao do cadastro. E o que torna esta rota independente da lista.
    const pecasPorMixCelula = new Map();   // mix -> Map(celula -> pecas)
    for (const [ref, porCelula] of produzidoPorRef) {
      const mix = mixPorRef.get(ref);
      if (!mix) continue;
      if (!pecasPorMixCelula.has(mix)) pecasPorMixCelula.set(mix, new Map());
      const alvo = pecasPorMixCelula.get(mix);
      porCelula.forEach((pecas, celula) => alvo.set(celula, (alvo.get(celula) || 0) + pecas));
    }
    const perfilHistorico = new Map();
    for (const [mix, porCelula] of pecasPorMixCelula) {
      const perfil = String(mix).includes('ANATOMIC') ? 'ANATOMIC' : String(mix);
      for (const [celula, pecas] of porCelula) {
        if (!perfilHistorico.has(celula)) perfilHistorico.set(celula, new Map());
        const perfis = perfilHistorico.get(celula);
        perfis.set(perfil, (perfis.get(perfil) || 0) + pecas);
      }
    }
    const gruposNoite = [...perfilHistorico].filter(([celula, perfis]) =>
      capDiaria.has(celula) && String([...perfis].sort((a, b) => b[1] - a[1])[0]?.[0] || '').includes('NOITE')
    ).map(([celula]) => celula);

    // ── 7. Candidatas por referencia: historico primeiro, mix depois ───────────
    const opcoesDaRef = (ref) => {
      const feitas = historicoAtivoPorRef.get(ref) || new Map();
      const mix = mixPorRef.get(ref);
      return montarOpcoesCostura(feitas, mix ? pecasPorMixCelula.get(mix) : null, capDiaria, revisaoPcp[ref] || []);
    };

    // ── 8. Alocacao gulosa, sobre o horizonte inteiro ──────────────────────────
    // Ordem por ESCASSEZ: quem tem menos saidas escolhe antes, senao uma referencia com
    // muitas opcoes enche a unica celula que outra tinha. Empate pela maior carga.
    const temposCorrigidos = [];
    const refs = [...planoPorRef.keys()].map((ref) => {
      const porPeriodo = planoPorRef.get(ref);
      const pecas = PERIODOS_PLANO.reduce((s, per) => s + Number(porPeriodo[per] || 0), 0);
      // Conversao total: o grupo convertido sai das referencias que eram dele; o seguinte da
      // lista vira o grupo A (quem assume a referencia).
      const opcoes = conversaoTotal ? opcoesDaRef(ref).filter((o) => !gruposCoringa.has(o.grupo)) : opcoesDaRef(ref);
      // Tempo: o do roteiro; se ele for zero ou nao tiver costura, o min/peca MEDIDO do grupo A
      // (ou da fabrica, se a referencia nao tem grupo). Fica registrado para a tela mostrar.
      const tempoRoteiro = Number(tempoPorRef.get(ref) || 0);
      let tempo = tempoRoteiro;
      let tempoFonte = 'roteiro';
      if (!(tempoRoteiro > 0) || !refComCostura.has(ref)) {
        const grupoA = opcoes[0]?.grupo || null;
        const medido = (grupoA && minPecaMedidoGrupo.get(grupoA)) || minPecaMedidoFabrica;
        if (medido > 0 && pecas > 0) {
          tempo = medido;
          tempoFonte = grupoA && minPecaMedidoGrupo.has(grupoA) ? 'medido do grupo' : 'medido da fabrica';
          temposCorrigidos.push({ referencia: ref, grupo: grupoA, tempoRoteiro: Number(tempoRoteiro.toFixed(2)), tempoUsado: Number(medido.toFixed(2)), fonte: tempoFonte, pecas: Math.round(pecas) });
        }
      }
      const candidatas = opcoes.filter((c) => c.capacidadeDisponivel).slice(0, MAX_GRUPOS_POR_REF);
      // Coringa entra logo depois do modelo, mesmo passando do limite de quatro: ele e
      // capacidade a mais para aquele perfil, nao substitui ninguem.
      for (const c of coringas) {
        const iModelo = candidatas.findIndex((x) => x.grupo === c.modelo);
        if (iModelo < 0 || candidatas.some((x) => x.grupo === c.grupo) || !capDiaria.has(c.grupo)) continue;
        candidatas.splice(coringaTopo ? 1 : iModelo + 1, 0, { grupo: c.grupo, origem: 'coringa', concentracao: null, capacidadeDisponivel: true });
      }
      for (const c of coringaRefs) {
        if (!c.refs.has(ref) || candidatas.some((x) => x.grupo === c.grupo) || !capDiaria.has(c.grupo)) continue;
        candidatas.splice(Math.min(1, candidatas.length), 0, { grupo: c.grupo, origem: 'coringa', concentracao: null, capacidadeDisponivel: true });
      }
      // Grupo simulado: copia o modelo — entra logo depois dele e dos coringas dele (pega o
      // que a POSITIVO e a ESPERANCA nao dao conta), mesmo passando do limite de quatro.
      if (simulado && !candidatas.some((x) => x.grupo === simulado.grupo)) {
        const iModelo = candidatas.findIndex((x) => x.grupo === simulado.modelo);
        if (iModelo >= 0) {
          let pos = iModelo + 1;
          while (pos < candidatas.length && candidatas[pos].origem === 'coringa') pos += 1;
          candidatas.splice(pos, 0, { grupo: simulado.grupo, origem: 'simulado', concentracao: null, capacidadeDisponivel: true });
        }
      }
      // Apontamento: o grupo entra como ULTIMA opcao, so pega o que os outros nao deram conta.
      for (const c of apontamentos) {
        if (!c.refs.has(ref) || candidatas.some((x) => x.grupo === c.grupo) || !capDiaria.has(c.grupo)) continue;
        candidatas.push({ grupo: c.grupo, origem: 'apontado', concentracao: null, capacidadeDisponivel: true });
      }
      return { ref, porPeriodo, pecas, tempo, tempoFonte, tempoRoteiro, cargaMin: pecas * tempo, candidatas, opcoes: opcoes.slice(0, MAX_GRUPOS_POR_REF) };
    }).filter((r) => r.pecas > 0);

    // Ordem por ESCASSEZ, calculada uma vez e usada em todos os periodos: quem tem menos
    // saidas escolhe antes, senao uma referencia com quatro opcoes enche a unica celula que
    // outra tinha. Empate pela maior carga.
    const ordem = [...refs].sort((a, b) => (
      (a.candidatas.length || 99) - (b.candidatas.length || 99)
      || b.cargaMin - a.cargaMin
    ));

    // Capacidade do horizonte inteiro, so para calcular a ocupacao no fim.
    const capacidadeCelula = new Map();
    capDiaria.forEach((v, celula) => capacidadeCelula.set(celula, PERIODOS_PLANO.reduce((acc, per) => acc + capMes(celula, per), 0)));
    const diasDoPeriodo = {};
    PERIODOS_PLANO.forEach((per) => {
      diasDoPeriodo[per] = diasEfetivosPeriodo(per);
    });
    const diasDoGrupo = (grupo, per) => diasDisponiveisDaData(periodos.datas[per], hoje, comParada)
      + (grupoRecebeSabado(grupo, simulacaoCapacidade.sabadosFamilia)
        ? diasSabadoEquivalentes(periodos.datas[per], hoje, sabadosDoPeriodo(simulacaoCapacidade, per)) : 0);

    const alocadoPorCelula = new Map();
    const refsPorCelula = new Map();
    const porRefCelula = new Map();   // ref -> Map(celula -> minutos)
    const atrasado = new Map();       // ref -> minutos que nao couberam e vao para o mes seguinte
    const credito = new Map();        // ref -> minutos ja produzidos ADIANTADOS para os meses seguintes
    let naoCoubeTotal = 0;

    // O ATRASO E O NUMERO QUE IMPORTA.
    //
    // Com transbordo para o mes seguinte, quase tudo acaba cabendo em algum lugar do
    // horizonte — de jul/27 em diante mal ha plano lancado, entao sobra capacidade e a
    // conta fecha. Mas "coube em 2027" nao e o mesmo que "cabe". A tela de ocupacao mostra
    // SUTIA a 207% em novembro mesmo sem a carga extra: o que a alocacao faz nesses casos e
    // EMPURRAR meses de trabalho para a frente, e a media do horizonte esconde isso.
    //
    // Entao, periodo a periodo: quanto foi pedido, quanto coube no proprio mes, e quanto
    // saiu empurrado. E por referencia, em quantos meses o trabalho dela atrasou.
    const porPeriodo = [];
    const atrasoPorRef = new Map();   // ref -> minutos x meses de atraso (para a media)
    const alocadoPorRef = new Map();  // ref -> minutos alocados (denominador do atraso)
    // OCUPACAO DA CELULA E POR PERIODO, nao no horizonte.
    //
    // Dividir o alocado pelos 270 dias do horizonte dava 45% numa celula que fica LOTADA de
    // novembro a marco: os seis periodos do fim quase nao tem plano lancado e diluem tudo.
    // A tela mostrava 55% no grupo e 149% no mes, lado a lado, se contradizendo.
    const alocadoCelulaPeriodo = new Map();   // celula -> { periodo: minutos }
    // ABERTURA POR MIX, para a tela poder filtrar por perfil sem refazer a alocacao.
    //
    // O filtro e de LEITURA: a alocacao continua disputando a fabrica inteira, senao
    // olhar so o sutia daria a ele uma fabrica vazia e a resposta seria falsa. O que muda
    // e o que a tela SOMA ao exibir.
    const alocadoCelulaPeriodoMix = new Map();   // celula -> { periodo: { mix: minutos } }
    const alocadoCelulaPeriodoRef = new Map();
    const fluxoPorReferencia = new Map();
    // A primeira candidata recebe a demanda ANTES do remanejamento. Isso mede a pressão
    // sobre a preferência histórica, não uma obrigação real de produzir naquela célula.
    const pressaoPreferencial = new Map();
    const fluxoPeriodoMix = new Map();           // periodo -> { mix: {pedido, deTras, coube, empurrado} }
    const extraDirPendente = new Map();          // grupo -> minutos da extra direcionada que ainda nao couberam
    const extraDirPorCelula = new Map();         // grupo -> { PER: { doMes, herdado, coube, pendente } }

    // PERIODO A PERIODO, nao no agregado. No horizonte inteiro a capacidade (13,7 milhoes
    // de minutos) e 2,4x a carga (5,7 milhoes): tudo caberia no Grupo A e o rateio nunca
    // aconteceria. O aperto e mensal — a tela de ocupacao mostra SUTIA a 234% em novembro.
    for (const per of PERIODOS_PLANO) {
      const diasDoMes = diasEfetivosPeriodo(per);
      const extraDoPeriodo = Math.max(0, Number(cargaExtra[per] || 0));
      const livre = new Map();
      capDiaria.forEach((v, celula) => {
        const total = capMes(celula, per);
        // A extra nao tem referencia, entao e cobrada de todas as celulas na proporcao do
        // tamanho de cada uma — a mesma fatia que o resto do sistema usa para ratear.
        const fatia = fatiaRateio(celula, per);
        let sobra = Math.max(0, total - extraDoPeriodo * fatia);
        // Extra DIRECIONADA vem antes de qualquer referencia: a do mes mais o que nao coube
        // no mes anterior. O que passar da capacidade vai para o mes seguinte do grupo.
        const dir = extraDirecionado.get(celula);
        if ((dir || (extraDirPendente.get(celula) || 0) > 0) && !(moveNoite && celula === grupoAnatomicMove)) {
          const doMes = Math.max(0, Number(dir?.[per] || 0));
          const herdado = extraDirPendente.get(celula) || 0;
          const pedido = doMes + herdado;
          const coube = Math.min(sobra, pedido);
          sobra -= coube;
          extraDirPendente.set(celula, pedido - coube);
          if (!extraDirPorCelula.has(celula)) extraDirPorCelula.set(celula, {});
          extraDirPorCelula.get(celula)[per] = { doMes, herdado, coube, pendente: pedido - coube };
        }
        livre.set(celula, sobra);
      });

      let pedidoNoMes = 0;
      let vindoDeTras = 0;
      let coubeNoMes = 0;
      let antecipadoNoMes = 0;
      const pressaoDoMes = new Map(); // ref -> entrada do grupo A neste mes (para o adiantado)

      for (const r of ordem) {
        // O que nao coube no mes passado volta na frente da fila deste: e o transbordo que
        // a fabrica de fato faz, e o mesmo comportamento acumulado do resto do sistema.
        const doMes = Number(r.porPeriodo[per] || 0) * r.tempo;
        const herdado = Number(atrasado.get(r.ref) || 0);
        // O que ja foi feito adiantado abate o pedido do mes antes de ocupar capacidade.
        const creditoAntes = Number(credito.get(r.ref) || 0);
        const usaCredito = Math.min(creditoAntes, doMes + herdado);
        if (usaCredito > 0) credito.set(r.ref, creditoAntes - usaCredito);
        const daVezBruto = doMes + herdado;
        const daVez = daVezBruto - usaCredito;
        if (!fluxoPorReferencia.has(r.ref)) fluxoPorReferencia.set(r.ref, {});
        const fluxoRef = { periodo: per, pecas: Number(r.porPeriodo[per] || 0), pedidoMin: doMes, herdadoMin: herdado, alocadoMin: 0, pendenteMin: 0, usouAdiantadoMin: usaCredito, antecipadoMin: 0, adiantadoMin: 0, destinos: [], tentativas: [] };
        fluxoPorReferencia.get(r.ref)[per] = fluxoRef;
        const mixDaRef = mixPorRef.get(r.ref) || 'SEM MIX';
        pedidoNoMes += doMes;
        vindoDeTras += herdado;
        if (!fluxoPeriodoMix.has(per)) fluxoPeriodoMix.set(per, {});
        const fmix = fluxoPeriodoMix.get(per);
        if (!fmix[mixDaRef]) fmix[mixDaRef] = { pedido: 0, deTras: 0, coube: 0, empurrado: 0 };
        fmix[mixDaRef].pedido += doMes;
        fmix[mixDaRef].deTras += herdado;
        if (daVezBruto <= 0.0001 && !(credito.get(r.ref) > 0)) { atrasado.set(r.ref, 0); continue; }
        const preferida = r.candidatas[0]?.grupo;
        let pressao = null;
        if (preferida) {
          if (!pressaoPreferencial.has(preferida)) pressaoPreferencial.set(preferida, {});
          const porPeriodoPreferencial = pressaoPreferencial.get(preferida);
          if (!porPeriodoPreferencial[per]) porPeriodoPreferencial[per] = { pedido: 0, herdado: 0, remanejado: 0, pendente: 0, referencias: [] };
          pressao = porPeriodoPreferencial[per];
          pressao.pedido += doMes;
          pressao.herdado += herdado;
        }
        let resta = daVez;
        let remanejadoRef = 0;
        const destinosAlternativos = [];
        const idxPer = PERIODOS_PLANO.indexOf(per);
        for (let i = 0; i < r.candidatas.length && resta > 0.0001; i += 1) {
          const celula = r.candidatas[i].grupo;
          // Conversao do coringa: antes do periodo, ele nao entra como coringa; dali em
          // diante, nao faz mais as referencias proprias.
          if (coringaDesdeIdx >= 0 && gruposCoringa.has(celula)) {
            const comoCoringa = r.candidatas[i].origem === 'coringa';
            if (comoCoringa ? idxPer < coringaDesdeIdx : idxPer >= coringaDesdeIdx) continue;
          }
          const disponivel = Math.max(0, Number(livre.get(celula) || 0));
          const cabe = Math.min(resta, disponivel);
          fluxoRef.tentativas.push({
            grupo: celula,
            origem: r.candidatas[i].origem,
            solicitadoPecas: r.tempo > 0 ? resta / r.tempo : 0,
            disponivelMin: disponivel,
            alocadoMin: cabe,
            alocadoPecas: r.tempo > 0 ? cabe / r.tempo : 0,
            restantePecas: r.tempo > 0 ? (resta - cabe) / r.tempo : 0,
            lotou: disponivel > 0 && disponivel - cabe < 0.0001,
          });
          if (disponivel <= 0) continue;
          fluxoRef.destinos.push({ grupo: celula, minutos: Math.round(cabe) });
          if (pressao && celula !== preferida) { pressao.remanejado += cabe; remanejadoRef += cabe; destinosAlternativos.push({ grupo: celula, minutos: Math.round(cabe) }); }
          resta -= cabe;
          livre.set(celula, disponivel - cabe);
          alocadoPorCelula.set(celula, (alocadoPorCelula.get(celula) || 0) + cabe);
          if (!alocadoCelulaPeriodo.has(celula)) alocadoCelulaPeriodo.set(celula, {});
          const porPer = alocadoCelulaPeriodo.get(celula);
          porPer[per] = (porPer[per] || 0) + cabe;
          if (!alocadoCelulaPeriodoMix.has(celula)) alocadoCelulaPeriodoMix.set(celula, {});
          const porPerMix = alocadoCelulaPeriodoMix.get(celula);
          if (!porPerMix[per]) porPerMix[per] = {};
          porPerMix[per][mixDaRef] = (porPerMix[per][mixDaRef] || 0) + cabe;
          if (!alocadoCelulaPeriodoRef.has(celula)) alocadoCelulaPeriodoRef.set(celula, {});
          const porPerRef = alocadoCelulaPeriodoRef.get(celula);
          if (!porPerRef[per]) porPerRef[per] = {};
          porPerRef[per][r.ref] = (porPerRef[per][r.ref] || 0) + cabe;
          if (!porRefCelula.has(r.ref)) porRefCelula.set(r.ref, new Map());
          const m = porRefCelula.get(r.ref);
          m.set(celula, (m.get(celula) || 0) + cabe);
          if (!refsPorCelula.has(celula)) refsPorCelula.set(celula, new Set());
          refsPorCelula.get(celula).add(r.ref);
        }
        const alocadoAgora = daVez - resta;
        fluxoRef.alocadoMin = alocadoAgora;
        fluxoRef.pendenteMin = resta;
        if (pressao) {
          pressao.pendente += resta;
          const entrada = { referencia: r.ref, pedidoMin: Math.round(doMes), herdadoMin: Math.round(herdado), remanejadoMin: Math.round(remanejadoRef), pendenteMin: Math.round(resta), adiantadoMin: 0, destinosAlternativos };
          pressao.referencias.push(entrada);
          pressaoDoMes.set(r.ref, entrada);
        }
        coubeNoMes += alocadoAgora;
        fmix[mixDaRef].coube += alocadoAgora;
        fmix[mixDaRef].empurrado += resta;
        // Quanto deste minuto estava atrasado: o que veio de tras entra primeiro na fila,
        // entao o atraso e a parte do alocado que corresponde ao herdado.
        if (alocadoAgora > 0 && herdado > 0) {
          const doHerdado = Math.min(alocadoAgora, herdado);
          atrasoPorRef.set(r.ref, (atrasoPorRef.get(r.ref) || 0) + doHerdado);
        }
        alocadoPorRef.set(r.ref, (alocadoPorRef.get(r.ref) || 0) + alocadoAgora);
        atrasado.set(r.ref, resta);
      }

      // A Move entra depois das referencias do mes: primeiro usa a sobra da
      // LIDERANCA, depois a sobra dos grupos de Noite. So entao ocioso antecipa
      // meses futuros. A carga que nao coube continua para o mes seguinte.
      if (moveNoite && extraDirecionado.has(grupoAnatomicMove)) {
        const doMes = Math.max(0, Number(extraDirecionado.get(grupoAnatomicMove)?.[per] || 0));
        const herdado = Number(extraDirPendente.get(grupoAnatomicMove) || 0);
        const disponivel = Math.max(0, Number(livre.get(grupoAnatomicMove) || 0));
        const coube = Math.min(disponivel, doMes + herdado);
        livre.set(grupoAnatomicMove, disponivel - coube);
        let pendente = doMes + herdado - coube;
        if (!extraDirPorCelula.has(grupoAnatomicMove)) extraDirPorCelula.set(grupoAnatomicMove, {});
        const origem = { doMes, herdado, coube, pendente };
        extraDirPorCelula.get(grupoAnatomicMove)[per] = origem;
        for (const grupo of gruposNoite) {
          if (pendente <= 0.0001) break;
          const livreNoite = Math.max(0, Number(livre.get(grupo) || 0));
          const feitoNoite = Math.min(pendente, livreNoite);
          if (feitoNoite <= 0) continue;
          livre.set(grupo, livreNoite - feitoNoite);
          pendente -= feitoNoite;
          // Transfere primeiro o atraso e depois o pedido do mes. Assim a
          // soma das linhas dos grupos continua igual ao total da Move.
          const atrasoRestante = Math.max(0, origem.herdado - Math.min(herdado, coube));
          const atrasoTransferido = Math.min(atrasoRestante, feitoNoite);
          const mesTransferido = feitoNoite - atrasoTransferido;
          origem.herdado -= atrasoTransferido;
          origem.doMes -= mesTransferido;
          if (!extraDirPorCelula.has(grupo)) extraDirPorCelula.set(grupo, {});
          const anterior = extraDirPorCelula.get(grupo)[per];
          extraDirPorCelula.get(grupo)[per] = {
            doMes: Number(anterior?.doMes || 0) + mesTransferido,
            herdado: Number(anterior?.herdado || 0) + atrasoTransferido,
            coube: Number(anterior?.coube || 0) + feitoNoite,
            pendente: Number(anterior?.pendente || 0),
          };
        }
        extraDirPendente.set(grupoAnatomicMove, pendente);
        origem.pendente = pendente;
      }

      // ── PUXAR DA FRENTE: so com o que sobrou depois do mes resolvido ──────────
      const idxMes = PERIODOS_PLANO.indexOf(per);
      if (anteciparMeses > 0 && idxMes < PERIODOS_PLANO.length - 1) {
        const ate = Math.min(PERIODOS_PLANO.length - 1, idxMes + anteciparMeses);
        for (const r of ordem) {
          // Referencia com pendencia: todas as candidatas dela ja estao cheias.
          if ((atrasado.get(r.ref) || 0) > 0.0001) continue;
          let frente = 0;
          for (let j = idxMes + 1; j <= ate; j += 1) frente += Number(r.porPeriodo[PERIODOS_PLANO[j]] || 0) * r.tempo;
          let quer = frente - Number(credito.get(r.ref) || 0);
          if (quer <= 0.0001) continue;
          const fluxoRef = fluxoPorReferencia.get(r.ref)?.[per];
          if (!fluxoRef) continue;
          const mixDaRef = mixPorRef.get(r.ref) || 'SEM MIX';
          for (let i = 0; i < r.candidatas.length && quer > 0.0001; i += 1) {
            const celula = r.candidatas[i].grupo;
            if (coringaDesdeIdx >= 0 && gruposCoringa.has(celula)) {
              const comoCoringa = r.candidatas[i].origem === 'coringa';
              if (comoCoringa ? idxMes < coringaDesdeIdx : idxMes >= coringaDesdeIdx) continue;
            }
            const disponivel = Math.max(0, Number(livre.get(celula) || 0));
            if (disponivel <= 0.0001) continue;
            const cabe = Math.min(quer, disponivel);
            quer -= cabe;
            livre.set(celula, disponivel - cabe);
            credito.set(r.ref, (credito.get(r.ref) || 0) + cabe);
            fluxoRef.antecipadoMin += cabe;
            fluxoRef.destinos.push({ grupo: celula, minutos: Math.round(cabe), antecipado: true });
            antecipadoNoMes += cabe;
            alocadoPorCelula.set(celula, (alocadoPorCelula.get(celula) || 0) + cabe);
            if (!alocadoCelulaPeriodo.has(celula)) alocadoCelulaPeriodo.set(celula, {});
            alocadoCelulaPeriodo.get(celula)[per] = (alocadoCelulaPeriodo.get(celula)[per] || 0) + cabe;
            if (!alocadoCelulaPeriodoMix.has(celula)) alocadoCelulaPeriodoMix.set(celula, {});
            const porPerMix = alocadoCelulaPeriodoMix.get(celula);
            if (!porPerMix[per]) porPerMix[per] = {};
            porPerMix[per][mixDaRef] = (porPerMix[per][mixDaRef] || 0) + cabe;
            if (!alocadoCelulaPeriodoRef.has(celula)) alocadoCelulaPeriodoRef.set(celula, {});
            const porPerRef = alocadoCelulaPeriodoRef.get(celula);
            if (!porPerRef[per]) porPerRef[per] = {};
            porPerRef[per][r.ref] = (porPerRef[per][r.ref] || 0) + cabe;
            if (!porRefCelula.has(r.ref)) porRefCelula.set(r.ref, new Map());
            const m = porRefCelula.get(r.ref);
            m.set(celula, (m.get(celula) || 0) + cabe);
            if (!refsPorCelula.has(celula)) refsPorCelula.set(celula, new Set());
            refsPorCelula.get(celula).add(r.ref);
          }
        }
      }
      // Saldo adiantado no fim do mes, por referencia (e na linha do grupo A dela).
      for (const r of ordem) {
        const saldo = Number(credito.get(r.ref) || 0);
        const f = fluxoPorReferencia.get(r.ref)?.[per];
        if (f) f.adiantadoMin = saldo;
        const e = pressaoDoMes.get(r.ref);
        if (e) e.adiantadoMin = Math.round(saldo);
      }

      const empurrado = [...atrasado.values()].reduce((a, b) => a + Math.max(0, b), 0);
      porPeriodo.push({
        porMix: fluxoPeriodoMix.get(per) || {},
        periodo: per,
        mes: `${String(periodos.datas[per].getMonth() + 1).padStart(2, '0')}/${periodos.datas[per].getFullYear()}`,
        dias: diasDoMes,
        capacidadeMin: Math.round([...capDiaria.keys()].reduce((acc, celula) => acc + capMes(celula, per), 0)),
        extraMin: Math.round(extraDoPeriodo),
        pedidoMin: Math.round(pedidoNoMes),
        vindoDeTrasMin: Math.round(vindoDeTras),
        coubeMin: Math.round(coubeNoMes),
        empurradoMin: Math.round(empurrado),
        antecipadoMin: Math.round(antecipadoNoMes),
        adiantadoMin: Math.round([...credito.values()].reduce((x, y) => x + y, 0)),
      });
    }

    const resultado = new Map();
    for (const r of refs) {
      const porCelula = porRefCelula.get(r.ref) || new Map();
      const sobrou = Math.max(0, Number(atrasado.get(r.ref) || 0));
      naoCoubeTotal += sobrou;
      // A ordem A-D sai do quanto cada celula de fato recebeu, nao da ordem das candidatas:
      // o que o PCP precisa ler e "quem faz mais desta referencia", ja com o rateio dentro.
      const grupos = [...porCelula.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_GRUPOS_POR_REF)
        .map(([grupo, minutos], i) => {
          const c = r.candidatas.find((x) => x.grupo === grupo) || { origem: 'mix' };
          return {
            ordem: ORDEM_GRUPO[i] || String(i + 1),
            grupo,
            origem: c.origem,
            pecasHistorico: c.pecasHistorico === undefined ? null : c.pecasHistorico,
            pecasMix: c.pecasMix === undefined ? null : c.pecasMix,
            concentracao: c.concentracao === undefined ? null : c.concentracao,
            minutos: Math.round(minutos),
            pecas: r.tempo > 0 ? Math.round(minutos / r.tempo) : 0,
            fatia: r.cargaMin > 0 ? minutos / r.cargaMin : 0,
          };
        });
      resultado.set(r.ref, {
        referencia: r.ref,
        pecas: Math.round(r.pecas),
        tempoMin: Number(r.tempo.toFixed(2)),
        tempoFonte: r.tempoFonte,
        tempoRoteiroMin: Number((r.tempoRoteiro || 0).toFixed(2)),
        cargaMin: Math.round(r.cargaMin),
        mix: mixPorRef.get(r.ref) || null,
        grupoProduto: familiaPorRef.get(r.ref) || 'SEM GRUPO',
        semTempo: !(r.tempo > 0),
        candidatas: r.candidatas.length,
        opcoes: r.opcoes.map((c, i) => ({ ordem: ORDEM_GRUPO[i], grupo: c.grupo, origem: c.origem, pecasHistorico: c.pecasHistorico ?? null, pecasMix: c.pecasMix ?? null, capacidadeDisponivel: c.capacidadeDisponivel })),
        grupos,
        periodos: PERIODOS_PLANO.map((per) => {
          const f = fluxoPorReferencia.get(r.ref)?.[per];
          return { periodo: per, pecas: Math.round(f?.pecas || 0), pedidoMin: Math.round(f?.pedidoMin || 0), herdadoMin: Math.round(f?.herdadoMin || 0), alocadoMin: Math.round(f?.alocadoMin || 0), pendenteMin: Math.round(f?.pendenteMin || 0), herdadoPecas: r.tempo > 0 ? (f?.herdadoMin || 0) / r.tempo : 0, pendentePecas: r.tempo > 0 ? (f?.pendenteMin || 0) / r.tempo : 0, antecipadoMin: Math.round(f?.antecipadoMin || 0), adiantadoMin: Math.round(f?.adiantadoMin || 0), usouAdiantadoMin: Math.round(f?.usouAdiantadoMin || 0), destinos: f?.destinos || [], tentativas: f?.tentativas || [] };
        }),
        // Fracao do trabalho desta referencia que so foi alocada DEPOIS do mes em que foi
        // pedida. 0 = tudo no mes certo; 1 = tudo empurrado pelo menos uma vez.
        atraso: Number(alocadoPorRef.get(r.ref) || 0) > 0
          ? Number(((atrasoPorRef.get(r.ref) || 0) / alocadoPorRef.get(r.ref)).toFixed(3))
          : 0,
        naoCoubeMin: Math.round(sobrou),
        // "mudou" = nao ficou inteira em quem mais a produziu. E o que o PCP precisa olhar:
        // ou foi rateada por capacidade, ou nunca teve dono.
        mudou: !(grupos.length === 1 && grupos[0].origem === 'historico' && grupos[0].fatia >= 0.999),
      });
    }

    const referencias = [...resultado.values()].sort((a, b) => b.cargaMin - a.cargaMin);

    // PERFIL e FAMILIA de cada grupo: o mix que ele mais costurou nos meses fechados, com
    // anatomic como perfil proprio (sutia + calcinha anatomic, regra do PCP). A familia e o
    // agrupamento que o PCP usa — Sutia, Calcinha (inclui sem costura), Anatomic, Noite.
    const perfilBase = (mix) => (String(mix || '').includes('ANATOMIC') ? 'ANATOMIC' : String(mix || ''));
    const familiaDoPerfil = (mix) => {
      const m = String(mix || '').toUpperCase();
      if (m.includes('ANATOMIC')) return 'Anatomic';
      if (m.includes('NOITE')) return 'Noite';
      if (m.startsWith('SO ')) return 'Sutiã';
      if (m.startsWith('CA ') || m.startsWith('SC ')) return 'Calcinha';
      return 'Outros';
    };
    const perfilDaCelula = new Map();
    {
      const porCelula = new Map();
      for (const [mix, mapa] of pecasPorMixCelula) {
        const pb = perfilBase(mix);
        for (const [celula, pecas] of mapa) {
          if (!porCelula.has(celula)) porCelula.set(celula, new Map());
          porCelula.get(celula).set(pb, (porCelula.get(celula).get(pb) || 0) + pecas);
        }
      }
      for (const [celula, m] of porCelula) {
        const [perfil] = [...m.entries()].sort((a, b) => b[1] - a[1])[0] || [];
        if (perfil) perfilDaCelula.set(celula, perfil);
      }
    }

    // O grupo simulado nao tem historico: perfil e familia sao os do modelo.
    if (simulado && perfilDaCelula.has(simulado.modelo)) perfilDaCelula.set(simulado.grupo, perfilDaCelula.get(simulado.modelo));
    const gruposSaida = [...capacidadeCelula.entries()].map(([grupo, capacidadeMin]) => {
      const alocadoMin = Number(alocadoPorCelula.get(grupo) || 0);
      const lista = [...(refsPorCelula.get(grupo) || new Set())];
      const novas = lista.filter((ref) => !(produzidoPorRef.get(ref) || new Map()).has(grupo));
      const porPer = alocadoCelulaPeriodo.get(grupo) || {};
      const cap = Number(capDiaria.get(grupo) || 0);
      const meses = PERIODOS_PLANO.map((per) => {
        const capMesGrupo = capMes(grupo, per);
        const aloc = Number(porPer[per] || 0);
        const dir = extraDirPorCelula.get(grupo)?.[per];
        const extra = Math.max(0, Number(cargaExtra[per] || 0)) * fatiaRateio(grupo, per)
          + Number(dir?.coube || 0);
        const pressao = pressaoPreferencial.get(grupo)?.[per] || {};
        return {
          periodo: per,
          capacidadeMin: Math.round(capMesGrupo),
          alocadoMin: Math.round(aloc),
          extraMin: Math.round(extra),
          // Extra direcionada (ex.: Liebe Move na LIDERANCA): do mes, que veio do mes
          // anterior, que coube e que ficou para o seguinte.
          extraDirecionado: dir ? {
            doMesMin: Math.round(dir.doMes),
            herdadoMin: Math.round(dir.herdado),
            coubeMin: Math.round(dir.coube),
            pendenteMin: Math.round(dir.pendente),
          } : null,
          pedidoPreferencialMin: Math.round(pressao.pedido || 0),
          herdadoPreferencialMin: Math.round(pressao.herdado || 0),
          remanejadoPreferencialMin: Math.round(pressao.remanejado || 0),
          pendentePreferencialMin: Math.round(pressao.pendente || 0),
          referenciasPreferenciais: pressao.referencias || [],
          ocupacao: capMesGrupo > 0 ? Number(((aloc + extra) / capMesGrupo).toFixed(4)) : null,
        };
      });
      // "Cheia" = o guloso usou tudo que havia naquele mes. E o sinal de gargalo: a
      // ocupacao nunca passa de 100% por construcao, entao o que conta e QUANTAS vezes ela
      // encostou no teto.
      const cheios = meses.filter((m) => (m.ocupacao || 0) >= 0.995).length;
      return {
        grupo,
        perfil: perfilDaCelula.get(grupo) || null,
        familia: familiaDoPerfil(perfilDaCelula.get(grupo)),
        capacidadeDiaria: Number(cap.toFixed(1)),
        capacidadeMin: Math.round(capacidadeMin),
        alocadoMin: Math.round(alocadoMin),
        ocupacao: capacidadeMin > 0 ? Number((alocadoMin / capacidadeMin).toFixed(4)) : null,
        meses,
        // Mesma abertura, por mix, para o filtro de perfil da tela.
        mesesPorMix: alocadoCelulaPeriodoMix.get(grupo) || {},
        mesesPorReferencia: alocadoCelulaPeriodoRef.get(grupo) || {},
        periodosCheios: cheios,
        refs: lista.length,
        refsNovas: novas.length,
        referencias: lista,
      };
    }).sort((a, b) => (b.periodosCheios - a.periodosCheios) || ((b.ocupacao || 0) - (a.ocupacao || 0)));

    // OCUPACAO POR FAMILIA, PELA LISTA (18/11/2026). Demanda NOVA de cada mes: o plano das
    // referencias cujo grupo A e da familia, mais a carga extra que cai nos grupos dela
    // (rateada pelo tamanho + direcionada, como a Liebe Move na LIDERANCA). Acumulada
    // contra a capacidade acumulada dos grupos da familia: % e dias de folga ou de falta.
    const tempoDaRefSaida = new Map(referencias.map((r) => [r.referencia, Number(r.tempoMin || 0)]));
    // CONVERSAO (coringa_desde): a partir do periodo, a CAPACIDADE do grupo convertido conta na
    // familia nova (a do modelo, ou a do grupo A das referencias de coringa_refs); a demanda das
    // referencias proprias dele continua na familia antiga — elas nao mudaram de familia, so
    // perderam o grupo.
    const familiaDoGrupoSaida = new Map(gruposSaida.map((g) => [g.grupo, g.familia]));
    const familiaNova = new Map();
    if (coringaDesdeIdx >= 0) {
      for (const c of coringas) if (!familiaNova.has(c.grupo) && familiaDoGrupoSaida.has(c.modelo)) familiaNova.set(c.grupo, familiaDoGrupoSaida.get(c.modelo));
      for (const c of coringaRefs) {
        if (familiaNova.has(c.grupo)) continue;
        const ref = [...c.refs].find((x) => resultado.get(x)?.opcoes?.[0]?.grupo);
        const A = ref ? resultado.get(ref).opcoes[0].grupo : null;
        if (A && familiaDoGrupoSaida.has(A)) familiaNova.set(c.grupo, familiaDoGrupoSaida.get(A));
      }
    }
    for (const g of gruposSaida) {
      if (!familiaNova.has(g.grupo)) continue;
      if (conversaoTotal) {
        // Conversao ja feita: o grupo E da familia nova, desde o inicio. Nada de "vira".
        g.familia = familiaNova.get(g.grupo);
        familiaNova.delete(g.grupo);
      } else {
        g.viraFamilia = familiaNova.get(g.grupo);
        g.viraDesde = PERIODOS_PLANO[coringaDesdeIdx];
      }
    }
    const familiasOcupacao = (() => {
      const mapa = new Map();
      const familiaDe = (nome) => {
        if (!mapa.has(nome)) mapa.set(nome, { grupos: [], meses: PERIODOS_PLANO.map(() => ({ cap: 0, carga: 0, pecas: 0, dias: 0, diasPeso: 0 })) });
        return mapa.get(nome);
      };
      for (const g of gruposSaida) {
        const f = familiaDe(g.familia);
        f.grupos.push(g.grupo);
        const nova = familiaNova.get(g.grupo);
        if (nova && nova !== g.familia) familiaDe(nova).grupos.push(`${g.grupo} (a partir de ${PERIODOS_PLANO[coringaDesdeIdx]})`);
        g.meses.forEach((m, i) => {
          const dir = m.extraDirecionado;
          const extraRateada = Math.max(0, m.extraMin - Number(dir?.coubeMin || 0));
          // capacidade e extra rateada acompanham o grupo; na conversao, vao para a familia nova
          const fCap = nova && i >= coringaDesdeIdx ? familiaDe(nova) : f;
          fCap.meses[i].cap += m.capacidadeMin;
          fCap.meses[i].carga += extraRateada;
          const pesoDias = Number(capDiaria.get(g.grupo) || 0);
          const diasGrupo = diasDoGrupo(g.grupo, PERIODOS_PLANO[i]);
          const totalPesoDias = fCap.meses[i].diasPeso + pesoDias;
          fCap.meses[i].dias = totalPesoDias > 0
            ? (fCap.meses[i].dias * fCap.meses[i].diasPeso + diasGrupo * pesoDias) / totalPesoDias : diasGrupo;
          fCap.meses[i].diasPeso = totalPesoDias;
          f.meses[i].carga += m.pedidoPreferencialMin + Number(dir?.doMesMin || 0);
          f.meses[i].pecas += (m.referenciasPreferenciais || []).reduce((acc, r) => {
            const t = tempoDaRefSaida.get(r.referencia) || 0;
            return acc + (t > 0 ? r.pedidoMin / t : 0);
          }, 0);
          if (f !== fCap && f.meses[i].diasPeso === 0) f.meses[i].dias = diasGrupo;
        });
      }
      return [...mapa.entries()].map(([familia, f]) => {
        let cargaAcum = 0;
        let capAcum = 0;
        let diasAcum = 0;
        let pecasAcum = 0;
        const meses = f.meses.map((m, i) => {
          cargaAcum += m.carga;
          capAcum += m.cap;
          diasAcum += m.dias;
          pecasAcum += m.pecas;
          const capDia = diasAcum > 0 ? capAcum / diasAcum : 0;
          return {
            periodo: PERIODOS_PLANO[i],
            pecas: Math.round(m.pecas),
            pecasAcum: Math.round(pecasAcum),
            cargaMin: Math.round(m.carga),
            cargaAcumMin: Math.round(cargaAcum),
            capacidadeMin: Math.round(capAcum),
            diasDisponiveis: diasAcum,
            diasNecessarios: capDia > 0 ? Number((cargaAcum / capDia).toFixed(2)) : 0,
            ocupacao: capAcum > 0 ? Number((cargaAcum / capAcum).toFixed(4)) : null,
            gapDias: capDia > 0 ? Number((cargaAcum / capDia - diasAcum).toFixed(2)) : 0,
          };
        });
        const capDiariaFamilia = f.grupos.reduce((acc, g) => acc + Number(capDiaria.get(g) || 0), 0);
        return { familia, grupos: f.grupos, capacidadeDiaria: Number(capDiariaFamilia.toFixed(1)), meses };
      });
    })();

    const soma = (f) => referencias.reduce((s, r) => s + f(r), 0);
    // Somas SEM arredondar: conferir o fechamento com os valores ja arredondados por
    // referencia acumula o erro e acusa falha onde nao ha.
    const cargaTotalMin = refs.reduce((s, r) => s + r.cargaMin, 0);
    const naoCoubeMin = naoCoubeTotal;
    const alocadoTotal = [...alocadoPorCelula.values()].reduce((a, b) => a + b, 0);

    const payload = {
      success: true,
      meses,
      loteId: loteId || null,
      comFerias: comParada,
      antecipar: anteciparMeses,
      coringas,
      grupoSimulado: capUnica.simulado || null,
      diasHorizonte,
      capacidadeDiariaTotal: Number(capacidadeDiariaTotal.toFixed(1)),
      temMedida,
      referencias,
      grupos: gruposSaida,
      moveNoite: moveNoite ? {
        grupos: gruposNoite,
        porPeriodo: PERIODOS_PLANO.map((per) => ({
          periodo: per,
          anatomicMin: Math.round(Number(extraDirPorCelula.get(grupoAnatomicMove)?.[per]?.coube || 0)),
          noiteMin: Math.round(gruposNoite.reduce((s, grupo) =>
            s + Number(extraDirPorCelula.get(grupo)?.[per]?.coube || 0), 0)),
          pendenteMin: Math.round(Number(extraDirPorCelula.get(grupoAnatomicMove)?.[per]?.pendente || 0)),
        })),
      } : null,
      familias: familiasOcupacao,
      periodos: porPeriodo,
      // Referencias sem roteiro de costura (ou sem tempo) que entraram com o min/peca medido.
      temposCorrigidos: temposCorrigidos.sort((a, b) => b.pecas - a.pecas),
      resumo: {
        refs: referencias.length,
        pecasPlano: Math.round(soma((r) => r.pecas)),
        cargaTotalMin: Math.round(cargaTotalMin),
        alocadoMin: Math.round(alocadoTotal),
        naoCoubeMin: Math.round(naoCoubeMin),
        // Fecha a conta: o que entrou mais o que nao coube tem de ser a carga inteira.
        fecha: Math.abs((alocadoTotal + naoCoubeMin) - cargaTotalMin) < 1,
        refsComHistorico: referencias.filter((r) => r.opcoes.some((g) => g.origem === 'historico')).length,
        refsSoMix: referencias.filter((r) => r.opcoes.length > 0 && r.opcoes.every((g) => g.origem === 'mix')).length,
        refsSemDestino: referencias.filter((r) => r.candidatas === 0).length,
        refsRateadas: referencias.filter((r) => r.grupos.length > 1).length,
        refsSemTempo: referencias.filter((r) => r.semTempo).length,
        capacidadeHorizonteMin: Math.round([...capacidadeCelula.values()].reduce((a, b) => a + b, 0)),
        cargaExtraMin: Math.round(PERIODOS_PLANO.reduce((acc, per) => acc + Math.max(0, Number(cargaExtra[per] || 0)), 0)
          + [...extraDirecionado.values()].reduce((acc, m) => acc + Object.values(m).reduce((a, b) => a + Number(b || 0), 0), 0)),
        emProcessoOk: processoOk,
        // Processo (OP aberta hoje) em peças: entra inteiro no primeiro período (MA).
        processoPecas: Math.round(processoTotalPecas),
        // Quanto do trabalho so foi alocado depois do mes em que foi pedido. E o numero que
        // diz se o plano cabe de verdade ou se esta sendo empurrado para 2027.
        atrasadoMin: Math.round([...atrasoPorRef.values()].reduce((a, b) => a + b, 0)),
        periodosEstourados: porPeriodo.filter((p) => p.pedidoMin + p.vindoDeTrasMin + p.extraMin > p.capacidadeMin).length,
        extraExcedeCapacidade: porPeriodo.some((p) => p.extraMin > p.capacidadeMin),
      },
    };

    marca('alocacao');
    console.log(`[distribuicao-sugerida] ${Date.now() - t0}ms: ${tempos.join(' · ')}`);
    distribuicaoCache.data = payload;
    distribuicaoCache.timestamp = Date.now();
    distribuicaoCache.chave = chave;
    return res.json(payload);
  } catch (error) {
    console.error("[capacidade/distribuicao-sugerida] Erro:", error);
    return res.status(500).json({ success: false, error: "Erro ao montar a distribuição sugerida", details: error.message });
  }
};
router.get("/distribuicao-sugerida", auth, handlerDistribuicao);

// A MESMA conta da Distribuicao sugerida, para outras rotas (Ocupacao por grupo) — sem
// duplicar a logica: chama o handler com uma resposta de mentira e devolve o payload.
function calcularDistribuicao(app, query) {
  return new Promise((resolve, reject) => {
    const res = {
      codigo: 200,
      status(c) { this.codigo = c; return this; },
      json(o) {
        if (this.codigo >= 400) reject(Object.assign(new Error(o?.error || 'Falha na distribuição'), { status: this.codigo, payload: o }));
        else resolve(o);
        return this;
      },
    };
    Promise.resolve(handlerDistribuicao({ query, app }, res)).catch(reject);
  });
}

module.exports = router;
// Reaproveitados pelo Laboratorio de capacidade (routes/analiseCapacidade.js), para ele
// medir com as MESMAS regras de tempo, familia e celula que as outras telas usam.
module.exports.helpers = {
  auth,
  queryTempoBaseRows,
  resolveTempoLikePowerBi,
  familiaDoProduto,
  chaveDaLinha,
  lerSimulacoesDoLote,
  DEFAULT_REAL_GROUP_IDS,
  readGrupos,
  capacidadeMensal,
  calcularIndiceMensal,
  calcularMinPecaMedido,
};
