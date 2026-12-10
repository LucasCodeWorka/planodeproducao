---
name: localizacao-projeto-geo2
description: "projeto irmão em C:\\Users\\ce_lu\\OneDrive\\Documentos\\geo2 — reposição de lojas, pipeline geo3/mv_geo3, integração TOTVS Moda de pedidos"
metadata: 
  node_type: memory
  type: reference
  originSessionId: f42b053f-1a3a-4184-a393-25242bfbaa65
  modified: 2026-11-13T11:51:25.990Z
---

`C:\Users\ce_lu\OneDrive\Documentos\geo2` é um repositório git **separado** de
`planodeproducao` (não é subpasta, não compartilha `.git`), no mesmo
computador do usuário. Antes de investigar qualquer coisa sobre disponibilidade
de venda (`mv_geo3`/`geo3`), reposição de lojas, ou pedidos TOTVS Moda, checar
esse projeto primeiro — ele provavelmente já tem a resposta ou o script.

Conteúdo principal:
- `README.md`: sistema de reposição permanente das lojas LIEBE (não é sobre o
  plano de produção fabril) — necessidade por loja/SKU, ruptura, "morte
  silenciosa" de SKU sem estoque.
- `TOTVS_PEDIDOS.md`: de-para completo para enviar pedido de reposição via API
  TOTVS Moda (`operationCode` por grupo de empresas, `representativeCode`,
  etc.).
- `geo3_prazo_60_fixo.sql`, `geo3_baseline_2026-11-03.sql`,
  `alterar_geo3_prazo_60.py`, `refresh_unico.py`: definição e manutenção da
  view `geo3`/`mv_geo3` (ver [[mv-geo3-usa-mesma-base-do-plano]]).
- `snapshot_geo3_promessa.py` + `geo3_promessa_2026-11-03.csv`: mecanismo já
  pronto de snapshot/comparação da disponibilidade prometida ao longo do
  tempo — reaproveitar esse padrão em vez de inventar um novo antes de
  comparar "promessa" entre datas.
- `backend/` (FastAPI) + `frontend/` (Next.js, porta 3000/3001): app de
  reposição completo, com telas de diagnóstico por produto, matriz de
  reposição, processo de reposição com sugestão e envio de pedido TOTVS.
- Scripts de análise de curva/pedido (`query_pedidos_curva_v1/v2.sql`,
  `mrp_analise.sql`) e de CMV (`refresh_cmv*.py/.bat`).

Existe também `reposicao-lojas/` como pasta irmã de `planodeproducao` (em
`Nova pasta (4)/reposicao-lojas`) que parece cobrir território semelhante
(reposição de lojas) — ainda não investigado se é versão antiga, duplicada ou
complementar ao `geo2`. Vale perguntar ao usuário antes de assumir que um
substitui o outro.
