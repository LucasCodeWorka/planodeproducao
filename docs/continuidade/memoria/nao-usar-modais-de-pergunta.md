---
name: nao-usar-modais-de-pergunta
description: "Não usar modais de múltipla escolha com este usuário — investigar, agir e perguntar em texto corrido"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-09-22T16:24:32.213Z
---

Não usar a ferramenta de pergunta de múltipla escolha (AskUserQuestion) com este usuário.
Investigar, decidir o que dá para decidir sozinho, e quando faltar informação perguntar em
uma linha de texto corrido.

**Why:** em 2026-09-22 ele rejeitou dois modais seguidos e respondeu *"cara ja fiz projeto
estamo como queria estivesse so vamos mexer no visao geral mesmo"*. Os modais custam um turno
inteiro e quebram o ritmo dele, que é rápido e direto. No primeiro caso eu perguntei sobre uma
limpeza que ele já tinha resolvido sozinho; no segundo, apresentei quatro opções quando ele só
queria que eu carregasse o contexto e esperasse a lista dele. Em ambos a pergunta era minha
insegurança, não falta real de informação.

**How to apply:** se a resposta dá para descobrir lendo código, medindo ou consultando o
banco, descobrir — não perguntar. Se for decisão de negócio que só ele pode tomar (por
exemplo: uma redução de projeção foi intencional ou foi falha de processo?), expor o achado
com números e fazer **uma** pergunta curta no fim da mensagem. Ele responde direto. Vale
junto com [[usuario-pcp-liebe]], que descreve o resto do estilo dele.
