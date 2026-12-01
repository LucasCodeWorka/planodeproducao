# Orçamento de MP no TOTVS — processo de manutenção

Atualizado em 30/11/2026. Regra-mãe: **a lista de despesas e os valores vêm do painel
`/orcamento-mp`**. O TOTVS tem que bater 100% com ele. Se o painel estiver errado, os dois
estão errados, mas ficar diferente não é aceitável.

Critério dos valores (PCP, 27/11/2026): cada despesa × mês = **orçamento futuro + comprado com
entrada prevista no mês**. Plano 500, centro de custo 506, sob o item PCP (seq. 26081).

## Componentes, em ordem

Cada componente só começa quando o anterior está concluído para aquela despesa.

| # | Componente | Operação | Robô | Trava de segurança |
|---|---|---|---|---|
| 1 | FCPFM003 | cadastrar a despesa (uma por grupo + cor da MP) | `criar_despesas_lote_fcpfm003.py` | registra INICIADO antes de gravar e não repete item incerto; o código só vale depois que o espelho confirma (`conferir-criacao-despesas-fcpfm003.mjs --gravar` grava `app_mp_despesa`) |
| 2 | FCPFM043 | vincular a despesa ao plano 500 / CC 506 | `vincular_42_fcpfm043_2026_10_16.py` | o aviso de sucesso não prova o lugar: só vale o espelho (`vr_fcp_planoctai`) |
| 3 | FCPFM017 | valor mensal (lançar, ajustar, zerar) | `lancar_lote_fcpfm017.py --ajustar` | só sobrescreve se a tela mostrar o valor lido no espelho; relê e confere depois de gravar |
| 4 | CMPFM045 | despesa do item de pedido | — | **impedido**: o Confirmar não grava no ERP e a troca vale para o grupo inteiro |

## Rotina de comparação (semanal)

`node scripts/rotina-orcamento-mp.mjs` é agendada no Windows (tarefa *Liebe - Orcamento MP x
TOTVS*, segunda às 07:00, via `scripts/rotina-orcamento-mp.cmd`). Ela:

1. recalcula o orçamento como o painel (`preparar-valores-fcpfm017.mjs`);
2. compara com o espelho do TOTVS (`conferir-orcamento-necessidade-atual.mjs` + `montar-lote-fcpfm017.mjs`);
3. separa as pendências por componente, despesa e competência (`divergencias.csv`);
4. monta o **lote de paridade** (`lote-fcpfm017-AAAA-MM-DD-paridade.json`): só as células que
   diferem, cada uma com o valor que o TOTVS tinha;
5. registra a execução em `public.app_orcamento_rotina` e avisa no Telegram.

Ela **não grava no TOTVS**. Cada execução fica numa pasta própria em
`.agents/totvs_agent_minimo/data/rotina-orcamento/AAAA-MM-DD_HHMM/` (`resumo.md`,
`divergencias.csv`, lote de paridade, saídas de cada etapa).

Depois de validar o resumo, a paridade roda com:

```
python .agents/totvs_agent_minimo/scripts/noite_paridade.py --rotina <pasta da rotina>
       [--vincular <lote FCPFM043>] [--criacao <lote FCPFM003> <resultado FCPFM003>]
```

O roteiro segue os componentes em ordem, espera a sincronização do espelho (minuto 45 de cada
hora, dado visível ~15 min depois), refaz a rotina e lança o que sobrou. No fim, deixa uma
rotina final como retrato no histórico.

## Virada mensal dos lotes

O plano por mês chega pelo rótulo do lote no ERP (MA, PX, UL...). O app considera dezembro
como MA já no último dia de novembro. Todo mês o Fagner:

1. incorpora o pendente do MA ao PX;
2. transforma o PX no novo MA;
3. avança os demais lotes;
4. inclui um mês novo no horizonte.

Até ele fazer isso, o rótulo MA do ERP ainda aponta o mês que acabou.

`src/services/viradaLotesService.js` mede isso nos lotes ativos: cada lote "vota" no mês do MA
pelo mês da descrição dele. Se o ERP ainda não virou, o preparo **simula a virada** sobre o
plano lido (MA + PX, os demais andam uma casa), sem tocar nos lotes. As compras passam a ser
classificadas a partir do 1º dia do MA novo. Quando a virada oficial acontece, o deslocamento
medido vira 0 e entram os dados reais, sem simular nada, então não há como contar o mesmo mês
duas vezes. A simulação fica registrada no resumo de cada rotina.

Em 30/11/2026, sem a simulação, o painel punha cada plano um mês adiante. Por exemplo, os
R$ 51.669,02 da MALHA SIELLA de março apareciam em abril. Com a simulação, a conta voltou a
bater mês a mês com a de sexta.

## Impedimentos registrados

- **CMPFM045**: troca da despesa no item de pedido não automatizada (ver acima).
- **11262 VIES INTIME 15MM CHOCOLATE U**: despesa bloqueada no FCPFM003 (`in_bloqueada`), não
  aparece na busca do FCPFM043. Desbloquear é decisão de quem cadastrou. A rotina aponta
  despesas bloqueadas com valor.
- **Lote 36441** ("2026-10 OUTUBRO MA PERMANENTE"): segue ativo como MA em 30/11. Não decide a
  virada (vale a maioria dos lotes), mas o pendente dele entra no MA.
- **MP sem preço**: aparece em `mpsSemPreco` no resumo. Sem preço não há valor a orçar.
