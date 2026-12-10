'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Factory, Search, SlidersHorizontal, TrendingUp } from 'lucide-react';
import { DIAS_FIXOS_POR_MES } from '../lib/feriados';
import AnaliseProjecaoModal from './AnaliseProjecaoModal';

// PCP, 02/12/2026: ocultar a faixa de totais do horizonte por enquanto.
// O cálculo e a apresentação ficam aqui para reativar quando ele pedir.
const MOSTRAR_RESUMO_HORIZONTE = false;

// Capacidade produtiva x projecao de venda, mes a mes, do plano REAL ate o projetado.
//
// Tres decisoes que explicam quase tudo aqui:
//
// 1) A linha do tempo comeca no mes corrente, nao em janeiro. Os meses de plano ja lancado
//    (out -> jan) entram como linha propria em vez de ficarem colapsados dentro do saldo
//    inicial. Sem isso a transicao do real para o projetado some da vista.
//
// 2) A ocupacao que manda e a ACUMULADA, igual a tela de Capacidade: o que nao cabe num mes
//    transborda para o seguinte. Outubro sozinho esta em 169%; janeiro sozinho da 78%, mas
//    carregando o atraso de outubro chega em 95% — e 95% e o numero que a fabrica sente.
//
// 3) Duas leituras de estoque de proposito: o FISICO (estoque + processo, sem abater pedido
//    pendente) e o DISPONIVEL (o mesmo menos a carteira pendente). A carteira nao e uma
//    divida fixa nem some: ela acompanha a venda, porque se vende e fatura o tempo todo no
//    ritmo da expedicao. Por isso ela entra como COBERTURA em dias, regulavel na tela.

export type MesCapacidadeVenda = {
  mes: string;
  /** Projeção dos PERMANENTES. O total da linha soma `demandaEl`. */
  demanda: number;
  /** Projeção de edição limitada, do histórico de coleções. */
  demandaEl?: number;
  /** Mês em curso: projeção do mês INTEIRO (permanentes + EL). A `demanda` acima é só o
   * que falta vender dele, então o primeiro ponto do gráfico desaba sem que a venda tenha
   * caído — este é o número que diz onde ele estaria com o mês cheio. */
  demandaMesCheia?: number;
  /** Mês em curso: venda REAL já faturada nos dias FECHADOS. Não é projeção — é o que
   * saiu. Com a `demanda` ao lado fecha o mês: realizado + falta = como ele termina.
   * O dia em curso fica de fora: senão os três números andariam durante o dia. */
  vendaRealizada?: number;
  /** Até que dia do mês o `vendaRealizada` vai. Entra no rótulo para o número parado não
   * parecer desatualizado. */
  vendaRealizadaAteDia?: number;
  /** Mesma projeção aberta por canal. Edição limitada vem separada do histórico. */
  demandaFabrica?: number;
  demandaLojas?: number;
  demandaLojasPermanentes?: number;
  demandaLojasEdicaoLimitada?: number;
  /** Base de cálculo dos permanentes: quanto veio de projeção lançada e quanto do modelo. */
  baseLancada?: number;
  baseModelo?: number;
  /** Base de cálculo da edição limitada: venda do ano de origem, por canal, e o fator. */
  elBase?: { anoFonte: number; fonte: string; fatorFabrica: number; fabricaBase: number; lojasBase: number };
  /** Base dos permanentes: o mesmo mês do ano anterior, por canal. `projecao` quando o mês
   * de origem ainda não fechou e a base é a projeção gravada dele. */
  basePerm?: { ano: number; fabrica: number; lojas: number; fonte: 'venda' | 'projecao' };
  /** Fator aplicado na fábrica dos permanentes (1 = sem crescimento). */
  fatorFabrica?: number;
  /** true = mês do ano corrente: vale a projeção gravada, a base é só comparação. */
  projecaoGravada?: boolean;
  /** Peças que ainda ENTRAM no estoque: plano restante nos meses reais, simulado depois. */
  producao: number;
  /** Plano COMPLETO do mês: o que já virou OP mais o lote que falta (o `qt_lote` cheio).
   * Diferente de `producao`, que é só o restante — este é o plano como foi lançado.
   * Só existe nos meses de plano real (out a jan); nos projetados vem indefinido. */
  planoCompleto?: number;
  // Plano que vem de uma SIMULACAO salva, ainda nao implantada no ERP. Muda a cor e ganha
  // marcador: e proposta, nao compromisso.
  planoSimulado?: boolean;
  /** Dias de fábrica que o plano COMPLETO consome, no ritmo medido do próprio mês. */
  planoCompletoDias?: number;
  /** Dias do mês INTEIRO. Diferente de `diasDisponiveis`, que no mês em curso traz só o
   * que falta. O plano completo ocupou o mês todo, então é contra este que ele se mede. */
  diasDisponiveisMes?: number;
  /** Gap ACUMULADO em dias (necessários − disponíveis), vindo da mesma rota que alimenta
   * a Cobertura do Plano. Positivo = faltam dias. Só nos meses de plano real. */
  gapAcumPlano?: number;
  /** Ocupação acumulada da MESMA conta do `gapAcumPlano`: necessários ÷ disponíveis, os
   * dois acumulados. Vem pronta da rota, não é recalculada aqui, pra não divergir dela. */
  ocupAcumPlano?: number;
  /** A `gap-mensal` nao recebeu carga nova neste periodo: ninguem emitiu plano nele. A
   *  ocupacao e o gap acima medem a AUSENCIA de plano, nao o plano — entao nao se exibem. */
  semPlanoEmitido?: boolean;
  /** As duas parcelas que originam o gap e a ocupação, para abrir no subnível: dias de
   * fábrica que a carga pede e dias que o calendário oferece, ambos acumulados. */
  necAcumPlano?: number;
  dispAcumPlano?: number;
  /** LIEBE MOVE — marca nova, ainda SEM plano e sem lote no ERP. Entra como carga extra
   * simulada por cima do plano que existe, só para responder se a fábrica comporta.
   * `movePecas` é a previsão de venda do mês pelo estudo; `moveDias` o que ela consome de
   * fábrica nesse mês, ao `moveMinPeca` escolhido na tela. */
  movePecas?: number;
  moveDias?: number;
  /** Tendência de queda da venda da Liebe neste mês (0,11 = −11%). NÃO descontada: a
   *  venda segue com o valor de hoje e o gráfico desenha a seta até onde ela pode cair
   *  ((demanda + demandaEl) × queda). Ausente = mês sem queda. */
  quedaVenda?: number;
  moveMinPeca?: number;
  /** Os mesmos necessários/gap/ocupação ACUMULADOS, agora COM a Move somada. Indefinidos
   * nos meses sem período de plano, onde não há leitura acumulada a que somar. */
  necAcumMove?: number;
  gapAcumMove?: number;
  ocupAcumMove?: number;
  capacidadePecas: number;
  diasNecessarios: number;
  diasDisponiveis: number;
  /** Baixa de carteira pendente prevista para o mês, pela agenda do ERP. */
  pendenteBaixa?: number;
  /** Saldo de carteira que ainda restaria no fim do mês, se a agenda se cumprir. */
  pendenteSaldo?: number;
  /** Mês com plano real já lançado: entra como piso, o plano nunca é cortado abaixo dele. */
  travado?: boolean;
  /** Mês em curso: já está rodando, então nem o piso sobe — vale o plano como está. */
  mesCorrente?: boolean;
  /** PLANO QUE AINDA NAO EXISTE, estimado.
   *
   *  Mes sem lote lancado aparecia sem plano nenhum — e o PCP nao tem como enxergar o que
   *  vai ter de produzir no ano. Isto e a necessidade por SKU calculada pela politica de
   *  estoque contra a projecao de venda (que sai do mesmo mes do ano anterior), somada a
   *  edicao limitada. E estimativa declarada, nao compromisso: so aparece onde nao ha plano
   *  de verdade, e sempre marcada como prevista.
   *
   *  Inclui EDICAO LIMITADA, que a Sugestao de Plano nunca emite (ela filtra PERMANENTE e
   *  PERMANENTE COR NOVA). Sao 1.318 SKUs, 44% da matriz — sem eles a previsao do plano
   *  ficaria menor que a carga que a propria tela ja conta na capacidade. */
  planoPrevisto?: number;
  /** PLANO DE EDICAO LIMITADA = a projecao de venda dela no mes, e so isso.
   *
   *  EL nasce e morre na estacao: nao se repoe, entao nao ha cobertura a calcular. O que a
   *  fabrica precisa produzir e o que vai vender. Decisao do PCP em 05/11/2026, depois de
   *  constatar que a Sugestao de Plano filtra PERMANENTE e PERMANENTE COR NOVA e portanto
   *  nunca emitiu uma peca de EL — 1.318 SKUs, 44% da matriz.
   *
   *  Entra SOMADO ao plano do mes, tenha ele lote lancado ou nao: a carga de EL ja contava
   *  na capacidade desta tela, e era so o plano que a ignorava. */
  planoEl?: number;
  /** Mes 1-12, para casar a linha com o periodo do plano sem reparsear o rotulo. */
  mesNumero?: number;
  /** Peças JA EM PROCESSO que terminam neste mês (pelo período do lote em que estão).
   *  Entram no disponível como produção: já foram cortadas, mas ainda não viraram estoque.
   *  Disjuntas do `producao` — o plano da matriz é necessidade, e a necessidade já desconta
   *  o que está em processo. Medido em 04/11/2026: 82.059 em MA e 17.064 em PX. */
  emProcessoMes?: number;
};

type Props = {
  meses: MesCapacidadeVenda[];
  /** Estoque físico (estoque + processo) na abertura do horizonte, sem abater pendentes. */
  aberturaEstoque: number;
  pedidosPendentes: number;
  /** Disponível de HOJE, pela conta do painel: estoque − pendente por SKU, só os positivos.
   *  É de onde a linha do Disponível parte. Calculado, nunca constante. */
  disponivelAtual?: number;
  /** Peças já em processo hoje; somadas apenas na exibição da produção do mês corrente. */
  emProcessoAtual: number;
  /** Referencia de estoque disponivel no fim do horizonte. So leitura: nao limita o plano. */
  metaEstoqueFinal?: number;
  /** Teto de estoque disponivel definido pela diretoria. Acima dele o periodo fica vermelho. */
  tetoDisponivel?: number;
  /** O mesmo teto aberto por curva. Soma 220.000, o teto do conjunto. */
  tetoPorCurva?: Record<'A' | 'B' | 'C' | 'D', number>;
  /** Teto de ocupacao (0-1). Limita o plano nos dois modos de nivelamento. */
  limiteOcupacao?: number;
  /** Capacidade diária da fábrica hoje, só para exibição. */
  capacidadeDiariaAtual?: number;
  /** Crescimento da fabrica ao ano (0-1). A pagina recompoe a projecao; aqui so o seletor. */
  cenarioFabrica?: number;
  onCenarioFabrica?: (c: number) => void;
  /** Controles da página, reunidos no modal de configurações. */
  controles?: ReactNode;
  /** Tendência aplicada à projeção de venda, exibida na faixa Venda do gráfico. */
  tendenciaVenda?: ReactNode;
  /** Meta de eficiência e férias, mantidas à vista no cabeçalho. */
  controlesRapidos?: ReactNode;
  /** Ações de cenário e calendário, reunidas no mesmo modal. */
  controleCabecalho?: ReactNode;
  /** Leitura de OUTRO dia, para marcar o que mudou. Casa pelo rótulo do mês, nunca pela
   *  posição: o horizonte rola e comparar por índice poria dezembro contra novembro. */
  mesesComparacao?: MesCapacidadeVenda[];
  /** Carga extra (Move, edicao limitada, previsto) que a tela mandou para as rotas, em
   *  minutos. Fica VISIVEL no cabecalho porque o sintoma de ela nao chegar — as duas
   *  tabelas divergindo — e indistinguivel de erro de conta. */
  cargaExtraMin?: number;
  /** Estoque fisico da LIEBE que fica FORA do recorte planejavel (EM LINHA + NOVA COLECAO).
   *
   *  Medido em 06/11/2026: 27.835 pecas, quase todas em EM LINHA NAO COMPRAR MP e
   *  OPORTUNIDADE ATE 1 ANO. Elas existem no armazem e a linha de estoque fisico tem que
   *  mostra-las — quem le aquela linha quer o armazem inteiro, nao o recorte do plano.
   *
   *  Entra como parcela FIXA, igual em todos os meses: produto sem plano e sem projecao nao
   *  tem como caminhar por `+ producao - venda`, porque os dois termos sao zero para ele.
   *  Desce sozinho conforme for vendido, porque a rota le o estoque de hoje a cada carga. */
  estoqueForaDoPlano?: number;
  /** Estoque fisico de hoje, marca LIEBE inteira. Ancora a linha do fisico. */
  estoqueFisicoHoje?: number;
  /** false = o indice mensal nao carregou. Sem ele a capacidade perde a correcao de nivel
   *  e a sazonalidade: sobe ~4,7% e fica igual em todo mes de mesmo numero de dias. A tela
   *  precisa DIZER isso — a falha e silenciosa e vale 100 mil pecas no fim do horizonte. */
  indiceCarregado?: boolean;
  /** Disponivel de HOJE por curva ABC, em pecas. Vira a PROPORCAO que abre a linha do
   *  Disponivel mes a mes — o modelo nao projeta estoque por curva, entao a fatia de hoje
   *  e mantida no horizonte. E premissa declarada, nao medicao. */
  disponivelCurvaHoje?: Record<string, number>;
  /** Avisa a pagina da ocupacao acumulada do PLANO, periodo a periodo, na conta em pecas
   *  desta tela. A Ocupacao por grupo usa isto para fechar com o que esta aqui: ela calcula
   *  em minutos e por familia, e sem um alvo comum as duas nunca batem. */
  onOcupacaoPlano?: (v: (number | null)[]) => void;
  /** O PLANO que o gráfico desenha, mês a mês (a mesma conta de `planoDoMes`), na ordem das
   *  colunas — a primeira é o mês corrente. O Laboratório de capacidade usa isto para falar
   *  do mesmo plano que esta tela, com edição limitada, Move e previsto dentro. */
  onPlanoMes?: (v: number[]) => void;
  /** Como chamar o outro lado na tela ("hoje", "a foto de 05/11"). */
  rotuloComparacao?: string;
  /** PLANO PELA LISTA (19/11/2026): a linha Σ Fábrica da análise principal, mês a mês, na
   *  ordem das colunas. Quando vem, o rótulo do plano passa a ser o dela — ocupação dos
   *  grupos e os dias que o plano empurra — em vez da conta em peças contra a capacidade. */
  leituraLista?: { ocupacao: number | null; empurraPc: number; empurraDias: number; ociosaDias: number }[];
};

// Cobertura PADRAO da carteira, em dias de venda. O medido na carteira de hoje da ~40
// dias, mas ali tem atraso embutido; 25 e o prazo que a expedicao pratica, e e esse que
// vale como politica. O medido continua visivel na faixa de Ajustes, para conferencia.
const CARTEIRA_DIAS_PADRAO = 25;




function fmt(v: number) {
  return Math.round(v || 0).toLocaleString('pt-BR');
}

function pct(v: number) {
  return `${Math.round(v * 100)}%`;
}

export default function CapacidadeVsVenda({
  meses,
  aberturaEstoque,
  pedidosPendentes,
  disponivelAtual,
  emProcessoAtual,
  metaEstoqueFinal = 100000,
  tetoDisponivel = 220000,
  // Limites por curva passados pela diretoria em 11/11/2026, em meses de cobertura e em
  // pecas: A 0,70 mes · B 2 · C 3 · D 4. Em pecas a lista veio 87.000 / 86.300 / 30.000 /
  // 14.000 = 217.300, e o PCP fechou nos 220.000 do conjunto pondo os 2.700 que faltavam
  // na curva A e trocando A e B de lugar.
  tetoPorCurva = { A: 89000, B: 87000, C: 30000, D: 14000 },
  limiteOcupacao = 0.9,
  capacidadeDiariaAtual,
  cenarioFabrica,
  onCenarioFabrica,
  controles,
  tendenciaVenda,
  controlesRapidos,
  controleCabecalho,
  mesesComparacao,
  cargaExtraMin,
  estoqueForaDoPlano = 0,
  estoqueFisicoHoje = 0,
  indiceCarregado = true,
  disponivelCurvaHoje,
  onOcupacaoPlano,
  onPlanoMes,
  rotuloComparacao = 'hoje',
  leituraLista,
}: Props) {
  // Tres leituras, nao duas: o plano como esta, o nivelado com teto no MES e o nivelado com
  // teto no ACUMULADO. Os dois nivelamentos respondem a perguntas diferentes — "nenhum mes
  // passa de 90%" e "a fabrica no conjunto nao passa de 90%" — e com os meses reais ja em
  // 95% eles dao planos bem distintos, entao os dois ficam disponiveis no botao.
  // ABRE NO TETO NO MES — que e como esta tela sempre abriu, ate 09/10/2026.
  //
  // O commit e74d81f trocou o default de 'mes' para 'capacidade' ao introduzir os tres
  // pilares. "Capacidade cheia" produz o teto da fabrica TODO mes, entao o disponivel so
  // cresce: terminava o horizonte em 499.204 — cinco meses de cobertura numa casa que gira
  // em menos de um. Nao era erro de conta; era a resposta honesta de uma pergunta que
  // ninguem fazia ("quanto a fabrica aguentaria se rodasse cheia o ano inteiro").
  //
  // O print que o PCP guardou de outubro — o estado em que ele confiava — tem no cabecalho
  // "Ocupacao acumulada ao fim: 97% · teto no mes", e terminava em 287.593 de disponivel. A
  // diferenca para os 499.204 e quase toda o modo: 10% da capacidade de cada mes, ~160 mil
  // pecas, em 14 meses, dao ~224 mil — contra os 211.611 medidos entre os dois prints.
  //
  // Capacidade cheia e Plano atual continuam no botao: o primeiro como teto teorico, o
  // segundo para ver o disponivel se sair exatamente o plano lancado, sem nivelar nada.
  const [modo, setModo] = useState<'capacidade' | 'atual' | 'mes' | 'acumulado' | 'cobertura'>('capacidade');
  const nivelar = modo !== 'atual';
  // Teto de ocupacao efetivo do modo. "capacidade" roda a fabrica cheia: o que ela aguenta
  // e o que entra no estoque, que e a leitura dos tres pilares.
  // 'cobertura' tambem roda a fabrica cheia; o que a segura nao e ocupacao, e estoque.
  const tetoDoModo = modo === 'capacidade' || modo === 'cobertura' ? 1 : limiteOcupacao;
  // O teto de ESTOQUE so existe no modo que foi feito para ele. Pendurá-lo no "Capacidade
  // cheia" tornava aquele modo uma mentira: a pergunta dele e "e se a fabrica rodar no
  // limite", e a resposta nao pode vir com a fabrica freada por politica de estoque.
  const limitarPorCobertura = modo === 'cobertura';
  // Niveis abertos na tabela. Ausente = aberto; so o `false` explicito fecha, para um nivel
  // novo nascer visivel sem precisar vir cadastrado aqui. O comparativo da divida fixa
  // nasce fechado: e referencia de conferencia, nao leitura do dia a dia.
  // Tudo nasce RECOLHIDO. A tabela abre nas sete linhas de topo, que e a leitura de
  // decisao; os niveis sao para auditar de onde veio o numero, e quem precisa deles abre na
  // seta. Ausente = aberto, entao todo pai expansivel precisa estar listado aqui.
  const [abertos, setAbertos] = useState<Record<string, boolean>>({
    venda: false,
    'venda-perm': false,
    'venda-el': false,
    plano: false,
    move: false,
    pendente: false,
    disponivel: false,
    info: false,
  });
  // Cobertura da carteira, em DIAS de venda — e assim que a operacao pensa o prazo de
  // expedicao. Abre no padrao da casa, nao no medido: o medido e o retrato de hoje, que
  // inclui atraso, e nao a politica.
  const [diasCarteira, setDiasCarteira] = useState<number>(CARTEIRA_DIAS_PADRAO);
  // Cobertura maxima de estoque, em meses de venda futura. Dois meses e o patamar que a
  // propria politica de cobertura por curva pratica (A 0,8x ate D 3,0x). E ajustavel: quem
  // conhece a politica e a operacao, nao o codigo.
  const [coberturaMaxMeses, setCoberturaMaxMeses] = useState<number>(2);
  // A faixa de ajustes nasce fechada: o relatorio abre na leitura, nao na configuracao.
  const [mostrarAjustes, setMostrarAjustes] = useState(false);
  const [analiseAberta, setAnaliseAberta] = useState(false);
  const botaoAjustesRef = useRef<HTMLButtonElement>(null);
  const botaoFecharRef = useRef<HTMLButtonElement>(null);
  const dialogoAjustesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mostrarAjustes) return;
    botaoFecharRef.current?.focus();
    const navegarDialogo = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setMostrarAjustes(false); return; }
      if (e.key !== 'Tab') return;
      const elementos = dialogoAjustesRef.current?.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), select:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'
      );
      if (!elementos?.length) return;
      const primeiro = elementos[0];
      const ultimo = elementos[elementos.length - 1];
      if (e.shiftKey && document.activeElement === primeiro) { e.preventDefault(); ultimo.focus(); }
      else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro.focus(); }
    };
    document.addEventListener('keydown', navegarDialogo);
    return () => { document.removeEventListener('keydown', navegarDialogo); botaoAjustesRef.current?.focus(); };
  }, [mostrarAjustes]);
  // Abre em 'isolado' (cada faixa com sua escala), a leitura pedida pela operacao. A
  // altura entre faixas nao compara quantidades — a legenda do botao avisa isso.
  const [modoGrafico, setModoGrafico] = useState<'isolado' | 'comparado'>('isolado');

  if (!meses.length) return null;

  // Trajetoria de estoque fisico para uma serie de producao qualquer. Sempre recalculada
  // aqui, nunca recebida pronta: assim o plano real, o simulado e o nivelado caminham todos
  // da mesma abertura e ficam comparaveis.
  // A demanda do mes e a soma das continuidades. Elas aparecem separadas na tabela, mas o
  // estoque nao distingue: quem sai, sai.
  //
  // A LIEBE MOVE entra aqui quando a simulacao esta ligada. A primeira versao desta tela
  // somava a Move so nos DIAS, deixando projecao e plano intactos — e isso produzia uma
  // tabela incoerente: a ocupacao subia sem que peca nenhuma aparecesse em lugar nenhum. A
  // Move e marca da casa, vai ser vendida e vai ser produzida, entao ela e demanda como
  // qualquer outra. Funil unico de proposito: a projecao, a trajetoria de estoque, a
  // carteira projetada e o grafico leem todos daqui, e assim nao ha como uma delas ficar
  // para tras.
  const demandaTotal = (m: MesCapacidadeVenda) =>
    m.demanda + Number(m.demandaEl || 0) + Number(m.movePecas || 0);
  const trajetoria = (producoes: number[]) => {
    let saldo = aberturaEstoque;
    return producoes.map((p, i) => {
      saldo += p - demandaTotal(meses[i]);
      return saldo;
    });
  };

  // Nivelamento: mes com plano real fica como esta — ja foi lancado no sistema, nao se
  // nivela nem se corta. Os demais sobem ate o teto de ocupacao. Produzir cedo e o ponto: o
  // estoque sobe no miolo do ano e sustenta os meses em que a venda passa da capacidade.
  //
  // Pecas por dia do mes: o mix de costura dele. Com isto da para ir e voltar entre pecas e
  // dias, que e a moeda em que o teto e escrito. Mes sem plano cai no mix da capacidade.
  const pecasPorDia = (m: MesCapacidadeVenda) => {
    if (m.diasNecessarios > 0 && m.producao > 0) return m.producao / m.diasNecessarios;
    return m.diasDisponiveis > 0 ? m.capacidadePecas / m.diasDisponiveis : 0;
  };
  // CARTEIRA PENDENTE PROJETADA.
  //
  // A agenda do ERP so enxerga pedido JA colocado, entao ela se esgota poucos meses a
  // frente. Ler isso como "a carteira acaba" seria dizer que a fabrica para de receber
  // pedido — e nao e o que acontece: vende-se e fatura-se o tempo todo, no ritmo da
  // expedicao. Sempre existe um livro de pedidos em aberto.
  //
  // Entao a carteira vira uma COBERTURA: quantos meses de venda futura ela representa. O
  // tamanho sai da carteira de hoje — ela e o retrato real do que a operacao carrega — e
  // daí acompanha a curva de venda. Em mes de pico o livro incha, em mes fraco encolhe.
  // Usa a media dos 3 meses seguintes porque e nesse prazo que a agenda do ERP distribui as
  // entregas de hoje; so o mes seguinte deixaria a linha pulando a cada vale da projecao.
  //
  // NO FIM DO HORIZONTE NAO EXISTE "proximos 3 meses", e a janela ia encolhendo: dois meses
  // no antepenultimo, um no penultimo, e no ultimo ela caia no PROPRIO mes. Como o
  // horizonte termina em dezembro — vale de venda —, o teto de estoque do ultimo mes virava
  // 2 x 87.056 = 174.112, o menor numero do ano, justo onde nao ha dado para medir. A
  // producao batia nesse teto e a sobra zerava: nao por decisao de plano, mas porque a
  // janela tinha acabado.
  //
  // Entao a janela sempre fecha TRES meses: o que falta para frente se completa para tras.
  // No ultimo mes isso vira a media do ultimo trimestre, que e uma base de verdade, em vez
  // de um mes solto. A carteira projetada le daqui tambem e para de afunilar no fim.
  const mediaProximos = (i: number) => {
    const frente = meses.slice(i + 1, i + 4);
    const faltam = 3 - frente.length;
    const base = faltam > 0
      ? [...meses.slice(Math.max(0, i + 1 - faltam), i + 1), ...frente]
      : frente;
    if (!base.length) return demandaTotal(meses[i]);
    return base.reduce((s, m) => s + demandaTotal(m), 0) / base.length;
  };
  // O tamanho sai da carteira de hoje, mas e so o ponto de partida: quem conhece o prazo
  // real de expedicao e a operacao, entao a cobertura e editavel na tela.
  const baseCarteira = mediaProximos(0);
  const diasMedidos = baseCarteira > 0 ? Math.round((pedidosPendentes / baseCarteira) * 30) : 0;
  const diasEfetivos = diasCarteira;
  const coberturaCarteira = diasEfetivos / 30;
  const carteiraProjetada = meses.map((_, i) => coberturaCarteira * mediaProximos(i));

  // DISPONIVEL DE HOJE — a partida de tudo que fala de disponivel nesta tela.
  //
  // Vem CALCULADO da matriz, pela mesma conta do painel principal: por SKU, estoque menos
  // pedido pendente, somando so quem esta positivo (quem esta negativo nao empresta saldo
  // para quem sobra). Mede 192.035 em 04/11/2026.
  //
  // Antes havia uma constante `REFERENCIA_OUTUBRO_2026 = 192541` chumbada aqui — era esta
  // mesma conta, congelada em outubro — e ela valia so enquanto o primeiro mes fosse out/26.
  // Quando o mes virou, a tela caiu no `estoque fisico - carteira projetada`, que e outra
  // regua: parte do fisico (estoque + processo) e desconta uma carteira ESTIMADA em dias de
  // venda, nao o pedido pendente real. Era de onde vinham os 600 mil de disponivel.
  //
  // Esta e a UNICA partida: o nivelamento por cobertura, a serie da tabela e a cobertura em
  // meses do rodape leem todos daqui. Tres lugares liam o fisico por conta propria e
  // discordavam entre si.
  const disponivelHoje = Number(disponivelAtual || 0) > 0
    ? Number(disponivelAtual)
    : aberturaEstoque - carteiraProjetada[0];

  const producaoAtual = meses.map((m) => m.producao);
  const totalAtual = producaoAtual.reduce((s, p) => s + p, 0);
  const estoqueAtual = trajetoria(producaoAtual);

  // Todo mes livre roda NO TETO. A meta de estoque final e so referencia na leitura, nao
  // trava a distribuicao: segurar os ultimos meses para cair exatamente nos 100 mil deixava
  // dezembro ocioso de proposito, e terminar com um pouco mais de estoque nao e problema.
  //
  // Com `limitarAcumulado`, alem de nenhum mes passar de 90% dos proprios dias, a SOMA de
  // dias necessarios nao pode passar de 90% da soma de dias disponiveis ate ali. Como os
  // meses reais ja entregam o acumulado em 95%, nesse modo os primeiros meses projetados
  // entram abaixo dos 90% deles proprios para puxar a media de volta — e o preco e estoque
  // disponivel menor no fim.
  //
  // TETO DE ESTOQUE. Sem ele, "capacidade cheia" produz capacidade TODO mes, e como a
  // fabrica aguenta ~170 mil/mes contra uma venda de ~122 mil, sobram ~48 mil que viram
  // estoque e nunca param de crescer: em 04/11/2026 a linha chegava a 628.251 de
  // disponivel em dez/27 — CINCO meses de cobertura, numa casa que gira em menos de um.
  // Nao e plano, e aritmetica solta.
  //
  // Entao a producao de um mes LIVRE para quando o disponivel alcanca a cobertura maxima.
  // Mes com plano lancado nao e tocado: ali o plano e piso, e quem decidiu foi o PCP.
  // Alem das pecas, nivelarCom devolve ONDE o teto de estoque mordeu. Sem isso a tabela
  // mostrava "+0" de sobra sem dizer por que: parece buraco de calculo quando e decisao do
  // cenario — estoque no teto, fabrica produzindo o que vende. O numero nao mudou; o que
  // faltava era ele se explicar.
  const nivelarCom = (limitarAcumulado: boolean) => {
    const noTeto: boolean[] = [];
    let necAcum = 0;
    let dispAcum = 0;
    // Mesma abertura que a linha do Disponivel usa, para o teto morder o numero que a
    // tela mostra e nao um parente dele.
    let dispCorrente = disponivelHoje;
    const producoes = meses.map((m, i) => {
      noTeto.push(false);
      dispAcum += m.diasDisponiveis;
      const diasPeloMes = m.diasDisponiveis * tetoDoModo;
      const diasPeloAcumulado = limitarAcumulado
        ? Math.max(0, dispAcum * tetoDoModo - necAcum)
        : Infinity;
      const dias = Math.min(diasPeloMes, diasPeloAcumulado);
      // A CAPACIDADE EM PECAS JA CONTEM O EM-PROCESSO, e isso muda o teto.
      //
      // Ela sai de `pecasCarga = (lote - gerouOP) + processo` dividido pelos dias que essa
      // carga pede: e a saida TOTAL do mes, nao a producao nova. Entao o que cabe de
      // producao nova e a capacidade MENOS o que ja esta na costura — somar os dois era
      // contar as mesmas pecas duas vezes. Em dez/26 isso dava 114.288 de capacidade mais
      // 17.064 de processo, 131.352 de saida num mes que aguenta 114.288.
      //
      // A invariante da tela passa a ser uma so: o que ENTRA no mes nunca passa da
      // capacidade do mes.
      const processoMes = Number(m.emProcessoMes || 0);
      const saidaDoMes = m.capacidadePecas * (dias / (m.diasDisponiveis || 1));
      const peloTeto = Math.max(0, saidaDoMes - processoMes);

      // Mes em curso: ja esta rodando, entao nem o teto o levanta — o que vai sair dele e
      // o plano que esta na rua.
      // Teto em MESES de venda futura: a referencia e a media dos proximos meses, nao um
      // numero fixo, senao o teto aperta na alta e sobra na baixa.
      const tetoEstoque = coberturaMaxMeses * mediaProximos(i);
      const cabeAinda = limitarPorCobertura
        ? Math.max(0, tetoEstoque + demandaTotal(m) - dispCorrente - processoMes)
        : Infinity;
      const registrar = (producao: number) => {
        dispCorrente += producao + processoMes - demandaTotal(m);
        return producao;
      };

      // Mes em curso: vale o plano que esta na rua, mas ele tambem nao fura a capacidade.
      // Novembro pedia 62.158 de plano restante com 82.059 ja na costura: juntos, 144.217
      // de saida contra 130.824 que o mes aguenta. O plano nao e intocavel contra a fisica.
      if (m.mesCorrente) {
        necAcum += m.diasNecessarios;
        return registrar(Math.min(m.producao, peloTeto));
      }
      // Demais meses do plano lancado: o plano e PISO, nao teto. A fabrica puxa trabalho
      // para frente quando sobra capacidade, e faz isso de verdade — em out/2026 ja havia
      // 53 mil pecas do lote de NOVEMBRO em processo. Fixar no plano fazia o disponivel
      // despencar num mes que na pratica nao despenca: novembro mostrava -69 mil de sobra
      // com 134 mil de capacidade ociosa ao lado.
      // O plano e PISO, a capacidade e TETO — e o teto ganha quando os dois brigam. Antes,
      // um plano acima da capacidade era mantido como estava; com o em-processo na conta
      // isso voltaria a furar o mes. Plano que nao cabe nao vira estoque, vira atraso, e e
      // a ocupacao acima de 100% ao lado que conta essa historia.
      if (m.travado) {
        necAcum += dias;
        return registrar(peloTeto);
      }
      // Mes LIVRE. No modo de cobertura o teto de estoque corta o que a capacidade
      // permitiria; nos demais, a capacidade manda sozinha.
      const produzir = Math.min(peloTeto, cabeAinda);
      noTeto[i] = limitarPorCobertura && cabeAinda < peloTeto;
      necAcum += dias * (peloTeto > 0 ? produzir / peloTeto : 0);
      return registrar(produzir);
    });
    return { producoes, noTeto };
  };
  const { producoes: planoNivelado, noTeto: limitadoPorTeto } = nivelarCom(modo === 'acumulado');
  const estoqueNivelado = trajetoria(planoNivelado);
  const totalNivelado = planoNivelado.reduce((s, p) => s + p, 0);

  // As duas ocupacoes saem de DIAS, nao de pecas — e a mesma conta do painel de Capacidade,
  // entao os numeros batem com aquela tela. Em peca nao daria: nos meses reais a carga
  // inclui o que ja esta em processo (120 mil pecas so em outubro), que a fabrica ainda tem
  // de costurar mas que nao entra de novo no estoque. Por isso outubro aparece produzindo
  // 40 mil e ocupando 169% ao mesmo tempo.
  let necVista = 0;
  let dispVista = 0;
  // Acumulado do PLANO COMPLETO (o lote cheio, com o que ja virou OP). Só corre enquanto
  // houver plano lançado — de fevereiro em diante não existe plano, só projeção, então a
  // linha para em janeiro em vez de fingir continuidade.
  let planoDiasAcum = 0;
  let planoDispAcum = 0;
  const linhas = meses.map((m, i) => {
    const producao = nivelar ? planoNivelado[i] : m.producao;
    const estoque = nivelar ? estoqueNivelado[i] : estoqueAtual[i];
    // Dias a partir das pecas, pelo mix do mes: assim a linha exibida e exatamente a conta
    // que o teto usou, inclusive num mes cujo plano atual e zero.
    // Num mes real a carga ja inclui o em-processo, entao os dias nao saem das pecas que
    // entram no estoque: escalam junto com o quanto o plano subiu. Num mes projetado saem
    // do mix do proprio mes.
    const ppd = pecasPorDia(m);
    const diasNovos = m.travado
      ? m.diasNecessarios * (m.producao > 0 ? producao / m.producao : 1)
      : (ppd > 0 ? producao / ppd : 0);
    necVista += diasNovos;
    dispVista += m.diasDisponiveis;
    const temPlano = Number(m.planoCompleto || 0) > 0;
    if (temPlano) {
      planoDiasAcum += Number(m.planoCompletoDias || 0);
      // Mês INTEIRO: o plano completo de outubro ocupou outubro todo, não só os dias que
      // ainda faltam. Medir contra o restante daria 585% e não diria nada.
      planoDispAcum += Number(m.diasDisponiveisMes || m.diasDisponiveis || 0);
    }
    return {
      ...m,
      planoDiasAcum: temPlano ? planoDiasAcum : null,
      planoDispAcum: temPlano ? planoDispAcum : null,

      producao,
      estoque,
      producaoAtual: m.producao,
      carteira: carteiraProjetada[i],
      // A carteira sai UMA vez, contra a posicao de abertura. Abater o saldo de cada mes
      // fazia o disponivel nao andar pela sobra: ele levava junto a variacao da propria
      // carteira, e a tabela deixava de fechar de cima para baixo. O livro de pedidos
      // projetado continua na linha de informativo, como referencia.
      disponivel: estoque - carteiraProjetada[0],
      ocupacao: m.diasDisponiveis > 0 ? diasNovos / m.diasDisponiveis : 0,
      ocupacaoAcum: dispVista > 0 ? necVista / dispVista : 0,
      gapAcum: necVista - dispVista,
    };
  });

  // O QUE MUDOU. Mapa por rotulo de mes: so os meses que existem nos dois lados entram, e
  // os que sairam do horizonte simplesmente nao recebem marca — melhor sem marca do que com
  // uma marca comparando mes errado.
  const compPorMes = new Map((mesesComparacao || []).map((m) => [m.mes, m]));
  const temComparacao = compPorMes.size > 0;
  const ultimo = linhas[linhas.length - 1];
  // Todo mes anda igual: entra o que a fabrica produz, sai a demanda. O primeiro mes deixou
  // de ser excecao — ele usava a capacidade CHEIA em vez da producao, e so enquanto o
  // horizonte comecasse em out/26; com a partida vindo da matriz, a regra passa a ser uma so.
  //
  // O EM-PROCESSO ENTRA COMO PRODUCAO, e isso mudou junto com a partida. Enquanto o
  // disponivel partia do estoque FISICO (`estoque_disponivel` = atual + processo), as 99 mil
  // pecas em processo ja vinham creditadas na abertura e nao podiam entrar de novo. A
  // partida nova e o estoque ATUAL menos o pedido pendente — processo nenhum dentro — entao
  // elas precisam pingar no mes em que terminam, senao somem da conta: novembro abria em
  // 192.035 e fechava em 124.368 porque 82.059 pecas ja cortadas nao apareciam em lugar
  // nenhum.
  // PLANO DO MES, com a edicao limitada dentro. O lote lancado so tem permanente — a
  // Sugestao de Plano filtra PERMANENTE e PERMANENTE COR NOVA — entao a EL entra sempre
  // pela projecao de venda dela, que e o plano dela.
  const planoDoMes = (l: Pick<MesCapacidadeVenda, 'planoCompleto' | 'planoPrevisto' | 'planoEl' | 'planoSimulado'>) => {
    // QUEM JA TEM EDICAO LIMITADA DENTRO E O LOTE DO ERP — e so ele.
    //
    //   lote lancado  -> ja tem EL. O Fagner emite EL direto no ERP: medido na matriz,
    //                    nov/26 tem 11.090 pecas de EL dentro das 65.122 do plano (17%),
    //                    dez/26 tem 44.160 de 98.962 (45%). Somar por cima conta duas vezes.
    //   SIMULACAO     -> NAO tem. Ela sai da Sugestao de Plano, que filtra PERMANENTE e
    //                    PERMANENTE COR NOVA e nunca emitiu uma peca de EL.
    //   sem plano     -> NAO tem, pelo mesmo motivo: o previsto e necessidade de permanente.
    //
    // E por isso que a distincao nao pode ser "tem plano ou nao": tem que ser a ORIGEM dele.
    const emitido = Number(l.planoCompleto || 0);
    if (emitido > 0 && !l.planoSimulado) return emitido;
    const base = emitido > 0 ? emitido : Number(l.planoPrevisto || 0);
    return base + Number(l.planoEl || 0);
  };
  // CARGA (PCP, 25/11/2026): a conta PARTE DO PROCESSO — o que ja virou OP, todo ele, numa
  // coluna propria no inicio, consumido primeiro (vai ser executado antes de janeiro
  // comecar) — e depois o plano PENDENTE de cada mes (lote menos o que ja virou OP). Jan/27
  // carrega so o pendente dele, 122.200. A linha do grafico, a ocupacao e os dias medem ISTO.
  const processoTotal = linhas.reduce((t, l) => t + Number(l.emProcessoMes || 0), 0);
  const cargaDoMes = (l: Pick<MesCapacidadeVenda, 'planoCompleto' | 'planoPrevisto' | 'planoEl' | 'planoSimulado'>, i: number) =>
    planoDoMes(l) + (i === 0 ? processoTotal : 0);
  // OCUPACAO DO PLANO, acumulada, na MESMA base que o grafico desenha.
  //
  // Antes isto vinha da `gap-mensal`, que conhece apenas o plano LANCADO. Depois que a tela
  // passou a desenhar tambem o previsto e a edicao limitada, os dois deixaram de falar do
  // mesmo plano: em 05/11/2026 a capacidade do horizonte era 2.043.680 pecas contra
  // 1.990.903 de plano — 52.777 de folga, uns 6,6 dias a 8.000 pecas/dia —, e o rotulo
  // dizia "-81d". Nao era erro de conta: eram duas contas diferentes no mesmo grafico.
  //
  // Agora sai das PECAS que estao na tela: plano acumulado contra capacidade acumulada, e o
  // gap em dias pela propria produtividade do horizonte (capacidade / dias). Bate com o que
  // qualquer um faz no papel olhando os dois totais das faixas.
  // FONTE UNICA. Cheguei a recalcular isto aqui, em pecas, porque a rota media so o plano
  // emitido e divergia do que a tela desenha. Aquilo trocou um problema por outro: a rota
  // conta MINUTOS com o tempo real de cada SKU e o em-processo; a conta em pecas usava um
  // min/peca medio e o lote cheio, incluindo o que ja virou OP. Duas definicoes de carga,
  // duas de plano, e a Ocupacao por grupo — que le a rota — continuava sem bater.
  //
  // Agora a rota recebe a carga que falta (Move, edicao limitada e previsto) pelo parametro
  // `extra`, entao ela conhece o plano INTEIRO. Volta a ser a unica fonte, e as tres
  // leituras — grafico, tabela e Ocupacao por grupo — saem do mesmo numero.
  // EM PECAS, contra os dois totais que estao na propria tela.
  //
  // Ja tentei duas vezes ler isto da `gap-mensal` e as duas deram errado, por motivos
  // diferentes: ela nao conhece a carga extra (Move, edicao limitada, previsto) e a chamada
  // que alimenta esta tela nao manda o `lote_id`, entao perde as simulacoes de jul a dez/27
  // inteiras. O resultado foi 74% onde a conta da tela da 90%.
  //
  // A conta em pecas tem uma virtude que a outra nao tem: QUALQUER UM CONFERE. Os dois
  // totais estao desenhados ao lado das faixas — 1.807.519 de plano sobre 2.018.304 de
  // capacidade da 89,6%. Precisao em minutos com tempo por SKU e melhor na teoria e inutil
  // se o numero nao se explica para quem le.
  const planoAcumAte = (i: number) => linhas.slice(0, i + 1).reduce((t, l, k) => t + cargaDoMes(l, k), 0);
  const capacidadeAcumAte = (i: number) => linhas.slice(0, i + 1).reduce((t, l) => t + Number(l.capacidadePecas || 0), 0);
  const diasAcumAte = (i: number) => linhas.slice(0, i + 1).reduce((t, l) => t + Number(l.diasDisponiveis || 0), 0);
  const ocupPlanoAcum = (i: number) => {
    const cap = capacidadeAcumAte(i);
    return cap > 0 ? planoAcumAte(i) / cap : null;
  };
  const gapPlanoDias = (i: number) => {
    const dias = diasAcumAte(i);
    const cap = capacidadeAcumAte(i);
    if (!(dias > 0) || !(cap > 0)) return null;
    // A sobra de pecas vira dias pela produtividade do proprio horizonte.
    return (planoAcumAte(i) - cap) / (cap / dias);
  };
  const entraNoMes = (l: typeof linhas[number]) => l.producao + Number(l.emProcessoMes || 0);
  const sobraTabela = (l: typeof linhas[number]) => entraNoMes(l) - demandaTotal(l);
  // Disponivel de ABERTURA do horizonte. Estava escrito duas vezes (aqui e no
  // `disponivelPlano` abaixo); virou const para as duas series partirem do mesmo ponto, e
  // porque a razao do estoque fisico precisa dele tambem.
  const disponivelAbertura = disponivelHoje;
  // A PRIMEIRA COLUNA E HOJE, nao o fim do mes corrente.
  //
  // Ela ja somou a sobra do mes em curso e mostrava 174.170 onde o card diz 186.110 — duas
  // leituras do mesmo dia na mesma tela. Agora o mes corrente entra com o valor de hoje e a
  // sobra passa a contar a partir da coluna seguinte.
  const disponivelTabela = linhas.reduce<number[]>((valores, l, i) => {
    if (i === 0) {
      valores.push(disponivelAbertura);
      return valores;
    }
    valores.push(valores[i - 1] + sobraTabela(l));
    return valores;
  }, []);
  // DISPONIVEL PELO PLANO.
  //
  // A linha `Disponível fim do mês` responde "e se a fabrica rodar cheia": nos meses livres
  // ela produz ate o teto, e o plano lancado entra so como piso. So que o plano REAL e bem
  // menor que a capacidade — novembro tem 134.835 de capacidade contra 60.390 de plano — e
  // esse buraco so se fecha se a fabrica puxar trabalho para frente. Esta linha mostra o
  // outro lado: o disponivel se sair exatamente o que esta lancado, nada alem.
  //
  // Mesma base e mesma demanda da linha de cima; a UNICA troca e capacidade -> plano.
  // Assim a diferenca entre as duas linhas e exatamente o quanto se depende de puxar.
  //
  // So o plano RESTANTE entra: o que ja virou OP esta em processo e ja esta contado no
  // estoque de abertura. No mes em curso soma-se o em-processo, que e o que ainda vai
  // pingar. Para em janeiro — de fevereiro em diante nao existe plano, so projecao.
  const disponivelPlano = linhas.reduce<(number | null)[]>((valores, l, i) => {
    if (!l.planoCompleto) {
      valores.push(null);
      return valores;
    }
    const anterior = i === 0 ? disponivelAbertura : (valores[i - 1] ?? disponivelTabela[i - 1]);
    const entra = l.producaoAtual + Number(l.emProcessoMes || 0);
    valores.push(anterior + entra - demandaTotal(l));
    return valores;
  }, []);
  // ESTOQUE FISICO PREVISTO — a trajetoria do estoque, nao um multiplo do disponivel.
  //
  // Esta linha ja foi `disponivel x razao fisico/disponivel de hoje`, uma premissa, porque
  // as duas series andavam em reguas diferentes e discordavam entre si. Nao andam mais: com
  // a partida do disponivel vinda da matriz, as duas se movem pelo MESMO evento, e a unica
  // diferenca e o ponto de onde saem e o em-processo.
  //
  //   fisico      = estoque + processo        anda por  producao - demanda
  //   disponivel  = estoque - pendente        anda por  producao + processo - demanda
  //
  // O processo aparece no disponivel e nao no fisico porque no fisico ele JA ESTA contado:
  // peca que sai da costura nao muda o fisico, so muda de prateleira. Manter a razao fixa
  // fazia o fisico subir junto com essa conversao e contar as mesmas pecas duas vezes — em
  // nov/26 daria 462 mil quando a conta do estoque da 363 mil.
  //
  // Por isso a serie agora e `l.estoque` direto, que e a trajetoria que o nivelamento ja
  // usa. Uma regua so para as duas linhas, e nenhuma premissa no meio.
  // O FISICO COMECA NO FISICO DE HOJE.
  //
  // `l.estoque` nao e estoque fisico: e uma posicao projetada por SKU — parte de
  // `estoque_disponivel` (que ja soma o em-processo), tira os pendentes, soma os planos de
  // MA a QT e tira a venda projetada ate dezembro. Somar a parcela de fora em cima disso
  // dava 337.575 em nov/26 quando o armazem tinha 353.553: a soma estava certa, a base nao
  // era fisica.
  //
  // Agora a serie e ancorada no fisico medido hoje (`/api/capacidade/estoque-liebe`,
  // marca LIEBE inteira) e dai caminha com os MESMOS degraus mes a mes da projecao. Sem a
  // medida carregada, cai no comportamento antigo — melhor a trajetoria velha do que
  // nenhuma linha.
  // A REGUA E A MESMA DO DISPONIVEL: as duas linhas saem de HOJE e andam pelo mesmo evento
  // (o que entra menos o que sai, mes a mes). A unica diferenca entre elas e a carteira.
  //
  // Ancorar so o fisico em hoje, como fiz antes, punha as duas em reguas diferentes: a
  // coluna nov/26 e o FIM de novembro, entao o disponivel ja mostrava 174.170 (186.110 de
  // hoje menos a sobra do mes) enquanto o fisico mostrava 353.381, que e hoje. Agora os
  // dois andam juntos.
  const ancora = Number(estoqueFisicoHoje || 0);
  const fisicoPrevisto = linhas.map((l, i) => (ancora > 0
    ? ancora + (disponivelTabela[i] - disponivelTabela[0])
    : Number(l.estoque || 0) + Number(estoqueForaDoPlano || 0)));
  // TENDENCIA DE QUEDA (PCP, 24/11/2026): se a venda cair e o plano ficar igual, o que nao
  // vendeu fica no estoque. A diferenca ACUMULA mes a mes e continua depois que a queda
  // acaba — o disponivel e o fisico sobem pelo mesmo valor (a carteira nao muda). Premissa:
  // producao igual; o plano nao reage a queda.
  const quedaAcum = linhas.reduce<number[]>((acc, l, i) => {
    const q = Number(l.quedaVenda || 0);
    const cai = i > 0 && q > 0 ? (Number(l.demanda || 0) + Number(l.demandaEl || 0)) * q : 0;
    acc.push((i > 0 ? acc[i - 1] : 0) + cai);
    return acc;
  }, []);
  const temQueda = quedaAcum.some((v) => v >= 1);
  const pctQueda = Number(linhas.find((l) => Number(l.quedaVenda || 0) > 0)?.quedaVenda || 0);
  const rotuloQueda = `com a queda de −${(pctQueda * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% na venda`;
  const celulaQueda = (base: number, i: number) => (quedaAcum[i] >= 1 ? (
    <span className="tabular-nums" title={`${fmt(base)} hoje + ${fmt(quedaAcum[i])} que deixam de ser vendidas até aqui = ${fmt(base + quedaAcum[i])}. Plano igual: o que não vende fica no estoque.`}>
      <span className="font-semibold text-red-700">{fmt(base + quedaAcum[i])}</span>
      <div className="text-[10px] text-red-500">+{fmt(quedaAcum[i])}</div>
    </span>
  ) : <span className="text-gray-300">·</span>);

  // Publica a leitura para a tabela de baixo. Em efeito, nao no render, para nao avisar o
  // pai no meio da renderizacao dele.
  const ocupPlanoSerie = linhas.map((_, i) => ocupPlanoAcum(i));
  const ocupPlanoChave = ocupPlanoSerie.map((v) => (v === null ? '' : v.toFixed(4))).join('|');
  useEffect(() => {
    onOcupacaoPlano?.(ocupPlanoSerie);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [ocupPlanoChave]);
  const planoSerie = linhas.map((l, i) => Math.round(cargaDoMes(l, i)));
  const planoChave = planoSerie.join('|');
  useEffect(() => {
    onPlanoMes?.(planoSerie);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [planoChave]);

  // Fatia de cada curva no disponivel de HOJE. Se a soma for zero (curva nao carregou), as
  // sublinhas somem em vez de mostrar divisao por zero.
  const CURVAS = ['A', 'B', 'C', 'D'] as const;
  const totalCurvaHoje = CURVAS.reduce((t, c) => t + Number(disponivelCurvaHoje?.[c] || 0), 0);
  const fatiaCurva = (c: string) => (totalCurvaHoje > 0 ? Number(disponivelCurvaHoje?.[c] || 0) / totalCurvaHoje : 0);

  const desvioMeta = disponivelTabela[disponivelTabela.length - 1] - metaEstoqueFinal;
  const menorDisponivel = Math.min(...disponivelTabela);
  // PICO E VALE do disponivel, para marcar no grafico. O olho acha o pico sozinho numa
  // curva de catorze pontos, mas o VALE e o que decide — e ele costuma cair no meio, onde
  // a linha esta mais achatada e ninguem repara. Indices, nao valores: dois meses com o
  // mesmo numero pintariam os dois, e aqui interessa UM de cada.
  const iMenorDisponivel = disponivelTabela.indexOf(menorDisponivel);
  const iMaiorDisponivel = disponivelTabela.indexOf(Math.max(...disponivelTabela));
  // TETO DE ESTOQUE DISPONIVEL, definido pela diretoria em 11/11/2026: 220.000 pecas, que
  // nao se pode ultrapassar. Com um teto declarado, o pico do horizonte deixa de ser
  // noticia boa — o que interessa e QUANDO a linha passa dele. Por isso o verde do pico sai
  // e o vermelho passa a marcar estouro; o vale fica roxo, a cor da propria serie, porque
  // estoque baixo nao e o risco que esta regra governa.
  const tetoEstoque = Number(tetoDisponivel || 0);
  const estouraTeto = (i: number) => tetoEstoque > 0 && disponivelTabela[i] > tetoEstoque;
  const periodosEstourados = disponivelTabela
    .map((v, i) => (tetoEstoque > 0 && v > tetoEstoque ? i : -1))
    .filter((i) => i >= 0);
  const primeiroProjetado = linhas.findIndex((l) => !l.travado);

  // As tres curvas sao os tres pilares: o que sai (venda), o que entra (capacidade) e o
  // saldo que resulta (disponivel). O disponivel pode ficar negativo, entao o eixo precisa
  // descer abaixo de zero — e so nesse caso a linha do zero aparece.
  // O plano completo vale `null` de fevereiro em diante — ali nao existe plano lancado, so
  // projecao — e tudo que consome a serie precisa pular esses pontos, em vez de desenhar
  // uma queda para zero que nao aconteceu.
  // A ordem aqui e a ordem das FAIXAS, de cima para baixo. O plano fica entre a venda e a
  // capacidade de proposito: a leitura e "quanto vai sair, quanto esta lancado, quanto a
  // fabrica aguenta" — o plano e a ponte entre os dois, e ler isso exige os tres juntos.
  const SERIE_NOMES = ['Venda', 'Plano', 'Capacidade', 'Disponível']; // 'Plano' = carga: processo + pendente
  const SERIE_COR = ['#f59e0b', '#7c3aed', '#94a3b8', '#4f46e5'];
  const SERIE_COR_TEXTO = ['#b45309', '#6d28d9', '#64748b', '#4f46e5'];
  const serie = (l: typeof linhas[number], i: number): (number | null)[] => [
    demandaTotal(l),
    cargaDoMes(l, i) > 0 ? cargaDoMes(l, i) : null,
    l.capacidadePecas,
    disponivelTabela[i],
  ];
  // Pelo NOME, nao pelo numero: os `caminho(1)`, `caminho(3)` espalhados pelo SVG ja
  // apontavam para a serie errada so de reordenar a lista acima.
  const iVenda = SERIE_NOMES.indexOf('Venda');
  const iPlano = SERIE_NOMES.indexOf('Plano');
  const iCapacidade = SERIE_NOMES.indexOf('Capacidade');
  const iDisponivel = SERIE_NOMES.indexOf('Disponível');
  const valores = linhas.flatMap(serie).filter((v): v is number => v !== null);
  const teto = Math.max(...valores, 1);
  const piso = Math.min(...valores, 0);
  // O SVG escala por largura, entao TUDO aqui e relativo a W: um texto de 12 unidades num
  // viewBox de 880 renderiza enorme numa tela larga. Alargar o viewBox para 1200 e achatar
  // a altura encolhe a fonte e deita o grafico de uma vez so, sem mexer em cada tamanho.
  // O T maior abre espaco para o rotulo da capacidade acima da linha tracejada.
  // Calha da esquerda. Era 80 e so precisava caber o nome da faixa; o TOTAL que entrou
  // embaixo dele e um numero de seis digitos em monoespacada, e o rotulo do primeiro ponto
  // e centrado em x(0) = L — ele invadia a calha e cobria o total ("302.128" em cima de
  // "336.740"). 120 da folga para os dois sem apertar o grafico, que tem 1200 de largura.
  const L = 120;
  const R = 20;
  const T = 28;
  const B = 32;
  const W = 1200;
  // 400 era a altura de quando cada ponto escrevia UM numero. Com a segunda linha de
  // rotulo (ocupacao e gap no Plano, dias na Capacidade, fisico no Disponivel) a faixa de
  // 85 ficou apertada: o texto encostava no proprio marcador. Em 560 cada faixa tem 125, e
  // o `faixaInset` abaixo ainda reserva margem para os dois rotulos.
  const H = modoGrafico === 'isolado' ? 560 : 280;
  // Escala arredondada para cima, para a linha de topo cair num numero redondo.
  const passo = Math.pow(10, Math.floor(Math.log10(Math.max(teto, -piso)))) / 2;
  const escalaTopo = Math.ceil(teto / passo) * passo;
  const escalaPiso = Math.floor(piso / passo) * passo;
  const amplitude = escalaTopo - escalaPiso || 1;
  const marcas = [0, 0.25, 0.5, 0.75, 1].map((f) => escalaPiso + amplitude * f);
  const x = (i: number) => L + ((W - L - R) * i) / Math.max(1, linhas.length - 1);
  const y = (v: number) => T + (H - T - B) * (1 - (v - escalaPiso) / amplitude);
  const faixaAltura = (H - T - B) / 4;
  // Referencias do mes em curso: so existem no mes corrente e so na faixa da Venda.
  // Venda ja realizada no mes em curso, e como o mes vai FECHAR (realizado + o que falta).
  // O fechamento e o numero a comparar com a projecao cheia: e a mesma pergunta, uma pelo
  // modelo e outra pelo ritmo medido.
  const vendaRealRef = linhas[0]?.mesCorrente && Number(linhas[0].vendaRealizada || 0) > 0
    ? Number(linhas[0].vendaRealizada)
    : null;
  const fechamentoRef = vendaRealRef !== null ? vendaRealRef + demandaTotal(linhas[0]) : null;
  // Projecao do mes CHEIO: onde o primeiro ponto estaria se o mes nao estivesse pela
  // metade. Sem ela a curva parece desabar em out/26 sem que a venda tenha caido. Precisa
  // de um segundo mes para ter para onde apontar, e so vale a pena quando o cheio e mesmo
  // maior que o restante — no comeco do mes os dois praticamente coincidem.
  const mesCheioRef = linhas.length > 1 && linhas[0]?.mesCorrente
    && Number(linhas[0].demandaMesCheia || 0) > demandaTotal(linhas[0]) * 1.02
    ? Number(linhas[0].demandaMesCheia)
    : null;
  const faixas = [0, 1, 2, 3].map((indice) => {
    const serieAtual = linhas
      .map((l, i) => serie(l, i)[indice])
      .filter((v): v is number => v !== null);
    // O vendido e o fechamento NAO entram na escala: vivem no rodape, em altura fixa.
    // O mes cheio entra, porque ele e desenhado na curva — fora da escala, cairia fora do
    // quadro sempre que passasse do pico da venda projetada.
    if (indice === iVenda && mesCheioRef !== null) serieAtual.push(mesCheioRef);
    return {
      minimo: serieAtual.length ? Math.min(...serieAtual) : 0,
      maximo: serieAtual.length ? Math.max(...serieAtual) : 1,
      topo: T + indice * faixaAltura,
    };
  });
  // Margem RESERVADA dentro da faixa: a curva nao usa a altura inteira, senao os dois
  // rotulos (um acima do ponto, outro abaixo) saem da faixa nos extremos. Em cima precisa
  // caber o valor; embaixo, a ocupacao/dias/fisico. Com faixa de 125 a curva fica com 47 de
  // amplitude e sobra folga nas duas pontas.
  const FAIXA_TOPO = 30;
  const FAIXA_BASE = 48;
  // A faixa do DISPONIVEL carrega DUAS curvas: o estoque fisico previsto em cima e o
  // disponivel embaixo, com o percentual entre elas. Cada uma ocupa uma sub-faixa propria e
  // e normalizada pelo PROPRIO minimo/maximo — mesma ideia que ja separa as quatro faixas
  // entre si. Normalizar as duas na mesma escala nao serviria: o fisico e multiplo do
  // disponivel, entao ele teria amplitude maior e as linhas abririam em leque em vez de
  // caminharem juntas, que e justamente a leitura pedida.
  const SUB_FISICO_TOPO = 30;
  const SUB_DISP_TOPO = 78;
  const SUB_ALTURA = 22;
  const SUB_PCT_Y = 64; // linha do percentual, entre as duas curvas
  const faixaDisponivel = faixas[iDisponivel];
  const minFisico = Math.min(...fisicoPrevisto);
  const maxFisico = Math.max(...fisicoPrevisto);
  const yFisico = (valor: number) => {
    const p = maxFisico === minFisico ? 0.5 : (valor - minFisico) / (maxFisico - minFisico);
    return faixaDisponivel.topo + SUB_FISICO_TOPO + SUB_ALTURA * (1 - p);
  };
  const ySerie = (indice: number, valor: number) => {
    if (modoGrafico === 'comparado') return y(valor);
    const faixa = faixas[indice];
    const proporcao = faixa.maximo === faixa.minimo ? 0.5 : (valor - faixa.minimo) / (faixa.maximo - faixa.minimo);
    if (indice === iDisponivel) return faixa.topo + SUB_DISP_TOPO + SUB_ALTURA * (1 - proporcao);
    return faixa.topo + FAIXA_TOPO + Math.max(0, faixaAltura - FAIXA_TOPO - FAIXA_BASE) * (1 - proporcao);
  };
  // Caminho do fisico: mesma montagem do `caminho()`, so que na sub-faixa de cima.
  const caminhoFisico = () => fisicoPrevisto
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${yFisico(v).toFixed(1)}`)
    .join(' ');
  // `M` a cada retomada: assim uma serie que so existe em parte do horizonte desenha o
  // trecho que tem e para, em vez de despencar ate o eixo.
  const caminho = (indice: number) => {
    let novoTraco = true;
    return linhas
      .map((l, i) => {
        const v = serie(l, i)[indice];
        if (v === null) { novoTraco = true; return ''; }
        const comando = novoTraco ? 'M' : 'L';
        novoTraco = false;
        return `${comando} ${x(i).toFixed(1)} ${ySerie(indice, v).toFixed(1)}`;
      })
      .filter(Boolean)
      .join(' ');
  };

  // O OUTRO DIA, so onde ele difere.
  //
  // No modo foto a tela mostra o dia salvo, e sem referencia nao da para ver o tamanho da
  // mudanca: em fev/27 a capacidade sai de 103.381 (com ferias) para 132.918 (sem).
  //
  // So as tres series de DADO (venda, plano, capacidade). O Disponivel e derivado do
  // nivelamento do modo escolhido, e recalcula-lo para o outro lado daria uma curva que
  // nunca existiu em tela nenhuma — pior que nao desenhar.
  const linhasComp = linhas.map((l) => compPorMes.get(l.mes) || null);
  const serieComp = (c: MesCapacidadeVenda): (number | null)[] => [
    demandaTotal(c),
    c.planoCompleto ? Number(c.planoCompleto) : null,
    c.capacidadePecas,
    null,
  ];
  // Um ponto so merece marca quando a diferenca e visivel na leitura: 1 peca nao e mudanca.
  const mudouNoPonto = (indice: number, i: number) => {
    const c = linhasComp[i];
    if (!c) return false;
    const a = serieComp(c)[indice];
    const b = serie(linhas[i], i)[indice];
    return a !== null && b !== null && Math.abs(a - b) >= 1;
  };

  return (
    <div className="bg-white border border-gray-200 rounded-lg mb-6 overflow-hidden">
      <div className="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp size={18} className="text-slate-600" />
          <div>
            <h2 className="font-semibold text-gray-900">Capacidade produtiva x projeção de venda</h2>
            {/* Subtitulo oculto a pedido; para reexibir, descomente.
            <p className="text-xs text-gray-500">
              Do plano real ({linhas.filter((l) => l.travado).length} meses já lançados) até o projetado.
              {modo === 'atual'
                ? 'Plano como está hoje, sem nivelar.'
                : `Plano nivelado a ${pct(limiteOcupacao)} ${modo === 'acumulado' ? 'no acumulado' : 'no mês'}.`}
              {' '}Carteira pendente a <strong>{diasEfetivos} dias</strong> de venda
              {diasEfetivos !== diasMedidos ? ` (medido hoje: ${diasMedidos})` : ''}.
            </p>
            */}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onCenarioFabrica && cenarioFabrica !== undefined && (
            <div className="flex flex-wrap items-center gap-1 rounded border border-gray-200 bg-gray-50 px-2 py-1">
              <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500">Cenário fábrica</span>
              {([-0.10, -0.05, 0, 0.05, 0.10] as const).map((c) => (
                <button key={c} type="button" onClick={() => onCenarioFabrica(c)}
                  title={`Fábrica ${c > 0 ? '+' : ''}${Math.round(c * 100)}% sobre o mesmo mês do ano anterior. Abril e maio ficam em +20% (sinistro).`}
                  className={`rounded px-2 py-1 text-xs font-semibold ${cenarioFabrica === c ? 'bg-slate-800 text-white' : 'text-gray-600 hover:bg-gray-200'}`}>
                  {c > 0 ? '+' : ''}{Math.round(c * 100)}%
                </button>
              ))}
            </div>
          )}
          {controlesRapidos}
          <button
            ref={botaoAjustesRef}
            onClick={() => setMostrarAjustes((v) => !v)}
            title="Abrir configurações da projeção e da capacidade"
            className={`inline-flex items-center gap-1.5 rounded border px-3 py-2 text-xs font-semibold transition-colors ${
              mostrarAjustes
                ? 'border-rose-300 bg-rose-50 text-rose-800'
                : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
            }`}
          >
            <SlidersHorizontal size={14} />
            Ajustes
          </button>
        </div>
      </div>

      {mostrarAjustes && typeof document !== 'undefined' && createPortal(
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-3 sm:p-6"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMostrarAjustes(false); }}>
          <div ref={dialogoAjustesRef} role="dialog" aria-modal="true" aria-labelledby="titulo-ajustes-capacidade"
            className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
              <div>
                <h3 id="titulo-ajustes-capacidade" className="text-lg font-bold text-gray-900">Configurações da projeção e capacidade</h3>
                <p className="text-xs text-gray-500">As escolhas são aplicadas ao cenário da tela.</p>
              </div>
              <button ref={botaoFecharRef} type="button" onClick={() => setMostrarAjustes(false)}
                className="rounded border border-gray-300 px-3 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">Fechar</button>
            </div>
            <div className="space-y-5 overflow-y-auto px-5 py-4">
              <section className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wide text-gray-500">Projeção de venda</h4>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => { setMostrarAjustes(false); setAnaliseAberta(true); }}
                    className="inline-flex items-center gap-1.5 rounded border border-gray-300 px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
                    <Search size={14} /> Analisar projeção
                  </button>
                  {Number(capacidadeDiariaAtual) > 0 && (
                    <span title="Capacidade diária medida dos grupos ativos"
                      className="inline-flex items-center gap-1.5 rounded border border-gray-200 bg-gray-50 px-3 py-2 text-xs font-semibold text-gray-600">
                      <Factory size={14} /> Capacidade atual: {fmt(capacidadeDiariaAtual!)}/dia
                    </span>
                  )}
                </div>
              </section>
              {controleCabecalho && (
                <section className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-gray-500">Fotos de cenário</h4>
                  <div onClickCapture={(e) => {
                    if ((e.target as HTMLElement).closest('[data-fechar-ajustes]')) setMostrarAjustes(false);
                  }} className="flex flex-wrap items-center gap-2">{controleCabecalho}</div>
                </section>
              )}
              {controles && (
                <section className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-gray-500">Produção e capacidade</h4>
                  {controles}
                </section>
              )}
              <section className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wide text-gray-500">Leitura do relatório</h4>
      {/* Cobertura da carteira. Em dias porque e o prazo que a operacao enxerga; o medido
          na carteira de hoje fica ao lado, como ancora. */}
      {/* A regua do teto so faz sentido no modo que a usa. */}
      {limitarPorCobertura && (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-indigo-50/50 px-5 py-2 text-xs text-indigo-900">
        <span className="font-semibold">Teto de estoque</span>
        <label className="flex items-center gap-2">
          <input
            type="range"
            min={0.5}
            max={6}
            step={0.5}
            value={coberturaMaxMeses}
            onChange={(e) => setCoberturaMaxMeses(Number(e.target.value))}
            className="h-1 w-40 accent-indigo-600"
          />
          <strong className="w-20 tabular-nums">{coberturaMaxMeses.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} meses</strong>
          <span className="text-indigo-700">de venda futura</span>
        </label>
        <span
          className="cursor-help text-indigo-700 decoration-dotted underline-offset-4 [text-decoration-line:underline]"
          title="Nos meses sem plano lançado, a produção para quando o disponível alcança esta cobertura. Sem o teto, 'capacidade cheia' produz todo mês o que a fábrica aguenta (~170 mil) contra uma venda de ~122 mil, e a sobra vira estoque que nunca para de crescer. Mês com plano lançado não é tocado: ali o plano é piso e quem decidiu foi o PCP."
        >
          por que isto existe
        </span>
        <span className="text-indigo-700">
          no fim do horizonte: <strong>{fmt(disponivelTabela[disponivelTabela.length - 1])}</strong> peças disponíveis
        </span>
        <span className="text-indigo-700">
          hoje o disponível já cobre{' '}
          <strong>
            {(mediaProximos(0) > 0 ? disponivelHoje / mediaProximos(0) : 0)
              .toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
          </strong>{' '}
          meses — abaixo disso o teto freia a fábrica desde o primeiro mês
        </span>
      </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-rose-50/60 px-5 py-2 text-xs text-rose-900">
        <span className="font-semibold">Carteira pendente</span>
        <label className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={60}
            step={1}
            value={diasEfetivos}
            onChange={(e) => setDiasCarteira(Number(e.target.value))}
            className="h-1 w-40 accent-rose-600"
          />
          <strong className="w-16 tabular-nums">{diasEfetivos} dias</strong>
          <span className="text-rose-700">de venda em aberto</span>
        </label>
        <span className="text-rose-700">
          hoje: <strong>{fmt(pedidosPendentes)}</strong> peças = <strong>{diasMedidos} dias</strong>
        </span>
        <span className="text-rose-700">
          no fim do horizonte: <strong>{fmt(carteiraProjetada[carteiraProjetada.length - 1])}</strong> peças
        </span>
        {diasCarteira !== CARTEIRA_DIAS_PADRAO && (
          <button
            onClick={() => setDiasCarteira(CARTEIRA_DIAS_PADRAO)}
            className="rounded border border-rose-300 px-2 py-0.5 hover:bg-rose-100"
          >
            voltar ao padrão ({CARTEIRA_DIAS_PADRAO}d)
          </button>
        )}
        <span className="ml-auto flex items-center gap-2">
          <span className="font-semibold text-gray-600">Leitura do plano</span>
            <div className="inline-flex rounded border border-gray-300 overflow-hidden">
              {([
                { id: 'capacidade', rotulo: 'Capacidade cheia', dica: 'Produzimos tudo o que a fábrica aguenta: a capacidade do mês é o que entra no estoque' },
              { id: 'atual', rotulo: 'Plano atual', dica: 'O plano como está hoje, sem nivelar' },
                { id: 'mes', rotulo: `${pct(limiteOcupacao)} no mês`, dica: `Nenhum mês passa de ${pct(limiteOcupacao)} dos próprios dias` },
                { id: 'cobertura', rotulo: 'Teto de estoque', dica: `Fabrica cheia, mas a producao para quando o disponivel alcanca ${coberturaMaxMeses.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} meses de venda futura. Mes com plano lancado nao e tocado.` },
                { id: 'acumulado', rotulo: `${pct(limiteOcupacao)} acumulado`, dica: `A fábrica no conjunto não passa de ${pct(limiteOcupacao)}: os meses reais já entregam 95%, então os projetados entram abaixo para puxar a média` },
              ] as const).map((op) => (
                <button
                  key={op.id}
                  onClick={() => setModo(op.id)}
                  title={op.dica}
                  className={`px-2.5 py-1 text-xs font-semibold border-r last:border-r-0 border-gray-300 transition-colors ${
                    modo === op.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-white text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  {op.rotulo}
                </button>
              ))}
            </div>
        </span>
      </div>
              </section>
            </div>
          </div>
        </div>, document.body
      )}

      {!indiceCarregado && (
        <div className="border-b-2 border-red-400 bg-red-50 px-5 py-2 text-xs font-semibold text-red-800">
          O índice mensal de capacidade não carregou. Sem ele a capacidade perde a correção
          de nível e a sazonalidade — ela aparece ~4,7% MAIOR e igual em todo mês de mesmo
          número de dias, e o disponível do fim do horizonte infla junto. Use “Atualizar”
          antes de ler estes números.
        </div>
      )}
      {MOSTRAR_RESUMO_HORIZONTE && nivelar && (
        <div className="px-5 py-2 bg-indigo-50 border-b border-indigo-200 text-xs text-indigo-900 flex flex-wrap gap-x-6 gap-y-1">
          {/* "Produção no horizonte" e "Carga extra enviada" saíram a pedido do PCP (25/11/2026). */}
          {/* PLANO DO HORIZONTE: o que ja foi emitido mais o que ainda falta emitir. E o
              numero que a diretoria pede — "quanto vamos ter de plano no ano" — e ele so
              existe se a parte prevista entrar, porque hoje o plano real acaba no meio do
              caminho. */}
          {(() => {
            const emitido = linhas.reduce((t, l) => t + Number(l.planoCompleto || 0), 0);
            const previsto = linhas.reduce((t, l) => t + (l.planoCompleto ? 0 : planoDoMes(l)), 0);
            if (previsto <= 0) return null;
            return (
              <span title="Plano emitido (lote lançado ou simulação salva) mais o previsto dos meses que ainda não foram emitidos. O previsto sai da necessidade por SKU contra a projeção de venda e inclui edição limitada.">
                Plano no horizonte: <strong>{fmt(emitido)}</strong> emitido
                {' '}+ <strong>{fmt(previsto)}</strong> previsto
                {' '}= <strong>{fmt(emitido + previsto)}</strong>
              </span>
            );
          })()}
          {Number(estoqueFisicoHoje || 0) > 0 && (
            <span title="Estoque físico de hoje, marca LIEBE inteira, lido do ERP a cada carregamento — inclui o que está fora do recorte planejável (EM LINHA NÃO COMPRAR MP, OPORTUNIDADE, TERCEIROS…). A linha do físico começa aqui e caminha com os degraus da projeção.">
              Estoque físico hoje: <strong>{fmt(estoqueFisicoHoje!)}</strong> peças
            </span>
          )}
          <span>
            Ocupação acumulada ao fim: <strong>{pct(ultimo.ocupacaoAcum)}</strong>
            {' '}· teto {modo === 'acumulado' ? 'no acumulado' : 'no mês'}
          </span>
          <span className={menorDisponivel < 0 ? 'text-red-700 font-semibold' : ''}>
            Menor disponível do horizonte: <strong>{fmt(menorDisponivel)}</strong>
          </span>
          {tetoEstoque > 0 && (
            <span
              className={periodosEstourados.length > 0 ? 'text-red-700 font-semibold' : 'text-emerald-800'}
              title="Teto de estoque disponível definido pela diretoria. Período acima dele aparece com o ponto vermelho no gráfico."
            >
              Teto de estoque: <strong>{fmt(tetoEstoque)}</strong>
              {periodosEstourados.length > 0
                ? ` — ultrapassa em ${periodosEstourados.map((i) => linhas[i].mes).join(', ')}`
                : ' — não ultrapassa no horizonte'}
            </span>
          )}
          <span className={desvioMeta >= 0 ? 'text-emerald-800' : 'text-amber-800'}>
            Disponível ao fim: <strong>{fmt(disponivelTabela[disponivelTabela.length - 1])}</strong>
            {' '}({desvioMeta >= 0 ? '+' : ''}{fmt(desvioMeta)} vs. meta)
          </span>
        </div>
      )}

      <div className="px-5 py-4 border-b">
        <div aria-label="Legenda do gráfico" className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700">
          <span className="font-semibold text-gray-800">Legenda</span>
          {temComparacao && (
            <span className="inline-flex items-center gap-2 font-semibold text-fuchsia-700">
              <span className="w-6 border-t-2 border-dotted border-fuchsia-600" aria-hidden="true" />
{rotuloComparacao} (referência) — o traço liga ao valor de lá, só nos meses que mudaram
            </span>
          )}
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-[3px] border-amber-500" aria-hidden="true" />
            Projeção de venda (Em linha)
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-2 border-dashed border-slate-400" aria-hidden="true" />
            Capacidade do mês em peças (faltas já refletidas no realizado; reserva de 2% no plano projetado)
          </span>
          {/* O Plano nunca esteve na legenda, e com o traço mais claro ele precisava
              entrar. O físico previsto é novo. */}
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-2 border-dotted border-violet-300" aria-hidden="true" />
            Plano do mês, com ocupação acumulada e gap em dias
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-[3px] border-indigo-300" aria-hidden="true" />
            Estoque físico previsto (sem abater a carteira)
          </span>
          <span className="inline-flex items-center gap-2">
            <span className="w-6 border-t-[3px] border-indigo-600" aria-hidden="true" />
            Disponível fim do mês
          </span>
        </div>
        <p className="mb-3 text-xs text-gray-600">
          <span className="font-semibold text-gray-800">Regra da projeção:</span> venda do mesmo mês do ano anterior.
          Fábrica sem acréscimo no cenário 1 (padrão), +5% no cenário 2 e +10% no cenário 3; <strong>abril e maio +20%</strong> em
          todos os cenários (sinistro). Lojas sem acréscimo.
        </p>
        <div className="mb-2 flex flex-wrap items-center gap-3 text-xs text-gray-600">
          <div className="inline-flex overflow-hidden rounded border border-gray-300" aria-label="Visualização do gráfico">
            <button type="button" onClick={() => setModoGrafico('isolado')} aria-pressed={modoGrafico === 'isolado'} className={`px-3 py-1.5 ${modoGrafico === 'isolado' ? 'bg-indigo-600 text-white' : 'bg-white hover:bg-gray-50'}`}>
              Comportamento separado
            </button>
            <button type="button" onClick={() => setModoGrafico('comparado')} aria-pressed={modoGrafico === 'comparado'} className={`border-l border-gray-300 px-3 py-1.5 ${modoGrafico === 'comparado' ? 'bg-indigo-600 text-white' : 'bg-white hover:bg-gray-50'}`}>
              Valores na mesma escala
            </button>
          </div>
          {modoGrafico === 'isolado' && <span>Cada faixa usa sua própria escala; altura entre faixas não compara quantidades.</span>}
        </div>
        {tendenciaVenda && (
          <div className="mb-2 flex flex-wrap items-center justify-end gap-2 border-b border-amber-200 pb-2"
            aria-label="Tendência da projeção de venda">
            <span className="mr-auto text-xs font-semibold text-amber-800">Projeção de venda</span>
            {tendenciaVenda}
          </div>
        )}
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={modoGrafico === 'isolado' ? 'Tendência separada de venda, capacidade e disponível por mês' : 'Venda, capacidade e disponível na mesma escala por mês'}>
          {modoGrafico === 'comparado' && marcas.map((v) => (
            <g key={v}>
              <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#e5e7eb" strokeWidth="1" />
              <text x={L - 8} y={y(v) + 3.5} textAnchor="end" fontSize="10" fill="#9ca3af" fontFamily="ui-monospace, monospace">
                {fmt(v)}
              </text>
            </g>
          ))}
          {modoGrafico === 'isolado' && faixas.map((faixa, indice) => (
            <g key={indice}>
              <rect x={L} y={faixa.topo} width={W - L - R} height={faixaAltura} fill={indice % 2 ? '#f8fafc' : '#ffffff'} />
              <line x1={L} x2={W - R} y1={faixa.topo + faixaAltura} y2={faixa.topo + faixaAltura} stroke="#e5e7eb" />
              <text x={2} y={faixa.topo + 17} textAnchor="start" fontSize="11" fontWeight="600" fill={SERIE_COR_TEXTO[indice]}>
                {SERIE_NOMES[indice]}
              </text>
              {/* TOTAL DA FAIXA, debaixo do nome dela.
                  Venda, Plano e Capacidade sao FLUXO: somam-se no horizonte. O Disponivel e
                  SALDO — somar estoque de meses diferentes nao significa nada —, entao ali
                  vale o ultimo ponto, que e onde o horizonte termina. */}
              {/* Encostado na BORDA da calha (x=0), nao em L-8: o rotulo do primeiro ponto e
                  centrado em x(0)=L e avanca para dentro dela. Alinhado a esquerda, o total
                  usa o comeco do espaco e o ponto usa o fim — nao se encontram. */}
              <text x={2} y={faixa.topo + 31} textAnchor="start" fontSize="10" fontWeight="700" fill={SERIE_COR_TEXTO[indice]} fontFamily="ui-monospace, monospace" opacity="0.85">
                {indice === iDisponivel
                  ? fmt(disponivelTabela[disponivelTabela.length - 1] ?? 0)
                  : fmt(linhas.reduce((t, l, i2) => t + (serie(l, i2)[indice] ?? 0), 0))}
              </text>
              <text x={2} y={faixa.topo + 42} textAnchor="start" fontSize="8" fill="#9ca3af">
                {indice === iDisponivel ? 'no fim' : 'no horizonte'}
              </text>
            </g>
          ))}
          {linhas.map((l, i) => (
            <line key={`g-${l.mes}`} x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke="#f3f4f6" strokeWidth="1" />
          ))}
          {/* Onde o plano real acaba e a projecao comeca. */}
          {primeiroProjetado > 0 && (
            <g>
              <line
                x1={(x(primeiroProjetado - 1) + x(primeiroProjetado)) / 2}
                x2={(x(primeiroProjetado - 1) + x(primeiroProjetado)) / 2}
                y1={T}
                y2={H - B}
                stroke="#f59e0b"
                strokeWidth="1.5"
                strokeDasharray="4 4"
              />
              <text
                x={(x(primeiroProjetado - 1) + x(primeiroProjetado)) / 2 + 5}
                y={T + 11}
                fontSize="10"
                fill="#b45309"
              >
                projetado →
              </text>
            </g>
          )}

          {/* Area cinza sob a CAPACIDADE, no modo comparado: e o tamanho da fabrica, o
              fundo contra o qual as outras linhas se leem. */}
          {modoGrafico === 'comparado' && <path
            d={`${caminho(iCapacidade)} L ${x(linhas.length - 1).toFixed(1)} ${y(escalaPiso)} L ${x(0).toFixed(1)} ${y(escalaPiso)} Z`}
            fill="#f1f5f9"
          />}
          {modoGrafico === 'comparado' && escalaPiso < 0 && (
            <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} stroke="#cbd5e1" strokeWidth="1.5" />
          )}
          {/* Ordem de DESENHO, nao de faixa: a capacidade vai por baixo (tracejada, de
              fundo) e o plano por cima, para nao sumir sob o disponivel no modo comparado. */}
          {/* O MOVIMENTO, nao a curva inteira.
              A primeira versao desenhava a linha do outro dia por cima, de ponta a ponta —
              e como a maioria dos meses e identica, aquilo duplicava todas as curvas para
              mostrar tres ou quatro diferencas, com os rotulos se atropelando. Agora so o
              que mudou aparece: um traco ligando o valor de hoje ao do outro dia e um
              circulo vazado na ponta. Sem rotulo: o numero ja esta no resumo em texto e na
              tabela, e repeti-lo aqui era exatamente o que embolava a leitura. */}
          {temComparacao && [iVenda, iPlano, iCapacidade].map((idx) => (
            <g key={`mudou-${idx}`}>
              {linhasComp.map((c, i) => {
                if (!c || !mudouNoPonto(idx, i)) return null;
                const vOutro = serieComp(c)[idx];
                const vAgora = serie(linhas[i], i)[idx];
                if (vOutro === null || vAgora === null) return null;
                const yA = ySerie(idx, vAgora);
                const yO = ySerie(idx, vOutro);
                return (
                  <g key={`mv-${idx}-${i}`}>
                    <title>{`${linhas[i].mes} · ${SERIE_NOMES[idx]}: ${fmt(vAgora)} agora, ${fmt(vOutro)} em ${rotuloComparacao} (${vAgora > vOutro ? '+' : '−'}${fmt(Math.abs(vAgora - vOutro))})`}</title>
                    <line x1={x(i)} y1={yA} x2={x(i)} y2={yO} stroke="#c026d3" strokeWidth="1.5" strokeDasharray="2 2" opacity="0.8" />
                    <circle cx={x(i)} cy={yO} r="3" fill="#fff" stroke="#c026d3" strokeWidth="1.5" />
                  </g>
                );
              })}
            </g>
          ))}
          <path d={caminho(iCapacidade)} fill="none" stroke="#94a3b8" strokeWidth="2" strokeDasharray="6 4" />
          <path d={caminho(iVenda)} fill="none" stroke="#f59e0b" strokeWidth="2.5" />
          {/* ESTOQUE FISICO PREVISTO, acima do disponivel e na mesma faixa. Azul claro: e
              previsao derivada, nao medicao, e nao deve competir com o disponivel, que e a
              linha de decisao. As duas saem com a MESMA forma — o fisico e o disponivel
              vezes uma constante — e e por isso que elas caminham juntas. */}
          {modoGrafico === 'isolado' && (
            <path d={caminhoFisico()} fill="none" stroke="#a5b4fc" strokeWidth="2.5" strokeLinejoin="round" />
          )}
          {/* O teto NAO vira linha no grafico. Os pontos vermelhos ja dizem quais meses
              passam dele, e o rodape diz o numero — um tracejado a mais so disputa espaco
              com as curvas. */}
          <path d={caminho(iDisponivel)} fill="none" stroke="#4f46e5" strokeWidth="3.5" strokeLinejoin="round" />
          {/* Pontilhado BEM claro de proposito. Com a segunda linha de rotulo (ocupacao e
              gap) a faixa do Plano ficou a mais carregada das quatro, e o roxo forte
              (#7c3aed) competia com os numeros em vez de ligar os pontos. So o TRACO
              clareia: os marcadores e os rotulos seguem em `SERIE_COR`/`SERIE_COR_TEXTO`,
              no roxo cheio, entao o que se le continua forte e o que so conduz o olho
              recua. A espessura fica em 2.5 para o traco nao sumir na cor nova. */}
          <path d={caminho(iPlano)} fill="none" stroke="#ddd6fe" strokeWidth="2.5" strokeDasharray="2 3" />

          {/* MES CHEIO: o circulo vazado marca onde o primeiro ponto estaria com o mes
              inteiro, e o tracejado liga ele ao ponto real embaixo e ao mes seguinte — a
              curva que a venda teria se outubro ja tivesse fechado. Sem rotulo de proposito:
              o numero esta na legenda do rodape, e escrever de novo aqui foi o que encheu
              este canto de texto sobreposto. */}
          {modoGrafico === 'isolado' && mesCheioRef !== null && (
            <g opacity="0.5">
              <line
                x1={x(0)} x2={x(0)}
                y1={ySerie(iVenda, mesCheioRef)} y2={ySerie(iVenda, demandaTotal(linhas[0]))}
                stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 3"
              />
              <line
                x1={x(0)} x2={x(1)}
                y1={ySerie(iVenda, mesCheioRef)} y2={ySerie(iVenda, demandaTotal(linhas[1]))}
                stroke="#f59e0b" strokeWidth="1.5" strokeDasharray="3 3"
              />
              <circle cx={x(0)} cy={ySerie(iVenda, mesCheioRef)} r="3.5" fill="#fff" stroke="#f59e0b" strokeWidth="1.5">
                <title>{`${linhas[0].mes} · projeção do mês cheio: ${fmt(mesCheioRef)} peças. A curva mostra ${fmt(demandaTotal(linhas[0]))}, que é só o que ainda falta vender.`}</title>
              </circle>
            </g>
          )}

          {/* TENDENCIA DE QUEDA (PCP, 24/11/2026): embaixo de cada mes marcado, uma seta para
              baixo e o quanto a venda pode cair. A curva fica com o valor de HOJE — o rotulo
              de cima — e a seta diz a queda. Tamanho FIXO, nao em escala: 11% de 177 mil na
              escala da faixa dava ~7px, uma seta que ninguem ve; o numero carrega a medida. */}
          {modoGrafico === 'isolado' && linhas.map((l, i) => {
            const q = Number(l.quedaVenda || 0);
            if (!(q > 0)) return null;
            const vHoje = demandaTotal(l);
            const cai = (Number(l.demanda || 0) + Number(l.demandaEl || 0)) * q;
            if (!(cai >= 1)) return null;
            const y0 = ySerie(iVenda, vHoje) + 6;
            const y1 = y0 + 18;
            return (
              <g key={`queda-${i}`}>
                <title>{`${l.mes} · venda projetada hoje ${fmt(vHoje)}; com a tendência de −${(q * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% pode cair ${fmt(cai)} peças, para ${fmt(vHoje - cai)}.`}</title>
                <line x1={x(i)} x2={x(i)} y1={y0} y2={y1 - 3} stroke="#dc2626" strokeWidth="2" />
                <path d={`M ${x(i) - 4} ${y1 - 5} L ${x(i)} ${y1} L ${x(i) + 4} ${y1 - 5}`} fill="none" stroke="#dc2626" strokeWidth="2" strokeLinejoin="round" />
                <line x1={x(i) - 12} x2={x(i) + 12} y1={y1 + 2} y2={y1 + 2} stroke="#dc2626" strokeWidth="2" />
                <text x={x(i) + 15} y={y1 + 5} fontSize="9.5" fontWeight="700" fill="#dc2626" fontFamily="ui-monospace, monospace">−{fmt(cai)}</text>
              </g>
            );
          })}

          {/* MES EM CURSO, no rodape da faixa de Venda.
              Separada da curva laranja de proposito: as duas nao precisam conversar. A
              curva responde "quanto ainda falta vender"; esta legenda responde "como o mes
              esta indo". Misturar as duas na mesma escala foi o que empilhou quatro
              rotulos num espaco de 55px e deixou tudo ilegivel.
              O lugar e o respiro de 23px que `ySerie` ja reserva embaixo de cada faixa —
              nenhuma curva desce ate ali, entao nada colide. */}
          {modoGrafico === 'isolado' && vendaRealRef !== null && faixas[iVenda] && (() => {
            const yBase = faixas[iVenda].topo + faixaAltura - 7;
            const cheio = Number(linhas[0]?.demandaMesCheia || 0);
            const dif = cheio > 0 && fechamentoRef !== null ? fechamentoRef / cheio - 1 : null;
            return (
              <g>
                <line x1={L + 4} x2={L + 20} y1={yBase - 3} y2={yBase - 3} stroke="#111827" strokeWidth="2.5" />
                <text x={L + 26} y={yBase} fontSize="9.5" fill="#374151" fontFamily="ui-monospace, monospace">
                  <tspan fontWeight="700" fill="#111827">{fmt(vendaRealRef)}</tspan>
                  <tspan>
                    {linhas[0].vendaRealizadaAteDia
                      ? ` vendidos até ${linhas[0].vendaRealizadaAteDia}/${linhas[0].mes.slice(0, 3)} · fecha em `
                      : ` vendidos em ${linhas[0].mes} · fecha em `}
                  </tspan>
                  <tspan fontWeight="700" fill="#111827">{fmt(fechamentoRef ?? 0)}</tspan>
                  {cheio > 0 && <tspan> · projetado {fmt(cheio)}</tspan>}
                  {dif !== null && (
                    <tspan fontWeight="700" fill={dif < 0 ? '#dc2626' : '#059669'}>
                      {` (${dif > 0 ? '+' : ''}${(dif * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%)`}
                    </tspan>
                  )}
                </text>
              </g>
            );
          })()}

          {linhas.map((l, i) => (
            <g key={l.mes}>
              {modoGrafico === 'isolado' ? serie(l, i).map((valor, indice) => (
                valor === null ? null : (
                <g key={indice}>
                  {(() => {
                    // Na faixa do Disponivel: VERMELHO quando passa do teto da diretoria,
                    // roxo (a cor da serie) no vale. Nas outras series o ponto segue a cor
                    // da propria linha.
                    const ehEstouro = indice === iDisponivel && estouraTeto(i);
                    const ehPico = false;
                    const ehVale = indice === iDisponivel && i === iMenorDisponivel;
                    const cor = ehEstouro ? '#dc2626' : SERIE_COR[indice];
                    return (
                      <circle
                        cx={x(i)}
                        cy={ySerie(indice, valor)}
                        r={ehEstouro || ehVale ? 6 : 4}
                        fill={ehEstouro || ehVale ? cor : '#fff'}
                        stroke={cor}
                        strokeWidth="2"
                      >
                        <title>
                          {`${l.mes} · ${SERIE_NOMES[indice]}: ${fmt(valor)} peças`}
                          {ehEstouro
                            ? ` — ${fmt(valor - tetoEstoque)} acima do teto de ${fmt(tetoEstoque)}`
                            : ehVale ? ' — menor do horizonte' : ''}
                        </title>
                      </circle>
                    );
                  })()}
                  {/* O primeiro ponto escreve para a DIREITA do marcador. Centralizado, um
                      numero de 6 digitos passa da borda e vira "72.602" no lugar de
                      "202.602"; ancorado em x(0)-10 ele cobria o marcador e encostava no
                      rotulo da faixa ("Plano142.782"). x(0) e exatamente a margem L, entao
                      nao ha espaco a esquerda — o lugar livre e depois do ponto. */}
                  {/* No DISPONIVEL o numero vai ABAIXO do ponto: acima dele fica a linha do
                      percentual e, mais acima, a curva do fisico. Nas outras faixas
                      continua em cima, como sempre. */}
                  <text x={i === 0 && indice !== iDisponivel ? x(i) + 8 : x(i)} y={indice === iDisponivel ? ySerie(indice, valor) + 15 : ySerie(indice, valor) - 8} textAnchor={i === 0 && indice !== iDisponivel ? 'start' : 'middle'} fontSize="10" fontWeight="600" fill={SERIE_COR_TEXTO[indice]} fontFamily="ui-monospace, monospace">
                    {fmt(valor)}
                  </text>
                  {/* Ponto e numero do ESTOQUE FISICO, na sub-faixa de cima. Entra aqui
                      dentro, junto do disponivel, porque os dois sao a mesma leitura: o
                      estoque com e sem a carteira abatida. */}
                  {indice === iDisponivel && (
                    <g>
                      <circle cx={x(i)} cy={yFisico(fisicoPrevisto[i])} r="3.5" fill="#fff" stroke="#a5b4fc" strokeWidth="2">
                        <title>{`${l.mes} · estoque físico previsto: ${fmt(fisicoPrevisto[i])} peças, sem abater a carteira.`}</title>
                      </circle>
                      <text x={x(i)} y={yFisico(fisicoPrevisto[i]) - 8} textAnchor="middle" fontSize="10" fontWeight="600" fill="#818cf8" fontFamily="ui-monospace, monospace">
                        {fmt(fisicoPrevisto[i])}
                      </text>
                    </g>
                  )}
                  {/* SEGUNDA LINHA, abaixo do ponto. O grafico mostrava so a quantidade, e
                      quantidade sozinha nao responde a pergunta de cada faixa: 119.262 de
                      plano ocupa ou sobra? 12.420 de capacidade em out/26 esta errado ou e
                      o mes pela metade? Os numeros que respondem ja existiam na tabela —
                      aqui eles passam a andar junto da curva. */}
                  {(() => {
                    // SEMPRE centralizado, inclusive no mes zero — ao contrario do rotulo
                    // principal, que ali e ancorado a direita do ponto. A razao e que o
                    // motivo daquele encosto nao se aplica aqui: o nome da faixa fica no
                    // TOPO dela (`topo + 17`) e este rotulo fica abaixo do ponto, longe.
                    // Ancorar em x(0)+8 jogava a string inteira para a direita e ela
                    // invadia o mes seguinte — "443% · +6,9d" de out/26 cobria o 119.262 de
                    // nov/26. Centralizado ele ocupa a sobra a esquerda, que esta livre.
                    const xr = x(i);
                    const anchor = 'middle';
                    // No disponivel o rotulo secundario mora numa LINHA FIXA, entre as duas
                    // curvas da faixa — nao colado no ponto, senao ele subiria e desceria e
                    // deixaria de parecer o que e: a relacao entre a curva de cima e a de
                    // baixo.
                    const yr = indice === iDisponivel
                      ? faixaDisponivel.topo + SUB_PCT_Y
                      : ySerie(indice, valor) + 13;
                    // Plano: ocupacao e gap ACUMULADOS, lidos dos mesmos campos da tabela
                    // (`ocupAcumPlano`/`gapAcumPlano`) de proposito — recalcular por aqui
                    // daria um numero proximo e diferente, e a tela voltaria a "nao bater".
                    if (indice === iPlano) {
                      // SO ONDE HA PLANO EMITIDO. `ocupAcumPlano` e `gapAcumPlano` vem da
                      // `gap-mensal`, que conhece apenas o plano LANCADO. Nos meses em que
                      // nada foi emitido ela nao ganha carga nova, entao a ocupacao fica
                      // parada e o gap so cresce porque os dias continuam somando: em
                      // 05/11/2026 a tela mostrava 75% e -44,5d sob um plano previsto de
                      // 147.539 pecas, depois 75% e -55,2d, depois 71% e -81d — percentuais
                      // quase iguais sob planos que vao de 147 mil a 78 mil. Aquilo nao
                      // media o plano desenhado; media a ausencia do outro.
                      //
                      // A ocupacao do previsto existe e e a da propria tela (`ocupacaoAcum`,
                      // que ja soma a edicao limitada nos dias). Mas misturar as duas no
                      // mesmo rotulo, sem o leitor saber qual esta vendo, e pior do que nao
                      // mostrar — e a leitura da faixa de Capacidade logo abaixo ja responde
                      // isso para os meses projetados.
                      // PELA LISTA: ocupação dos grupos e os dias que o plano empurra para o
                      // mês seguinte (+) ou, sem empurra, a capacidade parada (−). Os mesmos
                      // números da linha Σ Fábrica do Plano 2027 pela lista, logo abaixo.
                      const ll = leituraLista?.[i];
                      if (ll) {
                        const empurra = ll.empurraPc >= 0.5;
                        const d = empurra ? ll.empurraDias : -ll.ociosaDias;
                        const o = ll.ocupacao;
                        return (
                          <text x={xr} y={yr} textAnchor={anchor} fontSize="9" fontWeight="700" fontFamily="ui-monospace, monospace">
                            <title>{`${l.mes}, pela lista: ocupação dos grupos ${o === null ? '—' : pct(o)}; ${empurra ? `empurra ${fmt(ll.empurraPc)} peças (${ll.empurraDias.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} dias) para o mês seguinte` : 'nada empurrado'}${ll.ociosaDias >= 0.05 ? `; ${ll.ociosaDias.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} dias de capacidade parada em grupos que a lista não usa` : ''}.`}</title>
                            {o !== null && <tspan fill={empurra ? '#dc2626' : o >= 0.85 ? '#059669' : '#d97706'}>{pct(o)}</tspan>}
                            {o !== null && Math.abs(d) >= 0.05 && <tspan fill="#d1d5db"> · </tspan>}
                            {Math.abs(d) >= 0.05 && (
                              <tspan fill={d > 0 ? '#dc2626' : '#059669'}>
                                {d > 0 ? '+' : ''}{d.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}d
                              </tspan>
                            )}
                          </text>
                        );
                      }
                      const ocup = ocupPlanoAcum(i) ?? undefined;
                      const gap = gapPlanoDias(i) ?? undefined;
                      if (ocup === undefined && gap === undefined) return null;
                      return (
                        <text x={xr} y={yr} textAnchor={anchor} fontSize="9" fontWeight="700" fontFamily="ui-monospace, monospace">
                          {ocup !== undefined && (
                            <tspan fill={ocup > 1 ? '#dc2626' : ocup >= 0.85 ? '#059669' : '#d97706'}>{pct(ocup)}</tspan>
                          )}
                          {ocup !== undefined && gap !== undefined && <tspan fill="#d1d5db"> · </tspan>}
                          {gap !== undefined && (
                            <tspan fill={gap > 0 ? '#dc2626' : '#059669'}>
                              {gap > 0 ? '+' : ''}{gap.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}d
                            </tspan>
                          )}
                        </text>
                      );
                    }
                    // Capacidade: os dias que a geraram. E o divisor da propria
                    // `capacidadePecas`, entao explica o 12.420 de out/26 — sao os dias que
                    // FALTAM do mes em curso, nao os 21 inteiros.
                    if (indice === iCapacidade) {
                      const d = Number(l.diasDisponiveis || 0);
                      if (!(d > 0)) return null;
                      return (
                        <text x={xr} y={yr} textAnchor={anchor} fontSize="9" fill="#64748b" fontFamily="ui-monospace, monospace">
                          <title>{`${l.mes}: ${d.toLocaleString('pt-BR')} dias de fábrica. A capacidade do mês é esses dias × a capacidade diária medida.`}</title>
                          {d.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}d
                        </text>
                      );
                    }
                    // Disponivel: quanto do estoque FISICO esta de fato livre — o
                    // disponivel sobre o fisico. O resto e carteira ja comprometida.
                    //
                    // ATENCAO: no modelo proporcional em uso este percentual e CONSTANTE
                    // por construcao (o fisico e o disponivel vezes uma razao fixa), entao
                    // ele repete o mesmo numero nos 16 meses. Fica assim de proposito, ate
                    // o PCP decidir o que quer entre as duas linhas — se o modelo virar
                    // aditivo (`disponivel + carteira`), este mesmo calculo passa a variar
                    // sozinho, sem mudar nada aqui.
                    if (indice === iDisponivel) {
                      const f = fisicoPrevisto[i];
                      if (!(f > 0)) return null;
                      return (
                        <text x={xr} y={yr} textAnchor={anchor} fontSize="9" fontWeight="700" fill="#6366f1" fontFamily="ui-monospace, monospace">
                          <title>{`${l.mes}: ${pct(valor / f)} do estoque físico está disponível — o resto é carteira já comprometida. Físico é estoque + processo, sem abater a carteira; o disponível já a abate.`}</title>
                          {pct(valor / f)}
                        </text>
                      );
                    }
                    return null;
                  })()}
                </g>)
              )) : (
                <>
                  <text x={x(i)} y={Math.max(T - 6, y(l.capacidadePecas) - 7)} textAnchor="middle" fontSize="9.5" fill="#94a3b8" fontFamily="ui-monospace, monospace">
                    {fmt(l.capacidadePecas)}
                  </text>
                  <circle cx={x(i)} cy={y(disponivelTabela[i])} r="3.5" fill="#fff" stroke="#4f46e5" strokeWidth="2" />
                  <text x={x(i)} y={Math.min(y(disponivelTabela[i]) + 14, H - B - 3)} textAnchor="middle" fontSize="10" fontWeight="600" fill="#4f46e5" fontFamily="ui-monospace, monospace">
                    {fmt(disponivelTabela[i])}
                  </text>
                </>
              )}
              <text x={x(i)} y={H - 10} textAnchor="middle" fontSize="11" fill="#6b7280">{l.mes}</text>
            </g>
          ))}
        </svg>
      </div>

      {/* Transposta: mes vira coluna e indicador vira linha, no mesmo formato da Visao
          Geral. Com 15 meses a leitura horizontal e a que importa — da para seguir uma
          linha (a ocupacao, o disponivel) do plano real ate o fim do projetado. */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm border-collapse">
          <thead className="bg-gray-50 text-xs uppercase">
            <tr>
              <th className="sticky left-0 z-10 bg-gray-50 px-4 py-3 text-left text-gray-700 w-52 min-w-[13rem]">
                Indicador
              </th>
              {linhas.map((l, i) => (
                <th
                  key={l.mes}
                  className={`px-3 py-3 text-center font-bold whitespace-nowrap ${
                    l.travado ? 'text-gray-500' : 'text-gray-700'
                  } ${i === primeiroProjetado && primeiroProjetado > 0 ? 'border-l-2 border-l-amber-400 border-dashed' : ''}`}
                  title={l.travado ? 'Plano real já lançado no sistema' : 'Projetado por esta tela'}
                >
                  {l.mes}
                  {l.travado && <div className="text-[9px] font-normal text-gray-400 normal-case">🔒 real</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(() => {
              const defs = [
                {
                  valor: (l: MesCapacidadeVenda) => demandaTotal(l),
                  id: 'venda',
                  rotulo: 'Projeção de venda (Em linha)',
                  forte: true,
                  expansivel: true,
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-amber-700 font-semibold">
                      {fmt(demandaTotal(l))}
                    </span>
                  ),
                },
                {
                  id: 'venda-real',
                  rotulo: 'já vendido (real)',
                  pai: 'venda',
                  dica: 'Venda REAL já faturada no mês em curso, contando só os dias FECHADOS — não é projeção, é o que saiu do estoque. O dia de hoje fica de fora de propósito: com ele dentro, este número e o "falta vender" mudariam a cada carga do BI, e a tela mostraria valores diferentes de manhã e à tarde sem nada ter sido decidido. Tudo vira junto quando o dia fecha.',
                  celula: (l: typeof linhas[number]) => {
                    const v = l.vendaRealizada;
                    if (!v) return <span className="text-gray-300">—</span>;
                    return <span className="font-semibold tabular-nums text-gray-900">{fmt(v)}</span>;
                  },
                },
                {
                  id: 'venda-fecha',
                  rotulo: 'fecha o mês em',
                  pai: 'venda',
                  dica: 'Como o mês termina de verdade: o já vendido mais o que ainda falta, no ritmo medido. Comparar com a projeção cheia logo abaixo diz se o mês está vendendo acima ou abaixo do projetado.',
                  celula: (l: typeof linhas[number]) => {
                    if (!l.vendaRealizada) return <span className="text-gray-300">—</span>;
                    const fecha = Number(l.vendaRealizada) + demandaTotal(l);
                    const cheio = Number(l.demandaMesCheia || 0);
                    const dif = cheio > 0 ? fecha / cheio - 1 : 0;
                    return (
                      <>
                        <span className="font-semibold tabular-nums text-gray-900">{fmt(fecha)}</span>
                        {cheio > 0 && (
                          <div className={`text-[10px] font-semibold ${dif < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                            {dif > 0 ? '+' : ''}{(dif * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% vs projeção
                          </div>
                        )}
                      </>
                    );
                  },
                },
                {
                  id: 'venda-cheia',
                  rotulo: 'projeção do mês cheio',
                  pai: 'venda',
                  dica: 'O que o modelo projetava para o mês INTEIRO, antes de cortar pelos dias que já passaram. É o número contra o qual o fechamento se compara.',
                  celula: (l: typeof linhas[number]) => {
                    const v = l.demandaMesCheia;
                    if (!v) return <span className="text-gray-300">—</span>;
                    return <span className="tabular-nums text-amber-700">{fmt(v)}</span>;
                  },
                },
                {
                  id: 'venda-fabrica',
                  rotulo: 'fábrica (Em linha)',
                  pai: 'venda',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-amber-600">{fmt(l.demandaFabrica || 0)}</span>
                  ),
                },
                {
                  id: 'venda-lojas',
                  rotulo: 'lojas (Em linha)',
                  pai: 'venda',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-amber-600">{fmt(l.demandaLojas || 0)}</span>
                  ),
                },
                {
                  id: 'venda-perm',
                  rotulo: 'permanente',
                  pai: 'venda',
                  expansivel: true,
                  celula: (l: typeof linhas[number]) => <span className="text-amber-600">{fmt(l.demanda)}</span>,
                },
                {
                  id: 'venda-perm-lancada',
                  rotulo: 'projeção lançada no sistema',
                  pai: 'venda-perm',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-gray-500">{l.baseLancada ? fmt(l.baseLancada) : '—'}</span>
                  ),
                },
                {
                  id: 'venda-perm-modelo',
                  rotulo: 'modelo (regra de crescimento)',
                  pai: 'venda-perm',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-gray-500">{l.baseModelo ? fmt(l.baseModelo) : '—'}</span>
                  ),
                },
                {
                  id: 'venda-el',
                  rotulo: 'edição limitada',
                  pai: 'venda',
                  expansivel: true,
                  celula: (l: typeof linhas[number]) => <span className="text-amber-600">{fmt(l.demandaEl || 0)}</span>,
                },
                {
                  id: 'venda-el-base',
                  rotulo: 'base: venda da coleção',
                  pai: 'venda-el',
                  celula: (l: typeof linhas[number]) =>
                    l.elBase ? (
                      <>
                        <span className="text-gray-500">{fmt(l.elBase.fabricaBase + l.elBase.lojasBase)}</span>
                        <div className="text-[10px] text-gray-400">
                          em {l.elBase.anoFonte}
                          {l.elBase.fonte.includes('recuo') ? ' (recuo)' : ''}
                        </div>
                      </>
                    ) : (
                      <span className="text-gray-400">projeção gravada</span>
                    ),
                },
                {
                  id: 'venda-el-canal',
                  rotulo: 'fábrica × fator + lojas',
                  pai: 'venda-el',
                  celula: (l: typeof linhas[number]) =>
                    l.elBase ? (
                      <span className="text-gray-500">
                        {fmt(l.elBase.fabricaBase)}×{String(l.elBase.fatorFabrica).replace('.', ',')}
                        {' + '}{fmt(l.elBase.lojasBase)}
                      </span>
                    ) : (
                      <span className="text-gray-400">—</span>
                    ),
                },
                {
                  valor: (l: MesCapacidadeVenda) => l.capacidadePecas,
                  id: 'capacidade',
                  rotulo: 'Capacidade',
                  forte: true,
                  celula: (l: typeof linhas[number]) => <span className="text-gray-600">{fmt(l.capacidadePecas)}</span>,
                },
                {
                  // PROCESSO numa linha propria (PCP, 25/11/2026): tudo o que ja virou OP e
                  // esta em producao hoje, consumido primeiro. Entra inteiro no primeiro mes.
                  valor: (l: MesCapacidadeVenda) => (linhas.indexOf(l as typeof linhas[number]) === 0 ? processoTotal : 0),
                  id: 'processoOp',
                  rotulo: 'Processo (OP aberta hoje)',
                  dica: 'Tudo o que já virou OP e está em produção hoje, de todos os lotes. É a primeira coisa que a costura faz — vai ser executado antes de janeiro começar —, então entra inteiro no primeiro mês da carga, e os meses seguintes carregam só o plano pendente deles.',
                  celula: (l: typeof linhas[number]) => (linhas.indexOf(l) === 0
                    ? <span className="font-semibold tabular-nums text-violet-600">{fmt(processoTotal)}</span>
                    : <span className="text-gray-300">—</span>),
                },
                {
                  valor: (l: MesCapacidadeVenda) => Number(l.planoCompleto || 0),
                  id: 'plano',
                  rotulo: 'Carga (processo + pendente)',
                  forte: true,
                  expansivel: true,
                  dica: 'Carga do mês = o plano PENDENTE do mês (lote menos o que já virou OP), com a Liebe Move quando ligada. O PROCESSO (o que já virou OP) entra uma vez só, inteiro, no primeiro mês — é feito antes de janeiro começar — e aparece na linha de cima. Embaixo, a ocupação ACUMULADA e o gap em dias — os mesmos números da Cobertura do Plano na tela principal, vindos da mesma conta: dias necessários somados desde o primeiro mês contra os dias de fábrica somados. 207% em outubro é a carga que resta contra os dias que restam; janeiro em 92% é o conjunto, já carregando o atraso de outubro. Em VERMELHO com o marcador SIM é SIMULAÇÃO: plano sugerido e salvo na Sugestão de Plano, ainda não aprovado nem implantado no ERP — a ocupação e o gap ao lado já consideram ela.',
                  celula: (l: typeof linhas[number]) => {
                    // Sem plano lancado, mostra o PREVISTO — a necessidade calculada
                    // contra a projecao de venda, com edicao limitada dentro. Em cinza e
                    // italico, com o rotulo "prev", para ninguem confundir estimativa com
                    // lote emitido: o travessao de antes nao dizia se o mes estava vazio
                    // por decisao ou por ainda nao ter chegado a vez dele.
                    const iCel = linhas.indexOf(l);
                    const total = cargaDoMes(l, iCel);
                    const processoCel = iCel === 0 ? processoTotal : 0;
                    const el = Number(l.planoEl || 0);
                    if (!l.planoCompleto) {
                      if (total <= 0) return <span className="text-gray-300">—</span>;
                      return (
                        <span
                          className="italic text-gray-500"
                          title={`Plano PREVISTO, ainda não emitido: ${fmt(Number(l.planoPrevisto || 0))} de permanente + ${fmt(el)} de edição limitada = ${fmt(total)}. O permanente sai da necessidade por SKU contra a projeção de venda; a edição limitada É a projeção de venda dela. Estimativa, não compromisso.`}
                        >
                          {fmt(total)}
                          <span className="ml-1 align-top text-[9px] font-semibold not-italic text-gray-400">prev</span>
                        </span>
                      );
                    }
                    // Abaixo do numero, o GAP ACUMULADO em dias — o mesmo +6,45d / -5,09d
                    // que a Cobertura do Plano mostra na tela principal, e vindo da mesma
                    // rota (`/api/capacidade/gap-mensal`) de proposito: calcular por aqui
                    // daria um numero proximo mas diferente, e a tela voltaria a "nao
                    // bater". Tentamos antes mostrar os dias do plano do mes ("20,7d de
                    // 21d"), mas aquilo falava do mes INTEIRO enquanto a ocupacao ao lado
                    // fala do que FALTA — duas perguntas na mesma celula. Os campos
                    // (`planoCompletoDias`, `planoDiasAcum`, `planoDispAcum`) seguem
                    // calculados, so nao sao exibidos.
                    const i = linhas.indexOf(l);
                    const ll = leituraLista?.[i];
                    if (ll) {
                      const empurra = ll.empurraPc >= 0.5;
                      const d = empurra ? ll.empurraDias : -ll.ociosaDias;
                      return (
                        <>
                          <span
                            className={l.planoSimulado ? 'font-semibold text-red-600' : 'font-semibold text-violet-700'}
                            title={`${l.planoSimulado ? 'SIMULAÇÃO — plano sugerido e salvo na Sugestão de Plano, ainda não aprovado nem implantado no ERP. ' : ''}Carga = ${processoCel > 0 ? `processo (OP aberta hoje) ${fmt(processoCel)} + ` : ''}plano pendente ${fmt(total - processoCel)}${Number(l.movePecas || 0) > 0 ? ` (com ${fmt(Number(l.movePecas))} da Liebe Move)` : ''}.`}
                          >
                            {fmt(total)}{l.planoSimulado && <span className="ml-1 text-[9px] font-bold align-top">SIM</span>}
                          </span>
                          <div
                            title={`Pela lista (Plano 2027 pela lista, linha Σ Fábrica): ocupação dos grupos e ${empurra ? `${fmt(ll.empurraPc)} peças empurradas para o mês seguinte` : 'capacidade parada'}, em dias.`}
                            className="font-mono text-[10px] font-bold tabular-nums"
                          >
                            {ll.ocupacao !== null && <span className={empurra ? 'text-red-600' : ll.ocupacao >= 0.85 ? 'text-emerald-600' : 'text-amber-600'}>{pct(ll.ocupacao)}</span>}
                            {ll.ocupacao !== null && Math.abs(d) >= 0.05 && <span className="text-gray-300"> · </span>}
                            {Math.abs(d) >= 0.05 && (
                              <span className={d > 0 ? 'text-red-600' : 'text-emerald-600'}>
                                {d > 0 ? '+' : ''}{d.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}d
                              </span>
                            )}
                          </div>
                        </>
                      );
                    }
                    const gap = gapPlanoDias(i) ?? undefined;
                    const ocup = ocupPlanoAcum(i) ?? undefined;
                    return (
                      <>
                        <span
                          className={l.planoSimulado ? 'font-semibold text-red-600' : 'font-semibold text-violet-700'}
                          title={l.planoSimulado ? 'SIMULAÇÃO — plano sugerido e salvo na Sugestão de Plano, ainda não aprovado nem implantado no ERP.' : undefined}
                        >
                          {fmt(total)}{l.planoSimulado && <span className="ml-1 text-[9px] font-bold align-top">SIM</span>}
                        </span>
                        {gap !== undefined && gap !== null && (
                          <div
                            title="Ocupação e gap ACUMULADOS do plano desenhado nesta tela — emitido, previsto e edição limitada — contra a capacidade acumulada. O gap em dias vem da própria produtividade do horizonte (capacidade ÷ dias). Acima de 100% a carga não cabe e transborda."
                            className="font-mono text-[10px] font-bold tabular-nums"
                          >
                            {ocup !== undefined && ocup !== null && (
                              <span className={ocup > 1 ? 'text-red-600' : ocup >= 0.85 ? 'text-emerald-600' : 'text-amber-600'}>
                                {pct(ocup)}
                              </span>
                            )}
                            {ocup !== undefined && ocup !== null && <span className="text-gray-300"> · </span>}
                            <span className={gap > 0 ? 'text-red-600' : 'text-emerald-600'}>
                              {gap > 0 ? '+' : ''}{gap.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}d
                            </span>
                          </div>
                        )}
                      </>
                    );
                  },
                },
                {
                  id: 'planoResto',
                  rotulo: 'restante (ainda sem OP)',
                  pai: 'plano',
                  dica: 'A parte do plano que ainda nao virou OP, e o numero que a linha Producao usa. O que ja virou OP esta na linha de baixo, em processo. As duas entram no disponivel: a partida dele e o estoque ATUAL, que ainda nao conta o que esta na costura.',
                  celula: (l: typeof linhas[number]) => {
                    if (!l.planoCompleto) return <span className="text-gray-300">—</span>;
                    const resto = l.producaoAtual;
                    const fatia = l.planoCompleto > 0 ? resto / l.planoCompleto : 0;
                    return (
                      <>
                        <span className="tabular-nums text-violet-600">{fmt(resto)}</span>
                        <div className="text-[10px] text-gray-400">{pct(fatia)} do plano</div>
                      </>
                    );
                  },
                },
                {
                  id: 'planoEl',
                  rotulo: 'edição limitada (projeção)',
                  pai: 'plano',
                  valor: (l: MesCapacidadeVenda) => Number(l.planoEl || 0),
                  dica: 'A edição limitada nasce e morre na estação: não se repõe, então não há cobertura a calcular — o que a fábrica precisa produzir é o que ela vai vender. Por isso o plano de EL É a projeção de venda dela. Entra somada ao plano do mês inclusive onde há lote lançado, porque o lote só tem permanente: a Sugestão de Plano filtra PERMANENTE e PERMANENTE COR NOVA e nunca emitiu uma peça de EL.',
                  celula: (l: typeof linhas[number]) => (
                    // So onde ela foi de fato SOMADA. Em mes com lote, a EL ja esta dentro
                    // do plano e repetir o numero aqui sugeriria que ele entra por fora.
                    (!l.planoCompleto || l.planoSimulado) && Number(l.planoEl || 0) > 0
                      ? <span className="tabular-nums text-amber-600">{fmt(l.planoEl || 0)}</span>
                      : <span className="text-gray-300">—</span>
                  ),
                },
                {
                  valor: (l: MesCapacidadeVenda) => Number(l.emProcessoMes || 0),
                  id: 'planoProcesso',
                  rotulo: 'já em processo (termina no mês)',
                  pai: 'plano',
                  dica: `Peças já cortadas, na costura, que terminam neste mês — pelo período do lote em que estão. Hoje são ${fmt(emProcessoAtual)} peças em processo no total. Elas entram no disponível junto com a produção: a partida do disponível é o estoque ATUAL menos o pedido pendente, e estoque atual não inclui o que ainda está na fábrica.`,
                  celula: (l: typeof linhas[number]) => (
                    Number(l.emProcessoMes || 0) > 0
                      ? <span className="tabular-nums text-violet-600">{fmt(l.emProcessoMes || 0)}</span>
                      : <span className="text-gray-300">—</span>
                  ),
                },
                {
                  valor: (l: MesCapacidadeVenda) => l.diasNecessarios,
                  id: 'planoNec',
                  rotulo: 'dias necessários (acum.)',
                  pai: 'plano',
                  dica: 'Dias de fábrica que a carga acumulada pede, desde o primeiro mês do horizonte. Sai do tempo de processo da carga dividido pela capacidade diária da fábrica.',
                  celula: (l: typeof linhas[number]) => {
                    const v = l.necAcumPlano;
                    if (v === undefined || v === null) return <span className="text-gray-300">—</span>;
                    return (
                      <span className="tabular-nums text-gray-600">
                        {v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}d
                      </span>
                    );
                  },
                },
                {
                  valor: (l: MesCapacidadeVenda) => l.diasDisponiveis,
                  id: 'planoDisp',
                  rotulo: 'dias de fábrica (acum.)',
                  pai: 'plano',
                  dica: 'Dias que o calendário oferece, acumulados. O mês em curso entra só com o que FALTA dele (outubro/26 entra com 6, não com 21) — é por isso que o primeiro mês aparece tão carregado.',
                  celula: (l: typeof linhas[number]) => {
                    const v = l.dispAcumPlano;
                    if (v === undefined || v === null) return <span className="text-gray-300">—</span>;
                    return (
                      <span className="tabular-nums text-gray-600">
                        {v.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}d
                      </span>
                    );
                  },
                },
                // ── LIEBE MOVE ──────────────────────────────────────────────────────────
                // Marca nova, SEM plano e sem lote no ERP. Entra aqui como carga extra por
                // cima do plano existente, para responder uma pergunta so: a fabrica
                // comporta? Por isso a linha de topo mostra a OCUPACAO ACUMULADA COM a
                // Move, nao as pecas dela — as pecas ficam no nivel de baixo.
                //
                // Nao mexe em estoque, demanda nem cobertura: so a Liebe entra naquele
                // saldo. Somar a venda da Move ali daria um estoque que nao existe.
                {
                  id: 'move',
                  rotulo: 'Liebe Move',
                  forte: true,
                  expansivel: true,
                  dica: 'Marca nova. A Liebe Move ainda não tem lote no ERP e não tem tempo de costura cadastrado — a previsão vem do estudo e os minutos por peça são o valor escolhido no campo acima da tabela. A Projeção de venda e o Plano (completo) já incluem a Move. O número desta linha é a ocupação acumulada com ela somada. Vazio nos meses sem período de plano, onde não existe leitura acumulada a que somar.',
                  celula: (l: typeof linhas[number]) => {
                    const ocup = l.ocupAcumMove;
                    const gap = l.gapAcumMove;
                    if (ocup === undefined && gap === undefined) return <span className="text-gray-300">—</span>;
                    return (
                      <div className="font-mono text-[11px] font-bold tabular-nums">
                        {ocup !== undefined && (
                          <span className={ocup > 1 ? 'text-red-600' : ocup >= 0.85 ? 'text-emerald-600' : 'text-amber-600'}>
                            {pct(ocup)}
                          </span>
                        )}
                        {ocup !== undefined && gap !== undefined && <span className="text-gray-300"> · </span>}
                        {gap !== undefined && (
                          <span className={gap > 0 ? 'text-red-600' : 'text-emerald-600'}>
                            {gap > 0 ? '+' : ''}{gap.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}d
                          </span>
                        )}
                      </div>
                    );
                  },
                },
                {
                  id: 'move-pecas',
                  rotulo: 'peças previstas (estudo)',
                  pai: 'move',
                  dica: 'Previsão de venda da Liebe Move no mês, somando as quatro famílias do estudo. A família STUDIO é edição limitada (multimarcas até abril, lojas até maio) e zera de junho em diante — por isso o segundo semestre cai.',
                  celula: (l: typeof linhas[number]) => (
                    Number(l.movePecas || 0) > 0
                      ? <span className="tabular-nums text-sky-700">{fmt(l.movePecas || 0)}</span>
                      : <span className="text-gray-300">—</span>
                  ),
                },
                {
                  id: 'move-dias',
                  rotulo: 'dias de fábrica que consome',
                  pai: 'move',
                  dica: 'Peças do mês × minutos por peça ÷ capacidade diária da fábrica. É o acréscimo do MÊS; a linha de cima já mostra o efeito acumulado, que é como a capacidade se lê.',
                  celula: (l: typeof linhas[number]) => (
                    Number(l.moveDias || 0) > 0
                      ? (
                        <span className="tabular-nums text-sky-700" title={`${l.moveMinPeca?.toLocaleString('pt-BR')} min/peça`}>
                          {Number(l.moveDias).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}d
                        </span>
                      )
                      : <span className="text-gray-300">—</span>
                  ),
                },
                {
                  id: 'sobra',
                  rotulo: 'Sobra do mês (entra − sai)',
                  forte: true,
                  dica: 'O que move o Disponível de um mês para o outro: o que entra (a produção do cenário mais as peças que já estavam na costura e terminam no mês) menos a Venda total do topo. O que entra nunca passa da Capacidade do mês — ela já embute terminar o que está na linha. Passe o mouse no número para ver a conta aberta.',
                  celula: (l: typeof linhas[number]) => {
                    const d = sobraTabela(l);
                    // Sobra zero no modo de teto nao e buraco de calculo: e o estoque parado
                    // na cobertura de politica, com a fabrica produzindo o que vende. Sem
                    // dizer isso, o "+0" parecia defeito.
                    const freado = limitadoPorTeto[linhas.indexOf(l)];
                    const proc = Number(l.emProcessoMes || 0);
                    const conta = `${fmt(l.producao)} de produção${proc > 0 ? ` + ${fmt(proc)} já em processo` : ''} − ${fmt(demandaTotal(l))} de venda`;
                    return (
                      <span className={d >= 0 ? 'text-emerald-700' : 'text-red-700'} title={conta}>
                        {d >= 0 ? '+' : '−'}{fmt(Math.abs(d))}
                        {freado && <div className="text-[10px] font-normal text-indigo-500">no teto de estoque</div>}
                      </span>
                    );
                  },
                },
                {
                  id: 'disponivel',
                  rotulo: 'Disponível fim do mês',
                  forte: true,
                  expansivel: true,
                  celula: (l: typeof linhas[number]) => (
                    <span className={`font-semibold ${disponivelTabela[linhas.indexOf(l)] < 0 ? 'text-red-700' : 'text-gray-900'}`}>
                      {fmt(disponivelTabela[linhas.indexOf(l)])}
                    </span>
                  ),
                },
                ...(temQueda ? [{
                  id: 'disponivel-queda',
                  rotulo: rotuloQueda,
                  pai: 'disponivel',
                  dica: 'Como ficaria o Disponível se a venda cair pela tendência (faixa vermelha acima do gráfico) e o plano continuar o mesmo: o que deixa de ser vendido fica no estoque. Embaixo, quanto sobe — acumulado, continua depois que a queda acaba.',
                  celula: (l: typeof linhas[number]) => celulaQueda(disponivelTabela[linhas.indexOf(l)], linhas.indexOf(l)),
                }] : []),
                ...(totalCurvaHoje > 0 ? CURVAS.map((c) => ({
                  id: `disponivel-${c}`,
                  rotulo: `curva ${c}`,
                  pai: 'disponivel',
                  dica: `Teto desta curva: ${fmt(Number(tetoPorCurva?.[c] || 0))} peças — acima dele o número fica vermelho com o excedente ao lado. Fatia da curva ${c} no disponível de hoje: ${pct(fatiaCurva(c))} (${fmt(Number(disponivelCurvaHoje?.[c] || 0))} peças), mantida ao longo do horizonte. O modelo projeta o estoque do conjunto, não por curva — então esta abertura é PREMISSA, não medição: ela supõe que o mix de curvas do estoque não muda. Se a fábrica produzir desproporcionalmente numa curva, a realidade se afasta disto.`,
                  celula: (l: typeof linhas[number]) => {
                    const valor = disponivelTabela[linhas.indexOf(l)] * fatiaCurva(c);
                    const limite = Number(tetoPorCurva?.[c] || 0);
                    const passou = limite > 0 && valor > limite;
                    return (
                      <span className={`tabular-nums ${passou ? 'font-semibold text-red-700' : 'text-gray-900'}`}>
                        {fmt(valor)}
                        <div className="text-[10px] text-gray-600">
                          {pct(fatiaCurva(c))}
                          {passou && <span className="ml-1 text-red-700">+{fmt(valor - limite)}</span>}
                        </div>
                      </span>
                    );
                  },
                })) : []),
                {
                  id: 'info',
                  rotulo: 'Informativo',
                  expansivel: true,
                  celula: () => <span className="text-gray-300">·</span>,
                },
                // A Producao planejada saia aqui (o nivelado do mes, com o recorte
                // "24.655 plano + 120.077 em processo" no mes corrente). Saiu a pedido: a
                // leitura de quanto o plano entrega agora esta na linha do Plano e no
                // Disponível só com o plano, sem precisar de uma terceira versao do mesmo
                // numero. `producao` e `producaoAtual` seguem no calculo — o nivelamento,
                // o grafico e o disponivel dependem deles.
                {
                  id: 'dispPlano',
                  rotulo: 'Disponível só com o plano',
                  pai: 'info',
                  dica: 'O Disponível de cima assume a fábrica rodando CHEIA — nos meses livres ela produz até o teto, e o plano entra só como piso. Esta linha assume o contrário: sai exatamente o que está lançado, nada é puxado para frente. Mesma base e mesma venda; a única troca é capacidade por plano, então a diferença entre as duas linhas é o quanto se depende de puxar trabalho. Só vai até janeiro, que é até onde existe plano.',
                  celula: (l: typeof linhas[number]) => {
                    const v = disponivelPlano[linhas.indexOf(l)];
                    if (v === null || v === undefined) return <span className="text-gray-300">—</span>;
                    const delta = v - disponivelTabela[linhas.indexOf(l)];
                    return (
                      <>
                        <span className={`font-semibold ${v < 0 ? 'text-red-700' : 'text-violet-700'}`}>{fmt(v)}</span>
                        {Math.abs(delta) >= 1 && (
                          <div className="text-[10px] font-normal text-gray-400">
                            {delta > 0 ? '+' : '−'}{fmt(Math.abs(delta))} vs capacidade
                          </div>
                        )}
                      </>
                    );
                  },
                },
                // A Ocupacao acumulada saia aqui (222% / +7,3d acum. em outubro) e discordava
                // da propria linha do Plano logo acima (207% / +6,45d): uma vinha da conta
                // interna deste componente, a outra da rota que alimenta a Cobertura do
                // Plano. Dois numeros para a mesma pergunta na mesma tela. Fica so o do
                // Plano, que e o que bate com a tela principal. Os campos `ocupacaoAcum`,
                // `gapAcum` e `ocupacao` seguem calculados — o nivelamento e a faixa de
                // resumo usam eles.
                {
                  id: 'fisico',
                  rotulo: 'Estoque físico previsto (s/ abater pedidos)',
                  pai: 'info',
                  dica: 'Estoque físico de TODA a Liebe (estoque + processo, SEM abater a carteira pendente). São duas parcelas: a do recorte planejável — EM LINHA e NOVA COLEÇÃO —, que parte da posição de hoje e anda pela produção menos a venda; e a de FORA dele (EM LINHA NÃO COMPRAR MP, OPORTUNIDADE, TERCEIROS…), que entra fixa porque não tem plano nem projeção para caminhar, e desce sozinha conforme é vendida, já que a leitura é refeita a cada carga. Não soma o em-processo de novo: peça que sai da costura já estava contada aqui, só muda de prateleira — é por isso que o Disponível ao lado sobe nos meses em que o processo termina e esta linha não.',
                  celula: (l: typeof linhas[number]) => (
                    <span
                      className="text-slate-700"
                      title={Number(estoqueForaDoPlano || 0) > 0
                        ? `${fmt(l.estoque)} do recorte planejável + ${fmt(estoqueForaDoPlano!)} de fora dele (não comprar MP, oportunidade, terceiros) = ${fmt(fisicoPrevisto[linhas.indexOf(l)])}. Estoque + processo, sem abater a carteira.`
                        : 'estoque + processo, sem abater a carteira pendente'}
                    >
                      {fmt(fisicoPrevisto[linhas.indexOf(l)])}
                    </span>
                  ),
                },
                ...(temQueda ? [{
                  id: 'fisico-queda',
                  rotulo: `Estoque físico ${rotuloQueda}`,
                  pai: 'info',
                  dica: 'Como ficaria o estoque físico se a venda cair pela tendência e o plano continuar o mesmo. Sobe pelo mesmo valor do Disponível: a carteira não muda, só o que deixa de ser vendido.',
                  celula: (l: typeof linhas[number]) => celulaQueda(fisicoPrevisto[linhas.indexOf(l)], linhas.indexOf(l)),
                }] : []),
                {
                  id: 'pendente',
                  rotulo: 'Carteira pendente',
                  pai: 'info',
                  expansivel: true,
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-rose-700">−{fmt(l.carteira)}</span>
                  ),
                },
                {
                  id: 'pendente-firme',
                  rotulo: 'firme hoje (pedido já colocado)',
                  pai: 'pendente',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-gray-500">
                      {Number(l.pendenteSaldo) > 0 ? fmt(l.pendenteSaldo || 0) : '—'}
                    </span>
                  ),
                },
                {
                  id: 'pendente-baixa',
                  rotulo: 'entregue no mês (agenda do ERP)',
                  pai: 'pendente',
                  celula: (l: typeof linhas[number]) => (
                    <span className="text-gray-500">{l.pendenteBaixa ? fmt(l.pendenteBaixa) : '—'}</span>
                  ),
                },
              ] as const;
              // Parentesco derivado da propria lista: evita manter um mapa em paralelo que
              // sai de sincronia na primeira linha nova.
              const paiDe: Record<string, string> = {};
              defs.forEach((d) => { if ('pai' in d && d.pai) paiDe[d.id] = d.pai; });
              // As tres linhas da Move so existem com a simulacao LIGADA. Desligada, a
              // pagina nem calcula os campos, e deixar as linhas na tabela so acrescentaria
              // tres fileiras de travessao.
              const temMove = linhas.some((l) => l.movePecas !== undefined);
              return defs
              .filter((linha) => temMove || !linha.id.startsWith('move'))
              // Visibilidade em CADEIA: um neto so aparece se o pai e o avo estiverem abertos.
              // O zebrado usa a posicao VISIVEL, senao abrir um nivel trocaria a cor de todas
              // as linhas de baixo.
              .filter((linha) => {
                let pai = 'pai' in linha ? (linha.pai as string) : null;
                while (pai) {
                  if (abertos[pai] === false) return false;
                  pai = paiDe[pai] || null;
                }
                return true;
              })
              .map((linha, idx) => {
                // Profundidade pela cadeia de pais, para o recuo acompanhar o nivel.
                let nivel = 0;
                let ancestral: string | null = 'pai' in linha ? (linha.pai ?? null) : null;
                while (ancestral) {
                  nivel += 1;
                  ancestral = paiDe[ancestral] || null;
                }
                const ehFilho = nivel > 0;
                const expansivel = 'expansivel' in linha;
                const aberto = expansivel ? abertos[linha.id] !== false : false;
                // A `dica` das linhas estava sendo escrita e nunca exibida — a explicacao
                // do Plano (completo) existia no codigo e nao chegava na tela. Vai no
                // rotulo, com `cursor-help` para o tracejado avisar que tem texto ali.
                const dica = 'dica' in linha ? (linha.dica as string) : undefined;
                return (
                  <tr key={linha.id} className={`border-t border-gray-100 ${idx % 2 === 1 ? 'bg-gray-50' : ''}`}>
                    <td
                      title={dica}
                      className={`sticky left-0 z-10 px-4 py-3 text-left whitespace-nowrap ${
                        idx % 2 === 1 ? 'bg-gray-50' : 'bg-white'
                      } ${'forte' in linha ? 'font-semibold text-gray-800' : 'text-gray-600'} ${
                        ehFilho ? `py-2 text-xs font-normal text-gray-500 ${nivel === 1 ? 'pl-9' : 'pl-16'}` : ''
                      } ${dica ? 'cursor-help decoration-dotted underline-offset-4 [text-decoration-line:underline]' : ''}`}
                    >
                      {expansivel ? (
                        <button
                          onClick={() => setAbertos((a) => ({ ...a, [linha.id]: a[linha.id] === false }))}
                          className="inline-flex items-center gap-1 hover:text-gray-900"
                          title={aberto ? 'Recolher níveis' : 'Abrir níveis'}
                        >
                          <span className="inline-block w-2 text-[10px] text-gray-400">{aberto ? '▾' : '▸'}</span>
                          {linha.rotulo}
                        </button>
                      ) : (
                        <>
                          {ehFilho && <span className="mr-1 text-gray-300">└</span>}
                          {linha.rotulo}
                        </>
                      )}
                    </td>
                    {linhas.map((l, i) => {
                      // MARCA DE MUDANCA. So nas linhas que expoem um `valor` — as de DADO.
                      // As derivadas (sobra, disponivel) se movem por consequencia dessas, e
                      // marcar todas pintaria a tabela inteira sem dizer a origem de nada.
                      const outro = 'valor' in linha && temComparacao ? compPorMes.get(l.mes) : undefined;
                      const vAgora = outro && 'valor' in linha ? linha.valor(l) : null;
                      const vOutro = outro && 'valor' in linha ? linha.valor(outro) : null;
                      const mudou = vAgora !== null && vOutro !== null && Math.abs(vAgora - vOutro) >= 1;
                      return (
                      <td
                        key={l.mes}
                        title={mudou ? `Em ${rotuloComparacao}: ${fmt(vOutro!)} (${vAgora! > vOutro! ? '+' : '−'}${fmt(Math.abs(vAgora! - vOutro!))})` : undefined}
                        className={`px-3 text-center font-mono whitespace-nowrap ${
                          ehFilho ? 'py-2 text-xs' : 'py-3'
                        } ${
                          i === primeiroProjetado && primeiroProjetado > 0 ? 'border-l-2 border-l-amber-400 border-dashed' : ''
                        } ${mudou ? 'bg-fuchsia-50 ring-1 ring-inset ring-fuchsia-300' : ''}`}
                      >
                        {linha.celula(l)}
                        {mudou && (
                          <div className="text-[10px] font-semibold text-fuchsia-700">
                            Δ {vAgora! > vOutro! ? '+' : '−'}{fmt(Math.abs(vAgora! - vOutro!))}
                          </div>
                        )}
                      </td>
                      );
                    })}
                  </tr>
                );
              });
            })()}
          </tbody>
        </table>
      </div>
      {analiseAberta && <AnaliseProjecaoModal meses={linhas} onClose={() => setAnaliseAberta(false)} />}
      <div className="px-5 py-3 border-t text-xs text-gray-500">
        Férias coletivas consideradas em 2026 e 2027: <strong>{DIAS_FIXOS_POR_MES[12]} dias</strong> em dezembro e <strong>{DIAS_FIXOS_POR_MES[1]} dias</strong> em janeiro.
      </div>
    </div>
  );
}
