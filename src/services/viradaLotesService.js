// VIRADA MENSAL DOS LOTES DE PLANO (30/11/2026).
//
// O plano por mes chega pelo ROTULO do lote no ERP (`pcp_lotepv.cd_auxiliar`: MA, PX, UL...),
// e o app decide qual mes e o MA pela data (`calcularPeriodosPlano`: vira no ULTIMO dia do
// mes). Os dois so andam juntos depois que o PCP faz a virada no ERP. Todo mes o Fagner:
//   1. incorpora o saldo pendente do MA ao PX;
//   2. transforma o PX no novo MA;
//   3. avanca os demais lotes (UL vira PX, QT vira UL...);
//   4. inclui um mes novo no fim do horizonte.
// Ate ele fazer isso, o rotulo MA ainda aponta o mes que acabou e toda conta por periodo sai
// um mes adiantada (30/11: o plano de marco aparecia em abril no orcamento de MP).
//
// Este modulo DETECTA se a virada ja aconteceu, olhando o mes de cada lote ativo contra o
// rotulo dele, e, se nao aconteceu, SIMULA a virada sobre o plano ja lido — sem tocar nos
// lotes. Quando a virada oficial acontece, o deslocamento medido vira 0 e os dados reais
// passam direto, sem simulacao: nao ha como contar o mesmo mes duas vezes.
const { PERIODOS_PLANO, calcularPeriodosPlano } = require('./periodoPlanoService');

const indiceMes = (ano, mes) => ano * 12 + (mes - 1); // mes 1-12
const rotuloMes = (indice) => `${Math.floor(indice / 12)}-${String((indice % 12) + 1).padStart(2, '0')}`;

// Mes de producao do lote. A descricao comeca com "AAAA-MM" em todos os lotes do PCP e e o
// dado mais confiavel: `dt_previniprod` tem erro de digitacao em lote ativo ("2027-05 MAIO ST
// SEM CONFERENCIA" com inicio em 05/2026) e "NEG FEV QT" comeca em janeiro.
function mesDoLote(lote) {
  const m = /^\s*(\d{4})-(\d{2})\b/.exec(String(lote.ds_lotepv || ''));
  if (m) return indiceMes(Number(m[1]), Number(m[2]));
  const fim = lote.dt_prevfimprod ? new Date(lote.dt_prevfimprod) : null;
  if (fim && !Number.isNaN(fim.getTime())) return indiceMes(fim.getUTCFullYear(), fim.getUTCMonth() + 1);
  return null;
}

/**
 * Le os lotes ativos e mede quantos meses o rotulo do ERP esta atras do MA do app.
 *
 * Cada lote vota no "mes do MA" que o rotulo dele implica (mes do lote − posicao do rotulo).
 * Vale o voto da maioria: um lote antigo esquecido como MA (o "2026-10 OUTUBRO MA" seguia
 * ativo em 30/11) nao decide sozinho, e sai listado em `foraDoPadrao` para conferencia.
 *
 * @returns {{ mesMaApp, mesMaErp, deslocamento, virou, lotes, votos, foraDoPadrao }}
 */
async function detectarViradaLotes(pool, referencia = new Date()) {
  const ma = calcularPeriodosPlano(referencia).datas.MA;
  const alvo = indiceMes(ma.getFullYear(), ma.getMonth() + 1);
  const { rows } = await pool.query(`
    SELECT nr_lote::text AS lote, UPPER(TRIM(cd_auxiliar)) AS rotulo, ds_lotepv, dt_prevfimprod
      FROM pcp_lotepv
     WHERE tp_situacao = 1 AND UPPER(TRIM(COALESCE(cd_auxiliar, ''))) = ANY($1::text[])`,
  [PERIODOS_PLANO]);

  const votos = new Map();
  const lotes = rows.map((l) => {
    const mes = mesDoLote(l);
    const base = mes === null ? null : mes - PERIODOS_PLANO.indexOf(l.rotulo);
    if (base !== null) votos.set(base, (votos.get(base) || 0) + 1);
    return { lote: l.lote, rotulo: l.rotulo, descricao: String(l.ds_lotepv || '').trim(), mes, base };
  });
  if (!votos.size) throw new Error('Virada: nenhum lote ativo com rotulo de periodo e mes legivel');
  const [baseErp] = [...votos].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  const deslocamento = alvo - baseErp;
  return {
    mesMaApp: rotuloMes(alvo),
    mesMaErp: rotuloMes(baseErp),
    deslocamento,
    virou: deslocamento === 0,
    lotes: lotes.length,
    votos: Object.fromEntries([...votos].map(([b, n]) => [rotuloMes(b), n])),
    foraDoPadrao: lotes.filter((l) => l.base !== baseErp)
      .map((l) => ({ lote: l.lote, rotulo: l.rotulo, descricao: l.descricao, mes: l.mes === null ? null : rotuloMes(l.mes) })),
  };
}

/**
 * Aplica a virada a um plano por periodo ({ ma, px, ul, ... } em minusculas), como o PCP faz:
 * o novo MA recebe o pendente dos `deslocamento` primeiros rotulos, e o resto anda para tras.
 * O ultimo(s) rotulo(s) fica(m) zerado(s): e o mes novo, que o ERP ainda nao tem.
 * Devolve um objeto novo; o plano original nao e alterado.
 */
function aplicarVirada(plano, deslocamento) {
  if (!deslocamento) return { ...plano };
  if (deslocamento < 0) throw new Error(`Virada: ERP a frente do app (${deslocamento} mes) — nao ha o que simular`);
  const chaves = PERIODOS_PLANO.map((p) => p.toLowerCase());
  const valor = (i) => Number(plano?.[chaves[i]] || 0);
  const novo = {};
  chaves.forEach((chave, i) => {
    if (i === 0) {
      let soma = 0;
      for (let j = 0; j <= deslocamento; j++) soma += valor(j);
      novo[chave] = soma;
    } else {
      novo[chave] = i + deslocamento < chaves.length ? valor(i + deslocamento) : 0;
    }
  });
  return novo;
}

module.exports = { detectarViradaLotes, aplicarVirada, mesDoLote };
