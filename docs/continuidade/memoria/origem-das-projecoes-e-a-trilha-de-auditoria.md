---
name: origem-das-projecoes-e-a-trilha-de-auditoria
description: A coluna app_projecoes.origem é a trilha que explica anomalia de projeção — sempre agrupar por ela antes de culpar fórmula
metadata: 
  node_type: memory
  type: project
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-09-22T16:24:42.918Z
---

Ao investigar projeção estranha, agrupar `app_projecoes` por `(ano, mes, origem)` **antes** de
suspeitar de fórmula. Cada rodada de gravação carimba uma origem própria e datada, então essa
coluna reconstrói a procedência de cada número.

**Why:** em 2026-09-22 o plano de janeiro/2027 (período QU) saiu em 77.046 peças e parecia
baixo demais. A fórmula estava certa. O agrupamento por origem mostrou que **dezembro/2026 era
o único mês de 2026 sem a camada `API`**, dominado por `CAIRO_REDUCAO_20260917`, com média de
44,9 peças/SKU contra 65,9 de novembro e 99,6 de janeiro — nos mesmos SKUs, janeiro projetava
2,2× dezembro. Dezembro subdimensionado infla o estoque que chega em janeiro e derruba a
necessidade calculada, porque o plano é o que falta depois de descontar o disponível
acumulado.

**How to apply:** origens já vistas — `API`, `IMPORT`, `PROJECAO_REP`, `CAIRO_REDUCAO_<data>`,
`MESES_VIVOS_<data>`, `PISO_MEDIA_<data>`, `AJUSTE_*`. Um mês com conjunto de origens diferente
dos vizinhos é suspeito. Ao regravar, sempre carimbar origem nova e datada, senão a trilha se
perde — e respeitar [[sem-escrita-no-banco-sem-aprovacao]]. Diferença entre total e média por
SKU importa: linha faltando e valor baixo têm causas diferentes, então contar SKUs e medir a
média, não só somar.
