---
name: capacidade-sempre-acumulada
description: "ocupação e capacidade se leem SEMPRE no acumulado, nunca mês a mês — o que não cabe num mês transborda para o seguinte"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-22T13:02:26.415Z
---

Capacidade e ocupação têm que ser calculadas e lidas **sempre no acumulado**, nunca isoladas por mês.

**Why:** a carga que não cabe num mês não evapora — ela transborda para o mês seguinte. Outubro/2026 chegou a 270% (18,9 dias de trabalho para 7 dias de calendário): quase 12 dias de carga que fisicamente não cabem e vão para novembro de qualquer jeito. Ler novembro isolado como "38% de ocupação" é uma mentira: ele já nasce com o transbordo de outubro em cima. Só o acumulado (soma dos dias necessários contra a soma dos dias disponíveis) responde a pergunta real, que é "a fábrica dá conta do horizonte inteiro".

**How to apply:** em qualquer análise de ocupação, plano ou capacidade, comparar `soma(dias necessários)` contra `soma(dias disponíveis)` do período acumulado, e apresentar o número do mês isolado apenas como detalhe de diagnóstico — nunca como a leitura principal. O `dias-resumo` já devolve `diasAcumulado` pronto. Ver também [[dias-disponiveis-do-mes-corrente]].
