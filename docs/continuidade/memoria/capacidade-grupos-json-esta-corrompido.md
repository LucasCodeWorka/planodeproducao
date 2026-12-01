---
name: capacidade-grupos-json-esta-corrompido
description: "capacidade_diaria em data/capacidade_grupos.json traz código de referência, não minutos"
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-27T18:58:22.745Z
---

`data/capacidade_grupos.json` tem **código de referência de produto** no campo
`capacidade_diaria`. Os 19 grupos somam 7.671.414 "min/dia" contra **55.433 medidos no ERP**
(`/api/capacidade/real`, minutos trabalhados ÷ dias com movimento — a mesma base da Visão
Geral, e igual ao `capacidadeDiaria` do `dias-resumo`).

Valores como 136122, 303603, 501753 e 701748 são referências de produto; 701708, 123606 e
123019 apareceram no plano de fevereiro/2027. As quatro OFICINAs têm 701748/701748/701748/701705
— oficinas diferentes não têm capacidade idêntica, mas referências vizinhas numa listagem têm.

**Why:** o total passava despercebido porque quem consumia normalizava a soma; o que saía
errado era a **proporção entre grupos**. No orçamento por capacidade, MOTIVAÇÃO recebia 1/5 do
que aguenta e PAULO BRUNO o dobro — o plano ia para a oficina errada. Pior: `03 - EXCELENCIA
SU BASICO` não produz há 3 meses mas mantinha peso no cadastro, puxando carga de 24 referências
de sutiã; com orçamento zero, a conta proporcional travava em zero e nenhuma peça subia.

**How to apply:** nunca usar `capacidade_diaria` do arquivo para peso ou rateio entre grupos —
usar a medida de `/api/capacidade/real`. O arquivo só serve de fallback quando a rota não
responde. Em 27/10/2026 a tela de Sugestão de Plano passou a usar a medida; outras telas podem
continuar no cadastro, então conferir antes de confiar. Ver [[disco-do-render-e-efemero]].
