---
name: classificacao-hoje-vs-hist-dproduto
description: "f_dic_prd_classificacao reflete status de HOJE; venda histórica precisa de hist_dproduto (ponto no tempo), não do status atual"
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-14T11:03:12.457Z
---

Qualquer relatório que soma venda histórica filtrando por "em linha" / "permanente" via `f_dic_prd_classificacao(cd_produto, 'DS', code)` está usando a classificação de HOJE do produto, não a classificação que ele tinha na época da venda. Isso sub-conta o histórico (SKUs que saíram de linha depois de vender bem ficam de fora), e o erro não é só nas datas sazonais óbvias (dia dos namorados, dia das mães) — foi medido em TODOS os meses de um ano, pior em fev/mar (12-14%) do que nas datas de presente (4-7%).

A correção correta é um join ponto-no-tempo contra `hist_dproduto` (`dt_inicio <= data_venda AND (dt_fim IS NULL OR dt_fim >= data_venda)`), SEMPRE pré-agregando a venda por `(idproduto, mes)` antes do join — o join linha-a-linha contra `mv_vendas_qtd` estoura o `statement_timeout` de 5min; pré-agregado primeiro, o `EXISTS` usa o índice `(cd_produto, dt_inicio)` e roda em segundos.

Já corrigido em `projecaoPermanentesService.js` (função `buscarVendasHistoricasPermanentes`, commit `9b04184`) e antes em edição limitada. **Ainda não auditado**: `producaoService.js`, `curvaAbcService.js`, `analises.js`, `ml.js`, `excessoMp.js`, `filtros.js` — todos usam `f_dic_prd_classificacao` e podem ter o mesmo viés sempre que cruzam com venda histórica (não quando classificam o estado atual de um SKU, aí `f_dic_prd_classificacao` está certo).

**Como aplicar**: antes de confiar em qualquer relatório novo que mistura "classificação" com "venda passada", perguntar se a classificação usada é a de hoje ou a da época. Ver também [[medir-campos-antes-de-formula]].
