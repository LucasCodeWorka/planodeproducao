---
name: capacidade-em-pecas-vem-do-medido
description: "Capacidade em peças sai do min/peça MEDIDO no ERP, nunca de mix de produção ou de demanda"
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-11-18T13:29:54.076Z
---

Capacidade em peças = minutos medidos ÷ **min/peça medido**. O divisor nunca pode sair de um
mix calculado por nós.

**Por quê.** O divisor já foi `carga / producao` (mix do que a simulação decidiu fazer) e
depois `cargaDemanda / demanda` (mix da projeção). Os dois têm o mesmo vício: **o teto da
fábrica anda junto com uma decisão nossa**. Medido em 05/11/2026 a tela usava 7,13 min/peça
em dez/26 e 5,86 no MESMO mês de 2027, e 5,60 em fev/27 — numa fábrica que pratica de 6,38 a
6,68. Fevereiro aparecia com 148.501 peças de capacidade usando um ritmo 15% melhor do que
ela jamais conseguiu. Capacidade em peças deve variar só com **dias úteis e sazonalidade**.

**Como medir** (`GET /api/capacidade/min-peca-medido`, criada em 05/11/2026): minutos de
`pcp_cache_eficiencia_dia` ÷ peças de `vr_cdf_movopi` (`tp_historicomov = 51`,
`in_estorno = 'F'`), nos meses FECHADOS, restrito às células de `DEFAULT_REAL_GROUP_IDS`.
Razão das somas, não média das razões. Ago-out/2026: 3.359.751 min ÷ 512.422 pç = **6,5566**.

Cuidado: `vr_cdf_movopi` sem o filtro de células dá ~1,6 milhão/mês — é movimento entre
locais, não peça acabada.

**Atualização 18/11/2026:** gráfico da Visão Geral, distribuição, ocupação por grupo e a aba
Capacidade x Plano passaram a usar UMA capacidade (`capacidadeMensal` em routes/capacidade.js:
nível do indice-mensal × sazonalidade × dias, fatia por grupo medido). O texto abaixo é o
histórico de antes.

**Três números de capacidade convivem no sistema e ainda não foram unificados:**
`indice-mensal.nivel` 49.989 · `dias-resumo.capacidadeDiaria` 52.356 ·
`gap-mensal.capacidadeDiariaTotal` 53.300 min/dia. O frontend reconcilia os dois primeiros
com `fatorNivel = nivelNovo / capDiariaAtual`; o terceiro segue solto.

**Armadilhas que custaram caro nesta investigação:**

- **Disponível explodindo não é erro de conta, é o MODO.** "Capacidade cheia" produz o teto
  todo mês e o estoque só cresce. O default era `'mes'` até o commit `e74d81f` (09/10/2026)
  trocar para `'capacidade'`, e ninguém percebeu.
- **Cortar minutos SOBE a ocupação.** Se ela caiu, o que mudou foi a carga. Em 04/11/2026 o
  lote de outubro foi baixado com 96.067 peças finalizadas: 588 mil minutos — 11 dias de
  capacidade — saíram da carga num dia de calendário. A carga anda em degraus, quando alguém
  fecha lote; entre fechamentos ela superestima.
- **Ocupação acumulada caindo para a direita é sazonalidade**, não plano faltando. Abr-jun é
  baixa estação na Liebe (108-126 mil contra 151-202 mil em jan-mar). Cheguei a marcar esses
  meses como "plano parcial" e estava errado — [[verificar-no-cenario-real]].
- **Busca que falha em silêncio vale 100 mil peças.** O `indice-mensal` carrega o nível de
  capacidade e a sazonalidade. Se a busca falha no navegador, `fatorNivel` e `idx` viram 1:
  a capacidade sobe **4,7%** e fica **igual em todo mês de mesmo número de dias** — o sinal
  é esse, 21d sempre dando o mesmo valor. Em 06/11/2026 isso deu +106.026 no disponível do
  fim do horizonte, e só apareceu porque o PCP comparou local × Render. A tela dispara ~20
  buscas no mesmo host e o navegador limita conexões simultâneas; a lenta da vez é quem cai.
  Toda busca que altera número tem que ter retry, não apagar o valor bom, e **avisar na
  tela** quando falhar.
- **A casa CAIU 12,1% em 2026** (jan-out: 1.883.306 em 2025 contra 1.655.736). Não confundir
  com crescimento ao comparar anos com meses de origens diferentes.

Relacionado: [[capacidade-sempre-acumulada]], [[dias-disponiveis-do-mes-corrente]],
[[medir-campos-antes-de-formula]], [[validar-por-ordem-de-grandeza]].
