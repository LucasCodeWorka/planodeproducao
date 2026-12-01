// ROTINA DO ORCAMENTO DE MP NO TOTVS (30/11/2026) — manutencao continua, nao recadastro.
//
// Recalcula o orcamento como o painel /orcamento-mp, compara com o que esta no TOTVS (espelho)
// e devolve O QUE FALTA, por componente do TOTVS, despesa e competencia. Nao grava no TOTVS:
// o lote de paridade que ela monta so vai para o lancador depois de validado.
//
//   Componente  Operacao                               Pendencia que a rotina mede
//   FCPFM003    cadastrar despesa (1 por grupo+cor)     MP com valor e sem despesa
//   FCPFM043    vincular despesa ao plano 500 / CC 506  despesa com valor fora do plano
//   FCPFM017    valor mensal da despesa                 celula a lancar / ajustar / zerar
//   CMPFM045    despesa do item de pedido               impedimento registrado (nao automatizado)
//
// A virada mensal dos lotes e tratada no preparo (src/services/viradaLotesService.js): se o
// ERP ainda nao virou, a rotina simula a virada e registra isso no historico.
//
// Saida: uma pasta por execucao em .agents/totvs_agent_minimo/data/rotina-orcamento/, com
// preparo, conferencia, lote de paridade, divergencias.csv e resumo.md; e uma linha em
// public.app_orcamento_rotina (historico). Unica escrita no banco: essa tabela nossa.
// Uso: node scripts/rotina-orcamento-mp.mjs [--sem-aviso]
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// fileURLToPath: o caminho do projeto tem espaco e parenteses ("Nova pasta (4)").
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const agora = new Date();
const carimbo = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}_${String(agora.getHours()).padStart(2, '0')}${String(agora.getMinutes()).padStart(2, '0')}`;
const pasta = path.join(RAIZ, '.agents/totvs_agent_minimo/data/rotina-orcamento', carimbo);
fs.mkdirSync(pasta, { recursive: true });
const brl = (c) => (Number(c || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function etapa(nome, script, args) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(RAIZ, 'scripts', script), ...args], {
    cwd: RAIZ, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 45 * 60 * 1000,
  });
  fs.writeFileSync(path.join(pasta, `${nome}.out`), `${r.stdout || ''}\n${r.stderr || ''}`, 'utf8');
  if (r.status !== 0) throw new Error(`${nome} falhou (saida ${r.status}); ver ${path.join(pasta, `${nome}.out`)}`);
  return Math.round((Date.now() - t0) / 1000);
}

const pool = new pg.Pool({
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME,
  user: process.env.DB_USER, password: String(process.env.DB_PASSWORD || '').replace(/^"|"$/g, ''),
  ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true' ? { rejectUnauthorized: false } : undefined,
  max: 1,
});

async function registrar(status, resumo, erro = null, itens = null) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.app_orcamento_rotina (
      id           SERIAL PRIMARY KEY,
      executado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
      status       TEXT NOT NULL,
      pasta        TEXT NOT NULL,
      resumo       JSONB,
      erro         TEXT
    )`);
  await pool.query(`ALTER TABLE public.app_orcamento_rotina ADD COLUMN IF NOT EXISTS itens JSONB`);
  await pool.query(`INSERT INTO public.app_orcamento_rotina (status, pasta, resumo, erro, itens) VALUES ($1, $2, $3, $4, $5)`,
    [status, path.relative(RAIZ, pasta).replace(/\\/g, '/'), resumo ? JSON.stringify(resumo) : null, erro, itens ? JSON.stringify(itens) : null]);
}

function avisar(texto) {
  if (process.argv.includes('--sem-aviso')) return;
  spawnSync('python', [path.join(RAIZ, '.agents/totvs_agent_minimo/scripts/avisar_telegram.py'), texto], { timeout: 60000 });
}

try {
  const arqPreparo = path.join(pasta, 'preparo.json');
  const arqConferencia = path.join(pasta, 'conferencia.json');
  const tempos = {
    // Matriz FRESCA, nunca a do cache: a virada e detectada nos lotes ao vivo, e o plano tem que
    // vir do mesmo instante. 01/12/2026: o Fagner virou os lotes as 9h30, o cache da matriz ainda
    // tinha os rotulos velhos e a rotina das 11:38 saiu um mes atrasada (724 celulas "erradas").
    preparo: etapa('preparo', 'preparar-valores-fcpfm017.mjs', [arqPreparo, '--matriz-fresca']),
    conferencia: etapa('conferencia', 'conferir-orcamento-necessidade-atual.mjs', [arqPreparo, arqConferencia]),
    lote: etapa('lote', 'montar-lote-fcpfm017.mjs', [arqPreparo, arqConferencia, pasta]),
  };
  tempos.pedidos = etapa('pedidos', 'auditar-despesas-pedidos-orcamento-mp.mjs', [arqPreparo, '--saida', path.join(pasta, 'auditoria-pedidos.json')]);
  const auditoria = JSON.parse(fs.readFileSync(path.join(pasta, 'auditoria-pedidos.json'), 'utf8'));
  const preparo = JSON.parse(fs.readFileSync(arqPreparo, 'utf8'));
  const conferencia = JSON.parse(fs.readFileSync(arqConferencia, 'utf8'));
  const nomeRel = fs.readdirSync(pasta).find((n) => n.endsWith('-relatorio.json'));
  const nomeParidade = fs.readdirSync(pasta).find((n) => n.endsWith('-paridade.json'));
  const rel = JSON.parse(fs.readFileSync(path.join(pasta, nomeRel), 'utf8'));
  const paridade = JSON.parse(fs.readFileSync(path.join(pasta, nomeParidade), 'utf8'));
  const meses = conferencia.resumo.meses;
  // Despesa BLOQUEADA no FCPFM003 nao aparece na busca do FCPFM043 (30/11/2026: 11262 VIES
  // INTIME 15MM CHOCOLATE U). Desbloquear e decisao de quem cadastrou: a rotina so aponta.
  const comValor = [...new Set(preparo.linhas.filter((l) => l.despesa && l.valorOrcamento > 0).map((l) => Number(l.despesa)))];
  const bloqueadas = comValor.length ? (await pool.query(`
    SELECT cd_despesaitem::int AS despesa, ds_despesaitem AS nome FROM public.vr_fcp_despesaitem
     WHERE in_bloqueada = 'T' AND cd_despesaitem::int = ANY($1::int[])`, [comValor])).rows : [];
  const descricaoMp = new Map(preparo.linhas.map((l) => [l.mp, l.descricao]));

  // ── Divergencias por componente, despesa e competencia ──────────────────────
  const linhas = [];
  for (const x of conferencia.resumo.mpsSemDespesa) {
    linhas.push({ componente: 'FCPFM003', operacao: 'CRIAR_DESPESA', despesa: '', competencia: '', totvs: 0, proposto: x.totalCentavos, mps: [x.mp] });
  }
  for (const x of conferencia.resumo.despesasForaPlano) {
    linhas.push({ componente: 'FCPFM043', operacao: 'VINCULAR_PLANO_500_506', despesa: x.despesa, competencia: '', totvs: 0, proposto: x.totalCentavos, mps: x.mps });
  }
  for (const x of bloqueadas) {
    const mps = preparo.linhas.filter((l) => Number(l.despesa) === x.despesa);
    linhas.push({ componente: 'FCPFM003', operacao: 'DESBLOQUEAR (decisao humana)', despesa: x.despesa, competencia: '', totvs: 0,
      proposto: Math.round(mps.reduce((s, l) => s + l.valorOrcamento, 0) * 100), mps: mps.map((l) => l.mp) });
  }
  for (const x of paridade.lancamentos) {
    const operacao = x.totvsCentavos === 0 ? 'LANCAR' : x.valorCentavos === 0 ? 'ZERAR' : x.valorCentavos > x.totvsCentavos ? 'SUBIR' : 'DESCER';
    linhas.push({ componente: 'FCPFM017', operacao, despesa: x.despesa, competencia: x.competencia, totvs: x.totvsCentavos, proposto: x.valorCentavos, mps: x.mps || [] });
  }
  const csv = ['componente;operacao;despesa;competencia;totvs;proposto;diferenca;mps;descricao_mp']
    .concat(linhas.map((l) => [l.componente, l.operacao, l.despesa, l.competencia,
      (l.totvs / 100).toFixed(2).replace('.', ','), (l.proposto / 100).toFixed(2).replace('.', ','),
      ((l.proposto - l.totvs) / 100).toFixed(2).replace('.', ','), l.mps.join(' '),
      `"${String(descricaoMp.get(l.mps[0]) || '').replace(/"/g, "'")}"`].join(';')));
  fs.writeFileSync(path.join(pasta, 'divergencias.csv'), '﻿' + csv.join('\r\n') + '\r\n', 'utf8');

  const porOperacao = (op) => linhas.filter((l) => l.componente === 'FCPFM017' && l.operacao === op);
  const valoresPorCompetencia = Object.fromEntries(meses.map((m) => {
    const doMes = linhas.filter((l) => l.componente === 'FCPFM017' && l.competencia === m);
    return [m, { celulas: doMes.length, totvsCentavos: doMes.reduce((s, l) => s + l.totvs, 0), propostoCentavos: doMes.reduce((s, l) => s + l.proposto, 0) }];
  }));
  const produtosNaoOk = auditoria.produtos.filter((p) => !p.ok);
  const pedidosErrados = auditoria.linhas.filter((l) => l.situacao !== 'OK');
  const porSituacao = {};
  for (const item of auditoria.linhas) {
    const grupo = porSituacao[item.situacao] || (porSituacao[item.situacao] = { itens: 0, valorCentavos: 0 });
    grupo.itens++;
    grupo.valorCentavos += Math.round(Number(item.valor || 0) * 100);
  }
  const impedimentoPedidos = 'Confirmar nao grava no ERP e a troca vale para o grupo inteiro; manual ate resolver';
  const componentes = {
    FCPFM003: { operacao: 'cadastrar despesa', pendentes: conferencia.resumo.mpsSemDespesa.length,
      bloqueadas: bloqueadas.map((x) => `${x.despesa} ${x.nome}`),
      status: conferencia.resumo.mpsSemDespesa.length ? 'PENDENTE' : bloqueadas.length ? 'IMPEDIDO' : 'CONCLUIDO' },
    FCPFM043: { operacao: 'vincular ao plano 500 / CC 506', pendentes: conferencia.resumo.despesasForaPlano.length,
      status: conferencia.resumo.despesasForaPlano.length ? 'PENDENTE' : 'CONCLUIDO' },
    FCPFM017: { operacao: 'valor mensal (orcamento + comprado)', iguais: rel.jaCorretoNoTotvs,
      lancar: porOperacao('LANCAR').length, subir: porOperacao('SUBIR').length, descer: porOperacao('DESCER').length,
      zerar: porOperacao('ZERAR').length, bloqueadas: rel.bloqueado.entradas,
      status: paridade.entradas || rel.bloqueado.entradas ? 'PENDENTE' : 'CONCLUIDO', porCompetencia: valoresPorCompetencia },
    PRODUTOS: { operacao: 'despesa padrão do produto (pedido novo herda)', mps: auditoria.produtos.length,
      ok: auditoria.produtos.length - produtosNaoOk.length,
      semPadrao: produtosNaoOk.filter((p) => !p.atual.length).length,
      diferente: produtosNaoOk.filter((p) => p.atual.length).length,
      status: produtosNaoOk.length ? 'PENDENTE' : 'CONCLUIDO' },
    PEDIDOS: { operacao: 'despesa do item de pedido em aberto (CMPFM045)', itens: auditoria.linhas.length,
      itensErrados: pedidosErrados.length,
      valorErradoCentavos: pedidosErrados.reduce((s, l) => s + Math.round(Number(l.valor || 0) * 100), 0),
      porSituacao, status: 'IMPEDIDO', impedimento: impedimentoPedidos },
    CMPFM045: { operacao: 'despesa do item de pedido', status: 'IMPEDIDO',
      impedimento: impedimentoPedidos },
  };
  const itensPendencia = [
    ...linhas.map((l) => ({ ...l, descricao: descricaoMp.get(l.mps[0]) || '' })),
    ...produtosNaoOk.map((p) => ({ componente: 'PRODUTOS', operacao: 'AJUSTAR_PADRAO',
      despesa: p.esperada, competencia: '', totvs: 0, proposto: 0, mps: [p.mp], descricao: p.atual.join(', ') })),
    ...pedidosErrados.map((l) => ({ componente: 'PEDIDOS', operacao: l.situacao,
      despesa: l.esperada, competencia: l.pedido, totvs: 0,
      proposto: Math.round(Number(l.valor || 0) * 100), mps: [l.mp], descricao: l.descricao })),
  ];
  const resumo = {
    meses, virada: preparo.resumo.virada, tempos,
    painel: { futuro: preparo.resumo.valorFuturo, comprado: preparo.resumo.valorComprado, mps: preparo.resumo.mpsComValor },
    espelhoLidoEm: rel.espelhoLidoEm,
    componentes,
    mpsSemPreco: (conferencia.resumo.mpsSemPreco || []).map((x) => ({ mp: x.mp, descricao: x.descricao })),
    loteParidade: path.relative(RAIZ, path.join(pasta, nomeParidade)).replace(/\\/g, '/'),
  };
  fs.writeFileSync(path.join(pasta, 'resumo.json'), JSON.stringify(resumo, null, 2) + '\n', 'utf8');

  const v = resumo.virada || {};
  const md = [
    `# Orçamento MP × TOTVS — ${carimbo.replace('_', ' ')}`,
    '',
    `Janela: ${meses.join(', ')}. Painel: futuro ${brl(Math.round(resumo.painel.futuro * 100))} + comprado ${brl(Math.round(resumo.painel.comprado * 100))}.`,
    v.simulada
      ? `**Virada simulada**: o ERP ainda está com o MA em ${v.mesMaErp}; o orçamento já usa ${v.mesMaApp} (MA + PX somados, demais lotes avançados).`
      : `Lotes do ERP já virados (MA = ${v.mesMaErp}).`,
    ...(v.foraDoPadrao?.length ? [`Lotes fora do padrão de rótulo: ${v.foraDoPadrao.map((l) => `${l.lote} (${l.descricao})`).join('; ')}.`] : []),
    '',
    '| Componente | Operação | Situação | Pendências |',
    '|---|---|---|---|',
    `| FCPFM003 | ${componentes.FCPFM003.operacao} | ${componentes.FCPFM003.status} | ${componentes.FCPFM003.pendentes} MP sem despesa${bloqueadas.length ? ` · bloqueada(s) com valor: ${componentes.FCPFM003.bloqueadas.join('; ')}` : ''} |`,
    `| FCPFM043 | ${componentes.FCPFM043.operacao} | ${componentes.FCPFM043.status} | ${componentes.FCPFM043.pendentes} despesa fora do plano |`,
    `| FCPFM017 | ${componentes.FCPFM017.operacao} | ${componentes.FCPFM017.status} | ${componentes.FCPFM017.iguais} iguais · ${componentes.FCPFM017.lancar} lançar · ${componentes.FCPFM017.subir} subir · ${componentes.FCPFM017.descer} descer · ${componentes.FCPFM017.zerar} zerar · ${componentes.FCPFM017.bloqueadas} bloqueadas |`,
    `| PRODUTOS | ${componentes.PRODUTOS.operacao} | ${componentes.PRODUTOS.status} | ${componentes.PRODUTOS.ok}/${componentes.PRODUTOS.mps} ok · ${componentes.PRODUTOS.semPadrao} sem padrão · ${componentes.PRODUTOS.diferente} diferente |`,
    `| PEDIDOS | ${componentes.PEDIDOS.operacao} | ${componentes.PEDIDOS.status} | ${componentes.PEDIDOS.itensErrados}/${componentes.PEDIDOS.itens} itens errados · ${brl(componentes.PEDIDOS.valorErradoCentavos)} |`,
    `| CMPFM045 | ${componentes.CMPFM045.operacao} | IMPEDIDO | ${componentes.CMPFM045.impedimento} |`,
    '',
    '| Competência | Células a mexer | No TOTVS | Proposto |',
    '|---|---|---|---|',
    ...meses.map((m) => `| ${m} | ${valoresPorCompetencia[m].celulas} | ${brl(valoresPorCompetencia[m].totvsCentavos)} | ${brl(valoresPorCompetencia[m].propostoCentavos)} |`),
    '',
    `Detalhe por despesa: divergencias.csv. Lote para o lançador (após validação): ${nomeParidade}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(pasta, 'resumo.md'), md, 'utf8');
  await registrar('OK', resumo, null, itensPendencia);
  console.log(md);
  console.log(`Pasta: ${pasta}`);
  avisar(`Orçamento MP × TOTVS (${carimbo}): ${componentes.FCPFM017.iguais} células iguais, ${paridade.entradas} a mexer`
    + ` (${componentes.FCPFM017.lancar} lançar, ${componentes.FCPFM017.subir + componentes.FCPFM017.descer} ajustar, ${componentes.FCPFM017.zerar} zerar).`
    + ` FCPFM003: ${componentes.FCPFM003.pendentes} · FCPFM043: ${componentes.FCPFM043.pendentes}.`
    + (v.simulada ? ` Virada simulada (ERP em ${v.mesMaErp}).` : ''));
} catch (err) {
  console.error(err.message);
  try { await registrar('ERRO', null, err.message, null); } catch { /* historico indisponivel: o erro ja saiu no console */ }
  avisar(`Rotina do orçamento MP falhou: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
