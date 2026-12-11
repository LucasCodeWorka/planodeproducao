// Rotulos posicionais do plano, na mesma ordem do ERP (`pcp_lotepv.cd_auxiliar`):
// MA = mes atual, PX = proximo, UL = o seguinte, e dali pelo ordinal — QT quarto,
// QU quinto, SX sexto, ST setimo, OT oitavo, NV nono, DZ dez, ON onze, DO doze, DT treze,
// QZ quatorze. Catorze posicoes a partir do mes corrente cobrem ate dezembro do ano
// seguinte, que e o horizonte que a diretoria pediu em 05/11/2026.
//
// Espelha `src/services/periodoPlanoService.js`, que e a fonte do backend. O frontend nao
// tinha equivalente: a lista estava escrita a mao em nove telas, cada uma parando num
// periodo diferente. Isso nao e detalhe de estilo — foi a causa de dois bugs caros:
//
//   1) ST ja existia no ERP com producao prevista para abr/2027 e o sistema inteiro
//      ignorava, porque as listas paravam em SX.
//   2) O lote ST-OT-NV gerou tres CSVs IDENTICOS para o Fagner importar. A tela de
//      Sugestoes e Aprovacoes montava as colunas a mao de `ma` ate `sx`, entao os tres
//      periodos que de fato diferiam (ST 87.490, OT 110.672, NV 87.941) nao tinham coluna
//      nenhuma, e o que sobrava era o mesmo bloco MA..SX nas tres simulacoes.
//
// Tela nova deve importar daqui. Tela que mostra DE PROPOSITO menos periodos (orcamento de
// MP so olha quatro, por exemplo) pode fatiar esta lista — o que nao pode e reescreve-la,
// porque ai ela deixa de acompanhar quando o horizonte cresce.
export const PERIODOS_PLANO = [
  'MA', 'PX', 'UL', 'QT', 'QU', 'SX', 'ST', 'OT', 'NV', 'DZ', 'ON', 'DO', 'DT', 'QZ',
] as const;

export type PeriodoPlano = typeof PERIODOS_PLANO[number];

/** Campo minusculo correspondente, como o plano chega da API (`plano.ma`, `plano.st`…). */
export type CampoPeriodo = Lowercase<PeriodoPlano>;

export const campoDoPeriodo = (p: PeriodoPlano) => p.toLowerCase() as CampoPeriodo;

export const ordemDoPeriodo = (p: PeriodoPlano) => PERIODOS_PLANO.indexOf(p);

/** Soma todos os periodos de um registro de plano, ignorando campo ausente. */
export function somaPeriodos(plano: Partial<Record<CampoPeriodo, number>> | null | undefined): number {
  if (!plano) return 0;
  return PERIODOS_PLANO.reduce((total, p) => total + Math.round(Number(plano[campoDoPeriodo(p)] || 0)), 0);
}

// OS ROTULOS ANDAM (11/12/2026). Espelha `src/lib/planoEfetivo.js`: uma simulacao guarda o
// plano pelos rotulos do dia em que foi gerada (no lote de 05/11, MA = nov/26 e "NV" =
// jul/27). Um mes depois o "NV" de hoje e ago/27. Mesma regra do horizonte do backend: no
// ultimo dia do mes o MA ja e o mes seguinte.
const MESES_ABREV = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
function inicioDoHorizonte(ref: Date): Date {
  const ultimoDia = new Date(ref.getFullYear(), ref.getMonth() + 1, 0).getDate();
  return new Date(ref.getFullYear(), ref.getMonth() + (ref.getDate() === ultimoDia ? 1 : 0), 1);
}
const indiceMes = (d: Date) => d.getFullYear() * 12 + d.getMonth();

/** Quantos meses o horizonte andou desde `createdAt` (ms). 0 se não andou ou sem data. */
export function deslocamentoDesde(createdAt: number | null | undefined, hoje: Date = new Date()): number {
  const criado = Number(createdAt || 0);
  if (!(criado > 0)) return 0;
  const d = indiceMes(inicioDoHorizonte(hoje)) - indiceMes(inicioDoHorizonte(new Date(criado)));
  return d > 0 ? d : 0;
}

/** Rótulo de hoje para um período gravado `d` meses atrás (null = esse mês já passou). */
export function periodoDeHoje(per: string, d: number): PeriodoPlano | null {
  const i = PERIODOS_PLANO.indexOf(String(per).toUpperCase() as PeriodoPlano) - d;
  return i >= 0 ? PERIODOS_PLANO[i] : null;
}

/** "jul/27" do período, contado a partir de `ref` (padrão: hoje). */
export function rotuloMesDoPeriodo(per: PeriodoPlano, ref: Date = new Date()): string {
  const ini = inicioDoHorizonte(ref);
  const d = new Date(ini.getFullYear(), ini.getMonth() + ordemDoPeriodo(per), 1);
  return `${MESES_ABREV[d.getMonth()]}/${String(d.getFullYear()).slice(2)}`;
}
