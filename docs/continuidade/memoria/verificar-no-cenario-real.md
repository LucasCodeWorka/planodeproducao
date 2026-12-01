---
name: verificar-no-cenario-real
description: "mostrar o antes/depois de uma correção sempre nos parâmetros que o usuário realmente usa (cenário de crescimento ativo), nunca num baseline neutro que coincide com o valor antigo"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-14T11:03:20.253Z
---

Ao verificar o efeito de uma correção numa projeção, rodar a comparação no valor-baseline (ex.: cenário de crescimento = 0%) pode ser tecnicamente correto mas é enganoso: com 0% de crescimento a projeção nova é numericamente igual ao histórico bruto, então parece que "nada mudou" mesmo quando mudou. O usuário pegou isso na hora ("nao entendi vc nao mexeu nada em 2027").

**Por quê**: o usuário quer ver o efeito real na tela que ele usa (cenário de crescimento ativo, ex. 10%), não uma prova matemática abstrata.

**Como aplicar**: ao validar qualquer fix numa projeção com cenários/toggles, sempre mostrar a tabela antes/depois usando os MESMOS parâmetros que estão selecionados na tela real (salvar um fixture do estado "antes" se precisar comparar), nunca o caso degenerado que mascara a diferença. Ver também [[validar-por-ordem-de-grandeza]].
