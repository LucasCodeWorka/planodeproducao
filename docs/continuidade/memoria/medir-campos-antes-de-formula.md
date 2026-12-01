---
name: medir-campos-antes-de-formula
description: Nesta base os nomes de campo enganam — medir contra o banco antes de propor qualquer fórmula
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 1fb3eaaa-51fb-4a6e-bf6d-f195b8c29195
  modified: 2026-09-30T16:07:03.056Z
---

Antes de escrever ou mudar qualquer fórmula de estoque/plano neste projeto, **medir cada campo
contra o banco e conferir contra um número que o usuário já conhece**. Não confiar no nome da
coluna nem em conclusão de sessão anterior.

**Why:** em 2026-09-30 propus três fórmulas erradas seguidas porque assumi a semântica pelo nome.
Medindo, descobri que `estoque_disponivel` = `estoque_atual + em_processo` (não é líquido de
pendente, como eu e o bot da issue #12 tínhamos concluído), e que `plano.ma/px/ul/qt` da matriz é
o **restante** (`qt_lote − qt_gerouop`), não o plano cheio. O usuário reagiu com *"vc ta viajando
vc tem todas as regras e sinceramente vc acha que os valores estão corretos? passam longe"*.
Quando finalmente medi, três âncoras bateram na casa do dígito com a planilha dele (estoque
364.623, processo 139.771, plano original 383.871), e a conversa destravou na hora.

**How to apply:** rodar um script no scratchpad que soma os campos da API e compara com os
números que ele cita. Para semântica de campo, ir ao `src/services/producaoService.js` ou ao
catálogo (`information_schema.columns`) — foi assim que apareceram `dt_preventrega` e
`dt_prevbaixa`, que ninguém lia e que resolveram a projeção. Ele responde muito melhor a uma
tabela de números medidos do que a explicação de raciocínio. Vale junto com
[[usuario-pcp-liebe]] e [[origem-das-projecoes-e-a-trilha-de-auditoria]].
