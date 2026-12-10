---
name: dias-disponiveis-do-mes-corrente
description: "capacidade_dias.json é manual e envelhece — o mês corrente precisa dos dias úteis reais, senão a ocupação sai folgada demais"
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-22T13:02:36.975Z
---

O arquivo `data/capacidade_dias.json` guarda os dias de fábrica por mês e é mantido **à mão** pela operação. O mês corrente nele não rola sozinho com o calendário: em 20/10/2026 ele dizia 12 dias restantes de outubro quando faltavam 8; em 22/10 continuava 12 quando faltavam 7.

**Why:** esse número é o denominador da ocupação. Com ele desatualizado, a fábrica parece mais folgada do que está — outubro aparecia em 157% quando o real era 270%, e o acumulado até janeiro aparecia em 84,4% quando era 90,8%. A distorção cresce todo dia que passa dentro do mês.

**How to apply:** antes de afirmar qualquer ocupação, conferir se o mês corrente no `capacidade_dias.json` bate com os dias úteis que de fato faltam. A venda já foi desacoplada disso (o mês corrente da Visão Geral usa ritmo medido em dia de calendário, commit `ec80235`), mas o lado da **capacidade** ainda depende do arquivo. Ver também [[capacidade-sempre-acumulada]].
