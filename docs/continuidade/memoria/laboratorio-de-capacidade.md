---
name: laboratorio-de-capacidade
description: Investigação capacidade x plano com o PCP — aba /laboratorio-capacidade e registro em docs/analise-capacidade/conclusoes.md
metadata:
  node_type: memory
  type: project
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-11-18T13:29:48.123Z
---

Desde 17/11/2026 há uma investigação conjunta com o PCP sobre "bate volume, falha o período".
Aba própria `/laboratorio-capacidade` (grupo "Investigação" no menu), rota
`/api/analise-capacidade/*`, e o registro das conclusões em
`docs/analise-capacidade/conclusoes.md` — no git, porque o disco do Render é efêmero e o banco
pede aprovação ([[disco-do-render-e-efemero]], [[sem-escrita-no-banco-sem-aprovacao]]).

Desde 17/11 o PCP conduz por perguntas, uma por vez: responder só o que foi perguntado, curto,
e registrar cada resposta na seção "Perguntas e respostas" do conclusoes.md. Não propor
simulação nem próximos passos antes de ele pedir. P1: 16 grupos ativos. P2: 8 fazem sutiã como principal. P3: 6 calcinha (+OBJETIVO dividida). P4: anatomic só LIDERANÇA (23% dela). P5: noite ALEGRIA e FUTURO. P6: config atual 6 calcinha/7 sutiã/2 noite/1 anatomic; equivalentes 5,9/5,4/1,0/0,2 e 3,2 em fora da matriz. P7: desalinhada (sutiã 89% da média). P8: ideal nivelado 6,6 calcinha/7,5 sutiã/1,4 noite/0,2 anatomic = 15,7.
REGRA DO PCP: grupo não para, fábrica é fixa — nunca dimensionar grupos mês a mês (pico/média);
a decisão é o que cada grupo costura e o que se antecipa. P9: 16 fixos dão 192 grupos-mês contra
151 do plano; o 1º trimestre dimensiona (15,2); abr–jun sobra ~6 grupos. P10: execução ideal 2027 por custo mínimo
(scripts/analise_capacidade_execucao_ideal.py → docs/analise-capacidade/execucao-ideal-2027.json,
foto exibida na aba abaixo da matriz do histórico)
OBJETIVO FINAL: 3 tabelas — finalizado real · setup imaginário que atende o plano · setup real
pelo relacionamento → "falta X grupo de sutiã luxe, sobra Y calcinha". Eixo = MIX do ERP
(classificação 29: SO/CA/SC/BO × BÁSICO/FASHION/LUXE/ANATOMIC/NOITE), não família. P11: o "fora da
matriz" era luxe/fashion de linha antiga; plano abr–dez/27 não tem edição limitada → só jan–mar é
comparável. Rota /api/analise-capacidade/por-mix.
PCP mandou dimensionar só com os SKUs de fato no plano emitido + tempo de cada um (sem EL/Move).
P12 (tabelas 2 e 3 na aba, rota /setup-mix, minutos, grupo médio 3.154 min/dia): faltam sutiã
fashion 0,6, calcinha luxe 0,4, body luxe 0,3, sutiã básico 0,3; sobra calcinha básico 0,5.
REGRAS DO PCP: anatomic é perfil próprio (SO+CA anatomic), grupo LIDERANÇA; cada grupo conta
INTEIRO no perfil principal (o resto é sobra, não vocação). P13: sutiã falta 0,8 (básico −0,7),
calcinha fecha, anatomic sobra 0,45, noite −0,3, body −0,4.
P14: P13 errou o anatomic — o mix do ERP etiqueta errado (103802, 703015 = SO BÁSICO; 701308 = CA
FASHION, mas são da LIDERANÇA). Perfil tem que vir do RELACIONAMENTO ref→grupo A, não do mix.
LIDERANÇA pelo relacionamento: 75% no ano (só plano emitido), picos jan/set >100%.
O PCP pensa em PEÇAS e em "quantos grupos iguais a este o mês pede" — não em grupo médio/minuto
nem em mix do ERP. Tabelas por mix e execução ideal antiga saíram da tela. P15: tabela "Execução
ideal 2027" = matriz grupo × mês com peças do plano (rota /plano-por-grupo); 1º tri pede 17 grupos.
DEPOIS o PCP redefiniu: "Execução ideal" = esquecer os grupos de hoje e montar a fábrica do zero,
realista (ritmos provados, grupos fixos e inteiros). P17 na tela (rota /setup-ideal, propostas em
BLOCOS_SETUP): sutiã básico 5, calcinha 6, anatomic 1, diferenciado flexível 4 = 16; 1º tri deve.
PADRÃO: o plano do laboratório é SEMPRE o do gráfico da Visão Geral 2 com Liebe Move, montado em
planoVisaoGeral.ts (lançado ERP + Move; ou simulado + Move + EL projetada). Bateu os 12 meses de
2027 em 17/11. O PCP não quer depender de link nem de passo manual.
18/11 — UNIFICADO (P23): cadastro/mix aposentados, vale a LISTA referência→grupo. Capacidade
única em /api/capacidade/capacidade-mensal (nível×sazonalidade×dias, fatia por grupo) usada
pelo gráfico, distribuição, ocupação por grupo e aba. Aba "Capacidade x Plano" = laboratório +
distribuição (6 capítulos); /distribuicao-sugerida redireciona. Liebe Move vai para a LIDERANÇA
(mix anatomic), via extra_grupo. Backup: tag backup-antes-unificacao-lista-2026-11-18.: plano atendido, 1º tri atrasa ~21 mil pç para abril; livre 32
grupos-mês (LIDERANÇA, FUTURO, ALEGRIA). Rascunho a validar.

**Why:** o usuário quer construir o modelo por etapas, discutindo cada premissa; pediu para
"ir salvando nossas conclusões". Ele ainda discorda de parte do raciocínio.

**How to apply:** toda conclusão nova vai para o conclusoes.md com data e separação
fato/hipótese/pendente; não avançar etapa sem ele validar. Princípio acordado: capacidade é fato
(demonstrado, sem olhar o plano), plano é necessidade, o gap é decisão explícita; unidade é
minuto padrão. A tela de ocupação por grupo da Visão Geral deriva a capacidade das famílias do
plano — é o vício que a investigação quer corrigir. Ver [[capacidade-em-pecas-vem-do-medido]].

**01/12/2026 — nova regra da Move:** a LIDERANÇA atende primeiro as referências próprias; a
Move usa o que restar. Se não couber, usa a folga da linha Noite depois do plano próprio da
Noite, antes de puxar produção futura. Só o restante transborda para o mês seguinte. Não
oferecer divisão percentual manual entre Anatomic e Noite. Eficiência +2% é meta só para a
capacidade futura; sábados são escolhidos mês a mês e cada um vale 0,5 dia. Detalhe e medição
em docs/analise-capacidade/conclusoes.md.

**01/12/2026 — sábados por família:** quatro por mês ficam pré-configurados, mas cada mês pode ficar
em zero. O PCP pode restringir os sábados aos grupos de Sutiã ou de Calcinha, pelo perfil
principal do grupo na configuração atual. A capacidade global só ganha a fatia medida dos
grupos escolhidos; a distribuição dá os minutos extras apenas a eles. Noite e Anatomic ficam
fora quando se escolhe só Sutiã ou Calcinha.

**02/12/2026 — organização da tela:** em /visao-geral-2, o PCP pediu um único botão
"Ajustes" ao lado do título Capacidade produtiva x projeção de venda. Ele abre um modal com
análise, capacidade medida, jornada, sábados, Move, fotos de cenário e leitura do relatório.
O gráfico e a tabela ficam livres de faixas de configuração. **Fora do modal ficam Cenário
fábrica, Meta +2% de eficiência e Férias fev**, além do botão Ajustes. A Tendência de venda
fica à direita numa linha própria imediatamente acima da faixa Venda do gráfico, sem cobrir a curva;
ficam visíveis apenas o percentual e os botões de meses.

**02/12/2026 — padrão de abertura:** "Aplicar sábados planejados" começa desligado;
os quatro sábados por mês permanecem preparados para quando o PCP ligar. "Férias fev"
começa ligado e já entra nas contas de capacidade, dias, gap e distribuição.

**02/12/2026 — fechamento lento no Render:** a Tendência de venda depende de
`/api/analises/projetado-vs-realizado`. A rota lia o ano inteiro da view pesada
`vr_vendas_qtd`; o `EXPLAIN` estimou custo 2,87 milhões para 3.203 SKUs da matriz.
Passou a ler `mv_vendas_qtd` (atualizada até 02/12), com filtro por intervalo de datas;
o custo estimado caiu para 1,07 milhão. A leitura do cache inteiro de 4 MB passou de 30 s
sem resposta; projetar só ID e continuidade no banco levou 7 s, e a soma anual na MV
levou mais 22 s (16.567 linhas por SKU × mês). Cache de matriz vazio agora retorna 503 para
permitir tentativa nova, e a tela mostra erro e botão de nova tentativa após 2 buscas
de até 60 s, em vez de ficar indefinidamente em "aguardando último mês fechado".
