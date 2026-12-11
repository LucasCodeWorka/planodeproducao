'use client';

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarOff, Camera, ChevronDown, ChevronRight, History, LayoutGrid, Loader2, RefreshCw, TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import Sidebar from '../components/Sidebar';
import PainelCapacidade, { type ResumoDiasCapacidade } from '../components/PainelCapacidade';
import CapacidadeVsVenda, { MesCapacidadeVenda } from '../components/CapacidadeVsVenda';
import OcupacaoPorGrupo, { type GrupoOcupacao } from '../components/OcupacaoPorGrupo';
import PlanoPelaLista from '../laboratorio-capacidade/PlanoPelaLista';
import type { LeituraListaMes } from '../laboratorio-capacidade/ProducaoDistribuida';
import { calendario } from '../laboratorio-capacidade/matriz';
import ProjetadoVsRealizado, { type MesFechado } from '../components/ProjetadoVsRealizado';
import CenariosSalvos, { type CenarioSalvo } from '../components/CenariosSalvos';
import ResumoMudancas from '../components/ResumoMudancas';
import { diasDeFabricaNoMes, diasDeParadaNoMes, diasUteisNoMes, paradasDoMes } from '../lib/feriados';
import { authHeaders, getToken } from '../lib/auth';
import { fetchNoCache } from '../lib/api';
import { PERIODOS_PLANO, campoDoPeriodo, deslocamentoDesde, periodoDeHoje, type PeriodoPlano } from '../lib/periodos';
import { CRESCIMENTO_FABRICA_PADRAO, fatorFabricaMes } from '../lib/regraProjecao';
import { MIN_PECA_MOVE_PADRAO, TOTAL_ANO_MOVE, pecasMove } from '../lib/liebeMove';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

// Tira uma carga (PER:min,...) de outra, período a período. Usado para separar a Liebe Move
// — que vai direcionada ao grupo/família dela — do resto da carga extra, que segue rateado.
function subtrairCarga(total: string, parte: string): string {
  if (!parte) return total;
  const menos = new Map(parte.split(',').map((x) => { const [k, v] = x.split(':'); return [k, Number(v) || 0] as [string, number]; }));
  return total.split(',').filter(Boolean).map((x) => {
    const [k, v] = x.split(':');
    const resto = Math.round((Number(v) || 0) - (menos.get(k) || 0));
    return resto > 0 ? `${k}:${resto}` : '';
  }).filter(Boolean).join(',');
}
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'] as const;
type Month = typeof MONTHS[number];
const CURVAS = ['A', 'B', 'C', 'D'] as const;
type Curva = typeof CURVAS[number];
// Uma cor por mês. O fundo entra só nas linhas filhas: na linha-pai já existe a cor do
// bloco, e pintar coluna por cima embolaria as duas leituras.
const MONTH_LABELS = ['SET', 'OUT', 'NOV', 'DEZ', 'JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const MES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const PERIODOS_CAPACIDADE = ['MA', 'PX', 'UL', 'QT'] as const;
// Chave para reexibir o painel de Capacidade, hoje coberto pelo relatorio abaixo dele.
const MOSTRAR_PAINEL_CAPACIDADE = false;
// Idem para a tabela da Visao Geral, que hoje duplica o que o relatorio ja mostra.
const MOSTRAR_TABELA_VISAO_GERAL = false;
// Ocupação por grupo de produto: substituída pelo Plano 2027 pela lista (19/11/2026). true
// volta a buscá-la (a tela só a mostra no modo foto de cenários antigos).
const MOSTRAR_OCUPACAO_POR_GRUPO = false;
// Idem para a faixa de cobertura-alvo: o estado continua valendo nos defaults.
const MOSTRAR_COBERTURA_ALVO = false;
// Idem para a previsao de termino do plano corrente (MA).
const MOSTRAR_PREVISAO_TERMINO = false;
// TENDÊNCIA DE QUEDA NA VENDA (PCP e diretoria, 24/11/2026). Out e nov venderam abaixo do
// projetado e a leitura é que a tendência continua. Padrão da tela, sem clique: a projeção
// de venda dos próximos N meses (a partir do mês seguinte ao corrente) cai pela MÉDIA de
// dois desvios medidos — o do ano nos meses fechados (projetado × realizado) e o do mês em
// curso (vendido + o que falta, contra o projetado do mês cheio). Em 24/11: −16,5% e −5,4%,
// média −11%. Só a Liebe: a Liebe Move é marca nova, com estudo próprio. A projeção NÃO é
// trocada: o gráfico de Venda mostra o valor de hoje e uma seta até onde ele pode cair.
const OPCOES_QUEDA_MESES = [4, 6, 8, 0] as const;
const QUEDA_MESES_PADRAO = 4;
const CHAVE_QUEDA_MESES = 'vg2.quedaVendaMeses';
const CHAVE_GRUPO_SIMULADO = 'vg2.grupoSimulado.v1';
const CORES_MES = [
  { th: 'text-blue-700',    td: 'bg-blue-50/60' },
  { th: 'text-violet-700',  td: 'bg-violet-50/60' },
  { th: 'text-emerald-700', td: 'bg-emerald-50/60' },
  { th: 'text-amber-700',   td: 'bg-amber-50/60' },
  { th: 'text-rose-700',    td: 'bg-rose-50/60' },
  { th: 'text-cyan-700',    td: 'bg-cyan-50/60' },
] as const;

type ProjectionItem = { idproduto: string; referencia: string; media_3m?: number; projecoes: Record<Month, number> };
type MatrixRow = { produto?: { idproduto?: string | number; referencia?: string; continuidade?: string }; estoques?: { estoque_atual?: number; estoque_disponivel?: number; em_processo?: number; estoque_minimo?: number }; demanda?: { media_vendas_3m?: number; pedidos_pendentes?: number }; plano?: { ma?: number; px?: number; ul?: number; qt?: number } };
type PctContinuidade = { permanente: number; corNova: number; edicaoLimitada: number };
// Insumos por SKU guardados crus: o laço mês a mês virou memo para reagir ao seletor
// de cobertura sem refazer as consultas.
type BaseSku = { id: string; curva: Curva; projecoes: Record<Month, number>; projecoesModelo: Record<Month, number>; projecoesLancadas: Partial<Record<Month, number>>; estoqueInicial: number; minimo: number; lote: number; tempo: number };
type Group = { grupo: string; capacidade_diaria: number };
type RealCapacity = { grupo: string; minutosTrabalhados: number; diasComMovimento: number; mes?: string };
type MonthRow = { mes: Month; demanda: number; producao: number; producaoPorCurva: Record<Curva, number>; estoque: number; cobertura: number; carga: number; capacidade: number; capacidadePecas: number; diasDisponiveis: number; diasNecessarios: number; utilizacao: number };
type VendasCanal = { fabrica: Record<string, number>; lojas: Record<string, number> };
type Totalizador = { fabrica: number; fabricaAjustada: number; lojas: number; total: number };

// Posição atual dos SKUs em linha da matriz. `emProcessoPorPeriodo` ainda não existe na
// matriz, então o processo entra só como total.
type Posicao = { skus: number; estoqueAtual: number; pedidosPendentes: number; estoqueDisponivel: number; emProcesso: number };

type PlanoPeriodo = { qtdLote: number; qtdGerouOp: number };
type ElDetalheMes = { anoFonte: number; fonte: string; fatorFabrica: number; fabricaBase: number; lojasBase: number; fabrica: number; lojas: number; quantidade: number };

type PlanoCurva = Record<string, Record<Curva, { lote: number; op: number }>>;

// Linha crua de /api/producao/lotes-execucao-matriz: uma por SKU x periodo do plano.
type LoteExecucaoRow = { referencia: string; periodo: string; qtdLote: number; qtdFinalizada: number; qtdProcesso: number };

// Processo móvel (etapa 3 da issue #12): o que está em OP aberta hoje, por período do
// plano, e uma previsão de quanto estará em processo nos próximos meses — assumindo que a
// produção decidida num mês fica "em processo" por `leadTimeMeses` antes de virar estoque.
// Capacidade que rola com o mês (etapa 4): quanto ainda cabe no mês corrente e quando o
// plano do período MA deve terminar, dado o ritmo real de produção.
type ProcessoCapacidade = {
  processoPorPeriodo: Record<string, number>;
  leadTimeDias: number;
  cargaRestanteMA: number;
  capacidadeRestanteMes: number;
  minutosExecutadosMesAtual: number;
  diasUteisRestantes: number;
  previsaoTermino: string | null;
};

const fmt = (n: number) => Math.round(n || 0).toLocaleString('pt-BR');
const fmtPct = (n: number) => `${Math.round(n || 0)}%`;
const norm = (v: unknown) => String(v || '').trim().toUpperCase();
// Soma dias úteis (seg-sex) a partir de hoje — usado só para estimar quando o plano
// corrente termina; não desconta feriados.
const addDiasUteis = (base: Date, dias: number) => {
  const data = new Date(base);
  let restantes = Math.max(0, Math.round(dias));
  while (restantes > 0) {
    data.setDate(data.getDate() + 1);
    const diaSemana = data.getDay();
    if (diaSemana !== 0 && diaSemana !== 6) restantes -= 1;
  }
  return data;
};

export default function VisaoGeral2Page() {
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(false);
  // Blocos da Visão Geral abertos por padrão; o clique no bloco fecha para a leitura macro.
  const [abertos, setAbertos] = useState<Record<string, boolean>>({});
  // 'curva' usa a cobertura mínima configurada para cada curva ABC — é a política da casa
  // e o padrão. Um número no lugar dela aplica o mesmo alvo a todo SKU, para simulação.
  // O recálculo é local, sem refazer as consultas.
  const [modoCobertura, setModoCobertura] = useState<'curva' | number>('curva');
  // Multiplica a política por curva. Vive só nesta tela: a config global continua
  // valendo para a Sugestão de Plano, senão as duas passariam a divergir em silêncio.
  const [multiplicadorCobertura, setMultiplicadorCobertura] = useState(3);
  // Mesma configuração de cobertura que a Sugestão de Plano usa; aqui é só consulta.
  const [cfgCurvas, setCfgCurvas] = useState({
    cobertura_min_a: 0.5, cobertura_max_a: 1.0,
    cobertura_min_b: 1.0, cobertura_max_b: 2.0,
    cobertura_min_c: 1.0, cobertura_max_c: 2.5,
    cobertura_min_d: 1.0, cobertura_max_d: 3.0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Capacidade vem pronta do backend, a mesma conta da tela de Capacidade e da Reducao de
  // Plano. Busca separada do carregar(): e barata, cacheada no servidor, e se falhar o
  // painel some sem derrubar o resto da pagina.
  const [resumoDias, setResumoDias] = useState<(ResumoDiasCapacidade & {
    periodos?: Record<string, number>;
  }) | null>(null);
  // Projecao de edicao limitada do ano destino, vinda do historico de colecoes. Fica fora do
  // `rawData` porque vem de outro endpoint e nao deve segurar o carregamento da tela: se
  // falhar, a tabela mostra so o permanente, que e o comportamento antigo.
  const [elDetalheBruto, setElDetalheBruto] = useState<Record<string, ElDetalheMes> | null>(null);
  // Abertura do calculo de edicao limitada por mes: base de fabrica e lojas, ano de origem
  // e fator aplicado. E o terceiro nivel da linha de projecao.
  // Mesmo detalhe, mas para o ANO BASE (nao o destino): da o canal (fabrica x lojas)
  // medido de edicao limitada para nov/dez do ano corrente, meses ainda abertos que
  // tambem usam recuo. Sem isto, os meses REAIS (travado) ficavam sem canal proprio e
  // caiam no rateio generico dos permanentes (~85% fabrica o ano inteiro), quando o
  // canal real de edicao limitada e muito sazonal (nov ~74% fabrica, dez ~35% -
  // dezembro e mes de loja, Natal).
  const [elDetalheBaseBruto, setElDetalheBaseBruto] = useState<Record<string, ElDetalheMes> | null>(null);
  // Cenario de crescimento da fabrica: troca a taxa padrao (0%) em todo o modelo
  // (permanentes e edicao limitada, 2027 e o fechamento de 2026 que ainda falta). Abril e
  // maio ficam sempre em +20% (fatorFabricaMes). As bases são carregadas uma vez com taxa zero; o clique apenas
  // recompõe os valores no navegador, sem buscar novamente matriz, capacidade ou vendas.
  const [cenarioFabrica, setCenarioFabrica] = useState<number>(CRESCIMENTO_FABRICA_PADRAO);
  // Liebe Move: nasce DESLIGADA. A marca ainda nao tem plano nem lote no ERP, entao a
  // leitura padrao da tela tem que continuar sendo a da Liebe — a Move e uma pergunta que
  // o PCP liga quando quer fazer, nao um numero que muda a tela sozinho.
  const [incluirMove, setIncluirMove] = useState(true);
  // Tendência de queda na venda: quantos meses à frente ela vale (0 = sem queda).
  const [quedaMeses, setQuedaMesesEstado] = useState<number>(QUEDA_MESES_PADRAO);
  useEffect(() => {
    try {
      const salvo = window.localStorage.getItem(CHAVE_QUEDA_MESES);
      if (salvo !== null && (OPCOES_QUEDA_MESES as readonly number[]).includes(Number(salvo))) setQuedaMesesEstado(Number(salvo));
    } catch { /* sem storage: fica o padrão */ }
  }, []);
  const setQuedaMeses = (n: number) => {
    setQuedaMesesEstado(n);
    try { window.localStorage.setItem(CHAVE_QUEDA_MESES, String(n)); } catch { /* sem storage */ }
  };
  // Tempos MEDIDOS por grupo de produto, da `/api/capacidade/tempos-por-grupo`. A Move nao
  // tem tempo proprio, entao cada familia dela aponta para um grupo que a fabrica ja produz
  // e herda o minuto dele — premissa conferivel no lugar de um numero digitado no olho.
  type TempoGrupo = { grupo: string; referencias: number; min_peca_medio: number; min_peca_minimo: number; min_peca_maximo: number };
  const [temposPorGrupo, setTemposPorGrupo] = useState<TempoGrupo[]>([]);
  const [ocupacaoGrupo, setOcupacaoGrupo] = useState<{ dados: GrupoOcupacao[]; capacidadeDiariaTotal: number; temMedida: boolean } | null>(null);
  const [fechamento, setFechamento] = useState<{ ano: number; meses: MesFechado[] } | null>(null);
  const [erroFechamento, setErroFechamento] = useState<string | null>(null);
  // Comeca CARREGANDO, nao vazio. O bloco tem busca propria e a rota e lenta; ate ela
  // responder a tela simplesmente nao desenhava nada ali, e isso se parece com deploy que
  // nao subiu — foi exatamente a leitura que o PCP fez no Render em 05/11/2026.
  const [carregandoFechamento, setCarregandoFechamento] = useState(true);
  // Como a ocupacao acha a celula de cada carga. Comeca no cadastro, que e a leitura
  // que a Sugestao de Plano ja usa — trocar o padrao faria duas telas discordarem.
  // Ocupação por grupo: só a LISTA referência → grupo (decisão do PCP, 18/11/2026).
  const alocacaoOcup = 'lista' as const;
  const [carregandoOcup, setCarregandoOcup] = useState(false);
  // Minuto por peca da Move: a media das referencias que a fabrica JA produz, ponderada
  // pelo numero de referencias de cada grupo. Da 8,96.
  //
  // Chegamos aqui depois de duas tentativas piores. A primeira foi um numero digitado na
  // tela, que ninguem conseguia conferir. A segunda apontava cada familia da Move para um
  // grupo de produto e herdava o tempo dele — mais preciso, mas o PCP dispensou, e com
  // razao: medido, a faixa inteira de incerteza (de CALCA a 5,48 ate SUTIA a 10,78) muda o
  // custo anual da Move de 4,8 para 9,4 dias de fabrica. Em 2027 inteiro. O veredito
  // ("cabe") e o mesmo nas duas pontas, entao refinar a premissa nao mudaria decisao
  // nenhuma — so acrescentava quatro seletores na tela.
  //
  // Se um dia a Move tiver tempo proprio cadastrado, ele entra pelo mesmo caminho de todo o
  // resto e esta conta sai.
  // Os tempos da PROPRIA Move ganham de tudo. Antes a tela usava a media das referencias
  // que a fabrica ja produz (8,97) como procuracao, porque a Move era estudo e nao tinha
  // tempo cadastrado. Agora tem. Quem nao tem entra como zero, a pedido do PCP — e e por
  // isso que a cobertura aparece ao lado do numero.
  // Min/peca da Liebe Move pelos tempos DELA. `semTempo` entra como zero, por decisao do
  // PCP — por isso a cobertura viaja junto e aparece na tela.
  // Estoque fisico que fica fora do recorte planejavel — soma na linha de estoque.
  // Como a Ocupacao por grupo escreve o percentual: acumulado (o padrao) ou em meses,
  // que e como a diretoria le. So visual — nenhuma conta do backend muda.
  const [unidadeOcup, setUnidadeOcup] = useState<'dias' | 'meses'>('dias');
  const [estoqueFora, setEstoqueFora] = useState(0);
  // Estoque fisico de HOJE, a marca LIEBE inteira. E onde a linha do fisico comeca.
  const [estoqueFisicoHoje, setEstoqueFisicoHoje] = useState(0);
  const [moveMedido, setMoveMedido] = useState<{ minPeca: number; comTempo: number; skus: number } | null>(null);
  const minPecaMove = useMemo(() => {
    if (moveMedido && moveMedido.minPeca > 0) return moveMedido.minPeca;
    const refs = temposPorGrupo.reduce((a, t) => a + t.referencias, 0);
    if (!refs) return MIN_PECA_MOVE_PADRAO;
    return temposPorGrupo.reduce((a, t) => a + t.min_peca_medio * t.referencias, 0) / refs;
  }, [temposPorGrupo, moveMedido]);
  // Perfil sazonal da produtividade diaria, por mes do calendario. Sem ele a capacidade
  // do ultimo mes fechado vale para os 15 meses do horizonte, e a variacao real de 14%
  // entre o melhor e o pior mes some.
  // So o indice ATUAL, dos grupos ativos. Existia tambem um "anterior" (todos os locais do
  // ERP, como era antes de desativar Progresso e Oficina Atila) para um cenario comparativo
  // que nao existe mais. E o `nivel` daqui que define a capacidade em pecas — a capacidade
  // diaria do dias-resumo se cancela na conta da tabela.
  const [indiceMensalAtual, setIndiceMensalAtual] = useState<{ nivel: number; data: Record<string, number> } | null>(null);
  // Férias de fevereiro entram no cenário inicial; o PCP pode desligá-las no cabeçalho.
  const [comFerias, setComFerias] = useState(true);
  const [aplicarJornada42, setAplicarJornada42] = useState(true);
  // Metas de capacidade para o futuro: o nivel medido no ERP continua intacto.
  const [ganhoEficiencia, setGanhoEficiencia] = useState(false);
  const [sabadosPorPeriodo, setSabadosPorPeriodo] = useState<Record<string, number>>(
    () => Object.fromEntries(PERIODOS_PLANO.map((per) => [per, 4]))
  );
  const [sabadosRascunho, setSabadosRascunho] = useState<Record<string, number>>(
    () => Object.fromEntries(PERIODOS_PLANO.map((per) => [per, 4]))
  );
  const [sabadosPadrao, setSabadosPadrao] = useState(4);
  const [ajustarSabadosMes, setAjustarSabadosMes] = useState(false);
  // Os meses continuam pré-configurados com 4 sábados para facilitar a escolha,
  // mas nenhum sábado entra na capacidade antes de o PCP ativar a opção.
  const [aplicarSabados, setAplicarSabados] = useState(false);
  const [sabadosFamilia, setSabadosFamilia] = useState<'TODOS' | 'SUTIA' | 'CALCINHA'>('TODOS');
  const [mostrarSabados, setMostrarSabados] = useState(false);
  const sabadosParam = useMemo(() => aplicarSabados ? Object.entries(sabadosPorPeriodo)
    .filter(([, n]) => n > 0).map(([per, n]) => `${per}:${n}`).join(',') : '', [aplicarSabados, sabadosPorPeriodo]);
  const sabadosFamiliaParam = aplicarSabados && sabadosParam ? sabadosFamilia : 'TODOS';
  // GRUPO SIMULADO DE SUTIÃ (PCP, 03/12/2026): um grupo que ainda não existe, cópia da
  // POSITIVO, com N pessoas a partir de um mês. A capacidade é a da POSITIVO medida por pessoa;
  // nada é gravado. Fica lembrado neste navegador.
  const [grupoSimulado, setGrupoSimuladoEstado] = useState<{ ligado: boolean; pessoas: number; desde: string }>({ ligado: true, pessoas: 10, desde: '2027-02' });
  const [pessoasRascunho, setPessoasRascunho] = useState('10');
  useEffect(() => {
    try {
      const salvo = JSON.parse(window.localStorage.getItem(CHAVE_GRUPO_SIMULADO) || 'null');
      if (salvo && typeof salvo.ligado === 'boolean' && Number(salvo.pessoas) > 0 && /^\d{4}-\d{2}$/.test(String(salvo.desde))) {
        setGrupoSimuladoEstado(salvo);
        setPessoasRascunho(String(salvo.pessoas));
      }
    } catch { /* sem storage: fica o padrão */ }
  }, []);
  const setGrupoSimulado = (novo: { ligado: boolean; pessoas: number; desde: string }) => {
    setGrupoSimuladoEstado(novo);
    try { window.localStorage.setItem(CHAVE_GRUPO_SIMULADO, JSON.stringify(novo)); } catch { /* sem storage */ }
  };
  const grupoSimuladoParam = grupoSimulado.ligado ? `${grupoSimulado.pessoas}@${grupoSimulado.desde}` : '';
  const sequenciaDias = useRef(0);
  const sequenciaGap = useRef(0);
  const sequenciaCapacidade = useRef(0);
  // FOTO DO CENARIO. Guarda o que a tela mostra HOJE, para comparar depois — o horizonte
  // rola, lote e baixado, capacidade e remedida, e a mesma tela conta outra historia na
  // semana seguinte. Sem foto, "estava 75%" vira discussao sem prova.
  const [salvandoCenario, setSalvandoCenario] = useState(false);
  const [cenarios, setCenarios] = useState<CenarioSalvo[]>([]);
  const [cenarioAberto, setCenarioAberto] = useState<CenarioSalvo | null>(null);
  const [carregandoCenario, setCarregandoCenario] = useState(false);
  const [painelCenarios, setPainelCenarios] = useState(false);
  const [verFoto, setVerFoto] = useState(false);
  // A carga extra muda junto com o cenario da tela. As funcoes de busca leem dela por REF
  // para nao entrarem na lista de dependencias de cada efeito e dispararem recarga em
  // cascata — quem decide quando rebuscar continua sendo o botao.
  // Espelho em ESTADO da carga extra. O memo que a calcula nasce depois, no arquivo, e
  // efeito nao pode depender de variavel declarada abaixo — sem o espelho a tabela de baixo
  // carregava uma vez sem a carga extra e nunca mais, e o grafico mostrava 112% onde ela
  // mostrava 124%. O ref serve so de valor corrente para quem e chamado a mao.
  const cargaExtraRef = useRef('');
  // A parte da carga extra que é LIEBE MOVE, em minutos por período. Ela tem dono pelo mix do
  // ERP (anatomic → LIDERANÇA / família ANATOMIC) e vai direcionada, não rateada.
  const cargaMoveRef = useRef('');
  const [extraParaRotas, setExtraParaRotas] = useState('');
  // Leitura do plano que a Capacidade x Venda publica, para a Ocupacao por grupo se alinhar.
  const [ocupPlanoDaTela, setOcupPlanoDaTela] = useState<(number | null)[]>([]);
  // Plano desenhado no gráfico, mês a mês (MA, PX, UL...), para o Laboratório de capacidade.
  const [planoDaTela, setPlanoDaTela] = useState<number[]>([]);
  // PLANO 2027 PELA LISTA (PCP, 19/11/2026): a análise principal da execução do plano. A
  // linha Σ Fábrica dela (ocupação e o que empurra) é o que o gráfico mostra embaixo do plano.
  const [leituraLista, setLeituraLista] = useState<LeituraListaMes[] | null>(null);
  const [marcarMudancas, setMarcarMudancas] = useState(true);
  // Trocar a parada refaz duas rotas (dias-resumo e gap-mensal) e leva alguns segundos. Sem
  // sinal, o clique parece nao ter funcionado e o PCP clica de novo — e aí ve o numero
  // pular duas vezes.
  const [recalculandoParada, setRecalculandoParada] = useState(false);
  const [avisoCenario, setAvisoCenario] = useState<string | null>(null);
  // Minutos por peca MEDIDOS na fabrica (ago-out/26: 6,5566). null = ainda nao carregou.
  const [minPecaMedido, setMinPecaMedido] = useState<number | null>(null);
  const indiceMensal = indiceMensalAtual;
  const [rawData, setRawData] = useState<{ anoBase: number; anoDestino: number; disponivelAtual: number; disponivelCurvaHoje: Record<string, number>; skus: number; estoqueInicial: number; emProcesso: number; pedidosPendentes: number; estoqueFimDezembro: number; planoAteDezembro: number; capacidadeDiaria: number; baseSkus: BaseSku[]; capacidadePorMes: number[]; diasPorMes: number[]; pctContinuidade: PctContinuidade; vendas: VendasCanal; vendasHistoricas: VendasCanal; totalizadores: Record<string, Totalizador>; totalizadoresModeloBase: Record<string, Totalizador>; projecaoTotal: number[]; projecaoBaseCompleta: Record<string, number>; projecaoMatrizTotal: number[]; estoqueBaseReal: number; estoqueFisicoItems: number; agendaWip: Record<string, number>; agendaPendente: Record<string, number>; agendaMeta: { wipVencido: number }; posicao: Posicao; planoPeriodos: Record<string, PlanoPeriodo>; planoPorCurva: PlanoCurva; planoRestantePorPeriodo: Record<string, number>; planoMatrizPorPeriodo: Record<string, number>; demandaRestantePorMes: Record<string, number>; demandaCheiaPorMes: Record<string, number>; vendaRealMesCorrente: number; diasCompletosMes: number; elEstoque: number; elPendentes: number; elPlanoPorPeriodo: Record<string, number>; elDemandaPorMes: Record<string, number>; elLancadaPorMes: Record<string, { quantidade: number; skus: number }>; loteId: string; lotePeriodos: string[]; planoSimuladoPorPeriodo: Record<string, number>; coberturaSimuladaPorPeriodo: Record<string, { nec: number; disp: number; gap: number; ocup: number | null }>; coberturaPorPeriodo: Record<string, { nec: number; disp: number; gap: number; ocup: number | null; semPlano?: boolean }>; planoPorMesReal: Record<string, { qtdLote: number; qtdGerouOp: number; qtdProcesso: number; qtdLoteNoFiltro?: number }>; fracaoMesBase: number; elRestanteMesCorrente: number | null; projOrigem: Record<string, { lancada: number; modelo: number }>; origemBasePorMes: Record<string, { lancada: number; modelo: number }> } & ProcessoCapacidade | null>(null);

  // Cache das respostas que não mudam com o cenário (matriz, capacidade, curva ABC,
  // cortes mínimos, gravado e agenda). Preview e edição limitada carregam uma base neutra;
  // o cenário inteiro é recomposto em memória.
  const cacheIndependenteRef = useRef<Record<string, { ok: boolean; dados: unknown }>>({});
  // 300s, nao os 120s padrao do fetchNoCache. Estas chamadas correm no MESMO Promise.all
  // do preview, que tem orcamento de 300s e segura banco e CPU enquanto roda — dar a elas
  // metade do prazo fazia a `lotes-execucao-matriz` (62s sozinha, bem mais sob disputa)
  // estourar e derrubar a tela com "Tempo esgotado apos 120000ms".
  async function fetchCacheado(url: string, options?: RequestInit, timeoutMs = 300000) {
    const existente = cacheIndependenteRef.current[url];
    if (existente) return { ok: existente.ok, json: async () => existente.dados };
    const r = await fetchNoCache(url, options, timeoutMs);
    const ok = r.ok;
    const dados = await r.json().catch(() => null);
    cacheIndependenteRef.current[url] = { ok, dados };
    return { ok, json: async () => dados };
  }

  /**
   * Para o que e COMPLEMENTO, nao base: se falhar ou estourar, devolve vazio em vez de
   * rejeitar. Sem isto uma chamada opcional lenta derruba o Promise.all inteiro e a tela
   * inteira some — foi o que aconteceu em 26/10/2026. O consumidor de cada uma ja trata
   * ausencia (`?.ok ? ... : null`), entao o custo e so o indicador que ela alimenta.
   */
  async function fetchOpcional(url: string, options?: RequestInit, timeoutMs = 300000) {
    try {
      return await fetchCacheado(url, options, timeoutMs);
    } catch {
      return { ok: false, json: async () => null };
    }
  }

  async function carregar(forcarTudo = false) {
    if (forcarTudo) cacheIndependenteRef.current = {};
    setLoading(true); setError(null);
    try {
      const anoBase = new Date().getFullYear();
      const anoDestino = anoBase + 1;
      const hoje = new Date();
      const isoMes = (offset: number) => new Date(hoje.getFullYear(), hoje.getMonth() + offset, 1).toISOString().slice(0, 10);
      // Só o tempos-ref depende do preview (precisa da lista de referências). Config, matriz
      // e capacidade real são independentes e estavam esperando na fila sem motivo: disparar
      // tudo junto tira ~38s do caminho crítico.
      // Etapa 3 (processo móvel): 6 meses de historico bastam pra media de dias de OP
      // nao ficar refem de um unico pico sazonal.
      const desdeLeadTime = new Date(hoje.getFullYear(), hoje.getMonth() - 6, hoje.getDate()).toISOString().slice(0, 10);
      const [previewResponse, configResponse, matrixResponse, realResponse, realMesAtualResponse, curvaResponse, corteResponse, projBaseResponse, proj2027Response, planoResponse, lotesExecResponse, indicadoresOpResponse, agendaResponse, vendaMesResponse, planoMesRealResponse, gapMensalResponse, simulacoesResponse] = await Promise.all([
        fetchNoCache(`${API_URL}/api/projecao-permanentes/preview?anoBase=${anoBase}&anoDestino=${anoDestino}&completarMesesAbertos=true&crescimentoFabrica=0${forcarTudo ? "&refresh=true" : ""}`, { headers: authHeaders() }, 300000),
        fetchCacheado(`${API_URL}/api/capacidade/config`, { headers: authHeaders() }),
        fetchCacheado(`${API_URL}/api/producao/matriz?limit=5000&prefer_cache=true&marca=LIEBE&status=EM%20LINHA%2CNOVA%20COLECAO`),
        // `ate=isoMes(0)` corta no dia 1 do mês corrente de propósito, pra média de 3M não
        // levar um mês ainda incompleto. Por isso o executado deste mês vem de outra chamada.
        fetchCacheado(`${API_URL}/api/capacidade/real?de=${isoMes(-3)}&ate=${isoMes(0)}`, { headers: authHeaders() }),
        fetchCacheado(`${API_URL}/api/capacidade/real?de=${isoMes(0)}&ate=${isoMes(1)}`, { headers: authHeaders() }),
        // Vão no mesmo Promise.all de propósito: se fossem fetches soltos, o cálculo poderia
        // rodar antes de chegarem, e todo SKU cairia no default de curva e de lote.
        fetchCacheado(`${API_URL}/api/analises/curva-abc-referencias`, { headers: authHeaders() }),
        fetchCacheado(`${API_URL}/api/configuracoes/corte-minimos`, { headers: authHeaders() }),
        // Projeção gravada de set a dez, para não estimar a demanda por média. Custa ~20s e
        // é a chamada mais lenta da tela. Atenção: este endpoint colapsa os anos na mesma
        // chave de mês — hoje funciona porque a busca de baixo é de um ANO SEPARADO
        // (anoDestino), então não tem risco de um sobrescrever o outro aqui.
        fetchCacheado(`${API_URL}/api/projecoes/por-mes?ano=${anoBase}&meses=9,10,11,12`, { headers: authHeaders() }),
        // Projeção gravada de 2027: conferido em 30/09/2026 que jan-jun já está lançado
        // (~1.600 SKUs, sem os buracos de dez/2026). O modelo (fábrica pela regra de crescimento, mesmo mês do
        // ano anterior) só entra onde isto não cobrir.
        fetchCacheado(`${API_URL}/api/projecoes/por-mes?ano=${anoDestino}&meses=1,2,3,4,5,6,7,8,9,10,11,12`, { headers: authHeaders() }),
        fetchCacheado(`${API_URL}/api/producao/percentual-finalizado?marca=LIEBE&status=EM%20LINHA,NOVA%20COLECAO`),
        // Processo por período do plano (etapa 3) e carga restante do MA (etapa 4): mesma
        // view usada no Extrato do Plano, sem filtro de período.
        fetchCacheado(`${API_URL}/api/producao/lotes-execucao-matriz?marca=LIEBE&status=EM%20LINHA,NOVA%20COLECAO`, { headers: authHeaders() }),
        // Tempo médio real de OP (etapa 3/4): media_dias já exclui outliers (melhor e pior OP).
        fetchCacheado(`${API_URL}/api/indicadores-op/liebe?desde=${desdeLeadTime}`, { headers: authHeaders() }),
        // Quando o estoque se mexe: OP por mês de entrega prevista e pedido pendente por mês
        // de baixa prevista, com a data do próprio ERP. Vem por SKU, sem filtro de marca.
        fetchCacheado(`${API_URL}/api/producao/agenda-estoque`, { headers: authHeaders() }),
        // Venda JA realizada no mes corrente, por SKU. Com ela o mes em curso deixa de ser
        // uma fatia da projecao e passa a ser o ritmo que o mes esta entregando de verdade.
        fetchOpcional(`${API_URL}/api/producao/vendas-mes-atual`, { headers: authHeaders() }),
        // Plano lancado por MES DE VERDADE. O periodo (MA, PX...) e um rotulo rolante que
        // mistura meses: em out/2026 o balde MA carregava setembro junto, e outubro
        // aparecia com 300 mil planejadas em vez de 202 mil.
        fetchOpcional(`${API_URL}/api/producao/plano-por-mes-real`, { headers: authHeaders() }),
        // O gap em dias vem da MESMA rota que alimenta a Cobertura do Plano na tela
        // principal. Calcular por aqui daria um numero proximo mas diferente (as duas
        // rotas divergem ~2 dias no rateio entre grupos), e a tela voltaria a "nao bater".
        fetchOpcional(`${API_URL}/api/capacidade/gap-mensal`, { headers: authHeaders() }),
        // Simulacoes salvas, para a tela conseguir mostrar um LOTE emitido na Sugestao de
        // Plano antes de ele ser aprovado — que e exatamente quando o PCP precisa olhar.
        fetchOpcional(`${API_URL}/api/simulacoes?limit=20`, { headers: authHeaders() }),
      ]);
      const preview = await previewResponse.json();
      if (!previewResponse.ok || !preview.success) throw new Error(preview.error || 'Erro ao carregar projeção');
      const refs = Array.from(new Set((preview.itens || []).map((i: ProjectionItem) => norm(i.referencia)).filter(Boolean)));
      const tempoResponse = await fetchCacheado(`${API_URL}/api/capacidade/tempos-ref?referencias=${encodeURIComponent(refs.join(','))}`, { headers: authHeaders() });
      const config = await configResponse.json(); const matrix = await matrixResponse.json(); const tempos = await tempoResponse.json();
      const real = await realResponse.json();
      const realMesAtual = await realMesAtualResponse.json();
      // Processo e lead time são complementares: se falharem, a tela segue com os
      // cartões zerados em vez de derrubar a Visão Geral inteira.
      const lotesExecJson = lotesExecResponse.ok ? await lotesExecResponse.json() : null;
      const indicadoresOpJson = indicadoresOpResponse.ok ? await indicadoresOpResponse.json() : null;
      const lotesExecucao: LoteExecucaoRow[] = Array.isArray(lotesExecJson?.data) ? lotesExecJson.data : [];
      const processoPorPeriodo: Record<string, number> = { MA: 0, PX: 0, UL: 0, QT: 0, QU: 0 };
      for (const row of lotesExecucao) {
        const periodo = norm(row.periodo);
        if (periodo in processoPorPeriodo) processoPorPeriodo[periodo] += Number(row.qtdProcesso || 0);
      }
      const leadTimeDias = Number(indicadoresOpJson?.indicadores?.media_dias) || 25;
      const referenciaPorId = new Map<string, string>((matrix.data || []).map((r: MatrixRow) => [String(r.produto?.idproduto), norm(r.produto?.referencia)]));
      const curvaJson = await curvaResponse.json();
      const curvaPorRef = new Map<string, Curva>(
        Object.entries((curvaJson?.porReferencia || {}) as Record<string, string>)
          .map(([ref, cv]) => [norm(ref), norm(cv) as Curva])
      );
      const projBaseJson = await projBaseResponse.json();
      const proj2027Json = await proj2027Response.json();
      const proj2027PorSku = (proj2027Json?.data || {}) as Record<string, Record<string, number>>;
      const planoJson = await planoResponse.json();
      const execucaoJson = { data: planoJson?.detalhes || [] };
      const planoPeriodos = (planoJson?.data || {}) as Record<string, PlanoPeriodo>;
      const planoPorCurva: PlanoCurva = {};
      const lotesProcessados = new Set<string>();
      for (const row of (Array.isArray(execucaoJson?.data) ? execucaoJson.data : [])) {
        const periodo = norm(row.periodo);
        const chaveLote = String(row.sku || row.idproduto || '') + ':' + periodo;
        if (lotesProcessados.has(chaveLote)) continue;
        lotesProcessados.add(chaveLote);
        const referencia = String(row.referencia || referenciaPorId.get(String(row.idproduto)));
        const curva = curvaPorRef.get(norm(referencia));
        if (!periodo || !['MA', 'PX', 'UL', 'QT', 'QU'].includes(periodo) || !curva || !['A', 'B', 'C', 'D'].includes(curva)) continue;
        planoPorCurva[periodo] ||= { A: { lote: 0, op: 0 }, B: { lote: 0, op: 0 }, C: { lote: 0, op: 0 }, D: { lote: 0, op: 0 } };
        planoPorCurva[periodo][curva].lote += Number(row.qtdLote || 0);
        planoPorCurva[periodo][curva].op += Number(row.qtdGerouOp || 0);
      }
      const projBasePorSku = (projBaseJson?.data || {}) as Record<string, Record<string, number>>;
      const projPorSku = projBasePorSku;
      // Demanda de set a dez por SKU: projeção gravada quando existe, média 3m como
      // fallback mês a mês. O cálculo anterior usava média × 3, que ignorava dezembro
      // (nem o plano nem a venda) e subestimava a demanda dos outros três meses.
      // A posicao de estoque da matriz e de HOJE (o cache da matriz carimba a data). Entao a
      // venda de um mes ja fechado JA SAIU dela: descontar setembro de novo tirava ~148 mil
      // pecas do saldo inicial sem que nada tivesse acontecido. Pelo mesmo motivo o mes em
      // curso entra pro-rata pelos dias uteis que ainda faltam — a venda dos dias ja corridos
      // tambem ja esta no estoque. Do lado da producao o `plano` da matriz ja vem como
      // RESTANTE, entao com isto os dois lados passam a falar do mesmo pedaco do mes.
      const mesCorrenteBase = hoje.getMonth() + 1;
      const mesesRestantesBase = Array.from({ length: 12 - mesCorrenteBase + 1 }, (_, i) => mesCorrenteBase + i);
      // Quanto do mes corrente ainda falta. Sai da MESMA config de dias que a tela de
      // Capacidade usa (`dias` e um retrato rolante: mes fechado vira 0, mes em curso fica
      // com os dias que sobram — outubro esta em 13 de 22). Assim a venda e a capacidade do
      // mes andam no mesmo relogio. O denominador sao os dias UTEIS do mes (ja sem feriado:
      // outubro/2026 tem 22 dias de semana, menos o dia 12, da como 21), porque o numerador
      // que vem da config tambem ja e liquido de feriado.
      let fracaoCache: number | null = null;
      const fracaoMesCorrente = () => {
        if (fracaoCache !== null) return fracaoCache;
        const total = diasUteisNoMes(anoBase, mesCorrenteBase);
        const restantes = Number(days[String(mesCorrenteBase)] || 0) || (() => {
          let faltam = 0;
          const d = new Date(Date.UTC(anoBase, mesCorrenteBase - 1, hoje.getDate()));
          while (d.getUTCMonth() === mesCorrenteBase - 1) {
            const w = d.getUTCDay();
            if (w >= 1 && w <= 5) faltam += 1;
            d.setUTCDate(d.getUTCDate() + 1);
          }
          return faltam;
        })();
        fracaoCache = total > 0 ? Math.min(1, restantes / total) : 1;
        return fracaoCache;
      };
      // RITMO DO MES EM CURSO. O pro-rata acima responde "quanto FALTA do mes", nao "quanto
      // ainda vai vender": ele assume que o mes fecha na projecao. Quando o mes esta abaixo
      // dela — out/2026 vinha a 3.700 pecas/dia contra as 4.568/dia que a projecao pedia —
      // isso superestima a saida de estoque. Aqui o que falta sai do ritmo MEDIDO.
      //
      // Dia de CALENDARIO, nao dia util: a venda nao para no fim de semana (domingo 18/10
      // vendeu 2.186 pecas, mais que varias quartas). O dia em curso fica de fora do ritmo
      // (as 9h ele tem quase nada e puxaria a media para baixo) e so abate do que falta.
      //
      // O ritmo medido NAO e extrapolado em linha reta — ver `aindaVendeDe` abaixo.
      const gapMensalJson = gapMensalResponse.ok ? await gapMensalResponse.json() : null;
      // LOTE DE SIMULACAO mais recente. As simulacoes de um lote guardam o plano completo
      // dos nove periodos por SKU, entao basta uma — as outras sao a mesma foto com outro
      // periodo como alvo. Pendente ou aprovada, tanto faz: o objetivo e ver o efeito antes
      // de decidir.
      const simulacoesJson = simulacoesResponse.ok ? await simulacoesResponse.json() : null;
      const simulacoesLista = Array.isArray(simulacoesJson?.data) ? simulacoesJson.data : [];
      const simLote = simulacoesLista
        .filter((x: { parametros?: { loteId?: string; planos?: unknown[] } }) => (
          String(x?.parametros?.loteId || '').trim() && Array.isArray(x?.parametros?.planos)
        ))
        .sort((a: { createdAt?: number }, b: { createdAt?: number }) => Number(b?.createdAt || 0) - Number(a?.createdAt || 0))[0] || null;
      const loteId = String(simLote?.parametros?.loteId || '').trim();
      // O lote guarda os rotulos do dia em que foi gerado (05/11: "NV" = jul/27); aqui eles
      // viram os rotulos de hoje, como faz o backend (`entradaSimulada`).
      const deslocLote = deslocamentoDesde(simLote?.createdAt);
      const lotePeriodosGravados: string[] = Array.isArray(simLote?.parametros?.lotePeriodos)
        ? simLote.parametros.lotePeriodos.map((x: unknown) => String(x).toUpperCase())
        : [];
      const lotePeriodos: string[] = lotePeriodosGravados
        .map((per) => periodoDeHoje(per, deslocLote))
        .filter((per): per is PeriodoPlano => Boolean(per));
      // Quantidade por periodo do lote, somada sobre os SKUs da simulacao.
      const planoSimuladoPorPeriodo: Record<string, number> = {};
      for (const p of (simLote?.parametros?.planos || []) as Record<string, number | string>[]) {
        for (const gravado of lotePeriodosGravados) {
          const per = periodoDeHoje(gravado, deslocLote);
          if (!per) continue;
          planoSimuladoPorPeriodo[per] = (planoSimuladoPorPeriodo[per] || 0) + Number(p[gravado.toLowerCase()] || 0);
        }
      }
      // Gap com o lote sobreposto: e dele que saem ocupacao e dias dos periodos simulados.
      let coberturaSimuladaPorPeriodo: Record<string, { nec: number; disp: number; gap: number; ocup: number | null }> = {};
      if (loteId) {
        try {
          const rSim = await fetchOpcional(`${API_URL}/api/capacidade/gap-mensal?lote_id=${encodeURIComponent(loteId)}`, { headers: authHeaders() });
          const jSim = rSim.ok ? await rSim.json() : null;
          for (const m of (jSim?.meses || [])) {
            const per = String(m?.periodo || '').trim().toUpperCase();
            if (!per) continue;
            const nec = Number(m?.diasNecessarios || 0);
            const disp = Number(m?.diasDisponiveis || 0);
            coberturaSimuladaPorPeriodo[per] = { nec, disp, gap: Number(m?.gap || 0), ocup: disp > 0 ? nec / disp : null };
          }
        } catch { coberturaSimuladaPorPeriodo = {}; }
      }
      // Os quatro numeros vem JUNTOS de proposito: o gap, a ocupacao e os dois acumulados
      // que os originam. Guardar so o gap e recalcular o resto na tabela foi o que fez a
      // Ocupacao acumulada discordar dos dias — aqui `ocup`, `gap`, `nec` e `disp` sao a
      // mesma divisao vista de quatro jeitos, e nao podem se contradizer.
      const coberturaPorPeriodo: Record<string, { nec: number; disp: number; gap: number; ocup: number | null; semPlano?: boolean }> = {};
      for (const m of (gapMensalJson?.meses || [])) {
        const p = String(m?.periodo || '').trim().toUpperCase();
        if (!p) continue;
        const nec = Number(m?.diasNecessarios || 0);
        const disp = Number(m?.diasDisponiveis || 0);
        coberturaPorPeriodo[p] = { nec, disp, gap: Number(m?.gap || 0), ocup: disp > 0 ? nec / disp : null, semPlano: Boolean(m?.semPlano) };
      }
      const planoMesRealJson = planoMesRealResponse.ok ? await planoMesRealResponse.json() : null;
      const planoPorMesReal = (planoMesRealJson?.data || {}) as Record<string, { qtdLote: number; qtdGerouOp: number; qtdProcesso: number; qtdLoteNoFiltro?: number }>;
      const vendaMesJson = vendaMesResponse.ok ? await vendaMesResponse.json() : null;
      const vendasMesAtual = (vendaMesJson?.data || {}) as Record<string, { completo: number; parcial: number }>;
      const diasCompletosMes = Number(vendaMesJson?.diasCompletos || 0);
      const diasFaltantesMes = Number(vendaMesJson?.diasFaltantes || 0);
      // CURVA DO MES, nao ritmo linear. O mes carrega a venda para o fim: medido em 21
      // meses, quando 71% do mes passou so 64,6% da venda aconteceu. Projetar o que falta
      // multiplicando a media diaria pelos dias restantes subestima o fechamento de forma
      // sistematica — em out/2026 dava 141.044 contra ~155.000 pela curva.
      // `null` (historico curto) cai no linear de antes.
      const fracaoVendaEsperada = Number(vendaMesJson?.fracaoVendaEsperada || 0);
      // Quanto do mes precisa ter decorrido, pela curva, para o ritmo MEDIDO valer mais que
      // a projecao. Um quinto: pela curva medida isso e por volta do dia 8, quando a
      // amostra ja atravessou um fim de semana inteiro e nao depende de um unico dia.
      const FRACAO_MINIMA_RITMO = 0.20;
      /**
       * Quanto uma populacao ainda deve vender no mes em curso, em pecas.
       *
       * Pela curva: se ao fim do dia 22 costuma-se ter vendido 64,6% do mes e esta
       * populacao vendeu X nesses 22 dias, o mes dela fecha em X / 0,646 — e o que falta
       * e esse total menos o X.
       *
       * O CORTE E O FIM DO ULTIMO DIA FECHADO, nao "agora". O parcial de hoje NAO e
       * abatido de proposito: se fosse, o numero cairia a cada carga do BI e a tela
       * mostraria um valor diferente de manha e a tarde, sem nada ter sido decidido no
       * meio. Quem planeja precisa de um numero que so se mexa quando o dia virar.
       *
       * O preco: a venda de hoje (2.728 pecas em 23/10/2026) ja saiu do estoque mas ainda
       * conta como "a vender" ate o dia fechar. E menos de 1% do estoque, e some sozinho
       * na virada — barato perto de ter o numero mudando debaixo de quem esta olhando.
       */
      const aindaVendeDe = ({ completo }: { completo: number; parcial: number }) => {
        if (completo <= 0) return 0;
        if (fracaoVendaEsperada > 0 && fracaoVendaEsperada < 1) {
          return Math.max(0, completo / fracaoVendaEsperada - completo);
        }
        if (diasCompletosMes <= 0 || diasFaltantesMes <= 0) return 0;
        return Math.max(0, (completo / diasCompletosMes) * diasFaltantesMes);
      };
      const realizadoDe = (ids: string[]) => {
        let completo = 0;
        let parcial = 0;
        for (const id of ids) {
          const v = vendasMesAtual[id];
          if (!v) continue;
          completo += Number(v.completo || 0);
          parcial += Number(v.parcial || 0);
        }
        return { completo, parcial };
      };
      /**
       * Multiplicador do mes corrente para uma populacao: o que ela ainda deve vender (pela
       * curva do mes), dividido pela projecao cheia da mesma populacao. Sem venda medida
       * (dia 1 do mes, carga do BI atrasada) cai no pro-rata da projecao, que e o
       * comportamento antigo.
       */
      const fatorRitmoMes = (ids: string[], projecaoCheia: number) => {
        if (diasCompletosMes <= 0 || diasFaltantesMes <= 0 || projecaoCheia <= 0) return fracaoMesCorrente();
        // MES RECEM-COMECADO NAO SE EXTRAPOLA.
        //
        // `aindaVendeDe` divide o vendido pela fatia da curva ja decorrida. Com o mes quase
        // inteiro pela frente essa divisao vira ruido puro: em 03/11/2026 havia 2 dias
        // "completos" — 1/nov foi DOMINGO e 2/nov foi FINADOS, ou seja, nenhum dia util.
        // As 1.191 pecas residuais divididas pelos 5,04% que a curva esperava do dia 2
        // davam 23.618 para o mes inteiro, contra 129.828 projetados: -82%.
        //
        // O erro nao ficava na linha de venda. Ele entrava no DISPONIVEL, porque a demanda
        // do mes corrente alimenta a cadeia de estoque — e o horizonte inteiro subia junto
        // (dez/27 aparecia com 491.655).
        //
        // A curva e por dia de CALENDARIO, medida na media de 21 meses: ela nao sabe que
        // este dia 2 caiu em feriado. Exigir um quinto do mes decorrido e o que impede uma
        // amostra de um ou dois dias atipicos de reescrever o mes inteiro. Abaixo disso
        // vale a projecao pro-rata, que e o comportamento antigo.
        if (!(fracaoVendaEsperada >= FRACAO_MINIMA_RITMO)) return fracaoMesCorrente();
        const { completo, parcial } = realizadoDe(ids);
        if (completo <= 0) return fracaoMesCorrente();
        return aindaVendeDe({ completo, parcial }) / projecaoCheia;
      };
      // Fator dos permanentes: definido como funcao preguicosa porque `items` so existe
      // depois do preview, e `vendaDoMesDe` e chamada bem mais abaixo.
      let fatorPermCache: number | null = null;
      const fatorPermMes = () => {
        if (fatorPermCache !== null) return fatorPermCache;
        const ids = items.map((item) => String(item.idproduto));
        const cheia = items.reduce((soma, item) => {
          const id = String(item.idproduto);
          const v = projPorSku[id]?.[String(mesCorrenteBase)];
          return soma + (v !== undefined ? Number(v) : Number(matrixById.get(id)?.demanda?.media_vendas_3m || item.media_3m || 0));
        }, 0);
        fatorPermCache = fatorRitmoMes(ids, cheia);
        return fatorPermCache;
      };
      const vendaDoMesDe = (id: string, media3m: number, mes: number, fatorMes?: number) => {
        const v = projPorSku[id]?.[String(mes)];
        const cheio = v !== undefined ? Number(v) : media3m;
        return mes === mesCorrenteBase ? cheio * (fatorMes ?? fatorPermMes()) : cheio;
      };
      const vendaAteDezDe = (id: string, media3m: number) =>
        mesesRestantesBase.reduce((soma, mes) => soma + vendaDoMesDe(id, media3m, mes), 0);
      const corteJson = await corteResponse.json();
      const cortePorId = new Map<string, number>(
        (Array.isArray(corteJson?.data) ? corteJson.data : [])
          .map((c: { idproduto?: string; corte_min?: number }) => [String(c?.idproduto || '').trim(), Number(c?.corte_min || 0)])
      );
      if (!configResponse.ok || !config.success) throw new Error(config.error || 'Erro ao carregar capacidade');
      const groups: Group[] = config.data?.grupos || [];
      const realByGroup = new Map<string, { minutos: number; dias: number }>();
      ((real.data || []) as RealCapacity[]).forEach((row) => {
        const key = norm(row.grupo); const current = realByGroup.get(key) || { minutos: 0, dias: 0 };
        current.minutos += Number(row.minutosTrabalhados || 0); current.dias += Number(row.diasComMovimento || 0); realByGroup.set(key, current);
      });
      const capacityGroups = groups.map((group) => {
        const current = realByGroup.get(norm(group.grupo));
        const media3m = current && current.dias > 0 ? current.minutos / current.dias : 0;
        return { ...group, capacidade_diaria: media3m > 0 ? media3m : Number(group.capacidade_diaria || 0) };
      });
      const capacidadeDiariaTotal = capacityGroups.reduce((sum, g) => sum + Number(g.capacidade_diaria || 0), 0);
      const days: Record<string, number> = config.data?.dias || {};
      const timeByRef = new Map<string, number>((tempos.data || []).map((t: any) => [norm(t.referencia_padrao || t.idreferencia), Number(t.tempo_segundos || 0)]));
      const matrixById = new Map<string, MatrixRow>((matrix.data || []).map((r: MatrixRow) => [String(r.produto?.idproduto || ''), r]));

      // Proporção do estoque de HOJE por continuidade. O estoque projetado cobre só as duas
      // permanentes, então a fatia de edição limitada é extrapolação: assume que a proporção
      // atual se mantém. Serve para leitura macro, não é número projetado.
      const estoqueHoje = { permanente: 0, corNova: 0, edicaoLimitada: 0, outros: 0 };
      for (const r of (matrix.data || []) as MatrixRow[]) {
        const c = norm(r.produto?.continuidade);
        const v = Number(r.estoques?.estoque_atual || 0);
        if (c === 'PERMANENTE') estoqueHoje.permanente += v;
        else if (c === 'PERMANENTE COR NOVA') estoqueHoje.corNova += v;
        else if (c === 'EDICAO LIMITADA' || c === 'EDIÇÃO LIMITADA') estoqueHoje.edicaoLimitada += v;
        else estoqueHoje.outros += v;
      }
      const totalHoje = estoqueHoje.permanente + estoqueHoje.corNova + estoqueHoje.edicaoLimitada + estoqueHoje.outros;
      const pctContinuidade: PctContinuidade = totalHoje > 0
        ? { permanente: estoqueHoje.permanente / totalHoje, corNova: estoqueHoje.corNova / totalHoje, edicaoLimitada: estoqueHoje.edicaoLimitada / totalHoje }
        : { permanente: 0, corNova: 0, edicaoLimitada: 0 };
      const items: ProjectionItem[] = preview.itens || [];
      if (!preview.vendasItensPorAno) throw new Error('Atualize o backend de projeção para carregar as vendas por canal dos SKUs da tabela');
      const vendasItensPorAno = (preview.vendasItensPorAno || {}) as Record<string, VendasCanal>;
      const vendasHistoricas = vendasItensPorAno[String(anoBase - 1)] || { fabrica: {}, lojas: {} };
      const vendas: VendasCanal = vendasItensPorAno[String(anoBase)] || { fabrica: {}, lojas: {} };
      const totalizadoresModeloBase: Record<string, Totalizador> = Object.fromEntries(
        MONTHS.map((_, i) => {
          const mes = String(i + 1);
          const t = preview.totalizadoresBase?.[mes] || {};
          const fabrica = Number(t.fabrica || 0);
          const lojas = Number(t.lojas || 0);
          return [mes, { fabrica, fabricaAjustada: fabrica, lojas, total: fabrica + lojas }];
        })
      );
      // set-dez de 2026 vêm só da projeção gravada de 2026; o por-mes de 2027 colapsa o mês
      // na mesma chave e sobrescreveria. Os meses de 2027 usam as regras de permanentes
      // (preview), lidas de `meses` e não daqui.
      const projecaoTotal = Array.from({ length: 13 }, (_, mes) => items.reduce((sum, item) => sum + Number(projBasePorSku[String(item.idproduto)]?.[String(mes)] || 0), 0));
      // Mes cheio, com media 3m apenas para o SKU sem lancamento. Outubro no relatorio
      // corrente e pro-rata, mas a base para outubro do ano seguinte precisa ser cheia.
      const projecaoBaseCompleta: Record<string, number> = {};
      for (const mes of [10, 11, 12]) {
        projecaoBaseCompleta[String(mes)] = items.reduce((sum, item) => {
          const id = String(item.idproduto);
          const lancada = projBasePorSku[id]?.[String(mes)];
          const media = Number(matrixById.get(id)?.demanda?.media_vendas_3m || item.media_3m || 0);
          return sum + (lancada !== undefined ? Number(lancada) : media);
        }, 0);
      }
      // Mesma projeção gravada, mas somada sobre TODOS os SKUs da matriz, não só os
      // permanentes. O estoque de 364.623 e o plano são da matriz inteira; a venda tem que
      // ser da mesma população, senão a projeção de estoque sobra (set: 187.489 contra
      // 149.695 dos permanentes).
      const projecaoMatrizTotal = Array.from({ length: 13 }, (_, mes) => (matrix.data || []).reduce(
        (sum: number, r: MatrixRow) => sum + Number(projBasePorSku[String(r.produto?.idproduto || '')]?.[String(mes)] || 0), 0
      ));
      const posicao: Posicao = { skus: 0, estoqueAtual: 0, pedidosPendentes: 0, estoqueDisponivel: 0, emProcesso: 0 };
      for (const r of (matrix.data || []) as MatrixRow[]) {
        posicao.skus += 1;
        posicao.estoqueAtual += Number(r.estoques?.estoque_atual || 0);
        posicao.pedidosPendentes += Number(r.demanda?.pedidos_pendentes || 0);
        posicao.estoqueDisponivel += Number(r.estoques?.estoque_disponivel || 0);
        posicao.emProcesso += Number(r.estoques?.em_processo || 0);
      }
      // DISPONIVEL DE HOJE, pela MESMA conta do painel principal: estoque menos pedido
      // pendente, SKU a SKU, somando so quem esta positivo. Quem ja esta negativo nao
      // empresta saldo para quem esta sobrando — por isso o `max(0, ...)` por SKU e nao na
      // soma. Medido em 04/11/2026: 192.035, contra 168.390 do liquido puro; a diferenca
      // sao 23.645 de negativo que a soma simples esconderia.
      //
      // Este numero substitui a constante `REFERENCIA_OUTUBRO_2026 = 192541` que estava
      // chumbada no grafico: era exatamente esta conta, congelada em outubro, e por isso a
      // base do Disponivel pulou quando o mes virou.
      //
      // DECISAO DO PCP (11/11/2026): o grafico parte do MESMO numero do card, que e o
      // liquido simples — estoque total menos carteira total. A conta por SKU com
      // `max(0, ...)` descrita acima dava 194.623 contra 186.110 do card, e duas leituras
      // de "disponivel hoje" na mesma tela nao se sustentam numa conversa. A diferenca sao
      // 8.513 pecas de SKUs cuja carteira passa do estoque; elas voltam a ser contadas como
      // divida, nao como zero.
      const disponivelAtual = ((matrix.data || []) as MatrixRow[]).reduce((sum, r) => (
        sum + Number(r.estoques?.estoque_atual || 0) - Number(r.demanda?.pedidos_pendentes || 0)
      ), 0);
      // DISPONIVEL DE HOJE ABERTO POR CURVA, pela MESMA conta acima — por SKU, so positivos.
      // Serve de proporcao para abrir a linha do Disponivel mes a mes: o modelo nao projeta
      // estoque por curva, entao a abertura e a fatia de HOJE mantida no horizonte. E
      // premissa declarada, nao medicao, e a tela diz isso na dica.
      const disponivelCurvaHoje: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
      for (const r of (matrix.data || []) as MatrixRow[]) {
        const liquido = Number(r.estoques?.estoque_atual || 0) - Number(r.demanda?.pedidos_pendentes || 0);
        if (liquido <= 0) continue;
        const c = curvaPorRef.get(norm(r.produto?.referencia)) || 'B';
        disponivelCurvaHoje[c] = (disponivelCurvaHoje[c] || 0) + liquido;
      }
      const initial = items.reduce((sum, item) => sum + Number(matrixById.get(String(item.idproduto))?.estoques?.estoque_disponivel || 0), 0);
      // Estoque FÍSICO da mesma população que a projeção cobre (os permanentes do preview).
      // Os cards do topo somam a matriz inteira, que é outra população — por isso os dois
      // números não batem, e a tabela precisa se ancorar neste aqui pra não dar degrau.
      const estoqueFisicoItems = items.reduce((sum, item) => sum + Number(matrixById.get(String(item.idproduto))?.estoques?.estoque_atual || 0), 0);
      const process = items.reduce((sum, item) => sum + Number(matrixById.get(String(item.idproduto))?.estoques?.em_processo || 0), 0);
      const pedidosPendentes = items.reduce((sum, item) => sum + Number(matrixById.get(String(item.idproduto))?.demanda?.pedidos_pendentes || 0), 0);
      const planToDecember = items.reduce((sum, item) => { const p = matrixById.get(String(item.idproduto))?.plano || {}; return sum + Number(p.ma || 0) + Number(p.px || 0) + Number(p.ul || 0) + Number(p.qt || 0); }, 0);
      const demandToDecember = items.reduce((sum, item) => sum + vendaAteDezDe(String(item.idproduto), Number(matrixById.get(String(item.idproduto))?.demanda?.media_vendas_3m || item.media_3m || 0)), 0);
      // Abertura dos dois totais acima, mes a mes e periodo a periodo. O relatorio de
      // Capacidade x Venda precisa CAMINHAR pelos meses reais em vez de recebe-los
      // colapsados dentro do saldo inicial de janeiro — e caminhar com exatamente as mesmas
      // parcelas, senao a conta nao fecha com o resto da tela.
      const planoRestantePorPeriodo = items.reduce((acc, item) => {
        const p = matrixById.get(String(item.idproduto))?.plano || {};
        acc.MA += Number(p.ma || 0); acc.PX += Number(p.px || 0);
        acc.UL += Number(p.ul || 0); acc.QT += Number(p.qt || 0);
        return acc;
      }, { MA: 0, PX: 0, UL: 0, QT: 0 } as Record<string, number>);
      // Plano RESTANTE da matriz INTEIRA, todas as continuidades. E exatamente o que o card
      // Cobertura do Plano soma na tela principal — out 24.655, nov 60.630, dez 111.910,
      // jan 140.430 — entao as duas telas nao tem como divergir.
      //
      // O `planoRestantePorPeriodo` acima varre so a populacao de permanentes do preview e
      // soma a edicao limitada por fora; quem nao caiu em nenhuma das duas sumia. Dezembro
      // vinha 107.070 em vez de 111.910 (4.840 a menos) e janeiro 138.230 em vez de 140.430.
      // Todos os periodos, nao os quatro primeiros. Esta soma parava em QT: a linha "Plano
      // (completo)" so tinha de onde tirar numero ate janeiro, e dali em diante dependia do
      // lote lancado por mes — por isso mes sem lote aparecia sem plano nenhum no grafico,
      // mesmo com a matriz tendo planejado para ele.
      const planoMatrizPorPeriodo = ((): Record<string, number> => {
        const acc: Record<string, number> = Object.fromEntries(PERIODOS_PLANO.map((p) => [p, 0]));
        for (const r of (matrix.data || []) as MatrixRow[]) {
          const pl = (r?.plano || {}) as Record<string, number>;
          for (const per of PERIODOS_PLANO) acc[per] += Number(pl[campoDoPeriodo(per)] || 0);
        }
        return acc;
      })();
      const demandaRestantePorMes: Record<string, number> = {};
      // O mesmo mes SEM o corte do ritmo. So difere no mes em curso, onde a demanda acima e
      // o que ainda FALTA vender (out/26: 40.948 com 7 dias pela frente) e nao o mes todo.
      // Serve de referencia no grafico, para a queda do primeiro ponto nao parecer tombo de
      // venda quando e so o mes estar pela metade.
      const demandaCheiaPorMes: Record<string, number> = {};
      const origemBasePorMes: Record<string, { lancada: number; modelo: number }> = {};
      for (const mes of mesesRestantesBase) {
        let lancada = 0;
        let modelo = 0;
        demandaRestantePorMes[String(mes)] = items.reduce((sum, item) => {
          const id = String(item.idproduto);
          const m3 = Number(matrixById.get(id)?.demanda?.media_vendas_3m || item.media_3m || 0);
          const v = vendaDoMesDe(id, m3, mes);
          // Mesma separacao do ano destino: projecao lancada x media de 3 meses (o fallback
          // de quem ainda nao tem projecao no mes).
          if (projPorSku[id]?.[String(mes)] !== undefined) lancada += v; else modelo += v;
          return sum + v;
        }, 0);
        // `1` no fator: desliga o corte do ritmo e devolve a projecao cheia do mes.
        demandaCheiaPorMes[String(mes)] = items.reduce((sum, item) => {
          const id = String(item.idproduto);
          const m3 = Number(matrixById.get(id)?.demanda?.media_vendas_3m || item.media_3m || 0);
          return sum + vendaDoMesDe(id, m3, mes, 1);
        }, 0);
        // Chave separada da do ano destino de proposito: out/nov/dez existem nos dois anos e
        // um sobrescreveria o outro.
        origemBasePorMes[String(mes)] = { lancada, modelo };
      }

      // EDICAO LIMITADA. A populacao do preview e so permanente (o servico de projecao
      // exclui edicao limitada por construcao), mas a CAPACIDADE da tela ja conta a fabrica
      // inteira — os periodos do plano vem sem filtro de continuidade. Entao o relatorio
      // comparava uma demanda de permanentes contra uma capacidade de tudo. Trazer edicao
      // limitada fecha essa assimetria. Estoque, plano e pendente saem da propria matriz,
      // que ja esta carregada; a demanda do ano base sai da projecao gravada, com o mesmo
      // pro-rata do mes corrente.
      // O ERP grava as duas formas, "EDICAO LIMITADA" e "EDIÇÃO LIMITADA", entao a
      // comparacao tira acento antes. `norm` so apara e sobe a caixa.
      const semAcento = (v: unknown) => norm(v).normalize('NFD').replace(/[̀-ͯ]/g, '');
      const ehEdicaoLimitada = (r: MatrixRow) => semAcento(r.produto?.continuidade) === 'EDICAO LIMITADA';
      const elRows = ((matrix.data || []) as MatrixRow[]).filter(ehEdicaoLimitada);
      const elEstoque = elRows.reduce((s, r) => s + Number(r.estoques?.estoque_disponivel || 0), 0);
      const elPendentes = elRows.reduce((s, r) => s + Number(r.demanda?.pedidos_pendentes || 0), 0);
      const elPlanoPorPeriodo = elRows.reduce((acc, r) => {
        const p = r.plano || {};
        acc.MA += Number(p.ma || 0); acc.PX += Number(p.px || 0);
        acc.UL += Number(p.ul || 0); acc.QT += Number(p.qt || 0);
        return acc;
      }, { MA: 0, PX: 0, UL: 0, QT: 0 } as Record<string, number>);
      // Edicao limitada tem ritmo proprio, e bem diferente do dos permanentes: em out/2026
      // ela rodava a 610 pecas/dia contra as 1.058/dia que a projecao pedia. Por isso o
      // fator sai da venda medida DESTA populacao, nao da dos permanentes.
      const elIds = elRows.map((r) => String(r.produto?.idproduto || ''));
      const elCheiaMesCorrente = elRows.reduce((s, r) => {
        const id = String(r.produto?.idproduto || '');
        const v = projPorSku[id]?.[String(mesCorrenteBase)];
        return s + (v !== undefined ? Number(v) : Number(r.demanda?.media_vendas_3m || 0));
      }, 0);
      const elRealizadoMes = realizadoDe(elIds);
      // VENDA REAL do mes em curso, nas mesmas duas populacoes que a linha de venda soma
      // (permanentes + edicao limitada). Nao e projecao: e o que saiu.
      //
      // So os dias FECHADOS, pelo mesmo motivo de `aindaVendeDe`: com o parcial de hoje
      // dentro, este numero subiria durante o dia enquanto o "falta vender" desceria, e o
      // "fecha em" — que e a soma dos dois — andaria sozinho. Os tres ficam parados ate o
      // dia virar.
      const permRealizadoMes = realizadoDe(items.map((item) => String(item.idproduto)));
      const vendaRealMesCorrente = permRealizadoMes.completo + elRealizadoMes.completo;
      const fatorElMes = fatorRitmoMes(elIds, elCheiaMesCorrente);
      // Valor ABSOLUTO do que a edicao limitada ainda deve vender no mes. O relatorio de
      // Capacidade x Venda le a quantidade do modelo sazonal, que e outra base — aplicar um
      // fator calculado sobre esta base ali daria um numero sem sentido. `null` = sem venda
      // medida; o relatorio cai no pro-rata antigo.
      // Mesma trava da `fatorRitmoMes`: sem mes suficiente decorrido, `null` manda o
      // relatorio cair no pro-rata em vez de confiar na extrapolacao.
      const elRestanteMesCorrente = diasCompletosMes > 0 && diasFaltantesMes > 0
        && fracaoVendaEsperada >= FRACAO_MINIMA_RITMO && elRealizadoMes.completo > 0
        ? aindaVendeDe(elRealizadoMes)
        : null;
      const elDemandaPorMes: Record<string, number> = {};
      for (const mes of mesesRestantesBase) {
        elDemandaPorMes[String(mes)] = elRows.reduce((s, r) => s + vendaDoMesDe(
          String(r.produto?.idproduto || ''),
          Number(r.demanda?.media_vendas_3m || 0),
          mes,
          fatorElMes,
        ), 0);
      }
      // EDICAO LIMITADA LANCADA no ano de destino, por mes, somada nos MESMOS SKUs da matriz
      // que a tela principal usa.
      //
      // Por que isto existe: a Capacidade x Venda lia a edicao limitada do modelo de colecao
      // (`/api/projecao-edicao-limitada`), que nunca olha `app_projecoes`. Enquanto nada
      // estava lancado para 2027 isso era o unico jeito. Depois que o PCP passou a lancar a EL
      // por SKU, as duas telas ficaram com fontes diferentes para a MESMA linha e deixaram de
      // bater: em fev/2027 o modelo dizia 25.599 e o lancado era 27.385; em mar/2027 o modelo
      // dizia 26.952 e o lancado, 19.772. E nao adianta mexer nos permanentes para fechar a
      // conta — os SKUs ajustados estao nas duas populacoes, entao os dois lados sobem juntos
      // e a diferenca fica igual (medido: -6.295 antes e depois do ajuste de marco).
      //
      // A contagem de SKUs acompanha o valor porque "lancado" nao e "maior que zero": janeiro
      // de 2027 tem 7 pecas em 4 SKUs, que e ruido de cadastro, nao plano. So vale como
      // lancamento quando ha um numero de SKUs compativel com uma colecao de verdade.
      const elLancadaPorMes: Record<string, { quantidade: number; skus: number }> = {};
      for (let mes = 1; mes <= 12; mes += 1) {
        let quantidade = 0;
        let skus = 0;
        for (const r of elRows) {
          const v = Number(proj2027PorSku[String(r.produto?.idproduto || '')]?.[String(mes)] || 0);
          if (v > 0) { quantidade += v; skus += 1; }
        }
        elLancadaPorMes[String(mes)] = { quantidade, skus };
      }
      // Composição medida no backend (producaoService: estoqueDisponivel = estoque + emProcesso):
      //   `estoque_disponivel` = estoque físico + em processo (NÃO abate pendente)
      //   `plano.ma/px/ul/qt/qu` da matriz = plano RESTANTE (lote que ainda não gerou OP)
      // Então estoque_disponivel + plano restante - vendas = estoque BRUTO no fim do período,
      // e o pendente só entra depois, virando o DISPONÍVEL.
      const estoqueFimDezembro = initial - pedidosPendentes + planToDecember - demandToDecember;
      // 2027 no preview é MODELO (mesmo mês do ano anterior, regra de crescimento) — mas jan-jun/2027
      // já têm projeção gravada de verdade em app_projecoes (~1.600 SKUs, conferido em
      // 30/09/2026). Onde tiver gravado, usa; em out-dez o modelo sazonal abaixo
      // substitui o preview, sempre na populacao de SKUs desta tela.
      // Origem da projecao, mes a mes: quanto veio de projecao LANCADA em app_projecoes e
      // quanto veio do MODELO (mesmo mes do ano anterior, regra de crescimento). E a base de calculo
      // do mes, e muda o quanto dele e decisao da empresa e o quanto e extrapolacao.
      const projOrigem: Record<string, { lancada: number; modelo: number }> = {};
      MONTHS.forEach((m) => { projOrigem[m] = { lancada: 0, modelo: 0 }; });
      // Out-dez do ano destino continuam a partir do plano do ano base, mas com os
      // canais medidos no mesmo mes do ano anterior: lojas estaveis, fabrica pela regra de crescimento.
      // Rateia o total entre os SKUs sem lancamento de 2027 pela representatividade
      // que o preview ja calculou. Lancamentos de 2027, quando houver, prevalecem.
      const modeloSazonal: Record<string, Record<string, number>> = {};
      for (const mes of [10, 11, 12]) {
        const chave = String(mes);
        const mesNome = MONTHS[mes - 1];
        const base = Number(projecaoBaseCompleta[chave] || 0);
        const lojas = Math.min(base, Math.max(0, Number(vendasHistoricas.lojas[chave] || 0)));
        const alvo = Math.round(base - lojas) + lojas;
        totalizadoresModeloBase[chave] = { fabrica: base - lojas, fabricaAjustada: base - lojas, lojas, total: alvo };
        const lancado = items.reduce((sum, item) => sum + Number(proj2027PorSku[String(item.idproduto)]?.[chave] || 0), 0);
        const livres = items.filter((item) => proj2027PorSku[String(item.idproduto)]?.[chave] === undefined);
        const restante = Math.max(0, alvo - lancado);
        const pesoTotal = livres.reduce((sum, item) => sum + Math.max(0, Number(item.projecoes[mesNome] || 0)), 0);
        const parcelas = livres.map((item) => {
          const peso = pesoTotal > 0 ? Math.max(0, Number(item.projecoes[mesNome] || 0)) / pesoTotal : 1 / Math.max(1, livres.length);
          const bruto = restante * peso;
          return { id: String(item.idproduto), inteiro: Math.floor(bruto), sobra: bruto - Math.floor(bruto) };
        });
        let sobras = restante - parcelas.reduce((sum, p) => sum + p.inteiro, 0);
        parcelas.sort((a, b) => b.sobra - a.sobra || a.id.localeCompare(b.id));
        for (const p of parcelas) {
          modeloSazonal[p.id] ||= {};
          modeloSazonal[p.id][chave] = p.inteiro + (sobras > 0 ? 1 : 0);
          if (sobras > 0) sobras -= 1;
        }
      }
      const projecoesAjustadas = (item: ProjectionItem): Record<Month, number> => {
        const gravado = proj2027PorSku[String(item.idproduto)];
        const ajustada = { ...item.projecoes };
        MONTHS.forEach((mesNome, idx) => {
          const valor = gravado?.[String(idx + 1)];
          if (valor !== undefined) {
            ajustada[mesNome] = Number(valor);
            projOrigem[mesNome].lancada += Number(valor);
          } else {
            const sazonal = modeloSazonal[String(item.idproduto)]?.[String(idx + 1)];
            if (sazonal !== undefined) ajustada[mesNome] = sazonal;
            projOrigem[mesNome].modelo += Number(ajustada[mesNome] || 0);
          }
        });
        return ajustada;
      };
      const projecoesModeloDe = (item: ProjectionItem): Record<Month, number> => Object.fromEntries(
        MONTHS.map((mesNome, idx) => [
          mesNome,
          Number(modeloSazonal[String(item.idproduto)]?.[String(idx + 1)] ?? item.projecoes[mesNome] ?? 0),
        ])
      ) as Record<Month, number>;
      const projecoesLancadasDe = (item: ProjectionItem): Partial<Record<Month, number>> => Object.fromEntries(
        MONTHS.flatMap((mesNome, idx) => {
          const valor = proj2027PorSku[String(item.idproduto)]?.[String(idx + 1)];
          return valor === undefined ? [] : [[mesNome, Number(valor)]];
        })
      );
      const baseSkus: BaseSku[] = items.map((item) => {
        const row = matrixById.get(String(item.idproduto));
        const stock = row?.estoques || {};
        const pending = Number(row?.demanda?.pedidos_pendentes || 0);
        const p = row?.plano || {};
        const media3m = Number(row?.demanda?.media_vendas_3m || item.media_3m || 0);
        const minimo = Number(stock.estoque_minimo || 0);
        const corte = cortePorId.get(String(item.idproduto)) || 0;
        return {
          id: String(item.idproduto),
          curva: curvaPorRef.get(norm(item.referencia)) || 'B',
          projecoes: projecoesAjustadas(item),
          projecoesModelo: projecoesModeloDe(item),
          projecoesLancadas: projecoesLancadasDe(item),
          // Série LÍQUIDA (disponível): o que sobra pra atender venda nova. O estoque bruto
          // sai daqui somando o pendente de volta, na montagem das linhas.
          estoqueInicial: Number(stock.estoque_disponivel || 0) - pending + Number(p.ma || 0) + Number(p.px || 0) + Number(p.ul || 0) + Number(p.qt || 0) - vendaAteDezDe(String(item.idproduto), media3m),
          minimo,
          // Sem corte cadastrado o lote vira o próprio estoque mínimo — mesmo fallback da
          // Sugestão de Plano. Só 14 dos ~1.600 SKUs caem aqui.
          lote: corte > 0 ? corte : Math.max(1, Math.round(minimo)),
          tempo: timeByRef.get(norm(item.referencia)) || 0,
        };
      });
      // Agenda de estoque: o endpoint devolve por SKU e por mês (sem filtro de marca, porque
      // filtrar lá custa mais de um minuto). A agregação aqui é sobre `items`, a mesma
      // população dos permanentes que a projeção usa.
      const agendaJson = agendaResponse.ok ? await agendaResponse.json() : null;
      const agendaWipPorSku = (agendaJson?.data?.wip || {}) as Record<string, Record<string, number>>;
      const agendaPendPorSku = (agendaJson?.data?.pendente || {}) as Record<string, Record<string, number>>;
      const somarAgenda = (fonte: Record<string, Record<string, number>>) => {
        const total: Record<string, number> = {};
        for (const r of (matrix.data || []) as MatrixRow[]) {
          const porMes = fonte[String(r.produto?.idproduto || '')];
          if (!porMes) continue;
          for (const [mes, qtd] of Object.entries(porMes)) total[mes] = (total[mes] || 0) + Number(qtd || 0);
        }
        return total;
      };
      const agendaWip = somarAgenda(agendaWipPorSku);
      const agendaPendente = somarAgenda(agendaPendPorSku);
      const agendaMeta = { wipVencido: Number(agendaJson?.meta?.totais?.wipVencido || 0) };
      const capacidadePorMes = MONTHS.map((_, index) => capacityGroups.reduce((sum, g) => sum + Number(g.capacidade_diaria || 0) * Number(days[String(index + 1)] || 0), 0));
      // Dias uteis por mes, separados da capacidade: a capacidade em minutos passa a ser
      // calculada com a diaria MEDIDA no ERP (dias-resumo), nao com o capacidade_diaria do
      // arquivo de config, que esta ~18x acima do real.
      //
      // O arquivo de dias e indexado por numero do mes, sem ano, e vale como retrato do ano
      // CORRENTE: mes que ja fechou vira 0 e o mes em curso guarda so os dias que faltam.
      // Para planejar o ano seguinte isso nao serve — setembro apareceria com capacidade
      // zero e outubro com 13 dias. Conferido contra o calendario de 2026: a config bate com
      // os dias de semana em 8 dos 12 meses, e onde difere sao feriados reais (jan -1 do Ano
      // Novo, dez -5 da coletiva). Entao a regra e: manter a config onde ela e crivel e cair
      // no dia de semana do ano planejado so nos meses que o retrato atropelou.
      const mesCorrente = hoje.getMonth() + 1;
      // Dias do ano PLANEJADO, pelo calendario real dele: dias de semana menos os feriados
      // de Fortaleza/CE, menos a parada programada (coletiva de dezembro).
      //
      // Antes isto saia do `capacidade_dias.json`, que e um retrato ROLANTE do ano CORRENTE
      // — mes fechado vira 0, mes em curso guarda so o que falta. Emprestar esse retrato
      // para o ano seguinte trazia os feriados do ano errado: julho aparecia com 23 dias
      // uteis em 2027, mais do que os 22 dias de semana que o mes tem.
      const diasPorMes = MONTHS.map((_, index) => diasDeFabricaNoMes(anoDestino, index + 1));
      const totalizadores: Record<string, Totalizador> = Object.fromEntries(
        MONTHS.map((_, i) => {
          const mes = String(i + 1);
          const fabrica = Number(vendas.fabrica[mes] || 0);
          const lojas = Number(vendas.lojas[mes] || 0);
          const fabricaAjustada = Math.round(fabrica);
          return [mes, { fabrica, fabricaAjustada, lojas, total: fabricaAjustada + lojas }];
        })
      );

      // Etapa 4: capacidade que "rola" com o mês. `capacidadePorMes` é por mês do
      // calendário (índice 0 = jan), então dá pra reaproveitar direto no mês atual.
      const minutosExecutadosMesAtual = ((realMesAtual.data || []) as RealCapacity[])
        .reduce((soma, row) => soma + Number(row.minutosTrabalhados || 0), 0);
      const capacidadeMesAtualTotal = Number(capacidadePorMes[hoje.getMonth()] || 0);
      const capacidadeRestanteMes = Math.max(0, capacidadeMesAtualTotal - minutosExecutadosMesAtual);
      // Carga restante do plano do período corrente (MA): peças do lote que ainda não
      // foram finalizadas, no tempo padrão da referência — mesma base de `s.tempo` acima.
      const cargaRestanteMA = lotesExecucao
        .filter((row) => norm(row.periodo) === 'MA')
        .reduce((soma, row) => {
          const restante = Math.max(0, Number(row.qtdLote || 0) - Number(row.qtdFinalizada || 0));
          return soma + restante * (timeByRef.get(norm(row.referencia)) || 0);
        }, 0);
      const diasUteisRestantes = capacidadeDiariaTotal > 0 ? cargaRestanteMA / capacidadeDiariaTotal : 0;
      const previsaoTermino = diasUteisRestantes > 0 ? addDiasUteis(hoje, diasUteisRestantes).toISOString().slice(0, 10) : null;

      setRawData({ anoBase, anoDestino, disponivelAtual, disponivelCurvaHoje, skus: items.length, estoqueInicial: initial, estoqueBaseReal: initial, estoqueFisicoItems, agendaWip, agendaPendente, agendaMeta, posicao, emProcesso: process, pedidosPendentes, estoqueFimDezembro, planoAteDezembro: planToDecember, capacidadeDiaria: capacidadeDiariaTotal, baseSkus, capacidadePorMes, diasPorMes, pctContinuidade, vendas, vendasHistoricas, totalizadores, totalizadoresModeloBase, projecaoTotal, projecaoBaseCompleta, projecaoMatrizTotal, planoPeriodos, planoPorCurva, planoRestantePorPeriodo, planoMatrizPorPeriodo, demandaRestantePorMes, demandaCheiaPorMes, vendaRealMesCorrente, diasCompletosMes, elEstoque, elPendentes, elPlanoPorPeriodo, elDemandaPorMes, elLancadaPorMes, coberturaPorPeriodo, planoPorMesReal, loteId, lotePeriodos, planoSimuladoPorPeriodo, coberturaSimuladaPorPeriodo, fracaoMesBase: fracaoMesCorrente(), elRestanteMesCorrente, projOrigem, origemBasePorMes, processoPorPeriodo, leadTimeDias, cargaRestanteMA, capacidadeRestanteMes, minutosExecutadosMesAtual, diasUteisRestantes, previsaoTermino });
    } catch (e) { setError(e instanceof Error ? e.message : 'Erro ao carregar visão macro'); }
    finally { setLoading(false); }
  }

  async function buscarCfgCurvas() {
    try {
      const res = await fetchNoCache(`${API_URL}/api/configuracoes/sugestao-plano`, { headers: authHeaders() });
      if (!res.ok) return;
      const c = (await res.json())?.data;
      if (!c) return;
      setCfgCurvas((prev) => ({
        cobertura_min_a: Number(c.cobertura_min_a ?? prev.cobertura_min_a),
        cobertura_max_a: Number(c.cobertura_max_a ?? prev.cobertura_max_a),
        cobertura_min_b: Number(c.cobertura_min_b ?? prev.cobertura_min_b),
        cobertura_max_b: Number(c.cobertura_max_b ?? prev.cobertura_max_b),
        cobertura_min_c: Number(c.cobertura_min_c ?? prev.cobertura_min_c),
        cobertura_max_c: Number(c.cobertura_max_c ?? prev.cobertura_max_c),
        cobertura_min_d: Number(c.cobertura_min_d ?? prev.cobertura_min_d),
        cobertura_max_d: Number(c.cobertura_max_d ?? prev.cobertura_max_d),
      }));
    } catch { /* silencioso: mantém os valores padrão */ }
  }

  useEffect(() => { if (!getToken()) { router.replace('/login'); return; } carregar(); buscarCfgCurvas(); carregarCapacidade(); carregarEdicaoLimitada(); carregarIndiceMensal(); carregarMinPecaMedido(); carregarMinPecaMove(); carregarEstoqueLiebe(); listarCenarios(); }, [router]);
  // Trocar o cenario de parada rebusca so os DIAS: a carga nao muda, quem muda e o
  // denominador. Na primeira renderizacao o efeito de cima ja buscou, entao pula.
  const feriasMontou = useRef(false);
  useEffect(() => {
    if (!feriasMontou.current) { feriasMontou.current = true; return; }
    let vivo = true;
    setRecalculandoParada(true);
    Promise.all([
      carregarCapacidade(comFerias),
      carregarGapParada(comFerias),
      carregarCapacidadeUnica(comFerias),
    ])
      .finally(() => { if (vivo) setRecalculandoParada(false); });
    return () => { vivo = false; };
  }, [comFerias, aplicarJornada42, ganhoEficiencia, sabadosParam, sabadosFamiliaParam, grupoSimuladoParam]);

  // INDICE MENSAL. Ele carrega o nivel de capacidade e a sazonalidade, e o modo como ele
  // falhava era perigoso: sem indice, `fatorNivel` vira 1 e `idx` vira 1 em todo mes — a
  // capacidade SOBE 4,7% e fica achatada, igual em todo mes de mesmo numero de dias. Em
  // 06/11/2026 isso deu 100 mil pecas a mais no disponivel do fim do horizonte, sem um
  // aviso na tela. Numero errado em silencio e pior que tela vazia.
  //
  // Duas defesas: TENTA DE NOVO (a tela dispara ~20 buscas no mesmo host e o navegador
  // limita conexoes simultaneas — a lenta da vez e quem cai) e NAO APAGA o valor bom, para
  // uma falha depois da primeira carga nao derrubar a leitura que ja estava certa.
  async function carregarIndiceMensal() {
    const buscar = async (sufixo: string) => {
      for (let tentativa = 0; tentativa < 3; tentativa += 1) {
        try {
          const r = await fetchNoCache(`${API_URL}/api/capacidade/indice-mensal${sufixo}`, { headers: authHeaders() }, 120000);
          const p = await r.json();
          if (r.ok && p?.success && p.data && Object.keys(p.data).length) {
            return { nivel: Number(p.nivel || 0), data: p.data as Record<string, number> };
          }
        } catch { /* tenta de novo */ }
        await new Promise((ok) => setTimeout(ok, 1500 * (tentativa + 1)));
      }
      return null;
    };
    const novo = await buscar('');
    // So substitui se veio bom. Falhou e ja havia um? Fica o anterior.
    if (novo) setIndiceMensalAtual(novo);
    else setIndiceMensalAtual((anterior) => anterior);
  }

  // MIN/PECA MEDIDO NA FABRICA. Substitui o mix da projecao como divisor da capacidade em
  // pecas — ver o comentario em `minutosPorPeca`, abaixo. Falha em silencio: sem ele a
  // conta cai no comportamento antigo em vez de a tela morrer.
  async function listarCenarios() {
    try {
      const r = await fetchNoCache(`${API_URL}/api/capacidade/cenarios`, { headers: authHeaders() }, 60000);
      const p = await r.json();
      if (r.ok && p?.success && Array.isArray(p.data)) setCenarios(p.data);
    } catch { /* lista vazia e um estado valido */ }
  }

  async function abrirCenario(id: string | number) {
    setCarregandoCenario(true);
    try {
      const r = await fetchNoCache(`${API_URL}/api/capacidade/cenarios/${id}`, { headers: authHeaders() }, 120000);
      const p = await r.json();
      if (r.ok && p?.success) { setCenarioAberto(p.data); setVerFoto(false); }
    } catch { setCenarioAberto(null); } finally { setCarregandoCenario(false); }
  }

  async function apagarCenario(id: string | number) {
    try {
      await fetchNoCache(`${API_URL}/api/capacidade/cenarios/${id}`, { method: 'DELETE', headers: authHeaders() }, 60000);
      if (String(cenarioAberto?.id) === String(id)) setCenarioAberto(null);
      listarCenarios();
    } catch { /* o botao volta ao normal sozinho */ }
  }

  async function salvarCenario() {
    if (!relatorioCapacidade || salvandoCenario) return;
    const sugestao = `Cenário ${new Date().toLocaleDateString('pt-BR')}`;
    const nome = window.prompt('Nome da foto deste cenário:', sugestao);
    if (!nome) return;
    setSalvandoCenario(true);
    setAvisoCenario(null);
    try {
      // PARAMETROS junto da LEITURA, sempre. Ocupacao de 70% com 53.300 min/dia nao se
      // compara com 70% a 57.660 — sem os parametros do dia, a foto engana em vez de provar.
      const parametros = {
        capacidadeDiaria: Number(resumoDiasEfetivo?.capacidadeDiaria || 0),
        minPecaMedido,
        cenarioFabrica,
        comFerias,
        aplicarJornada42,
        ganhoEficiencia,
        aplicarSabados,
        sabadosPorPeriodo,
        sabadosFamilia,
        grupoSimulado: grupoSimuladoParam || null,
        // Tendência de queda na venda: a % aplicada e em quais meses.
        quedaVenda: relatorioCapacidade.quedaVenda ? { ...relatorioCapacidade.quedaVenda, horizonteMeses: quedaMeses } : null,
        modoCobertura,
        multiplicadorCobertura,
        anoBase: data?.anoDestino ? data.anoDestino - 1 : null,
        anoDestino: data?.anoDestino ?? null,
        loteId: data?.loteId ?? null,
        periodos: resumoDiasEfetivo?.periodos ?? {},
      };
      const leitura = {
        abertura: relatorioCapacidade.abertura,
        pedidosPendentes: relatorioCapacidade.pedidosPendentes,
        emProcesso: data?.posicao?.emProcesso ?? null,
        // As linhas inteiras: e o que a tela desenhou, e o unico jeito de a comparacao
        // futura olhar mes a mes em vez de so o total.
        meses: relatorioCapacidade.linhas,
        ocupacaoPorGrupo: ocupacaoGrupo?.dados ?? null,
        // Linha Σ Fábrica do plano pela lista (ocupação, empurra e ociosa por mês).
        ocupacaoPelaLista: leituraLista,
        fechamento,
      };
      const r = await fetchNoCache(`${API_URL}/api/capacidade/cenarios`, {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ nome, parametros, leitura }),
      }, 120000);
      const p = await r.json();
      if (!r.ok || !p?.success) throw new Error(p?.error || `HTTP ${r.status}`);
      setAvisoCenario(`Salvo: ${p.data.nome} (#${p.data.id})`);
      // Abre o painel ja com a foto nova na lista: salvar sem ver onde foi parar nao prova
      // nada, e foi exatamente a duvida que o PCP levantou.
      await listarCenarios();
      setPainelCenarios(true);
    } catch (e) {
      setAvisoCenario(`Falhou: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSalvandoCenario(false);
    }
  }

  // GAP DO PLANO sob o cenario de parada. A ocupacao e o gap da linha "Plano (completo)"
  // vem da `gap-mensal`, nao do calculo da tela — entao ligar as ferias mudava a capacidade
  // em pecas e deixava o "97% · -2,12d" de fevereiro intacto: dois numeros contando
  // historias diferentes na mesma linha.
  //
  // Rebusca so este pedaco e costura em `rawData`. Recarregar a tela inteira custaria o
  // minuto da `carregar()` para trocar uma caixinha.
  async function carregarGapParada(ferias: boolean, extra = cargaExtraRef.current) {
    const pedido = ++sequenciaGap.current;
    try {
      const q = new URLSearchParams();
      if (ferias) q.set('ferias', '1');
      if (!aplicarJornada42) q.set('jornada', '44');
      if (ganhoEficiencia) q.set('eficiencia', '2');
      if (sabadosParam) q.set('sabados', sabadosParam);
      if (sabadosFamiliaParam !== 'TODOS') q.set('sabados_familia', sabadosFamiliaParam);
      if (grupoSimuladoParam) q.set('grupo_simulado', grupoSimuladoParam);
      if (extra) q.set('extra', extra);
      const r = await fetchNoCache(`${API_URL}/api/capacidade/gap-mensal${q.toString() ? `?${q}` : ''}`, { headers: authHeaders() }, 300000);
      const p = await r.json();
      if (pedido !== sequenciaGap.current || !r.ok || !Array.isArray(p?.meses)) return;
      const cobertura: Record<string, { nec: number; disp: number; gap: number; ocup: number | null }> = {};
      for (const m of p.meses) {
        const per = String(m?.periodo || '').trim().toUpperCase();
        if (!per) continue;
        const nec = Number(m?.diasNecessarios || 0);
        const disp = Number(m?.diasDisponiveis || 0);
        cobertura[per] = { nec, disp, gap: Number(m?.gap || 0), ocup: disp > 0 ? nec / disp : null };
      }
      setRawData((d) => (d ? { ...d, coberturaPorPeriodo: cobertura } : d));
    } catch { /* fica o gap anterior, que e melhor que tela vazia */ }
  }

  async function carregarEstoqueLiebe() {
    try {
      // 4 minutos: a consulta leva ~80s na primeira chamada do processo (depois e cache).
      // Com os 120s de antes ela estourava, caia no catch, e a linha do estoque fisico
      // perdia a ancora sem avisar ninguem.
      const r = await fetchNoCache(`${API_URL}/api/capacidade/estoque-liebe`, { headers: authHeaders() }, 240000);
      const p = await r.json();
      if (r.ok && p?.success && Number(p.fora) >= 0) setEstoqueFora(Number(p.fora));
      if (r.ok && p?.success && Number(p.total) > 0) setEstoqueFisicoHoje(Number(p.total));
    } catch { /* fica zero: a linha volta a mostrar so o recorte planejavel */ }
  }

  async function carregarMinPecaMove() {
    try {
      const r = await fetchNoCache(`${API_URL}/api/capacidade/min-peca-move`, { headers: authHeaders() }, 120000);
      const p = await r.json();
      if (!r.ok || !p?.success || !(Number(p.minPeca) > 0)) return;
      setMoveMedido({ minPeca: Number(p.minPeca), comTempo: Number(p.comTempo), skus: Number(p.skus) });
    } catch { /* mantem a media das referencias que a fabrica ja produz */ }
  }

  async function carregarMinPecaMedido() {
    try {
      const r = await fetchNoCache(`${API_URL}/api/capacidade/min-peca-medido`, { headers: authHeaders() });
      const p = await r.json();
      if (!r.ok || !p?.success || !(Number(p.minPeca) > 0)) return;
      setMinPecaMedido(Number(p.minPeca));
    } catch {
      /* mantem o fallback */
    }
  }

  async function carregarEdicaoLimitada(forcar = false) {
    try {
      const ano = new Date().getFullYear() + 1;
      const anoBase = ano - 1;
      const paraDetalhe = (porMes: unknown) =>
        Object.fromEntries(((Array.isArray(porMes) ? porMes : []) as (ElDetalheMes & { mes: number })[])
          .map((m) => [String(m.mes), m]));
      // Mesmo endpoint, dois anos: anoDestino real da o modelo de venda (o que ainda nao
      // aconteceu); anoDestino=anoBase da o canal medido para os meses abertos do ano
      // corrente, que os rows travado (real) usam.
      // 5 min: a classificacao atual do ERP do 2o semestre e cara e, com o banco disputado
      // por outras telas, os 2 min padrao abortavam e a linha saia zerada sem aviso.
      const [rDestino, rBase] = await Promise.all([
        fetchNoCache(`${API_URL}/api/projecao-edicao-limitada?anoDestino=${ano}&detalhe=1&crescimentoFabrica=0${forcar ? "&refresh=true" : ""}`, { headers: authHeaders() }, 300000),
        fetchNoCache(`${API_URL}/api/projecao-edicao-limitada?anoDestino=${anoBase}&detalhe=1&crescimentoFabrica=0${forcar ? "&refresh=true" : ""}`, { headers: authHeaders() }, 300000),
      ]);
      const pDestino = await rDestino.json();
      const pBase = await rBase.json();
      if (!(rDestino.ok && pDestino?.success) || !(rBase.ok && pBase?.success)) {
        throw new Error(pDestino?.error || pBase?.error || 'resposta invalida');
      }
      setElDetalheBruto(paraDetalhe(pDestino.porMes));
      setElDetalheBaseBruto(paraDetalhe(pBase.porMes));
    } catch (e) {
      setElDetalheBruto(null);
      setElDetalheBaseBruto(null);
      setError(`Edição limitada não carregou (${e instanceof Error ? e.message : 'erro'}): a projeção está SEM edição limitada. Clique em Atualizar.`);
    }
  }

  async function carregarCapacidade(ferias = comFerias) {
    const pedido = ++sequenciaDias.current;
    try {
      // `ferias=1` desconta a parada dos dias disponiveis. O backend cacheia por cenario,
      // entao ligar e desligar o botao nao devolve a resposta do outro.
      const q = new URLSearchParams();
      if (ferias) q.set('ferias', '1');
      if (!aplicarJornada42) q.set('jornada', '44');
      if (ganhoEficiencia) q.set('eficiencia', '2');
      if (sabadosParam) q.set('sabados', sabadosParam);
      if (sabadosFamiliaParam !== 'TODOS') q.set('sabados_familia', sabadosFamiliaParam);
      if (grupoSimuladoParam) q.set('grupo_simulado', grupoSimuladoParam);
      const r = await fetchNoCache(`${API_URL}/api/capacidade/dias-resumo?${q}`, { headers: authHeaders() }, 300000);
      const p = await r.json();
      if (pedido !== sequenciaDias.current) return;
      if (!r.ok || !p?.success) throw new Error(p?.error || `HTTP ${r.status}`);
      setResumoDias({
        capacidadeDiaria: Number(p.capacidadeDiaria || 0),
        diasNecessarios: p.diasNecessarios || {},
        diasDisponiveis: p.diasDisponiveis || {},
        periodos: p.periodos || {},
      });
    } catch (e) {
      if (pedido !== sequenciaDias.current) return;
      setResumoDias(null);
      setError(`Capacidade não carregou (${e instanceof Error ? e.message : 'erro'}): a tabela Capacidade x Venda fica oculta. Clique em Atualizar.`);
    }
  }
  // Tempos medidos por grupo de produto. Falha em silencio de proposito: sem eles o
  // seletor da Move cai na media geral e a tela continua inteira — e so a premissa do
  // tempo que fica mais grossa, nao a leitura do plano.
  async function carregarTemposPorGrupo() {
    try {
      const r = await fetchNoCache(`${API_URL}/api/capacidade/tempos-por-grupo`, { headers: authHeaders() }, 300000);
      const p = await r.json();
      if (r.ok && p?.success && Array.isArray(p.data)) setTemposPorGrupo(p.data);
    } catch {
      setTemposPorGrupo([]);
    }
  }
  useEffect(() => { carregarTemposPorGrupo(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // CAPACIDADE UNICA (18/11/2026). A mesma da Distribuição, da Ocupação por grupo e do
  // Laboratório: nível × sazonalidade × dias, repartida pelos grupos medidos, em peças pelo
  // min/peça medido (`/api/capacidade/capacidade-mensal`). Antes o gráfico tinha conta
  // própria (peças pelo mix do plano nos meses reais, simulação × 0,97 nos projetados) e
  // ficava ~10% abaixo do que a distribuição usava — por isso as telas não batiam.
  const [capacidadeUnica, setCapacidadeUnica] = useState<{ periodo: string; mes: string; dias: number; minutos: number; pecas: number | null; pecasBase?: number | null; perdaJornadaPecas?: number | null; sabadosEquivalentes?: number; fatorJornada?: number; jornadaHoras?: number; simuladoPecas?: number | null; simuladoMinutos?: number }[] | null>(null);
  const [infoGrupoSimulado, setInfoGrupoSimulado] = useState<{ pessoasModelo: number; fator: number; capDiaria: number; capDiariaModelo: number; erro: string | null } | null>(null);
  async function carregarCapacidadeUnica(ferias = comFerias) {
    const pedido = ++sequenciaCapacidade.current;
    try {
      const q = new URLSearchParams();
      if (ferias) q.set('ferias', '1');
      if (!aplicarJornada42) q.set('jornada', '44');
      if (ganhoEficiencia) q.set('eficiencia', '2');
      if (sabadosParam) q.set('sabados', sabadosParam);
      if (sabadosFamiliaParam !== 'TODOS') q.set('sabados_familia', sabadosFamiliaParam);
      if (grupoSimuladoParam) q.set('grupo_simulado', grupoSimuladoParam);
      const r = await fetchNoCache(`${API_URL}/api/capacidade/capacidade-mensal?${q}`, { headers: authHeaders() }, 300000);
      const p = await r.json();
      if (pedido === sequenciaCapacidade.current && r.ok && p?.success && Array.isArray(p.periodos)) {
        setCapacidadeUnica(p.periodos);
        setInfoGrupoSimulado(p.grupoSimulado || null);
      }
    } catch {
      if (pedido === sequenciaCapacidade.current) setCapacidadeUnica(null);
    }
  }
  useEffect(() => { carregarCapacidadeUnica(comFerias); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // Ocupacao aberta por grupo de produto. Carrega por fora do `Promise.all` principal e
  // falha em silencio: e abertura da tabela de cima, nao base dela — se nao vier, a Visao
  // Geral continua inteira e so a quebra fica de fora.
  //
  // Segue o MESMO `lote_id` da cobertura simulada, senao o detalhe contaria uma historia e
  // o total outra na mesma tela.
  async function carregarOcupacaoPorGrupo(lote?: string, modo: 'lista' = 'lista', ferias = comFerias, extra = cargaExtraRef.current) {
    setCarregandoOcup(true);
    try {
      const q = new URLSearchParams({ alocacao: modo });
      if (lote) q.set('lote_id', lote);
      // Mesma parada da tabela de cima. O rodape desta tela promete que o total "tem que
      // bater com a ocupacao da tabela acima" — sem este parametro ela ficava intacta
      // enquanto a de cima ja reagia, e a promessa virava mentira.
      if (ferias) q.set('ferias', '1');
      // Move, EL e previsto — ver `cargaExtraParam`. Sem isto a tabela de baixo mede outro
      // plano que a de cima, e o rodape dela promete o contrario. A MOVE vai direcionada para
      // a familia ANATOMIC (mix dela no ERP); o resto continua rateado.
      // A MOVE vai direcionada à LIDERANÇA (mix anatomic no ERP), igual à Distribuição.
      const move = cargaMoveRef.current;
      if (extra) q.set('extra', move ? subtrairCarga(extra, move) : extra);
      if (move) q.set('extra_grupo', `09 - LIDERANCA ANATOMIC>${move}`);
      const r = await fetchNoCache(`${API_URL}/api/capacidade/ocupacao-por-grupo-produto?${q}`, { headers: authHeaders() }, 300000);
      const p = await r.json();
      if (r.ok && p?.success && Array.isArray(p.dados)) {
        setOcupacaoGrupo({ dados: p.dados, capacidadeDiariaTotal: Number(p.capacidadeDiariaTotal || 0), temMedida: p.temMedida !== false });
      }
    } catch {
      setOcupacaoGrupo(null);
    } finally {
      setCarregandoOcup(false);
    }
  }
  useEffect(() => {
    // `rawData` e a origem; `data` (o cenario derivado) so existe mais abaixo no arquivo.
    //
    // `cargaExtraParam` entra como DEPENDENCIA, nao por ref: ele so fica pronto depois do
    // min/peca medido e do relatorio, e sem isto a tabela carregava uma vez sem a carga
    // extra e nunca mais — o grafico mostrava 112% e ela 124% no mesmo mes.
    // Substituída pelo Plano 2027 pela lista (19/11/2026): a rota não é mais chamada ao vivo.
    if (!MOSTRAR_OCUPACAO_POR_GRUPO) return;
    carregarOcupacaoPorGrupo(rawData?.loteId || undefined, alocacaoOcup, comFerias, extraParaRotas);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [rawData?.loteId, alocacaoOcup, extraParaRotas]);

  // Fechamento dos meses que ja passaram. Independente do resto: o horizonte rola e leva o
  // mes fechado embora, e e justamente ele que diz se a projecao acertou.
  // TENTA DE NOVO (25/11/2026): a tendência de venda depende dele. Uma busca que caiu (o
  // backend reiniciando) deixava a queda só com o mês corrente — −1,2% no lugar de ~−10%.
  async function carregarFechamento() {
    setCarregandoFechamento(true);
    setErroFechamento(null);
    let ultimoErro = 'Não foi possível carregar os meses fechados.';
    try {
      const ano = new Date().getFullYear();
      for (let tentativa = 0; tentativa < 2; tentativa += 1) {
        try {
          const r = await fetchNoCache(`${API_URL}/api/analises/projetado-vs-realizado?ano=${ano}`, { headers: authHeaders() }, 60000);
          const p = await r.json();
          if (r.ok && p?.success && Array.isArray(p.meses) && (p.meses.length > 0 || new Date().getMonth() === 0)) {
            setFechamento({ ano: p.ano, meses: p.meses }); return;
          }
          ultimoErro = String(p?.error || p?.aviso || 'A consulta voltou sem meses fechados.');
        } catch (e) { ultimoErro = e instanceof Error ? e.message : ultimoErro; }
        if (tentativa === 0) await new Promise((ok) => setTimeout(ok, 2000));
      }
      setErroFechamento(ultimoErro);
    } finally {
      setCarregandoFechamento(false);
    }
  }
  useEffect(() => { carregarFechamento(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  // Aqui havia a troca para a variante "anterior" da capacidade (antes de desativar
  // Progresso e Oficina Atila), que vinha LIGADA por padrao. O cenario foi removido: vale
  // sempre a capacidade atual. O apelido fica porque toda a tela le por ele.
  const resumoDiasEfetivo = resumoDias;
  // O estado corrente de estoque é reconstruído do zero a cada cálculo: ele é consumido
  // dentro do laço, então reaproveitar o do cálculo anterior partiria de números já gastos.
  const coberturaPorCurva = useMemo<Record<Curva, number>>(() => ({
    A: Number(cfgCurvas.cobertura_min_a), B: Number(cfgCurvas.cobertura_min_b),
    C: Number(cfgCurvas.cobertura_min_c), D: Number(cfgCurvas.cobertura_min_d),
  }), [cfgCurvas]);
  // Teto que dispara o meio lote. A folga de +0,5 na curva A é a mesma da Sugestão de Plano
  // (getCoberturaMaxToleradaParaCorteMinimo).
  const coberturaMaxPorCurva = useMemo<Record<Curva, number>>(() => ({
    A: Number(cfgCurvas.cobertura_max_a) + 0.5, B: Number(cfgCurvas.cobertura_max_b),
    C: Number(cfgCurvas.cobertura_max_c), D: Number(cfgCurvas.cobertura_max_d),
  }), [cfgCurvas]);

  const aplicarCenarioEl = (detalhes: Record<string, ElDetalheMes> | null, anoDestino: number) => {
    if (!detalhes) return null;
    return Object.fromEntries(Object.entries(detalhes).map(([mes, detalhe]) => {
      const fator = Math.pow(fatorFabricaMes(Number(mes), cenarioFabrica), Math.max(0, anoDestino - Number(detalhe.anoFonte)));
      const fabrica = Math.round(Number(detalhe.fabricaBase || 0) * fator);
      const lojas = Math.round(Number(detalhe.lojasBase || 0));
      return [mes, { ...detalhe, fatorFabrica: Number(fator.toFixed(4)), fabrica, lojas, quantidade: fabrica + lojas }];
    }));
  };
  const elDetalhe = useMemo(
    () => aplicarCenarioEl(elDetalheBruto, rawData?.anoDestino || new Date().getFullYear() + 1),
    [elDetalheBruto, rawData?.anoDestino, cenarioFabrica],
  );
  const elDetalheBase = useMemo(
    () => aplicarCenarioEl(elDetalheBaseBruto, rawData?.anoBase || new Date().getFullYear()),
    [elDetalheBaseBruto, rawData?.anoBase, cenarioFabrica],
  );
  const projEdicaoLimitada = useMemo(
    () => elDetalhe ? Object.fromEntries(Object.entries(elDetalhe).map(([mes, detalhe]) => [mes, detalhe.quantidade])) : null,
    [elDetalhe],
  );

  // Recompõe apenas os campos afetados pelo cenário. As consultas entregam a base a 0%.
  // A projeção GRAVADA está no cenário padrão (1 · 0%), então o cenário também a escala: só
  // a parte da fábrica cresce, na fatia de fábrica da base do mês. Sem isso o gravado
  // travava o mês — janeiro não mudava ao trocar de cenário. O saldo do modelo é rateado
  // pelos mesmos pesos.
  const dadosCenario = useMemo(() => {
    if (!rawData) return null;
    const projecoesPorSku = new Map(rawData.baseSkus.map((sku) => [sku.id, {} as Record<Month, number>]));
    const projOrigem: Record<string, { lancada: number; modelo: number }> = {};

    MONTHS.forEach((mesNome, idx) => {
      const chave = String(idx + 1);
      const base = rawData.totalizadoresModeloBase[chave] || { fabrica: 0, lojas: 0 };
      const alvo = Math.round(Number(base.fabrica || 0) * fatorFabricaMes(idx + 1, cenarioFabrica)) + Math.round(Number(base.lojas || 0));
      const fabPadrao = Number(base.fabrica || 0) * fatorFabricaMes(idx + 1);
      const fatiaFabrica = fabPadrao + Number(base.lojas || 0) > 0 ? fabPadrao / (fabPadrao + Number(base.lojas || 0)) : 0;
      const escalaGravado = 1 + fatiaFabrica * (fatorFabricaMes(idx + 1, cenarioFabrica) / fatorFabricaMes(idx + 1) - 1);
      const lancada = rawData.baseSkus.reduce((soma, sku) => soma + Number(sku.projecoesLancadas[mesNome] ?? 0) * escalaGravado, 0);
      const livres = rawData.baseSkus.filter((sku) => sku.projecoesLancadas[mesNome] === undefined);
      const restante = Math.max(0, alvo - lancada);
      const pesoTotal = livres.reduce((soma, sku) => soma + Math.max(0, Number(sku.projecoesModelo[mesNome] || 0)), 0);
      const parcelas = livres.map((sku) => {
        const peso = pesoTotal > 0 ? Math.max(0, Number(sku.projecoesModelo[mesNome] || 0)) / pesoTotal : 1 / Math.max(1, livres.length);
        const bruto = restante * peso;
        return { id: sku.id, inteiro: Math.floor(bruto), sobra: bruto - Math.floor(bruto) };
      });
      let sobras = restante - parcelas.reduce((soma, parcela) => soma + parcela.inteiro, 0);
      parcelas.sort((a, b) => b.sobra - a.sobra || a.id.localeCompare(b.id));

      for (const sku of rawData.baseSkus) {
        const valor = sku.projecoesLancadas[mesNome];
        if (valor !== undefined) projecoesPorSku.get(sku.id)![mesNome] = Number(valor) * escalaGravado;
      }
      for (const parcela of parcelas) {
        projecoesPorSku.get(parcela.id)![mesNome] = parcela.inteiro + (sobras > 0 ? 1 : 0);
        if (sobras > 0) sobras -= 1;
      }
      projOrigem[mesNome] = { lancada, modelo: restante };
    });

    const totalizadores: Record<string, Totalizador> = Object.fromEntries(MONTHS.map((_, idx) => {
      const chave = String(idx + 1);
      const fabrica = Number(rawData.vendas.fabrica[chave] || 0);
      const lojas = Number(rawData.vendas.lojas[chave] || 0);
      const fabricaAjustada = Math.round(fabrica * fatorFabricaMes(idx + 1, cenarioFabrica));
      return [chave, { fabrica, fabricaAjustada, lojas, total: fabricaAjustada + lojas }];
    }));

    return {
      ...rawData,
      totalizadores,
      projOrigem,
      baseSkus: rawData.baseSkus.map((sku) => ({ ...sku, projecoes: projecoesPorSku.get(sku.id)! })),
    };
  }, [rawData, cenarioFabrica]);

  const meses = useMemo<MonthRow[]>(() => {
    if (!dadosCenario) return [];
    const corrente = new Map(dadosCenario.baseSkus.map((s) => [s.id, s.estoqueInicial]));
    const alvoDe = (s: BaseSku) => (modoCobertura === 'curva' ? (coberturaPorCurva[s.curva] ?? 1) * multiplicadorCobertura : modoCobertura);
    const maxDe = (s: BaseSku) => coberturaMaxPorCurva[s.curva] ?? 3;
    return MONTHS.map((mes, index) => {
      const demanda = dadosCenario.baseSkus.reduce((sum, s) => sum + Number(s.projecoes?.[mes] || 0), 0);
      const producaoPorCurva: Record<Curva, number> = { A: 0, B: 0, C: 0, D: 0 };
      let producao = 0; let carga = 0;
      // Carga da DEMANDA: minutos que a venda projetada do mes pede. Serve para converter
      // a capacidade em pecas sem depender do que se decidiu produzir — ver abaixo.
      let cargaDemanda = 0;
      for (const s of dadosCenario.baseSkus) {
        const venda = Number(s.projecoes?.[mes] || 0);
        cargaDemanda += venda * s.tempo;
        const atual = Number(corrente.get(s.id) || 0);
        // Piso em C x estoque mínimo. C sai da curva do SKU (política) ou do alvo único
        // escolhido na tela. Somar por curva aqui garante que os filhos fechem com o pai.
        const bruta = Math.max(0, s.minimo * alvoDe(s) - (atual - venda));
        // A fábrica não corta quantidade exata: todo plano vira lote. Arredonda para baixo
        // quando o disponível ainda fica >= 0, senão para cima; e se isso estourar a
        // cobertura máxima da curva, tenta meio lote. É a regra da Sugestão de Plano.
        let necessidade = 0;
        if (bruta > 0) {
          const piso = Math.floor(bruta / s.lote) * s.lote;
          const teto = Math.ceil(bruta / s.lote) * s.lote;
          necessidade = piso > 0 && atual + piso - venda >= 0 ? piso : teto;
          if (s.minimo > 0 && s.lote > 1 && (atual + necessidade - venda) / s.minimo > maxDe(s)) {
            const meio = Math.max(1, Math.round(s.lote / 2));
            const planoMeio = Math.ceil(bruta / meio) * meio;
            if (atual + planoMeio - venda >= 0) necessidade = planoMeio;
          }
        }
        corrente.set(s.id, atual - venda + necessidade);
        producaoPorCurva[s.curva] += necessidade;
        producao += necessidade;
        carga += necessidade * s.tempo;
      }
      // Capacidade na base MEDIDA no ERP (dias-resumo), nao no capacidade_diaria do arquivo
      // de config: aquele esta ~18x acima do real e fazia a capacidade em pecas e os dias
      // necessarios sairem sem sentido. Sem a medida carregada, fica zero — melhor em branco
      // do que um numero que nao existe na fabrica.
      const capDiariaMedida = Number(resumoDiasEfetivo?.capacidadeDiaria || 0);
      // A PARADA entra aqui, e nao no `diasPorMes` gravado: o botao tem que responder sem
      // refazer a carga inteira da tela. `diasPorMes` segue sendo o calendario puro.
      const diasDisponiveis = Math.max(0, Number(dadosCenario.diasPorMes[index] || 0)
        - (comFerias ? diasDeParadaNoMes(dadosCenario.anoDestino, index + 1) : 0));
      const capacidade = capDiariaMedida * diasDisponiveis;
      const estoque = Array.from(corrente.values()).reduce((sum, v) => sum + v, 0);
      const diasNecessarios = capDiariaMedida > 0 ? carga / capDiariaMedida : 0;
      // MINUTOS POR PECA PELO MIX DA DEMANDA, nao da producao.
      //
      // A capacidade e desenhada como TETO: quantas pecas a fabrica aguenta. Mas ela vinha
      // de `carga / producao`, o mix do que a SIMULACAO decidiu fazer — entao o teto se
      // mexia junto com o plano. Medido entre 03 e 04/11/2026: so por ter corrigido a
      // demanda do mes corrente, dezembro passou de 9,24 para 7,79 min/peca e a capacidade
      // "aumentou" de 107.973 para 128.144 pecas sem a fabrica ter mudado nada. Uma
      // referencia que anda quando a decisao anda nao serve de referencia.
      //
      // O mix da DEMANDA responde a pergunta certa — "quantas pecas DO QUE PRECISAMOS
      // VENDER caberiam?" — e so muda quando a projecao ou os tempos de costura mudam.
      // Sem demanda no mes (nao deve acontecer), cai no mix da producao.
      // MIN/PECA: o MEDIDO na fabrica, nao o mix de mes nenhum.
      //
      // Ja saiu de `carga / producao` (o mix do que a SIMULACAO decidiu fazer) e depois de
      // `cargaDemanda / demanda` (o mix da PROJECAO). As duas versoes tinham o mesmo vicio:
      // o teto da fabrica andava junto com uma decisao nossa. Medido em 05/11/2026, a tela
      // usava 7,13 min/peca em dez/26 e 5,86 no MESMO mes de 2027, e 5,60 em fev/27 — numa
      // fabrica que pratica de 6,38 a 6,68. Fevereiro aparecia com 148.501 pecas de
      // capacidade usando um ritmo 15% melhor do que ela ja conseguiu.
      //
      // Agora vem de `/api/capacidade/min-peca-medido`: minutos trabalhados sobre pecas
      // produzidas nos meses fechados, as MESMAS fontes que sustentam o nivel de
      // capacidade. A capacidade em pecas passa a variar so com dias uteis e sazonalidade —
      // nunca com a projecao.
      //
      // Sem a medida carregada, cai no mix da demanda, que era o comportamento anterior.
      const minutosPorPeca = Number(minPecaMedido || 0) > 0
        ? Number(minPecaMedido)
        : (demanda > 0 && cargaDemanda > 0
            ? cargaDemanda / demanda
            : (producao > 0 ? carga / producao : 0));
      const capacidadePecas = minutosPorPeca > 0 ? capacidade / minutosPorPeca : 0;
      return { mes, demanda, producao, producaoPorCurva, estoque, cobertura: demanda > 0 ? estoque / demanda : 0, carga, capacidade, capacidadePecas, diasDisponiveis, diasNecessarios, utilizacao: capacidade > 0 ? (carga / capacidade) * 100 : 0 };
    });
  }, [dadosCenario, resumoDiasEfetivo, modoCobertura, multiplicadorCobertura, coberturaPorCurva, coberturaMaxPorCurva, minPecaMedido, comFerias]);
  // `data` continua com o mesmo formato de antes, então todos os consumidores de
  // `data.meses` seguem funcionando sem alteração.
  const data = useMemo(() => (dadosCenario ? { ...dadosCenario, meses } : null), [dadosCenario, meses]);

  // Uma unica linha do tempo: sai do plano fechado (out -> jan) e entra no projetado
  // (fev -> dez), acumulando sem quebra. Tudo na capacidade diaria MEDIDA do dias-resumo.
  //
  // Os dias necessarios desta tela nao servem: `capacidadeDiaria` daqui esta numa escala
  // ~18x maior que a medida, o que fazia janeiro aparecer como 2,3 dias em vez de dezenas.
  // `diasDisponiveis` daqui esta certo (numerador e denominador inflados juntos se anulam),
  // entao dele aproveitamos; dos necessarios reaproveitamos so a `carga`, que ja esta em
  // minutos reais, e dividimos pela capacidade medida.
  const resumoContinuo = useMemo<(ResumoDiasCapacidade & { chaves: string[] }) | null>(() => {
    if (!resumoDiasEfetivo || !data) return null;
    const capDiaria = Number(resumoDiasEfetivo.capacidadeDiaria || 0);
    if (capDiaria <= 0) return null;

    const anoBase = data.anoDestino - 1;
    const mesMA = Number(resumoDiasEfetivo.periodos?.MA || 0);
    const diasNecessarios: Record<string, number> = {};
    const diasDisponiveis: Record<string, number> = {};
    const chaves: string[] = [];

    for (const p of PERIODOS_CAPACIDADE) {
      const mes = Number(resumoDiasEfetivo.periodos?.[p] || 0);
      if (!mes) continue;
      const ano = mes >= mesMA ? anoBase : data.anoDestino;
      const chave = `${MES_ABREV[mes - 1]}/${String(ano).slice(2)}`;
      chaves.push(chave);
      diasNecessarios[chave] = Number(resumoDiasEfetivo.diasNecessarios?.[p] || 0);
      diasDisponiveis[chave] = Number(resumoDiasEfetivo.diasDisponiveis?.[p] || 0);
    }

    const ultimoMesFechado = Number(resumoDiasEfetivo.periodos?.QT || 0);
    for (const m of data.meses) {
      const mes = MONTHS.indexOf(m.mes) + 1;
      if (mes <= ultimoMesFechado) continue;
      const chave = `${m.mes}/${String(data.anoDestino).slice(2)}`;
      chaves.push(chave);
      diasNecessarios[chave] = m.carga / capDiaria;
      diasDisponiveis[chave] = m.diasDisponiveis;
    }

    return { capacidadeDiaria: capDiaria, diasNecessarios, diasDisponiveis, chaves };
  }, [resumoDiasEfetivo, data]);

  // Linha do tempo do relatorio de Capacidade x Venda: os meses de plano REAL (out -> jan)
  // entram como linha propria, em vez de ficarem colapsados dentro do saldo inicial de
  // janeiro. Era essa a origem de dois numeros estranhos: a ocupacao de janeiro aparecia
  // isolada (76%) em vez de acumulada (95%, o que a tela de Capacidade mostra), e o plano
  // de janeiro era somado duas vezes — uma dentro do saldo inicial, outra como producao.
  const relatorioCapacidade = useMemo(() => {
    if (!data || !resumoDiasEfetivo) return null;
    const capDiaria = Number(resumoDiasEfetivo.capacidadeDiaria || 0);
    const mesMA = Number(resumoDiasEfetivo.periodos?.MA || 0);
    if (capDiaria <= 0 || !mesMA) return null;
    const anoBase = data.anoDestino - 1;
    const mesCorrenteBase = new Date().getMonth() + 1;
    // Edicao limitada do ano de destino. Lancamento por SKU GANHA do modelo de colecao: o
    // modelo e uma estimativa sazonal, o lancamento e decisao tomada. Enquanto o mes nao tem
    // lancamento (menos de 30 SKUs, que e ruido e nao colecao), vale o modelo, como antes.
    // Sem isto esta tela e a principal mostram numeros diferentes para a mesma linha.
    const EL_SKUS_MINIMO = 30;
    const el = (mes: number) => {
      const lancada = data.elLancadaPorMes?.[String(mes)];
      if (lancada && lancada.skus >= EL_SKUS_MINIMO) return lancada.quantidade;
      return Number(projEdicaoLimitada?.[String(mes)] || 0);
    };
    // Quantidade de edicao limitada para um mes do ANO BASE (travado): usa o MESMO
    // modelo sazonal (o endpoint, chamado com anoDestino=anoBase), nao o calculo avulso
    // de elDemandaPorMes (soma de app_projecoes/media3m por SKU, sem nenhuma relacao com
    // o modelo de colecao). Com isto as duas linhas — real e projetada — usam a MESMA
    // fonte historica (2025) para nov/dez, e so o fator de composicao (1 ano vs 2 anos)
    // diferencia; lojas (sem acrescimo) sai identico nas duas, como deveria.
    // No mes em curso vale o RITMO MEDIDO, nao o modelo: `elRestanteMesCorrente` ja e o que
    // a edicao limitada ainda deve vender, medido na venda real do mes. Sem isto outubro
    // somava o mes inteiro (32.817) faltando 11 dias, enquanto os permanentes ao lado ja
    // vinham ajustados — os dois lados do mesmo mes em relogios diferentes. Sem venda
    // medida, cai no pro-rata da projecao, que era o comportamento antigo.
    const elTravado = (mes: number) => {
      const cheio = Number(elDetalheBase?.[String(mes)]?.quantidade ?? data.elDemandaPorMes[String(mes)] ?? 0);
      if (mes !== mesCorrenteBase) return cheio;
      const medido = data.elRestanteMesCorrente;
      return medido === null || medido === undefined ? cheio * Number(data.fracaoMesBase ?? 1) : medido;
    };
    // FATOR DE CAPACIDADE DO MES. Corrige duas coisas de uma vez.
    //
    // 1) NIVEL. O `dias-resumo` soma a media diaria medida dos grupos ativos. O indice
    //    mensal tambem filtra pelos mesmos grupos ativos; assim, um grupo desativado nao
    //    altera o fator de nivel nem a capacidade que aparece nesta tabela. As oficinas
    //    ativas continuam participando do nivel agregado de produtividade.
    //
    // 2) SAZONALIDADE. A capacidade do dias-resumo e de um mes so e vale para os quinze.
    //    O indice diz quanto cada mes rende acima ou abaixo da media, destendenciado e
    //    sem sabado. Entra pela METADE: oito dos doze meses tem uma observacao so.
    //
    // O divisor do indice sao dias TRABALHADOS, nao dias do calendario — se fosse
    // calendario, dezembro levaria o desconto da coletiva aqui e de novo nos dias
    // disponiveis. Dezembro em 0,906 e o ritmo mais lento nos dias que ele de fato rodou.
    // 3) PERDA POR FALTA — ZERADA em 26/10/2026, era 0,03. Era dupla contagem.
    //
    //    `pcp_cache_eficiencia_dia` tem as quatro colunas que fecham a conta:
    //      minutos_disponiveis  = qt_pessoas x jornada
    //      desconto_min         = o que as faltas tiraram
    //      tempo_produzido_min  = o que de fato saiu
    //      eficiencia_percentual = produzido / (disponivel - desconto)
    //
    //    A formula confere em 3.154 das 3.603 linhas de 2026 (87,5%), e o desconto por
    //    falta medido no ano e de 7,36% (de 5,0% em out a 11,0% em mai).
    //
    //    O ponto: a nossa capacidade parte do `tempo_produzido_min`, que e o que saiu
    //    DEPOIS da falta — quem nao veio nao produziu. Os 7,36% ja estao integralmente
    //    dentro do numero. Descontar mais 3% por cima cobrava a mesma perda duas vezes.
    //
    //    Efeito: capacidade em pecas +3,1% e dias necessarios -3% nos meses de plano REAL.
    //
    //    Se um dia a capacidade passar a vir de `minutos_disponiveis` (jornada bruta) em
    //    vez de `tempo_produzido_min`, aqui volta a precisar de desconto — e o numero
    //    certo seria os 7,36% medidos, nao 3%.
    const PERDA_FALTAS = 0;
    //    Nos meses PROJETADOS a reserva agora é 2% (PCP, 02/12/2026).
    //    Nao e falta adicional: e margem para a incerteza
    //    da simulacao. Ali a carga nao e medida — o mix sai do modelo de reposicao, que
    //    escolhe o que repor e tende a puxar peca leve, inflando as unidades. Nos meses
    //    com plano lancado a carga e o lote de verdade, com os tempos de verdade, e nao
    //    ha o que reservar.
    const RESERVA_PLANO_PROJETADO = 0.02;
    const AMORTECIMENTO_INDICE = 0.5;
    const capDiariaAtual = Number(resumoDiasEfetivo.capacidadeDiaria || 0);
    const nivelNovo = Number(indiceMensal?.nivel || 0);
    const fatorNivel = capDiariaAtual > 0 && nivelNovo > 0 ? nivelNovo / capDiariaAtual : 1;
    // Com PERDA_FALTAS em zero isto vale 1 e nao mexe em nada. O mecanismo fica porque a
    // falta, se um dia voltar a ser descontada, entra no RITMO e nao nas pecas — o dia
    // existe, quem nao veio foi a pessoa. E as duas pontas precisam andar juntas, senao a
    // tabela se contradiz: a capacidade em pecas cai e a mesma carga passa a precisar de
    // MAIS dias. Se so as pecas caissem, a ocupacao leria "sobrou dia" quando o que houve
    // foi a fabrica render menos nos dias que teve.
    const fatorFalta = 1 - PERDA_FALTAS;
    const fatorFaltaProjetado = 1 - RESERVA_PLANO_PROJETADO;
    // Fator de capacidade SEM a falta: nivel corrigido x sazonalidade amortecida.
    const idx = (mes: number) => {
      const bruto = Number(indiceMensal?.data?.[String(mes)] ?? 1) || 1;
      return fatorNivel * (1 + (bruto - 1) * AMORTECIMENTO_INDICE);
    };

    // Out-dez dos permanentes: lojas do mesmo mes de 2025 e fabrica como restante
    // do plano de 2026. O mes corrente mostra apenas a parcela que ainda falta.
    // Para edicao limitada, o endpoint ja devolve os canais historicos separados.
    const partFabrica = (mes: number) => {
      const fab = Number(data.vendas.fabrica?.[String(mes)] || 0) * fatorFabricaMes(mes, cenarioFabrica);
      const loj = Number(data.vendas.lojas?.[String(mes)] || 0);
      return fab + loj > 0 ? fab / (fab + loj) : 0;
    };
    const canalDoMes = (ano: number, mes: number, perm: number, elTotal: number) => {
      const baseCheia = Number(data.projecaoBaseCompleta[String(mes)] || 0);
      const fracaoRestante = ano === data.anoBase && mes === new Date().getMonth() + 1 && baseCheia > 0
        ? Math.min(1, Math.max(0, perm / baseCheia)) : 1;
      const lojasHistoricas = Number(data.vendasHistoricas.lojas[String(mes)] || 0);
      // Lojas sem acrescimo: e a venda de lojas do mesmo mes do ano anterior, nao uma fatia
      // da projecao total — ratear pela participacao jogava o crescimento da fabrica em
      // cima do denominador e encolhia lojas (set/27 saia 18.499 contra base de 19.565).
      const baseLojasModelo = Number(data.totalizadoresModeloBase[String(mes)]?.lojas || 0);
      const permLojas = mes >= 10
        ? Math.min(perm, lojasHistoricas * fracaoRestante)
        : (baseLojasModelo > 0 ? Math.min(perm, baseLojasModelo) : perm * (1 - partFabrica(mes)));
      const permFab = perm - permLojas;
      // O canal medido e especifico do ANO: para a linha real (2026), o detalhe
      // precisa vir de elDetalheBase (2026), nao do elDetalhe do destino (2027) — senao os
      // dois anos usam a MESMA razao fabrica/lojas de edicao limitada, quando ela e
      // sazonal (nov ~74% fabrica, dez ~35%) e muda bastante de um ano letivo para o outro.
      const d = (ano === anoBase ? elDetalheBase : elDetalhe)?.[String(mes)];
      const elTot = d ? d.fabrica + d.lojas : 0;
      const elFab = d && elTot > 0 ? elTotal * (d.fabrica / elTot) : elTotal * (perm > 0 ? permFab / perm : partFabrica(mes));
      return { fabrica: permFab + elFab, lojas: permLojas + (elTotal - elFab), lojasPermanentes: permLojas, lojasEdicaoLimitada: elTotal - elFab };
    };

    // Agenda da carteira pendente: o ERP sabe o mes de baixa prevista de cada pedido. A
    // agenda vem por SKU sem filtro de marca, entao a populacao dela e maior que a desta
    // tela; o que se aproveita e a FORMA (a distribuicao pelos meses), aplicada sobre o
    // pendente da populacao daqui. Serve para mostrar que a carteira nao e uma divida
    // permanente: ela tem data para acabar.
    const pendenteTotal = Number(data.pedidosPendentes || 0) + Number(data.elPendentes || 0);
    const agendaTotal = Object.values(data.agendaPendente || {}).reduce((s, v) => s + Number(v || 0), 0);
    const baixaDe = (ano: number, mes: number) => {
      if (agendaTotal <= 0) return 0;
      const chave = `${ano}-${String(mes).padStart(2, '0')}`;
      return (Number(data.agendaPendente[chave] || 0) / agendaTotal) * pendenteTotal;
    };
    let saldoPendente = pendenteTotal;

    // Base dos permanentes para o modal de analise. Ano base (out-dez/26): a venda do mesmo
    // mes de 2025 desses SKUs, so como comparacao — ali vale a projecao gravada. Ano destino:
    // a base que o modelo usou, que e venda real nos meses fechados e projecao gravada nos
    // meses que ainda nao fecharam.
    const basePermDe = (ano: number, mes: number): MesCapacidadeVenda['basePerm'] => ano === anoBase
      ? { ano: anoBase - 1, fabrica: Number(data.vendasHistoricas.fabrica[String(mes)] || 0), lojas: Number(data.vendasHistoricas.lojas[String(mes)] || 0), fonte: 'venda' }
      : {
          ano: anoBase,
          fabrica: Number(data.totalizadoresModeloBase[String(mes)]?.fabrica || 0),
          lojas: Number(data.totalizadoresModeloBase[String(mes)]?.lojas || 0),
          fonte: mes >= mesCorrenteBase ? 'projecao' : 'venda',
        };

    // LOTE DO MES na MESMA populacao da matriz. `qtdLote` e o lote inteiro; `qtdLoteNoFiltro`
    // e o que sobra depois do filtro de marca, status e meia de seda — o mesmo recorte que
    // a matriz e a tela principal usam. Medido em fev/27: 136.690 contra 131.490. Mostrar o
    // cheio aqui fazia o grafico discordar do card da Cobertura do Plano em 5.200 pecas,
    // sem nada estar errado em nenhum dos dois: eram populacoes diferentes.
    const loteDoMes = (ano: number, mes: number) => {
      const r = data.planoPorMesReal?.[`${ano}-${String(mes).padStart(2, '0')}`];
      return Number(r?.qtdLoteNoFiltro ?? r?.qtdLote ?? 0);
    };
    const linhas: MesCapacidadeVenda[] = [];
    for (const p of PERIODOS_CAPACIDADE) {
      const mes = Number(resumoDiasEfetivo.periodos?.[p] || 0);
      if (!mes) continue;
      const ano = mes >= mesMA ? anoBase : data.anoDestino;
      const diasNecessarios = Number(resumoDiasEfetivo.diasNecessarios?.[p] || 0);
      const diasDisponiveis = Number(resumoDiasEfetivo.diasDisponiveis?.[p] || 0);
      // Pecas por tras da carga do periodo: o lote que ainda nao virou OP mais o que ja
      // esta em processo. E essa a populacao que o dias-resumo poe no numerador — usar o
      // lote cheio daria 4,1 min/peca em outubro contra 6,4-8,3 nos outros meses.
      const pecasCarga = Math.max(0, Number(data.planoPeriodos[p]?.qtdLote || 0) - Number(data.planoPeriodos[p]?.qtdGerouOp || 0))
        + Number(data.processoPorPeriodo[p] || 0);
      linhas.push({
        mes: `${MES_ABREV[mes - 1]}/${String(ano).slice(2)}`,
        mesNumero: mes,
        // No ano base a demanda vem da projecao gravada (mes corrente pro-rata pelos dias
        // uteis que faltam); de janeiro em diante, da projecao desta tela.
        demanda: ano === anoBase
          ? Number(data.demandaRestantePorMes[String(mes)] || 0)
          : Number(data.meses[mes - 1]?.demanda || 0),
        demandaEl: ano === anoBase ? elTravado(mes) : el(mes),
        // Mes em curso: a projecao do mes INTEIRO, permanentes mais edicao limitada. A
        // `demanda` acima e so o que falta vender dele. Nos demais meses fica indefinida —
        // ali as duas leituras sao a mesma coisa e a referencia nao teria o que dizer.
        // Venda ja realizada no mes em curso. Com a `demanda` ao lado (o que ainda falta)
        // ela fecha o mes: realizado + falta = como o mes vai terminar de verdade, que e
        // outra coisa da projecao cheia — e justamente a diferenca que interessa ver.
        vendaRealizada: ano === anoBase && mes === mesCorrenteBase
          ? Number(data.vendaRealMesCorrente || 0)
          : undefined,
        vendaRealizadaAteDia: ano === anoBase && mes === mesCorrenteBase
          ? Number(data.diasCompletosMes || 0)
          : undefined,
        demandaMesCheia: ano === anoBase && mes === mesCorrenteBase
          ? Number(data.demandaCheiaPorMes?.[String(mes)] || 0)
            + Number(elDetalheBase?.[String(mes)]?.quantidade ?? data.elDemandaPorMes[String(mes)] ?? 0)
          : undefined,
        baseLancada: ano === anoBase
          ? Number(data.origemBasePorMes[String(mes)]?.lancada || 0)
          : Number(data.projOrigem[MES_ABREV[mes - 1]]?.lancada || 0),
        baseModelo: ano === anoBase
          ? Number(data.origemBasePorMes[String(mes)]?.modelo || 0)
          : Number(data.projOrigem[MES_ABREV[mes - 1]]?.modelo || 0),
        elBase: ano === anoBase ? elDetalheBase?.[String(mes)] : elDetalhe?.[String(mes)],
        basePerm: basePermDe(ano, mes),
        fatorFabrica: ano === anoBase ? 1 : fatorFabricaMes(mes, cenarioFabrica),
        projecaoGravada: ano === anoBase,
        ...(() => {
          const perm = ano === anoBase
            ? Number(data.demandaRestantePorMes[String(mes)] || 0)
            : Number(data.meses[mes - 1]?.demanda || 0);
          const elTotal = ano === anoBase ? elTravado(mes) : el(mes);
          const c = canalDoMes(ano, mes, perm, elTotal);
          return { demandaFabrica: c.fabrica, demandaLojas: c.lojas, demandaLojasPermanentes: c.lojasPermanentes, demandaLojasEdicaoLimitada: c.lojasEdicaoLimitada };
        })(),
        // So o plano RESTANTE entra no estoque: o que ja virou OP esta em processo, e
        // `estoque_disponivel` ja conta o em-processo. Os dias do periodo ja vem da fabrica
        // inteira, entao o plano aqui e o da matriz INTEIRA — as duas permanentes mais a
        // edicao limitada —, o mesmo total do card da tela principal.
        producao: Number(data.planoMatrizPorPeriodo?.[p] || 0),
        // Plano COMPLETO: o lote cheio, incluindo o que ja virou OP. E o plano como foi
        // lancado, nao o que sobrou dele. Os dias saem do ritmo medido do proprio mes
        // (`pecasCarga` e a populacao a que `diasNecessarios` se refere), entao o lote
        // cheio consome dias na mesma proporcao.
        // Pelo MES do lote, nao pelo rotulo do periodo: o balde MA mistura meses (em
        // out/2026 ele carregava setembro junto, e outubro aparecia com 300 mil em vez de
        // 202 mil).
        //
        // O MAIOR entre o lote do mes e o plano RESTANTE da matriz, porque o lote vai
        // sendo lancado aos poucos: dezembro ja tinha um lote de 1.480 pecas enquanto a
        // matriz planejava 109.870, e mostrar so o lote faria dezembro parecer vazio.
        // Comparar com `planoPeriodos[p].qtdLote` nao serve — aquele e o balde do periodo,
        // justamente o que mistura os meses.
        // PLANO PENDENTE (PCP, 25/11/2026 — "a conta parte do processo, depois o pendente de
        // nov, de dez, de jan..."): o lote do mês MENOS o que já virou OP, que é o plano da
        // matriz. O lote cheio contava duas vezes a parte que já está em processo (jan/27:
        // lote 140.300, OP 18.100, pendente 122.200). O processo entra por `emProcessoMes`,
        // no mês em que a OP termina, e a carga do gráfico é processo + pendente.
        planoCompleto: Number(data.planoMatrizPorPeriodo?.[p] || 0) || loteDoMes(ano, mes) || undefined,
        diasDisponiveisMes: diasDeFabricaNoMes(ano, mes, comFerias),
        // Cobertura em DIAS, da mesma fonte do card da tela principal: necessarios e
        // disponiveis somados desde o primeiro mes, o gap entre eles e a ocupacao que a
        // divisao dos dois da. Positivo no gap = falta dia de fabrica.
        necAcumPlano: data.coberturaPorPeriodo?.[p]?.nec,
        dispAcumPlano: data.coberturaPorPeriodo?.[p]?.disp,
        gapAcumPlano: data.coberturaPorPeriodo?.[p]?.gap,
        ocupAcumPlano: data.coberturaPorPeriodo?.[p]?.ocup ?? undefined,
        semPlanoEmitido: data.coberturaPorPeriodo?.[p]?.semPlano,
        planoCompletoDias: pecasCarga > 0 && diasNecessarios > 0
          ? (diasNecessarios / fatorFalta) * (Math.max(
              loteDoMes(ano, mes),
              Number(data.planoMatrizPorPeriodo?.[p] || 0),
            ) / pecasCarga)
          : 0,
        // Com a falta no ritmo, os dias necessarios sobem — e como as pecas saem da razao
        // pecas/dias, elas ja caem na mesma proporcao sem multiplicar nada.
        capacidadePecas: diasNecessarios > 0 ? ((pecasCarga * diasDisponiveis) / (diasNecessarios / fatorFalta)) * idx(mes) : 0,
        diasNecessarios: diasNecessarios / fatorFalta,
        diasDisponiveis,
        pendenteBaixa: baixaDe(ano, mes),
        pendenteSaldo: (saldoPendente = Math.max(0, saldoPendente - baixaDe(ano, mes))),
        travado: true,
        // MA e o mes em curso: ja esta rodando, entao nem o teto de capacidade o levanta.
        mesCorrente: p === 'MA',
        // Mes com lote lancado tambem leva a EL: o lote so tem permanente, porque a
        // Sugestao de Plano nunca emitiu edicao limitada.
        planoEl: ano === anoBase ? elTravado(mes) : el(mes),
        // Pecas ja em processo que terminam NESTE periodo. Vao para o disponivel como
        // producao: a partida do disponivel e o estoque atual, que ainda nao as contem.
        emProcessoMes: Number(data.processoPorPeriodo[p] || 0),
      });
    }

    // Mes -> periodo do plano, para os meses projetados que JA tem periodo (QU e SX hoje).
    // A `gap-mensal` devolve os seis periodos com dias necessarios e disponiveis ACUMULADOS,
    // mas so as linhas MA..QT liam esses campos — fevereiro e marco mostravam o plano sem o
    // percentual de ocupacao e sem o gap em dias, que e justamente o que diz se ele cabe.
    //
    // CUIDADO COM O ANO. `resumoDiasEfetivo.periodos` indexa so pelo MES (1-12), sem ano, e
    // este laco abaixo so percorre meses do ANO DESTINO. Com MA = out/26, o mapa ingenuo
    // gravava 10->MA, 11->PX, 12->UL — e out/27, nov/27 e dez/27 colhiam a leitura
    // acumulada de 2026: outubro/27 aparecia com a ocupacao de outubro/26 (704%). A linha
    // Plano escondia isso por acidente, porque nao desenha gap onde nao ha plano; a linha
    // da Liebe Move nao escondia, e foi ela que revelou.
    //
    // O filtro era `mes < mesMA`: periodo com mes >= o do MA pertenceria ao ano BASE e ja
    // teria sido desenhado no laco de PERIODOS_CAPACIDADE. Isso valia enquanto o horizonte
    // cabia em doze meses. Com CATORZE periodos ele passou a derrubar os dois ultimos: em
    // 05/11/2026 o MA e novembro (11), e DT (nov/27) e QZ (dez/27) tem mes 11 e 12 — nao
    // sao menores que 11, entao sumiam do mapa. As simulacoes de nov/27 (97.420) e dez/27
    // (64.170) estavam salvas e nao chegavam na tela.
    //
    // Agora a posicao na LISTA decide: os periodos do ano base sao os primeiros, ate o
    // primeiro que vira o ano. Dali em diante e ano destino, por mais longe que va.
    const ordemMA = PERIODOS_PLANO.indexOf('MA');
    const periodoDoMes: Record<number, string> = {};
    PERIODOS_PLANO.forEach((per, i) => {
      const n = Number(resumoDiasEfetivo.periodos?.[per] || 0);
      if (n < 1 || n > 12) return;
      // Quantos meses a frente do MA este periodo esta, e em que ano isso cai.
      const offset = i - ordemMA;
      const anoDoPer = mesMA - 1 + offset >= 12 ? 1 : 0;
      if (anoDoPer === 1 && !periodoDoMes[n]) periodoDoMes[n] = per;
    });
    const ultimoFechado = Number(resumoDiasEfetivo.periodos?.QT || 0);
    data.meses.forEach((m, i) => {
      const mes = i + 1;
      if (mes <= ultimoFechado) return;
      // Edicao limitada e feita para vender na estacao, nao para estocar: a producao do mes
      // acompanha a demanda dele. Ela nao sobra nem falta no estoque — mas OCUPA a fabrica,
      // e por isso entra nos dias. Nos meses reais isso ja acontecia sozinho (o dias-resumo
      // nao filtra continuidade); aqui a simulacao so conhece permanentes, entao os dias de
      // edicao limitada entram por fora, na mesma peca-por-dia do mes.
      const diasPerm = m.carga / capDiaria;
      const pecasPorDia = m.producao > 0 && diasPerm > 0
        ? m.producao / diasPerm
        : (m.diasDisponiveis > 0 ? m.capacidadePecas / m.diasDisponiveis : 0);
      const demandaEl = el(mes);
      linhas.push({
        mes: `${m.mes}/${String(data.anoDestino).slice(2)}`,
        mesNumero: mes,
        demanda: m.demanda,
        demandaEl,
        baseLancada: Number(data.projOrigem[m.mes]?.lancada || 0),
        baseModelo: Number(data.projOrigem[m.mes]?.modelo || 0),
        elBase: elDetalhe?.[String(mes)],
        basePerm: basePermDe(data.anoDestino, mes),
        fatorFabrica: fatorFabricaMes(mes, cenarioFabrica),
        ...(() => {
          const c = canalDoMes(data.anoDestino, mes, m.demanda, demandaEl);
          return { demandaFabrica: c.fabrica, demandaLojas: c.lojas, demandaLojasPermanentes: c.lojasPermanentes, demandaLojasEdicaoLimitada: c.lojasEdicaoLimitada };
        })(),
        producao: m.producao + demandaEl,
        // PLANO PREVISTO: so os PERMANENTES. A edicao limitada entra por `planoEl`, somada
        // ao plano do mes tenha ele lote ou nao — somar aqui tambem contaria duas vezes.
        planoPrevisto: m.producao,
        planoEl: demandaEl,
        // PLANO LANCADO num mes que a tabela trata como projetado. A linha "Plano (completo)"
        // so existia ate janeiro, porque os periodos fechados vao de MA a QT e fevereiro em
        // diante era so simulacao. Mas o plano de fevereiro foi emitido (131.550 pecas em
        // `plano-por-mes-real`, o mesmo total da matriz), e nao aparecia em lugar nenhum
        // aqui — a tela dizia "nao ha plano" para um mes que tem plano.
        //
        // Vem de `planoPorMesReal`, que e indexado pelo MES DE VERDADE do lote e nao pelo
        // rotulo do periodo (o balde MA mistura meses). `undefined` quando nao ha lote, para
        // a linha continuar em branco nos meses que de fato so tem projecao.
        // Plano do mes: o lote lancado no ERP, ou — quando nao ha — o que a SIMULACAO salva
        // na Sugestao de Plano propoe. A simulacao vem marcada para a tela pintar diferente:
        // e proposta, nao compromisso, e o PCP precisa enxergar essa diferenca de relance.
        ...(() => {
          const per = periodoDoMes[mes];
          const simulado = per && data.lotePeriodos?.includes(per) ? Number(data.planoSimuladoPorPeriodo?.[per] || 0) : 0;
          // Pendente (matriz) quando houver; o lote só se a matriz não tiver o período.
          const lancado = (per && Number(data.planoMatrizPorPeriodo?.[per] || 0)) || loteDoMes(data.anoDestino, mes);
          if (simulado > 0 && simulado > lancado) return { planoCompleto: simulado, planoSimulado: true };
          return { planoCompleto: lancado || undefined };
        })(),
        // Dias que esse plano consome, no ritmo do proprio mes: peca-por-dia sai da simulacao
        // (producao / dias), e o plano e convertido pela mesma razao. Assim o gap do plano
        // fica comparavel com os meses fechados, que usam a mesma ideia.
        planoCompletoDias: pecasPorDia > 0
          ? (loteDoMes(data.anoDestino, mes) / pecasPorDia) / fatorFaltaProjetado
          : undefined,
        capacidadePecas: m.capacidadePecas * idx(mes) * fatorFaltaProjetado,
        diasNecessarios: (diasPerm + (pecasPorDia > 0 ? demandaEl / pecasPorDia : 0)) / fatorFaltaProjetado,
        diasDisponiveis: m.diasDisponiveis,
        pendenteBaixa: baixaDe(data.anoDestino, mes),
        pendenteSaldo: (saldoPendente = Math.max(0, saldoPendente - baixaDe(data.anoDestino, mes))),
        // Ocupacao e gap ACUMULADOS, da mesma `gap-mensal` que alimenta as linhas fechadas e
        // a Cobertura do Plano da tela principal. Fica indefinido nos meses sem periodo
        // (abr/27 em diante), onde nao existe plano para ocupar nada.
        ...(() => {
          const per = periodoDoMes[mes];
          if (!per) return {};
          // Com simulacao no periodo, a ocupacao tem que refletir ELA — senao a tela mostra
          // o plano proposto numa linha e a ocupacao de um mes vazio na outra.
          const simulada = data.lotePeriodos?.includes(per) ? data.coberturaSimuladaPorPeriodo?.[per] : undefined;
          const cob = simulada || data.coberturaPorPeriodo?.[per];
          return cob
            ? { necAcumPlano: cob.nec, dispAcumPlano: cob.disp, gapAcumPlano: cob.gap, ocupAcumPlano: cob.ocup ?? undefined }
            : {};
        })(),
        travado: false,
      });
    });

    // CAPACIDADE UNICA nas linhas, pela POSICAO (as linhas seguem a ordem dos periodos).
    // Sem ela carregada, fica a conta antiga — e a tela diz isso no rodapé do gráfico.
    if (capacidadeUnica) {
      linhas.forEach((l, i) => {
        const c = capacidadeUnica[i];
        if (c && Number(c.pecas) > 0) l.capacidadePecas = Number(c.pecas);
      });
    }

    // ── TENDÊNCIA DE QUEDA NA VENDA ─────────────────────────────────────────────────
    // Antes da Move de proposito: a queda e da Liebe, e o desvio do mes em curso tem de ser
    // o mesmo que o rodape do grafico mostra sem a Move. SEMPRE OS DOIS ULTIMOS MESES (PCP,
    // 25/11/2026 — "so um mes e loucura"):
    //  - o ultimo mes FECHADO: realizado ÷ projetado dele (o mes do Projetado × realizado);
    //  - o mes em curso: (vendido + o que falta) ÷ projetado do mes cheio (o "fecha em ·
    //    projetado" do rodape do grafico).
    // A queda e a media dos dois, so quando negativa. Faltando um deles (fechamento ainda
    // carregando, mes sem venda), NAO calcula: a faixa diz o que falta. Vale do mes SEGUINTE ao
    // corrente (o corrente ja tem venda real) por `quedaMeses` meses, sobre a venda da Liebe
    // do mes — permanentes e edicao limitada.
    //
    // NAO desconta a venda (PCP, 24/11/2026): a linha continua com o valor de HOJE e o
    // grafico desenha, embaixo de cada mes, a seta ate onde ela pode cair. A pergunta e
    // "quanto pode cair", lida ao lado do que esta projetado — nao trocar a projecao.
    const ultFechado = fechamento?.meses?.length ? fechamento.meses[fechamento.meses.length - 1] : null;
    const desvioFechado = ultFechado && Number(ultFechado.projetado) > 0
      ? Number(ultFechado.realizado || 0) / Number(ultFechado.projetado) - 1
      : null;
    const l0 = linhas[0];
    const cheio0 = Number(l0?.demandaMesCheia || 0);
    const desvioMes = l0?.mesCorrente && cheio0 > 0 && Number(l0.vendaRealizada || 0) > 0
      ? (Number(l0.vendaRealizada) + Number(l0.demanda || 0) + Number(l0.demandaEl || 0)) / cheio0 - 1
      : null;
    const desvios = [desvioFechado, desvioMes].filter((v): v is number => v !== null && Number.isFinite(v));
    const mediaDesvio = desvios.length === 2 ? (desvios[0] + desvios[1]) / 2 : 0;
    const queda = Math.max(0, -mediaDesvio);
    const primeiroQueda = l0?.mesCorrente ? 1 : 0;
    const mesesComQueda: string[] = [];
    let pecasQueda = 0;
    if (queda > 0 && quedaMeses > 0) {
      for (let i = primeiroQueda; i < Math.min(linhas.length, primeiroQueda + quedaMeses); i += 1) {
        const l = linhas[i];
        l.quedaVenda = queda;
        pecasQueda += (Number(l.demanda || 0) + Number(l.demandaEl || 0)) * queda;
        mesesComQueda.push(l.mes);
      }
    }
    const quedaVenda = {
      queda,
      desvioFechado,
      desvioMes,
      ultimoFechado: ultFechado ? ultFechado.mes : null,
      mesCorrente: l0?.mesCorrente ? l0.mes : null,
      meses: mesesComQueda,
      pecas: pecasQueda,
    };

    // ── LIEBE MOVE ────────────────────────────────────────────────────────────────────
    // A marca nova entra como carga POR CIMA do plano que ja existe. Ela nao tem plano, nao
    // esta na matriz e nao tem tempo de costura cadastrado, entao nao chega por nenhuma
    // rota: vem da tabela do estudo e dos minutos por peca que a tela oferece como botao.
    //
    // O efeito que interessa e nos DIAS ACUMULADOS, nao nas pecas: a pergunta do PCP e "vai
    // ter como produzir com essa nossa capacidade", e capacidade aqui sempre se le
    // acumulada — o que nao cabe num mes transborda para o seguinte. Por isso o acrescimo e
    // somado ao longo das linhas, na ordem do tempo, e nao mes a mes isolado.
    //
    // A Move e tratada como a EDICAO LIMITADA ja e: vende no mes, e produzida no mes, nao
    // sobra nem falta no estoque — e OCUPA a fabrica. Por isso entra nas tres pontas ao
    // mesmo tempo (demanda, producao e dias), e nao so nos dias. Somar so os dias era o erro
    // da primeira versao: a ocupacao subia e nenhuma peca aparecia na tabela.
    if (incluirMove && capDiaria > 0) {
      let moveAcum = 0;
      for (const l of linhas) {
        const [abrev, anoCurto] = l.mes.split('/');
        const mesMove = MES_ABREV.indexOf(abrev) + 1;
        const anoLinha = 2000 + Number(anoCurto);
        const pecas = mesMove >= 1 ? pecasMove(anoLinha, mesMove) : 0;
        const diasMove = (pecas * minPecaMove) / capDiaria;
        moveAcum += diasMove;
        l.movePecas = pecas;
        l.moveDias = diasMove;
        l.moveMinPeca = minPecaMove;
        // `demandaTotal` no componente ja soma `movePecas`, entao a projecao sobe sozinha.
        // Aqui sobem as outras duas pontas, para a tabela fechar:
        l.producao += pecas;
        l.diasNecessarios += diasMove;
        // O plano so CRESCE onde ja existe um. Criar plano onde nao ha (jul/27 em diante)
        // encheria meio ano de linhas que dizem "plano = so a Move", o que nao e plano
        // nenhum — e a Move ainda nem tem lote no ERP.
        // `planoSimulado` NAO e tocado aqui. Ele diz de onde o plano VEIO — proposta salva
        // na Sugestao de Plano, ainda fora do ERP. Somar a Move nao muda essa origem: o
        // plano de jan/27 continua implantado. Marcar SIM num mes que o cabecalho mostra
        // com cadeado "real" so faz a tela se contradizer.
        if (l.planoCompleto !== undefined && pecas > 0) l.planoCompleto += pecas;
        // So faz sentido somar onde JA existe uma leitura acumulada vinda da `gap-mensal`.
        // Nos meses sem periodo de plano (abr/27 em diante, enquanto o Fagner nao cria os
        // lotes) nao ha a que somar, e a celula continua vazia em vez de inventar um numero.
        if (l.necAcumPlano !== undefined && l.dispAcumPlano !== undefined) {
          l.necAcumMove = l.necAcumPlano + moveAcum;
          l.gapAcumMove = l.necAcumMove - l.dispAcumPlano;
          l.ocupAcumMove = l.dispAcumPlano > 0 ? l.necAcumMove / l.dispAcumPlano : undefined;
        }
      }
    }

    // Abertura FISICA de hoje (estoque + em processo, sem abater pendente) e a carteira
    // pendente da MESMA populacao — permanentes do preview mais edicao limitada da matriz.
    return {
      linhas,
      abertura: Number(data.estoqueBaseReal || 0) + Number(data.elEstoque || 0),
      pedidosPendentes: Number(data.pedidosPendentes || 0) + Number(data.elPendentes || 0),
      quedaVenda,
    };
  }, [resumoDiasEfetivo, data, projEdicaoLimitada, elDetalhe, elDetalheBase, indiceMensal, cenarioFabrica, incluirMove, minPecaMove, capacidadeUnica, fechamento, quedaMeses]);

  // MODO FOTO. Com um cenario salvo aberto e o modo ligado, a tela inteira passa a ler a
  // foto em vez de hoje: as mesmas linhas, a mesma abertura, a mesma ocupacao por grupo.
  // Nao e um "comparativo ao lado" — e a tela daquele dia, porque e assim que se confere se
  // o que esta na memoria bate com o que a tela mostrava.
  //
  // A leitura de HOJE continua disponivel em `relatorioCapacidade`, e e dela que sai a
  // sobreposicao do que mudou.
  const modoFoto = Boolean(verFoto && cenarioAberto?.leitura?.meses?.length);
  const relatorioEfetivo = useMemo(() => {
    if (!relatorioCapacidade) return null;
    if (!modoFoto) return relatorioCapacidade;
    const l = cenarioAberto!.leitura!;
    return {
      linhas: l.meses as MesCapacidadeVenda[],
      abertura: Number(l.abertura ?? relatorioCapacidade.abertura),
      pedidosPendentes: Number(l.pedidosPendentes ?? relatorioCapacidade.pedidosPendentes),
    };
  }, [relatorioCapacidade, modoFoto, cenarioAberto]);

  // A ocupacao por grupo tambem tem foto. Sem isto a tabela de baixo seguiria mostrando
  // hoje embaixo de um cabecalho que diz "voce esta vendo 05/11" — a pior das misturas.
  const ocupacaoEfetiva = useMemo(() => {
    if (!modoFoto) return ocupacaoGrupo;
    const dados = (cenarioAberto?.leitura as { ocupacaoPorGrupo?: GrupoOcupacao[] } | undefined)?.ocupacaoPorGrupo;
    if (!dados?.length) return null;
    const cap = Number((cenarioAberto?.parametros as Record<string, number>)?.capacidadeDiaria || 0);
    return { dados, capacidadeDiariaTotal: cap, temMedida: cap > 0 };
  }, [modoFoto, cenarioAberto, ocupacaoGrupo]);

  // CARGA EXTRA PARA AS ROTAS, em minutos por periodo.
  //
  // A tabela de cima media "plano + Move + edicao limitada + previsto"; a Ocupacao por grupo
  // e o card mediam so o plano do ERP. O rodape daquela tabela promete bater com esta, e
  // nunca batia — nao por erro de conta, mas porque tres pedacos da carga nascem AQUI e a
  // rota nao os conhecia.
  //
  // Em vez de uma quarta conta, a tela manda o que sabe, em minutos. Fica uma conta so, do
  // lado do banco, e as duas tabelas leem dela.
  const cargaExtraParam = useMemo(() => {
    if (!relatorioCapacidade || !resumoDiasEfetivo) return '';
    const minPeca = Number(minPecaMedido || 0);
    // PELA POSICAO, nao pelo numero do mes. Com catorze periodos novembro e dezembro
    // aparecem duas vezes (MA/DT e PX/QZ), e `find` por mes devolvia sempre o primeiro: DT
    // e QZ herdavam as linhas de nov/26 e dez/26, que tem lote real e portanto extra zero.
    // As linhas estao na mesma ordem dos periodos, entao o indice e a chave certa.
    const partes: string[] = [];
    PERIODOS_PLANO.forEach((per, idx) => {
      const linha = relatorioCapacidade.linhas[idx];
      if (!linha) return;
      // Move: tem min/peca proprio, medido nas referencias dela.
      const minMove = Number(linha.movePecas || 0) * Number(linha.moveMinPeca || minPeca || 0);
      // EL e previsto: so onde foram SOMADOS ao plano — mes com lote do ERP ja os contem.
      const somaEl = (!linha.planoCompleto || linha.planoSimulado) ? Number(linha.planoEl || 0) : 0;
      const somaPrev = !linha.planoCompleto ? Number(linha.planoPrevisto || 0) : 0;
      const extra = minMove + (somaEl + somaPrev) * minPeca;
      if (extra > 0) partes.push(`${per}:${Math.round(extra)}`);
    });
    return partes.join(',');
  }, [relatorioCapacidade, resumoDiasEfetivo, minPecaMedido]);

  // Só a LIEBE MOVE, no mesmo formato: o mix dela no ERP é anatomic (304 SKUs CA ANATOMIC,
  // 8 SO ANATOMIC; 60 TERCEIROS), então ela vai direcionada para a LIDERANÇA na Distribuição
  // e para a família ANATOMIC na Ocupação por grupo, em vez de rateada pela fábrica.
  const cargaMoveParam = useMemo(() => {
    if (!relatorioCapacidade) return '';
    const minPeca = Number(minPecaMedido || 0);
    const partes: string[] = [];
    PERIODOS_PLANO.forEach((per, idx) => {
      const linha = relatorioCapacidade.linhas[idx];
      if (!linha) return;
      const minMove = Number(linha.movePecas || 0) * Number(linha.moveMinPeca || minPeca || 0);
      if (minMove > 0) partes.push(`${per}:${Math.round(minMove)}`);
    });
    return partes.join(',');
  }, [relatorioCapacidade, minPecaMedido]);
  const cargaExtraSemMove = useMemo(() => subtrairCarga(cargaExtraParam, cargaMoveParam), [cargaExtraParam, cargaMoveParam]);
  // Plano pela lista com o plano DESTA tela: lote, edição limitada/previsto rateados, Move na
  // LIDERANÇA e a parada de fevereiro. Só calcula depois que o relatório e o min/peça
  // medido chegaram — antes disso a carga extra ainda está incompleta.
  const parametrosLista = useMemo(() => (relatorioCapacidade && Number(minPecaMedido || 0) > 0
    ? { lote: data?.loteId || '', extra: cargaExtraSemMove, extraMove: cargaMoveParam, ferias: comFerias,
      jornada42: aplicarJornada42, eficiencia: ganhoEficiencia ? 2 : 0, sabados: sabadosParam, sabadosFamilia: sabadosFamiliaParam, grupoSimulado: grupoSimuladoParam }
    : null), [relatorioCapacidade, minPecaMedido, data?.loteId, cargaExtraSemMove, cargaMoveParam, comFerias, aplicarJornada42, ganhoEficiencia, sabadosParam, sabadosFamiliaParam, grupoSimuladoParam]);
  // Plano do gráfico por 'YYYY-MM', para a linha "Plano da Visão Geral" da matriz.
  const planoTelaLista = useMemo(() => {
    if (!planoDaTela.length) return null;
    const { chaves } = calendario();
    return Object.fromEntries(planoDaTela.map((v, i) => [chaves[i], v]).filter(([k]) => k));
  }, [planoDaTela]);
  cargaMoveRef.current = cargaMoveParam;

  // O ref precisa estar atualizado ANTES do efeito da ocupacao rodar — por isso sincroniza
  // durante a renderizacao, nao dentro de outro efeito.
  cargaExtraRef.current = cargaExtraParam;
  useEffect(() => {
    setExtraParaRotas(cargaExtraParam);
    if (!relatorioCapacidade) return;
    carregarGapParada(comFerias, cargaExtraParam);
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [cargaExtraParam, aplicarJornada42, ganhoEficiencia, sabadosParam, sabadosFamiliaParam, grupoSimuladoParam]);

  const ultimo = data?.meses[data.meses.length - 1];
  const primeiroNegativo = data?.meses.find((m) => m.estoque < 0);
  // Agrupamento visual por semestre (pedido do usuário): 4 meses (set-dez do ano corrente) +
  // 6 + 6. Os índices em `fimDeSemestre` são posições de MONTH_LABELS (0-15) que fecham um
  // semestre e recebem a borda mais forte à direita; o último semestre não fecha nada, é o
  // fim da tabela.
  const anoSemestre = data?.anoBase ?? new Date().getFullYear();
  const SEMESTRES = [
    { label: `${anoSemestre}.2`, meses: 4 },
    { label: `${anoSemestre + 1}.1`, meses: 6 },
    { label: `${anoSemestre + 1}.2`, meses: 6 },
  ];
  const fimDeSemestre = new Set([3, 9]);
  // A partir daqui a coluna "Real" nunca tem dado de verdade: 2027 não fecha mês com
  // totalizador realizado, só projeção. Só set-dez do ano corrente (índices 0-3) tem Real.
  const ULTIMA_COLUNA_REAL = 4;
  // Em que coluna cai cada período do plano. Fica fora do memo da tabela porque o cabeçalho
  // também precisa saber onde o plano fechado acaba e a simulação começa.
  //
  // O ERP empurra MA pro mês seguinte no último dia do mês corrente (mesma regra de
  // capacidade.js) — MA deixou de ser SET e virou OUT em 30/09/2026. Por isso a coluna de
  // cada período é calculada, não fixada: senão a tabela mostra o plano de outubro sob o
  // rótulo "SET", que foi exatamente o que o usuário notou faltando no sistema.
  const colunasPlano = useMemo(() => {
    const periodosPlano = ['MA', 'PX', 'UL', 'QT', 'QU'];
    const hojeCalc = new Date();
    const ultimoDiaMesAtual = new Date(hojeCalc.getFullYear(), hojeCalc.getMonth() + 1, 0).getDate();
    const maMes = hojeCalc.getDate() === ultimoDiaMesAtual ? hojeCalc.getMonth() + 2 : hojeCalc.getMonth() + 1;
    // Coluna 0 = SET do anoBase; mês >= 9 cai no mesmo ano, mês < 9 é ano seguinte.
    const colunaDoMes = (m: number) => { const mm = ((m - 1) % 12) + 1; return (mm - 9 + 12) % 12; };
    const periodoParaColuna: Record<string, number> = {};
    periodosPlano.forEach((p, idx) => { periodoParaColuna[p] = colunaDoMes(maMes + idx); });
    return { periodosPlano, periodoParaColuna, maxColunaPeriodo: Math.max(...Object.values(periodoParaColuna)) };
  }, []);
  type VisaoGeralLinha = { label: string; hint?: string; values: (number | null)[]; decimals?: number; suffix?: string; dangerBelow?: number };
  type VisaoGeralBloco = VisaoGeralLinha & { id: string; rowClass: string; filhos: VisaoGeralLinha[] };
  const visaoGeralBlocos = useMemo<VisaoGeralBloco[]>(() => {
    if (!data) return [];
    const tot = (mes: number) => data.totalizadores[String(mes)] || { fabrica: 0, fabricaAjustada: 0, lojas: 0, total: 0 };
    const atual = [9, 10, 11, 12];
    // 2027 sai da projeção de permanentes (`meses[].demanda`), a mesma regra do preview.
    const projecao2027 = (i: number) => Number(data.meses[i]?.demanda || 0);
    const projecaoBase = (mes: number) => Number(data.projecaoBaseCompleta[String(mes)] ?? data.projecaoTotal[mes] ?? 0);
    const lojasProjetadas = (mes: number, total: number, participacaoPadrao: number) =>
      mes >= 10 ? Math.min(total, Number(data.vendasHistoricas.lojas[String(mes)] || 0)) : Math.round(total * participacaoPadrao);
    const vendas = [...atual.flatMap((mes) => [projecaoBase(mes), Number(tot(mes).fabrica || 0) + Number(tot(mes).lojas || 0)]), ...MONTHS.map((_, i) => [projecao2027(i), null]).flat()];
    const realSetembro = tot(9);
    const totalRealSetembro = Number(realSetembro.fabrica || 0) + Number(realSetembro.lojas || 0);
    const participacaoFabrica = totalRealSetembro > 0 ? Number(realSetembro.fabrica || 0) / totalRealSetembro : 0;
    const fabrica = [
      ...atual.flatMap((mes) => {
        const real = tot(mes);
        const totalReal = Number(real.fabrica || 0) + Number(real.lojas || 0);
        const participacao = totalReal > 0 ? Number(real.fabrica || 0) / totalReal : participacaoFabrica;
        const projetado = projecaoBase(mes);
        return [projetado - lojasProjetadas(mes, projetado, 1 - participacao), Number(real.fabrica || 0)];
      }),
      ...MONTHS.map((_, i) => {
        const mes = i + 1;
        const projetado = projecao2027(i);
        return [projetado - lojasProjetadas(mes, projetado, 1 - participacaoFabrica), null];
      }).flat(),
    ];
    const lojas = [
      ...atual.flatMap((mes) => {
        const real = tot(mes);
        const totalReal = Number(real.fabrica || 0) + Number(real.lojas || 0);
        const participacao = totalReal > 0 ? Number(real.lojas || 0) / totalReal : 1 - participacaoFabrica;
        const projetado = projecaoBase(mes);
        return [lojasProjetadas(mes, projetado, participacao), Number(real.lojas || 0)];
      }),
      ...MONTHS.map((_, i) => {
        const mes = i + 1;
        const projetado = projecao2027(i);
        return [lojasProjetadas(mes, projetado, 1 - participacaoFabrica), null];
      }).flat(),
    ];
    const { periodosPlano, periodoParaColuna, maxColunaPeriodo } = colunasPlano;
    // Coluna com período: usa o dado real do plano. Coluna depois do último período: usa a
    // simulação de 2027 (sempre ancorada em JAN = coluna 4, isso não muda com o rollover).
    // Coluna antes do primeiro período (hoje, só SET): fica em branco — não existe mais
    // plano em aberto pra um mês que o próprio ERP já fechou.
    const linhaPorPeriodo = (
      doPeriodo: (p: string) => [number, number],
      doSimulado: (idx: number) => [number, number | null]
    ): (number | null)[] => {
      const arr: (number | null)[] = [];
      for (let c = 0; c < 16; c += 1) {
        const periodo = periodosPlano.find((p) => periodoParaColuna[p] === c);
        if (periodo) {
          // O Real de um periodo de plano e o quanto dele ja virou OP. Em mes que ainda nao
          // chegou isso e zero por construcao, e um zero ali se disfarca de "produziu nada".
          // Fora da faixa de meses fechados o Real fica em branco, como ja acontece nas
          // colunas simuladas — e como o proprio cabecalho da tabela indica.
          const [projetado, real] = doPeriodo(periodo);
          arr.push(projetado, c < ULTIMA_COLUNA_REAL ? real : null);
        }
        else if (c > maxColunaPeriodo) arr.push(...doSimulado(c - 4));
        else arr.push(null, null);
      }
      return arr;
    };
    const planoPrevisto = linhaPorPeriodo(
      (p) => [Number(data.planoPeriodos[p]?.qtdLote || 0), Number(data.planoPeriodos[p]?.qtdGerouOp || 0)],
      (idx) => [Number(data.meses[idx]?.producao || 0), null]
    );
    const curvaPlano = (cv: Curva) => linhaPorPeriodo(
      (p) => [Number(data.planoPorCurva[p]?.[cv]?.lote || 0), Number(data.planoPorCurva[p]?.[cv]?.op || 0)],
      (idx) => [Number(data.meses[idx]?.producaoPorCurva[cv] || 0), null]
    );

    // ── Estoque atual ──────────────────────────────────────────────────────────────
    // Parte das 364.623 peças em casa (card, matriz inteira) e caminha pela variação do
    // mês: o que ainda ENTRA do plano menos o que SAI de venda.
    //
    // O que já está em processo tem data real de entrega (`dt_preventrega`, do ERP) e por
    // isso NÃO pode ser jogado inteiro no mês corrente: uma OP com entrega prevista pra
    // outubro entra em outubro, não em setembro só porque hoje é dia 30. `agendaWip` já vem
    // datado e somado por mês do calendário (mesma fonte da linha de Pendente/carteira).
    const chaveMes = (i: number) => {
      const d = new Date(data.anoBase, 8 + i, 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    };
    const wipPorColuna = Array.from({ length: 16 }, (_, i) => Number(data.agendaWip[chaveMes(i)] || 0));
    // O que ainda nem gerou OP não tem data — ninguém começou a produzir. Assume-se que
    // entra `leadTimeMeses` depois do período em que foi planejado (mesmo lead time medido
    // nas OPs reais, ~{leadTimeDias}d), sem passar de JAN (índice 4): além disso já é
    // território da simulação de 2027, que tem sua própria conta de produção.
    const leadTimeMeses = Math.max(1, Math.round(data.leadTimeDias / 30));
    const naoGerouOpDe = (p: string) => Math.max(0, Number(data.planoPeriodos[p]?.qtdLote || 0) - Number(data.planoPeriodos[p]?.qtdGerouOp || 0));
    const naoGerouOpPorColuna = Array(16).fill(0);
    periodosPlano.forEach((p) => { naoGerouOpPorColuna[Math.min(maxColunaPeriodo, periodoParaColuna[p] + leadTimeMeses)] += naoGerouOpDe(p); });
    // A simulação de 2027 (venda E produção) roda só sobre os permanentes, mas esta linha
    // está na matriz inteira. O fator abaixo é medido, não arbitrado: é a razão entre as
    // duas populações nos meses em que as duas existem (set-nov; dez fica de fora porque lá
    // as duas dão o mesmo número, sinal de projeção incompleta). Ele vale para os dois
    // lados da conta — escalar só a venda derrubaria o estoque de mentira.
    const baseMatriz = [9, 10, 11].reduce((s, m) => s + Number(data.projecaoMatrizTotal[m] || 0), 0);
    const basePerm = [9, 10, 11].reduce((s, m) => s + Number(data.projecaoTotal[m] || 0), 0);
    const fatorPopulacao = basePerm > 0 ? baseMatriz / basePerm : 1;
    // Entra: nos 5 primeiros períodos (MA→QU) é o WIP datado mais o que ainda não gerou OP
    // (deslocado pelo lead time); de FEV/2027 em diante é a produção que a simulação planeja.
    const entradaPlano = Array.from({ length: 16 }, (_, i) => (
      i <= maxColunaPeriodo ? wipPorColuna[i] + naoGerouOpPorColuna[i] : Math.round(Number(data.meses[i - 4]?.producao || 0) * fatorPopulacao)
    ));
    // No mês corrente sai só o que FALTA faturar: as 364.623 de hoje já estão líquidas do
    // que saiu no mês.
    const mesCorrenteIdx = Math.max(0, new Date().getMonth() - 8);
    const vendaProjetada = Array.from({ length: 16 }, (_, i) => {
      if (i >= 4) return Math.round(Number(data.meses[i - 4]?.demanda || 0) * fatorPopulacao);
      const mes = 9 + i;
      const projetado = Number(data.projecaoMatrizTotal[mes] || 0);
      return i === mesCorrenteIdx
        ? Math.max(0, projetado - Number(tot(mes).fabrica || 0) - Number(tot(mes).lojas || 0))
        : projetado;
    });
    // Carteira com baixa prevista no mês (dt_prevbaixa, do ERP). A saída do mês é o maior
    // entre a venda projetada e essa carteira: o pedido pendente é compromisso firme e sai
    // de qualquer jeito, mas quando cabe dentro da projeção ele já está contado ali — somar
    // os dois tiraria a mesma peça duas vezes.
    const carteiraDoMes = Array.from({ length: 16 }, (_, i) => {
      const d = new Date(data.anoBase, 8 + i, 1);
      return Number(data.agendaPendente[`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`] || 0);
    });
    const saidaVenda = vendaProjetada.map((v, i) => Math.max(v, carteiraDoMes[i]));
    const variacao = entradaPlano.map((v, i) => v - saidaVenda[i]);
    let saldoEstoque = Number(data.posicao.estoqueAtual || 0);
    const aberturaEstoque = variacao.map((v) => {
      const abertura = saldoEstoque;
      saldoEstoque = abertura + v;
      return abertura;
    });
    const linha16 = (valores: (number | null)[], realNaPrimeira: number | null = null) =>
      valores.flatMap((v, i) => [v, i === 0 ? realNaPrimeira : null]);
    return [
      {
        id: 'vendas', label: 'Vendas', rowClass: 'bg-sky-50', values: vendas,
        filhos: [
          { label: 'Fabrica', values: fabrica },
          { label: 'Lojas', values: lojas },
        ],
      },
      {
        id: 'producao', label: 'Plano', rowClass: 'bg-emerald-50',
        values: planoPrevisto,
        filhos: CURVAS.map((cv) => ({
          label: `Curva ${cv}`,
          values: curvaPlano(cv),
        })),
      },
      {
        id: 'estoque-atual', label: 'Estoque atual', rowClass: 'bg-blue-50',
        hint: 'Estoque físico na abertura do período, nos 2.947 SKUs da matriz. Caminha pela variação: o que ainda entra do plano menos a venda projetada.',
        values: linha16(aberturaEstoque, Number(data.posicao.estoqueAtual || 0)),
        filhos: [
          {
            label: '+ Plano que falta entrar',
            hint: `OP em processo, no mês em que o ERP prevê a entrega (dt_preventrega) — não tudo de uma vez no mês corrente. O que ainda não gerou OP entra ~${leadTimeMeses} mês(es) depois do período planejado (lead time medido: ${fmt(data.leadTimeDias)}d). Peças já finalizadas não entram aqui: já estão no estoque atual.`,
            values: linha16(entradaPlano),
          },
          {
            label: '− Saída (venda ou carteira)',
            hint: 'O maior entre a venda projetada e a carteira que vence no mês. Projeção somada sobre os 2.947 SKUs da matriz (a linha Vendas acima mostra só os 1.723 permanentes); de 2027 em diante, ajustada pela razão medida entre as duas populações.',
            values: linha16(saidaVenda),
          },
          {
            label: 'do qual carteira firme',
            hint: 'Pedido já vendido com baixa prevista no mês (dt_prevbaixa, do ERP). Quando passa a venda projetada, é ele que manda na saída.',
            values: linha16(carteiraDoMes),
          },
          {
            label: '= Variação do mês',
            hint: 'Plano que entra menos venda que sai. É o que move o estoque de um mês para o outro.',
            values: linha16(variacao),
          },
        ],
      },
    ];
  }, [data, colunasPlano, coberturaPorCurva, modoCobertura, multiplicadorCobertura]);

  const Trend = ({ curr, prev }: { curr: number | null; prev: number | null }) => {
    if (curr === null || prev === null || curr === prev) return null;
    return curr > prev
      ? <span className="text-emerald-600 ml-1 text-[10px] align-middle">▲</span>
      : <span className="text-red-600 ml-1 text-[10px] align-middle">▼</span>;
  };

  return <div className="min-h-screen bg-gray-100"><Sidebar onCollapse={setCollapsed} /><main className={`${collapsed ? 'ml-20' : 'ml-64'} p-6 transition-all`}>
    <div className="flex items-start justify-between mb-6"><div><p className="text-xs uppercase tracking-widest text-gray-500">Planejamento agregado</p><h1 className="text-2xl font-bold text-gray-900">Projeção x Capacidade</h1><p className="text-sm text-gray-500 mt-1">Projeção {data?.anoDestino || new Date().getFullYear() + 1}.1 usando permanentes com venda em 6m ou 3m.</p></div>
      <div className="flex items-center gap-3">
        <button onClick={() => { carregar(true); carregarCapacidade(); carregarEdicaoLimitada(true); carregarIndiceMensal(); carregarMinPecaMedido(); carregarMinPecaMove(); carregarEstoqueLiebe(); }} title="Busca tudo de novo, inclusive o que fica em cache entre os cenarios" className="flex items-center gap-2 px-3 py-2 bg-white border rounded-lg text-sm text-gray-700 hover:bg-gray-50"><RefreshCw size={16} /> Atualizar</button>
      </div>
    </div>
    {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
    {loading ? <div className="rounded-lg bg-white p-10 text-center text-gray-500">Calculando visão macro...</div> : data && <>
      {/* Faixa de cobertura-alvo OCULTA, nao removida. Os defaults do estado (curva, x3)
          sao os mesmos que estavam selecionados, entao a simulacao de producao continua
          identica — o controle so sumiu da vista. A legenda de cob. min/max veio junto por
          ser legenda DESTE controle. Para reexibir, troque a chave no topo do arquivo. */}
      {MOSTRAR_COBERTURA_ALVO && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5 rounded-md border border-gray-200 bg-gray-50 px-3 py-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Cobertura-alvo</span>
            <button
              onClick={() => setModoCobertura('curva')}
              title="Usa a cobertura mínima configurada para cada curva ABC"
              className={`rounded px-2 py-0.5 text-xs font-semibold transition ${modoCobertura === 'curva' ? 'bg-slate-800 text-white' : 'text-gray-600 hover:bg-gray-200'}`}
            >
              Por curva
            </button>
            {modoCobertura === 'curva' && [1, 1.5, 2, 3, 4].map((m) => (
              <button
                key={`m${m}`}
                onClick={() => setMultiplicadorCobertura(m)}
                title={`Política × ${m} — curva A fica em ${(coberturaPorCurva.A * m).toFixed(2)}x`}
                className={`rounded px-1.5 py-0.5 text-[11px] font-semibold transition ${multiplicadorCobertura === m ? 'bg-emerald-700 text-white' : 'text-gray-500 hover:bg-gray-200'}`}
              >
                ×{m.toLocaleString('pt-BR')}
              </button>
            ))}
            <span className="h-3 w-px bg-gray-300" />
            {[0.5, 1, 1.5, 2].map((c) => (
              <button
                key={c}
                onClick={() => setModoCobertura(c)}
                title="Aplica o mesmo alvo a todos os SKUs (simulação)"
                className={`rounded px-2 py-0.5 text-xs font-semibold transition ${modoCobertura === c ? 'bg-slate-800 text-white' : 'text-gray-600 hover:bg-gray-200'}`}
              >
                {c.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}x
              </button>
            ))}
            <span className="text-[10px] text-gray-400">do estoque mínimo</span>
          </div>
          {(() => {
            const curvas = [
              { letra: 'A', cor: 'text-emerald-600', min: cfgCurvas.cobertura_min_a, max: cfgCurvas.cobertura_max_a },
              { letra: 'B', cor: 'text-blue-600',    min: cfgCurvas.cobertura_min_b, max: cfgCurvas.cobertura_max_b },
              { letra: 'C', cor: 'text-amber-600',   min: cfgCurvas.cobertura_min_c, max: cfgCurvas.cobertura_max_c },
              { letra: 'D', cor: 'text-red-600',     min: cfgCurvas.cobertura_min_d, max: cfgCurvas.cobertura_max_d },
            ];
            const fmtX = (n: number) => `${n.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}x`;
            return (
              <div className="flex shrink-0 items-center gap-x-2.5 rounded-md border border-gray-200 bg-gray-50 px-3 py-1">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Cob. mín</span>
                {curvas.map((c) => (
                  <span key={`min-${c.letra}`} className="text-xs text-gray-700">
                    <span className={`font-bold ${c.cor}`}>{c.letra}</span> {fmtX(c.min)}
                  </span>
                ))}
                <span className="h-3 w-px bg-gray-300" />
                <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-500">Cob. máx</span>
                {curvas.map((c) => (
                  <span key={`max-${c.letra}`} className="text-xs text-gray-700">
                    <span className={`font-bold ${c.cor}`}>{c.letra}</span> {fmtX(c.max)}
                  </span>
                ))}
              </div>
            );
          })()}
        </div>
      )}
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">Posição atual · {fmt(data.posicao.skus)} SKUs em linha da matriz</div>
      <div className="mb-2 text-xs text-gray-400">
        Estes cards somam a matriz inteira. O relatório "Capacidade produtiva x projeção de venda" logo abaixo usa só os permanentes + edição limitada, já líquidos de carteira pendente — por isso os números das duas áreas não fecham entre si; são populações diferentes por desenho, não um erro de conta.
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4 mb-6">
        {[
          ['Estoque atual', fmt(data.posicao.estoqueAtual), 'text-blue-700', 'Estoque físico em casa hoje'],
          ['Pedidos pendentes', fmt(data.posicao.pedidosPendentes), 'text-amber-700', 'Vendido e ainda não atendido: sai do estoque'],
          ['Disponível', fmt(data.posicao.estoqueAtual - data.posicao.pedidosPendentes), (data.posicao.estoqueAtual - data.posicao.pedidosPendentes) < 0 ? 'text-red-700' : 'text-emerald-700', 'Estoque atual menos pedidos pendentes: o que sobra para venda nova'],
          ['Em processo', fmt(data.posicao.emProcesso), 'text-indigo-700', 'Produzindo agora, ainda não entrou no estoque'],
          ['Estoque + processo', fmt(data.posicao.estoqueDisponivel), 'text-slate-800', 'Coluna estoque_disponivel da matriz: estoque físico + em processo (não abate pendente)'],
        ].map(([label, value, color, hint]) => <div key={label} title={hint} className="bg-white border border-gray-200 rounded-lg px-4 py-3"><div className="text-xs uppercase tracking-wide text-gray-500 truncate">{label}</div><div className={`text-2xl font-bold mt-1 ${color}`}>{value}</div></div>)}
      </div>
      {/* Cards cortados por ja aparecerem em outro lugar desta tela:
          - "Disponivel em dezembro", "Demanda 2027.1" e "Plano previsto 2027.1": a tabela
            abaixo mostra os tres mes a mes;
          - "Ja executado no mes" e "Carga restante do plano (MA)": o painel de capacidade
            diz a mesma coisa em dias, que e a unidade de decisao;
          - "Capacidade diaria media 3M" e "Capacidade restante (mes)": estavam numa escala
            ~18x maior que a medida no ERP.
          Sobram aqui so os dois que nao existem em nenhum outro ponto da tela. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mb-6 text-sm">
        {/* Previsao de termino do MA OCULTA, nao removida. Para reexibir, troque a chave
            no topo do arquivo. */}
        {MOSTRAR_PREVISAO_TERMINO && (
          <span className="text-gray-600">
            Previsão de término do plano (MA):{' '}
            <strong className={data.previsaoTermino ? 'text-red-700' : 'text-emerald-700'}>
              {data.previsaoTermino ? new Date(`${data.previsaoTermino}T00:00:00`).toLocaleDateString('pt-BR') : 'Concluído'}
            </strong>
            <span className="text-gray-400"> · {fmt(data.diasUteisRestantes)} dias úteis no ritmo atual</span>
          </span>
        )}
        <span className="text-gray-600">
          Lead time médio de OP: <strong className="text-indigo-700">{fmt(data.leadTimeDias)}d</strong>
        </span>
      </div>
      {/* Painel de Capacidade OCULTO, nao removido. O relatorio de Capacidade x Venda logo
          abaixo ja traz a mesma leitura acumulada, sobre a mesma capacidade diaria medida, e
          com o plano nivelado — ter os dois lado a lado mostrava duas ocupacoes diferentes
          para o mesmo mes (este painel le o plano ATUAL, o relatorio le o nivelado) e so
          confundia. Para trazer de volta, troque para `true`. */}
      {MOSTRAR_PAINEL_CAPACIDADE && (
        <PainelCapacidade
          resumo={resumoContinuo}
          periodos={resumoContinuo?.chaves || []}
          variante="amplo"
          titulo={`Capacidade · plano fechado até jan, projetado até dez/${String(data.anoDestino).slice(2)}`}
          nota={`Até jan: plano fechado, mesmos números das telas de Capacidade e Redução. De fev em diante: produção simulada por esta tela pela política de cobertura. Os dois lados usam a mesma capacidade diária medida, então o acumulado corre sem quebra.`}
        />
      )}

      {/* O passado antes do futuro: o mes fechado e a referencia contra a qual se le o
          horizonte logo abaixo. */}
      {carregandoFechamento ? (
        <div className="mb-6 animate-pulse rounded-lg border border-gray-200 bg-white px-5 py-4">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <div className="h-4 w-72 rounded bg-gray-200" />
              <div className="mt-2 h-3 w-96 rounded bg-gray-100" />
            </div>
            <div className="h-6 w-20 rounded bg-gray-200" />
          </div>
          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-gray-100" />
            <div className="h-3 w-full rounded bg-gray-100" />
            <div className="h-3 w-5/6 rounded bg-gray-100" />
          </div>
          <div className="mt-3 text-[11px] text-gray-400">Carregando projetado × realizado dos meses fechados…</div>
        </div>
      ) : erroFechamento ? (
        <div className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-5 py-3 text-sm text-amber-900">
          <span>Projetado × realizado não carregou: {erroFechamento}</span>
          <button type="button" onClick={() => carregarFechamento()}
            className="rounded border border-amber-500 bg-white px-3 py-1.5 text-xs font-semibold hover:bg-amber-100">
            Tentar novamente
          </button>
        </div>
      ) : fechamento && fechamento.meses.length > 0 ? (
        <ProjetadoVsRealizado ano={fechamento.ano} meses={fechamento.meses} />
      ) : null}

      {/* MODO FOTO: a faixa fica fixa no topo e e deliberadamente chamativa. Ler numero de
          uma data achando que e de hoje e pior do que nao ter a foto. */}
      {modoFoto && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-amber-400 bg-amber-50 px-5 py-3">
          <div className="text-sm text-amber-900">
            <strong>Você está vendo a foto “{cenarioAberto?.nome}”</strong>
            <span className="ml-2 text-amber-700">
              salva em {cenarioAberto ? new Date(cenarioAberto.criado_em).toLocaleString('pt-BR') : ''} ·
              capacidade {Math.round(Number((cenarioAberto?.parametros as Record<string, number>)?.capacidadeDiaria || 0)).toLocaleString('pt-BR')} min/dia
            </span>
            <div className="text-xs text-amber-700">
              Toda a tela abaixo — relatório, gráfico e ocupação por grupo — está mostrando aquele dia, não hoje.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMarcarMudancas((v) => !v)}
              title="Marca em âmbar, célula a célula, tudo que mudou entre esta foto e hoje — com o delta embaixo do número."
              className={`rounded border px-3 py-2 text-xs font-semibold ${
                marcarMudancas
                  ? 'border-amber-500 bg-amber-200 text-amber-900'
                  : 'border-amber-400 bg-white text-amber-900 hover:bg-amber-100'
              }`}
            >
              {marcarMudancas ? 'Marcando o que mudou' : 'Mostrar o que mudou'}
            </button>
            <button
              onClick={() => setVerFoto(false)}
              className="rounded border border-amber-400 bg-white px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              Voltar para hoje
            </button>
          </div>
        </div>
      )}
      {/* RESUMO EM TEXTO, logo abaixo da faixa. A marca celula a celula diz ONDE mudou; isto
          diz O QUE mudou, sem obrigar a varrer a tabela para montar a historia. */}
      {modoFoto && marcarMudancas && relatorioCapacidade && cenarioAberto?.leitura?.meses && (
        <ResumoMudancas
          foto={cenarioAberto.leitura.meses}
          hoje={relatorioCapacidade.linhas}
          parametrosFoto={(cenarioAberto.parametros || {}) as Record<string, unknown>}
          parametrosHoje={{
            capacidadeDiaria: Number(resumoDiasEfetivo?.capacidadeDiaria || 0),
            minPecaMedido,
            cenarioFabrica,
            comFerias,
            aplicarJornada42,
            ganhoEficiencia,
            aplicarSabados,
            sabadosPorPeriodo,
            sabadosFamilia,
            grupoSimulado: grupoSimuladoParam || null,
          }}
          nomeFoto={cenarioAberto.nome}
        />
      )}
      {painelCenarios && relatorioCapacidade && (
        <CenariosSalvos
          cenarios={cenarios}
          aberto={cenarioAberto}
          carregando={carregandoCenario}
          mesesHoje={relatorioCapacidade.linhas}
          onAbrir={abrirCenario}
          onApagar={apagarCenario}
          onFechar={() => setPainelCenarios(false)}
          verFoto={verFoto}
          onVerFoto={setVerFoto}
        />
      )}
      {/* Enquanto a parada recalcula, o bloco inteiro fica apagado e sem clique: numero
          velho com aparencia de novo e pior do que tela vazia. */}
      <div className={recalculandoParada ? 'pointer-events-none opacity-50 transition-opacity' : 'transition-opacity'}>
      {relatorioEfetivo && (
        <CapacidadeVsVenda
          meses={relatorioEfetivo.linhas}
          // No modo foto o outro lado e HOJE: as celulas que mudaram ficam marcadas em
          // ambar com o delta embaixo, e a dica diz quanto era. Fora do modo foto nao ha
          // comparacao, entao nada e marcado.
          mesesComparacao={modoFoto && marcarMudancas ? relatorioCapacidade?.linhas : undefined}
          rotuloComparacao="hoje"
          cargaExtraMin={cargaExtraParam.split(',').reduce((t, x) => t + (Number(x.split(':')[1]) || 0), 0)}
          onOcupacaoPlano={setOcupPlanoDaTela}
          onPlanoMes={setPlanoDaTela}
          leituraLista={modoFoto ? undefined : leituraLista || undefined}
          estoqueForaDoPlano={estoqueFora}
          estoqueFisicoHoje={estoqueFisicoHoje}
          indiceCarregado={Boolean(indiceMensal && Object.keys(indiceMensal.data || {}).length)}
          disponivelCurvaHoje={data.disponivelCurvaHoje}
          aberturaEstoque={relatorioEfetivo.abertura}
          disponivelAtual={data.disponivelAtual}
          pedidosPendentes={relatorioEfetivo.pedidosPendentes}
          emProcessoAtual={data.posicao.emProcesso}
          capacidadeDiariaAtual={resumoDias?.capacidadeDiaria}
          cenarioFabrica={cenarioFabrica}
          onCenarioFabrica={setCenarioFabrica}
          controlesRapidos={(
            <>
              {!modoFoto && (
                <label className="inline-flex items-center gap-2 rounded border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900">
                  <input type="checkbox" checked={ganhoEficiencia} onChange={(e) => setGanhoEficiencia(e.target.checked)}
                    className="h-4 w-4 accent-emerald-700" />
                  Meta +2% eficiência
                </label>
              )}
              {(() => {
                const ano = new Date().getFullYear() + 1;
                const custo = diasDeParadaNoMes(ano, 2);
                const p0 = paradasDoMes(ano, 2)[0];
                if (!p0 || custo <= 0) return null;
                const dd = (x: readonly [number, number]) => `${String(x[1]).padStart(2, '0')}/${String(x[0]).padStart(2, '0')}`;
                return (
                  <button type="button" onClick={() => setComFerias((v) => !v)} disabled={recalculandoParada}
                    title={`${p0.nome}: ${dd(p0.inicio)} a ${dd(p0.fim)}/${ano}. Custa ${custo} dias de fábrica.`}
                    className={`inline-flex items-center gap-1.5 rounded border px-3 py-2 text-xs font-semibold ${comFerias ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'}`}>
                    {recalculandoParada ? <Loader2 size={14} className="animate-spin" /> : <CalendarOff size={14} />}
                    Férias fev <span className="font-mono text-[11px] font-normal">{recalculandoParada ? 'recalculando…' : `−${custo}d`}</span>
                  </button>
                );
              })()}
            </>
          )}
          /* Os demais controles ficam no modal Ajustes. */
          /* PARADA DE FABRICA. O rotulo traz os dias que ela custa DE VERDADE, nao os
             corridos: 05 a 14/02 sao dez dias de calendario e QUATRO de producao, porque o
             fim de semana e o Carnaval ja estavam fora da conta. Mostrar "10 dias" faria o
             PCP descontar seis dias que nunca existiram. */
          controleCabecalho={(
            <>
            {/* Foto e cenários ficam no mesmo modal das premissas que produziram a leitura. */}
            <button
              data-fechar-ajustes
              onClick={salvarCenario}
              disabled={salvandoCenario}
              title={avisoCenario || 'Guarda o que esta tela mostra HOJE — as linhas mes a mes, a ocupação por grupo e os parâmetros que produziram a leitura — para comparar depois. O horizonte rola e a mesma tela conta outra história na semana seguinte.'}
              className={`inline-flex items-center gap-1.5 rounded border px-3 py-2 text-xs font-semibold transition-colors ${
                avisoCenario?.startsWith('Salvo')
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : avisoCenario
                    ? 'border-red-300 bg-red-50 text-red-800'
                    : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
              } ${salvandoCenario ? 'opacity-60' : ''}`}
            >
              <Camera size={14} />
              {salvandoCenario ? 'Salvando…' : 'Salvar cenário'}
            </button>
            <button
              data-fechar-ajustes
              onClick={() => setPainelCenarios((v) => !v)}
              title="Abre as fotos já salvas e põe a escolhida ao lado da leitura de hoje, mês a mês."
              className={`inline-flex items-center gap-1.5 rounded border px-3 py-2 text-xs font-semibold transition-colors ${
                painelCenarios
                  ? 'border-indigo-300 bg-indigo-50 text-indigo-800'
                  : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              <History size={14} />
              Cenários
              {cenarios.length > 0 && (
                <span className={`font-mono text-[11px] font-normal ${painelCenarios ? 'text-indigo-600' : 'text-gray-400'}`}>
                  {cenarios.length}
                </span>
              )}
            </button>
            </>
          )}
          tendenciaVenda={(
            <>
            {/* A tendência altera a projeção de venda desenhada no gráfico. */}
            {!modoFoto && relatorioCapacidade?.quedaVenda && (() => {
              const q = relatorioCapacidade.quedaVenda;
              const pctQ = (v: number | null) => (v === null ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
              const partes = [
                q.desvioFechado !== null ? `${pctQ(q.desvioFechado)} em ${q.ultimoFechado ? MES_ABREV[q.ultimoFechado - 1] : '—'} (fechado)` : null,
                q.desvioMes !== null ? `${pctQ(q.desvioMes)} em ${q.mesCorrente || 'mês corrente'} (fechando)` : null,
              ].filter(Boolean);
              return (
                <div className="flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm">
                  <span className="font-semibold text-amber-950">Tendência de venda <span aria-hidden="true">→</span> projeção</span>
                  {q.queda > 0 ? (
                    <>
                      <span className="font-mono font-bold text-red-700">−{(q.queda * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</span>
                      <span className="inline-flex overflow-hidden rounded border border-red-300">
                        {OPCOES_QUEDA_MESES.map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setQuedaMeses(n)}
                            className={`px-2 py-0.5 text-xs font-semibold ${quedaMeses === n ? 'bg-red-600 text-white' : 'bg-white text-red-800 hover:bg-red-100'}`}
                          >
                            {n === 0 ? 'sem queda' : `${n} meses`}
                          </button>
                        ))}
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-red-800">
                      {erroFechamento ? 'mês fechado indisponível; tente novamente em Projetado × realizado'
                        : q.desvioFechado === null || q.desvioMes === null
                        ? `aguardando ${q.desvioFechado === null ? 'o último mês fechado' : 'a venda do mês em curso'} — a queda usa sempre os dois últimos meses${partes.length ? ` (${partes.join(' e ')})` : ''}`
                        : `sem queda medida (${partes.join(' e ')})`}
                    </span>
                  )}
                </div>
              );
            })()}
            </>
          )}
          controles={(
            <>
            {/* Jornada escolhida afeta o gráfico, os dias e a distribuição. */}
            {!modoFoto && capacidadeUnica && (() => {
              const perda = capacidadeUnica.reduce((s, c) => s + Number(c.perdaJornadaPecas || 0), 0);
              return (
                <div className="mb-2 flex w-full max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm">
                  <label className="flex items-center gap-2 font-semibold text-amber-900">
                    <input type="checkbox" checked={aplicarJornada42} onChange={(e) => setAplicarJornada42(e.target.checked)}
                      className="h-4 w-4 accent-amber-700" />
                    Aplicar jornada 42 h/semana
                  </label>
                  <span className="text-xs text-amber-900" title="A capacidade medida no ERP é de uma jornada de 44 h. Com a jornada de 42 h a partir de 16/12/2026, cada dia rende 42/44 do que rendia. Dezembro entra pela média dos dias úteis antes e depois da mudança.">
                    a partir de 16/12/2026: cada dia rende 42/44 (−4,5%) · impacto de <strong>{Math.round(perda).toLocaleString('pt-BR')} peças</strong> no horizonte ({aplicarJornada42 ? 'aplicado no gráfico' : 'fora do gráfico'})
                  </span>
                </div>
              );
            })()}
            {!modoFoto && (
              <div className="mb-2 flex w-full max-w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm">
                <label className="flex items-center gap-2 font-semibold text-emerald-900">
                  <input type="checkbox" checked={aplicarSabados} onChange={(e) => setAplicarSabados(e.target.checked)}
                    className="h-4 w-4 accent-emerald-700" />
                  Aplicar sábados planejados
                </label>
                <label className="flex items-center gap-2 text-xs font-semibold text-emerald-900">
                  Para
                  <select value={sabadosFamilia} onChange={(e) => setSabadosFamilia(e.target.value as 'TODOS' | 'SUTIA' | 'CALCINHA')}
                    aria-label="Grupos que trabalham aos sábados"
                    className="rounded border border-emerald-300 bg-white px-2 py-1 text-xs text-gray-900">
                    <option value="TODOS">todos os grupos</option>
                    <option value="SUTIA">só grupos de sutiã</option>
                    <option value="CALCINHA">só grupos de calcinha</option>
                  </select>
                </label>
                <button type="button" onClick={() => {
                  if (!mostrarSabados) setSabadosRascunho({ ...sabadosPorPeriodo });
                  setMostrarSabados((v) => !v);
                }}
                  className="rounded border border-emerald-600 bg-white px-2 py-1 text-xs font-semibold text-emerald-900 hover:bg-emerald-100">
                  {mostrarSabados ? 'Fechar seleção' : `Escolher meses (${capacidadeUnica?.filter((c) => Number(sabadosPorPeriodo[c.periodo] || 0) > 0).length || 0})`}
                </button>
                <span className="text-xs text-emerald-800">Cada sábado vale 0,5 dia no grupo escolhido. Mês com 0 fica sem sábado.</span>
                {mostrarSabados && capacidadeUnica && (() => {
                  const anos = Array.from(new Set(capacidadeUnica.map((c) => c.mes.slice(0, 4))));
                  const marcados = capacidadeUnica.filter((c) => Number(sabadosRascunho[c.periodo] || 0) > 0).length;
                  return (
                    <div className="w-full space-y-3 border-t border-emerald-200 pt-3">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-900">
                        <strong>1. Marque os meses</strong>
                        <button type="button" onClick={() => setSabadosRascunho(Object.fromEntries(PERIODOS_PLANO.map((per) => [per, 0])))}
                          className="rounded border border-emerald-300 bg-white px-2 py-1 font-semibold hover:bg-emerald-100">Limpar todos</button>
                        <button type="button" onClick={() => setSabadosRascunho(Object.fromEntries(PERIODOS_PLANO.map((per) => [per, sabadosPadrao])))}
                          className="rounded border border-emerald-300 bg-white px-2 py-1 font-semibold hover:bg-emerald-100">Marcar todos</button>
                        <span className="font-semibold">{marcados} de {capacidadeUnica.length} meses marcados</span>
                        <span className="text-emerald-700">Para escolher só alguns: limpe todos e clique nos meses desejados.</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-900">
                        <label className="flex items-center gap-2 font-semibold">
                          2. Sábados por mês marcado
                          <select value={sabadosPadrao} onChange={(e) => {
                            const n = Number(e.target.value);
                            setSabadosPadrao(n);
                            setSabadosRascunho((atual) => Object.fromEntries(PERIODOS_PLANO.map((per) => [per, Number(atual[per] || 0) > 0 ? n : 0])));
                          }} className="rounded border border-emerald-300 bg-white px-2 py-1 text-gray-900">
                            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                          </select>
                        </label>
                        <button type="button" onClick={() => setAjustarSabadosMes((v) => !v)}
                          className="rounded border border-emerald-300 bg-white px-2 py-1 font-semibold hover:bg-emerald-100">
                          {ajustarSabadosMes ? 'Ocultar ajustes individuais' : 'Ajustar um mês específico'}
                        </button>
                      </div>
                      {anos.map((ano) => {
                        const mesesAno = capacidadeUnica.filter((c) => c.mes.startsWith(ano));
                        return (
                          <div key={ano} className="rounded border border-emerald-200 bg-white/70 p-2">
                            <div className="mb-2 flex items-center gap-2 text-xs text-emerald-900">
                              <strong>{ano}</strong>
                              <button type="button" onClick={() => setSabadosRascunho((atual) => ({ ...atual, ...Object.fromEntries(mesesAno.map((c) => [c.periodo, sabadosPadrao])) }))}
                                className="font-semibold underline">Marcar ano</button>
                              <button type="button" onClick={() => setSabadosRascunho((atual) => ({ ...atual, ...Object.fromEntries(mesesAno.map((c) => [c.periodo, 0])) }))}
                                className="font-semibold underline">Limpar ano</button>
                              {mesesAno.length > 6 && (
                                <>
                                  <button type="button" onClick={() => setSabadosRascunho((atual) => ({ ...atual, ...Object.fromEntries(mesesAno.filter((c) => Number(c.mes.slice(5)) <= 6).map((c) => [c.periodo, sabadosPadrao])) }))}
                                    className="font-semibold underline">Marcar jan–jun</button>
                                  <button type="button" onClick={() => setSabadosRascunho((atual) => ({ ...atual, ...Object.fromEntries(mesesAno.filter((c) => Number(c.mes.slice(5)) >= 7).map((c) => [c.periodo, sabadosPadrao])) }))}
                                    className="font-semibold underline">Marcar jul–dez</button>
                                </>
                              )}
                            </div>
                            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                              {mesesAno.map((c) => {
                                const quantidade = Number(sabadosRascunho[c.periodo] || 0);
                                return (
                                  <div key={c.periodo} className="min-w-0">
                                    <button type="button" aria-pressed={quantidade > 0}
                                      onClick={() => setSabadosRascunho((atual) => ({ ...atual, [c.periodo]: Number(atual[c.periodo] || 0) > 0 ? 0 : sabadosPadrao }))}
                                      className={`w-full rounded border px-2 py-2 text-left text-xs font-semibold transition-colors ${quantidade > 0 ? 'border-emerald-700 bg-emerald-600 text-white hover:bg-emerald-700' : 'border-gray-300 bg-white text-gray-600 hover:border-emerald-600'}`}>
                                      <span className="block uppercase">{MES_ABREV[Number(c.mes.slice(5)) - 1]} {c.mes.slice(2, 4)}</span>
                                      <span className="block text-[11px]">{quantidade > 0 ? `${quantidade} sábados` : 'sem sábado'}</span>
                                    </button>
                                    {ajustarSabadosMes && quantidade > 0 && (
                                      <select value={quantidade} onChange={(e) => setSabadosRascunho((atual) => ({ ...atual, [c.periodo]: Number(e.target.value) }))}
                                        aria-label={`Quantidade de sábados em ${c.mes}`}
                                        className="mt-1 w-full rounded border border-emerald-300 bg-white px-1 py-1 text-xs text-gray-900">
                                        {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} sáb.</option>)}
                                      </select>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                      <div className="flex flex-wrap items-center gap-3 border-t border-emerald-200 pt-2">
                        <button type="button" onClick={() => {
                          setSabadosPorPeriodo({ ...sabadosRascunho });
                          setAplicarSabados(marcados > 0);
                          setMostrarSabados(false);
                        }} className="rounded bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800">
                          Aplicar {marcados} {marcados === 1 ? 'mês' : 'meses'}
                        </button>
                        <span className="text-xs text-emerald-800">A conta atualiza uma vez, ao aplicar.</span>
                      </div>
                    </div>
                  );
                })()}
                {capacidadeUnica && (ganhoEficiencia || Boolean(sabadosParam)) && (
                  <strong className="text-xs text-emerald-950">
                    +{Math.round(capacidadeUnica.reduce((s, c) => s + Number(c.pecas || 0) - Number(c.pecasBase || 0) - Number(c.simuladoPecas || 0), 0)).toLocaleString('pt-BR')} peças de capacidade no horizonte deste cenário
                  </strong>
                )}
              </div>
            )}
            {!modoFoto && (() => {
              // Grupo simulado de sutiã: capacidade extra a partir do mês escolhido.
              const MESES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
              const rotuloMes = (m: string) => `${MESES_ABREV[Number(m.slice(5, 7)) - 1]}/${m.slice(2, 4)}`;
              const opcoesMes = capacidadeUnica?.map((c) => c.mes) || [grupoSimulado.desde];
              if (!opcoesMes.includes(grupoSimulado.desde)) opcoesMes.unshift(grupoSimulado.desde);
              const ganho = capacidadeUnica ? capacidadeUnica.reduce((s, c) => s + Number(c.simuladoPecas || 0), 0) : 0;
              const aplicarPessoas = () => {
                const n = Number(String(pessoasRascunho).replace(',', '.'));
                if (n > 0 && n <= 200 && n !== grupoSimulado.pessoas) setGrupoSimulado({ ...grupoSimulado, pessoas: n });
                else setPessoasRascunho(String(grupoSimulado.pessoas));
              };
              return (
                <div className="mb-2 flex w-full max-w-full flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-2.5 text-sm">
                  <label className="flex items-center gap-2 font-semibold text-violet-900">
                    <input type="checkbox" checked={grupoSimulado.ligado} onChange={(e) => setGrupoSimulado({ ...grupoSimulado, ligado: e.target.checked })}
                      className="h-4 w-4 accent-violet-700" />
                    Grupo novo de sutiã (simulação, cópia da POSITIVO)
                  </label>
                  <label className="flex items-center gap-2 text-xs font-semibold text-violet-900">
                    Pessoas
                    <input type="number" min={1} max={200} step={1} value={pessoasRascunho}
                      onChange={(e) => setPessoasRascunho(e.target.value)}
                      onBlur={aplicarPessoas}
                      onKeyDown={(e) => { if (e.key === 'Enter') aplicarPessoas(); }}
                      aria-label="Pessoas do grupo simulado"
                      className="w-16 rounded border border-violet-300 bg-white px-2 py-1 text-xs text-gray-900" />
                  </label>
                  <label className="flex items-center gap-2 text-xs font-semibold text-violet-900">
                    A partir de
                    <select value={grupoSimulado.desde} onChange={(e) => setGrupoSimulado({ ...grupoSimulado, desde: e.target.value })}
                      aria-label="Mês em que o grupo simulado começa"
                      className="rounded border border-violet-300 bg-white px-2 py-1 text-xs text-gray-900">
                      {opcoesMes.map((m) => <option key={m} value={m}>{rotuloMes(m)}</option>)}
                    </select>
                  </label>
                  <span className="text-xs text-violet-800" title="A capacidade do grupo novo é a da POSITIVO medida no ERP (últimos 3 meses) dividida pelas pessoas medidas dela e multiplicada pelas pessoas do grupo novo. Ele faz as referências da POSITIVO, logo depois dela e da ESPERANÇA. Nada é gravado.">
                    {!grupoSimulado.ligado ? 'desligado: a capacidade é só a dos grupos reais'
                      : infoGrupoSimulado?.erro ? infoGrupoSimulado.erro
                      : infoGrupoSimulado ? <>POSITIVO: {infoGrupoSimulado.capDiariaModelo.toLocaleString('pt-BR')} min/dia com {infoGrupoSimulado.pessoasModelo.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} pessoas → grupo novo {infoGrupoSimulado.capDiaria.toLocaleString('pt-BR')} min/dia · <strong>+{Math.round(ganho).toLocaleString('pt-BR')} peças</strong> de capacidade no horizonte</>
                      : 'calculando…'}
                  </span>
                </div>
              );
            })()}
            <div className="flex w-full max-w-full flex-wrap items-center gap-x-3 gap-y-2 overflow-hidden rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-sm">
              <label className="flex items-center gap-2 font-semibold text-sky-900">
                <input
                  type="checkbox"
                  checked={incluirMove}
                  onChange={(e) => setIncluirMove(e.target.checked)}
                  className="h-4 w-4 accent-sky-600"
                />
                Liebe Move
              </label>
              <span className="text-xs text-sky-800">
                {TOTAL_ANO_MOVE.toLocaleString('pt-BR')} peças em 2027 · fev/27: {pecasMove(2027, 2).toLocaleString('pt-BR')}
              </span>
              <span className={`text-xs font-semibold ${incluirMove ? 'text-sky-900' : 'text-gray-400'}`}>
                {minPecaMove.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} min/peça
              </span>
              <span
                className="text-xs text-gray-600"
                title="A Liebe Move ainda não tem tempo de costura cadastrado. Enquanto não tiver, vale a média das referências que a fábrica já produz com tempo medido."
              >
                {moveMedido && moveMedido.minPeca > 0 ? (
                  <>
                    tempo da própria Move, {moveMedido.comTempo} de {moveMedido.skus} SKUs cadastrados
                    {moveMedido.comTempo < moveMedido.skus && (
                      <strong className="ml-1 text-amber-700">
                        — os {moveMedido.skus - moveMedido.comTempo} sem tempo entram como zero, então a carga está subestimada
                      </strong>
                    )}
                  </>
                ) : (
                  <>tempo medido das {temposPorGrupo.reduce((a, t) => a + t.referencias, 0) || 223} referências que a fábrica já produz</>
                )}
              </span>
              {/* Mapeamento familia -> grupo. Fica aberto, nao escondido atras de um
                  "avancado": e a premissa que decide a resposta, e quem le a tela precisa
                  ver de onde o minuto veio sem ter que procurar. */}

            </div>
            </>
          )}
        />
      )}

      {/* Abertura da tabela acima, por grupo de produto. O total dela tem que reproduzir a
          ocupacao do conjunto — e a reconciliacao fica visivel no rodape de proposito. */}
      {/* PLANO 2027 PELA LISTA — a análise principal da execução do plano (PCP, 19/11/2026).
          Substitui a Ocupação por grupo de produto, que juntava a capacidade da família num
          balde só. No modo foto, a foto antiga continua com a ocupação que tinha. */}
      {!modoFoto && (
        <div className="mb-6">
          <PlanoPelaLista parametros={parametrosLista} planoTela={planoTelaLista} minPecaMove={minPecaMove} onLeitura={setLeituraLista} />
        </div>
      )}
      {modoFoto && ocupacaoEfetiva && ocupacaoEfetiva.dados.length > 0 && (
        <div>
        <OcupacaoPorGrupo
          dados={ocupacaoEfetiva.dados}
          capacidadeDiariaTotal={ocupacaoEfetiva.capacidadeDiariaTotal}
          temMedida={ocupacaoEfetiva.temMedida}
          comSimulacao={Boolean(data.loteId)}
          unidade={unidadeOcup}
          onUnidade={setUnidadeOcup}
          carregando={carregandoOcup}
        />
        </div>
      )}
      </div>

      {/* Tabela da Visao Geral OCULTA, nao removida. Para reexibir, troque a chave no
          topo do arquivo. */}
      {MOSTRAR_TABELA_VISAO_GERAL && (
        <div className="bg-white border border-gray-200 rounded-lg mb-6 overflow-hidden">
          <div className="px-5 py-4 border-b flex items-center gap-2">
            <LayoutGrid size={18} className="text-slate-600" />
            <div>
              <h2 className="font-semibold text-gray-900">Visão Geral</h2>
              <p className="text-xs text-gray-500">Cobre os {fmt(data.skus)} SKUs permanentes da projeção (os cards acima somam os {fmt(data.posicao.skus)} da matriz). As demais linhas do plano de contas entram uma a uma, depois de validadas.</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-xs uppercase">
                <tr>
                  <th rowSpan={3} className="sticky left-0 z-10 bg-gray-50 px-4 py-3 text-left text-gray-700 w-56 min-w-[14rem]">Indicador</th>
                  {SEMESTRES.map((sem) => (
                    <th
                      key={sem.label}
                      colSpan={sem.meses * 2}
                      className={`border-r-2 border-slate-300 bg-slate-100 px-2 py-1 text-center text-[11px] font-bold tracking-wide text-slate-500 last:border-r-0`}
                    >
                      {sem.label}
                    </th>
                  ))}
                </tr>
                <tr>
                  {MONTH_LABELS.map((m, i) => (
                    <th key={`${m}-${i}`} colSpan={2} className={`px-4 py-2 text-center font-bold ${CORES_MES[i % CORES_MES.length].th} ${fimDeSemestre.has(i) ? 'border-r-2 border-slate-300' : ''}`}>{m}</th>
                  ))}
                </tr>
                <tr>
                  {MONTH_LABELS.flatMap((_, i) => [
                    <th key={`r-${i}`} className={`px-3 py-2 text-right text-[10px] font-semibold ${i < ULTIMA_COLUNA_REAL ? CORES_MES[i % CORES_MES.length].th : 'text-gray-300'}`}>Real</th>,
                    <th key={`p-${i}`} className={`px-3 py-2 text-right text-[10px] font-semibold ${CORES_MES[i % CORES_MES.length].th} ${fimDeSemestre.has(i) ? 'border-r-2 border-slate-300' : ''} ${i === ULTIMA_COLUNA_REAL - 1 ? 'border-r-4 border-slate-500' : ''} ${i === colunasPlano.maxColunaPeriodo ? 'border-r-4 border-dashed border-amber-500' : ''}`} title={i === colunasPlano.maxColunaPeriodo ? 'Último mês com plano fechado. Daqui para a direita a linha Plano mostra a simulação desta tela.' : undefined}>Projetado</th>,
                  ])}
                </tr>
              </thead>
              <tbody>
                {visaoGeralBlocos.map((bloco) => {
                  const aberto = abertos[bloco.id] !== false;
                  const celulas = (linha: VisaoGeralLinha, destaque: boolean) => {
                    // As linhas são montadas como [projetado, real] por mês; a tabela mostra
                    // Real primeiro. Inverter aqui evita mexer em cada array e correr o risco
                    // de desalinhar um deles em silêncio.
                    const vals = linha.values.map((_, i) => linha.values[i % 2 === 0 ? i + 1 : i - 1] ?? null);
                    return vals.map((v, i) => {
                      const perigo = linha.dangerBelow !== undefined && v !== null && v < linha.dangerBelow;
                      const texto = v === null ? '—' : linha.decimals !== undefined ? `${v.toFixed(linha.decimals)}${linha.suffix || ''}` : fmt(v);
                      // A borda de semestre/real-projetado só faz sentido na 2ª coluna do par
                      // (Projetado): é ali que a dupla do mês termina e a próxima começa.
                      const mesIdx = Math.floor(i / 2);
                      const divisor = i % 2 === 1 && mesIdx === ULTIMA_COLUNA_REAL - 1
                        ? 'border-r-4 border-slate-500'
                        // Onde o plano fechado acaba: dali pra frente a linha Plano passa a
                        // mostrar a simulacao, e sem a marca o degrau parece erro de dado.
                        : i % 2 === 1 && mesIdx === colunasPlano.maxColunaPeriodo
                          ? 'border-r-4 border-dashed border-amber-500'
                          : i % 2 === 1 && fimDeSemestre.has(mesIdx)
                            ? 'border-r-2 border-slate-300'
                            : '';
                      return (
                        <td key={i} className={`px-4 py-3 text-right font-mono ${destaque ? '' : CORES_MES[Math.floor(i / 2) % CORES_MES.length].td} ${perigo ? 'text-red-600 font-semibold' : destaque ? 'font-semibold text-gray-900' : 'text-gray-900'} ${divisor}`}>
                          {texto}
                          {i > 0 && <Trend curr={v} prev={vals[i - 1]} />}
                        </td>
                      );
                    });
                  };
                  const temFilhos = bloco.filhos.length > 0;
                  return (
                    <Fragment key={bloco.id}>
                      <tr
                        className={`border-t select-none ${temFilhos ? 'cursor-pointer hover:brightness-95' : ''} ${bloco.rowClass}`}
                        onClick={temFilhos ? () => setAbertos((prev) => ({ ...prev, [bloco.id]: !aberto })) : undefined}
                      >
                        <td title={bloco.hint} className={`sticky left-0 z-10 w-56 min-w-[14rem] whitespace-nowrap px-4 py-3 font-semibold text-gray-900 ${bloco.rowClass}`}>
                          <span className="inline-flex items-center gap-1.5">
                            {temFilhos
                              ? (aberto ? <ChevronDown size={14} className="text-gray-500" /> : <ChevronRight size={14} className="text-gray-500" />)
                              : <span className="inline-block w-3.5" />}
                            {bloco.label}
                          </span>
                        </td>
                        {celulas(bloco, true)}
                      </tr>
                      {aberto && bloco.filhos.map((filho) => (
                        <tr key={filho.label} className="border-t border-gray-100">
                          <td title={filho.hint} className="sticky left-0 z-10 w-56 min-w-[14rem] whitespace-nowrap bg-white px-4 py-2 pl-11 text-[13px] font-medium text-gray-900">{filho.label}</td>
                          {celulas(filho, false)}
                        </tr>
                      ))}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {(primeiroNegativo || (data.meses.some((m) => m.utilizacao > 100))) && <div className="mt-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"><TriangleAlert size={17} />{primeiroNegativo ? `O estoque projetado fica negativo em ${primeiroNegativo.mes}.` : 'Há meses acima de 100% da capacidade cadastrada.'} Essa tela é uma visão de decisão; o detalhamento continua no plano.</div>}
    </>}
  </main></div>;
}
