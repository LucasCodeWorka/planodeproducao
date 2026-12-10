'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import Sidebar from '../components/Sidebar';
import { authHeaders, getToken } from '../lib/auth';
import { fetchNoCache, apiErrorMessage } from '../lib/api';

const API_URL = (() => {
  const raw = String(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000')
    .trim().replace(/^["']|["']$/g, '');
  if (!raw) return 'http://localhost:8000';
  const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withProto.replace(/\/+$/, '');
})();

type Situacao = 'CONCLUIDO' | 'PENDENTE' | 'IMPEDIDO';
type Componente = {
  operacao?: string;
  status?: Situacao;
  pendentes?: number;
  bloqueadas?: string[] | number;
  iguais?: number;
  lancar?: number;
  subir?: number;
  descer?: number;
  zerar?: number;
  mps?: number;
  ok?: number;
  semPadrao?: number;
  diferente?: number;
  itens?: number;
  itensErrados?: number;
  valorErradoCentavos?: number;
  impedimento?: string;
  porCompetencia?: Record<string, { celulas?: number; totvsCentavos?: number; propostoCentavos?: number }>;
};
type Resumo = {
  meses?: string[];
  virada?: { simulada?: boolean; mesMaErp?: string; mesMaApp?: string };
  componentes?: Record<string, Componente>;
};
type Execucao = { id: number; executado_em: string; status: string; pasta?: string; resumo?: Resumo | null; erro?: string | null };
type Pendencia = {
  componente: string;
  operacao: string;
  despesa?: string | number | null;
  competencia?: string | number | null;
  totvs?: number;
  proposto?: number;
  mps?: Array<string | number>;
  descricao?: string;
};
type Resposta = { success: boolean; historico?: Execucao[]; ultima?: Execucao | null; itens?: Pendencia[] };

const ordem = ['FCPFM003', 'FCPFM043', 'FCPFM017', 'PRODUTOS', 'PEDIDOS'] as const;
const nomes: Record<string, string> = {
  FCPFM003: 'Cadastro de despesas', FCPFM043: 'Vínculo ao plano', FCPFM017: 'Valores mensais',
  PRODUTOS: 'Padrão do produto', PEDIDOS: 'Itens de pedido',
};
const moeda = (centavos: number | undefined) => ((centavos || 0) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const numero = (valor: number | undefined) => Number(valor || 0).toLocaleString('pt-BR');
const dataHora = (valor: string) => new Date(valor).toLocaleString('pt-BR');

function Selo({ status }: { status?: Situacao }) {
  const visual = status === 'CONCLUIDO' ? 'bg-green-100 text-green-800'
    : status === 'PENDENTE' ? 'bg-amber-100 text-amber-800'
      : status === 'IMPEDIDO' ? 'bg-red-100 text-red-800' : 'bg-gray-100 text-gray-600';
  const texto = status === 'CONCLUIDO' ? 'Concluído' : status === 'PENDENTE' ? 'Pendente'
    : status === 'IMPEDIDO' ? 'Impedido' : 'A medir';
  return <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${visual}`}>{texto}</span>;
}

function Numeros({ codigo, componente }: { codigo: string; componente?: Componente }) {
  if (!componente) return <p className="text-sm text-gray-500">Sem medição nesta conferência.</p>;
  if (codigo === 'FCPFM003') return <>
    <p className="text-2xl font-bold text-brand-dark">{numero(componente.pendentes)} <span className="text-sm font-normal">MPs sem despesa</span></p>
    <p className="text-sm text-gray-600">Bloqueadas: {Array.isArray(componente.bloqueadas) && componente.bloqueadas.length ? componente.bloqueadas.join('; ') : 'nenhuma'}</p>
  </>;
  if (codigo === 'FCPFM043') return <p className="text-2xl font-bold text-brand-dark">{numero(componente.pendentes)} <span className="text-sm font-normal">pendentes</span></p>;
  if (codigo === 'FCPFM017') return <div className="grid grid-cols-3 gap-2 text-sm">
    {(['iguais', 'lancar', 'subir', 'descer', 'zerar', 'bloqueadas'] as const).map((campo) =>
      <p key={campo}><strong className="text-lg text-brand-dark">{numero(typeof componente[campo] === 'number' ? componente[campo] : 0)}</strong> {campo === 'lancar' ? 'lançar' : campo}</p>)}
  </div>;
  if (codigo === 'PRODUTOS') return <div className="space-y-1 text-sm text-gray-700">
    <p><strong className="text-xl text-brand-dark">{numero(componente.ok)}/{numero(componente.mps)}</strong> MPs corretas</p>
    <p>{numero(componente.semPadrao)} sem padrão · {numero(componente.diferente)} diferentes</p>
  </div>;
  return <div className="space-y-1 text-sm text-gray-700">
    <p><strong className="text-xl text-brand-dark">{numero(componente.itensErrados)}/{numero(componente.itens)}</strong> itens errados</p>
    <p>Valor: <strong>{moeda(componente.valorErradoCentavos)}</strong></p>
    {componente.impedimento && <p className="text-red-700">{componente.impedimento}</p>}
  </div>;
}

function pendentesDo(codigo: string, componente?: Componente) {
  if (!componente) return '—';
  if (codigo === 'PRODUTOS') return numero((componente.semPadrao || 0) + (componente.diferente || 0));
  if (codigo === 'PEDIDOS') return numero(componente.itensErrados);
  if (codigo === 'FCPFM017') return numero((componente.lancar || 0) + (componente.subir || 0) + (componente.descer || 0) + (componente.zerar || 0));
  return numero(componente.pendentes);
}

export default function OrcamentoTotvsPage() {
  const router = useRouter();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [dados, setDados] = useState<Resposta | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [filtro, setFiltro] = useState('TODOS');
  const [busca, setBusca] = useState('');

  const carregar = useCallback(async () => {
    setCarregando(true);
    setErro('');
    try {
      const resposta = await fetchNoCache(`${API_URL}/api/producao/orcamento-mp-rotina`, { headers: authHeaders() });
      const payload: unknown = await resposta.json();
      if (!resposta.ok || !payload || typeof payload !== 'object' || !('success' in payload) || payload.success !== true) {
        throw new Error(apiErrorMessage(payload, 'Erro ao carregar conferências'));
      }
      setDados(payload as Resposta);
    } catch (falha) {
      setErro(apiErrorMessage(falha, falha instanceof Error ? falha.message : 'Erro ao carregar conferências'));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    if (!getToken()) { router.replace('/login'); return; }
    void carregar();
  }, [carregar, router]);

  const ultima = dados?.ultima;
  const componentes = ultima?.resumo?.componentes || {};
  const itens = Array.isArray(dados?.itens) ? dados.itens : [];
  const contagens = useMemo(() => Object.fromEntries(ordem.map((codigo) => [codigo, itens.filter((item) => item.componente === codigo).length])), [itens]);
  const filtrados = useMemo(() => itens.filter((item) => {
    if (filtro !== 'TODOS' && item.componente !== filtro) return false;
    const texto = `${item.despesa ?? ''} ${(item.mps || []).join(' ')} ${item.descricao || ''}`.toLocaleLowerCase('pt-BR');
    return texto.includes(busca.trim().toLocaleLowerCase('pt-BR'));
  }), [itens, filtro, busca]);
  const competencias = componentes.FCPFM017?.porCompetencia || {};

  return <div className="flex min-h-screen bg-gray-50">
    <Sidebar onCollapse={setSidebarCollapsed} />
    <div className={`min-w-0 flex-1 ${sidebarCollapsed ? 'ml-20' : 'ml-64'} transition-all duration-300`}>
      <header className="bg-brand-primary px-6 py-4 text-white shadow-sm">
        <h1 className="font-secondary text-xl font-bold">Orçamento no TOTVS — situação por componente</h1>
      </header>
      <main className="space-y-6 p-6">
        <section className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1 text-sm text-gray-700">
              <p>Última conferência: <strong>{ultima ? dataHora(ultima.executado_em) : '—'}</strong></p>
              <p>Janela: <strong>{ultima?.resumo?.meses?.join(', ') || '—'}</strong></p>
              <p>Próxima conferência automática: segunda 07:00</p>
              {ultima?.resumo?.virada?.simulada && <p className="inline-block rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900">Virada simulada: ERP com MA em {ultima.resumo.virada.mesMaErp || '—'}, orçamento em {ultima.resumo.virada.mesMaApp || '—'}</p>}
            </div>
            <button type="button" onClick={() => void carregar()} disabled={carregando} className="inline-flex items-center gap-2 rounded-lg bg-brand-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              <RefreshCw size={16} className={carregando ? 'animate-spin' : ''} /> Atualizar
            </button>
          </div>
        </section>
        {carregando && <p className="text-sm text-gray-600">Carregando conferências...</p>}
        {erro && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-800">{erro}</div>}
        {!carregando && !erro && !dados?.historico?.length && <div className="rounded-lg border border-gray-200 bg-white p-6 text-gray-600">Nenhuma conferência registrada ainda</div>}
        {!carregando && !erro && !!dados?.historico?.length && <>
          <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label="Situação por componente">
            {ordem.map((codigo) => <article key={codigo} className="space-y-3 rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-2"><h2 className="font-bold text-brand-dark">{codigo} · {nomes[codigo]}</h2><Selo status={componentes[codigo]?.status} /></div>
              <p className="text-xs text-gray-500">{componentes[codigo]?.operacao || 'Operação ainda não medida'}</p>
              <Numeros codigo={codigo} componente={componentes[codigo]} />
            </article>)}
          </section>
          <section className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="mb-4 text-lg font-bold text-brand-dark">Por competência · FCPFM017</h2>
            <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="bg-gray-50 text-left text-gray-600"><tr><th className="p-3">Competência</th><th className="p-3 text-right">Células a mexer</th><th className="p-3 text-right">R$ no TOTVS</th><th className="p-3 text-right">R$ proposto</th></tr></thead>
              <tbody>{Object.entries(competencias).map(([mes, valor]) => <tr key={mes} className="border-t border-gray-100"><td className="p-3">{mes}</td><td className="p-3 text-right">{numero(valor.celulas)}</td><td className="p-3 text-right">{moeda(valor.totvsCentavos)}</td><td className="p-3 text-right">{moeda(valor.propostoCentavos)}</td></tr>)}</tbody></table>
              {!Object.keys(competencias).length && <p className="p-3 text-sm text-gray-500">Sem competências medidas.</p>}
            </div>
          </section>
          <section className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="mb-4 text-lg font-bold text-brand-dark">Pendências</h2>
            <div className="mb-4 flex flex-wrap gap-2">{['TODOS', ...ordem].map((codigo) => <button key={codigo} type="button" onClick={() => setFiltro(codigo)} className={`rounded-lg px-3 py-2 text-xs font-semibold ${filtro === codigo ? 'bg-brand-primary text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>{codigo === 'TODOS' ? 'Todos' : codigo} ({codigo === 'TODOS' ? itens.length : contagens[codigo] || 0})</button>)}</div>
            <input value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar despesa, MP ou descrição" aria-label="Buscar pendências" className="mb-4 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm md:max-w-md" />
            {filtrados.length > 500 && <p className="mb-3 text-sm text-amber-800">Exibindo 500 de {numero(filtrados.length)} pendências. Refine o filtro ou a busca para ver outras linhas.</p>}
            <div className="overflow-x-auto"><table className="w-full min-w-[1050px] text-sm"><thead className="bg-gray-50 text-left text-gray-600"><tr>{['Componente', 'Operação', 'Despesa', 'Competência / pedido', 'TOTVS', 'Proposto', 'Diferença', 'MPs', 'Descrição'].map((titulo) => <th key={titulo} className="p-3">{titulo}</th>)}</tr></thead>
              <tbody>{filtrados.slice(0, 500).map((item, indice) => <tr key={`${item.componente}-${item.operacao}-${indice}`} className="border-t border-gray-100 align-top"><td className="p-3 font-medium">{item.componente}</td><td className="p-3">{item.operacao}</td><td className="p-3">{item.despesa ?? '—'}</td><td className="p-3">{item.competencia || '—'}</td><td className="p-3 whitespace-nowrap">{moeda(item.totvs)}</td><td className="p-3 whitespace-nowrap">{moeda(item.proposto)}</td><td className="p-3 whitespace-nowrap">{moeda((item.proposto || 0) - (item.totvs || 0))}</td><td className="p-3">{item.mps?.join(', ') || '—'}</td><td className="p-3">{item.descricao || '—'}</td></tr>)}</tbody></table>
              {!filtrados.length && <p className="p-3 text-sm text-gray-500">Nenhuma pendência para este filtro.</p>}
            </div>
          </section>
          <section className="rounded-lg border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="mb-4 text-lg font-bold text-brand-dark">Histórico</h2>
            <div className="overflow-x-auto"><table className="w-full min-w-[850px] text-sm"><thead className="bg-gray-50 text-left text-gray-600"><tr><th className="p-3">Data</th><th className="p-3">Status</th><th className="p-3">Virada simulada</th>{ordem.map((codigo) => <th key={codigo} className="p-3 text-right">{codigo}</th>)}</tr></thead>
              <tbody>{dados?.historico?.map((execucao) => <tr key={execucao.id} className="border-t border-gray-100"><td className="p-3 whitespace-nowrap">{dataHora(execucao.executado_em)}</td><td className="p-3" title={execucao.erro || ''}>{execucao.status}</td><td className="p-3">{execucao.resumo ? execucao.resumo.virada?.simulada ? 'Sim' : 'Não' : '—'}</td>{ordem.map((codigo) => <td key={codigo} className="p-3 text-right">{pendentesDo(codigo, execucao.resumo?.componentes?.[codigo])}</td>)}</tr>)}</tbody></table></div>
          </section>
        </>}
      </main>
    </div>
  </div>;
}
