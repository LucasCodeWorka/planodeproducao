---
name: virada-mensal-dos-lotes
description: "No último dia do mês o app já chama o mês seguinte de MA, mas os lotes do ERP só viram quando o Fagner faz a virada; o orçamento simula"
metadata:
  node_type: memory
  type: project
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-12-01T00:54:26.065Z
---

O plano por mês vem do rótulo do lote (`pcp_lotepv.cd_auxiliar` MA/PX/UL...). Já `calcularPeriodosPlano` vira o MA no último dia do mês. Até o Fagner virar os lotes no ERP (MA pendente → PX, PX vira MA, demais avançam, mês novo no fim), toda conta por período sai **um mês adiantada**. Em 30/11/2026 isso pedia "descer R$ 1,44 mi" no orçamento.

**Why:** o usuário pediu (30/11) que a virada nunca mais seja impedimento: o bot detecta e simula sem tocar nos lotes, e quando a virada oficial acontece usa os dados reais, sem duplicar.

**How to apply:** o orçamento usa `src/services/viradaLotesService.js`, em que o voto da maioria dos lotes pelo mês da descrição decide o deslocamento. Se uma tela do app parecer um mês adiantada na virada, a suspeita é esta. As outras telas (tela principal, Visão Geral, capacidade) ainda NÃO simulam. Processo completo em `docs/orcamento-mp/processo.md`; ver também [[orcamento-painel-e-o-pai]] e [[rotina-orcamento-mp]].
