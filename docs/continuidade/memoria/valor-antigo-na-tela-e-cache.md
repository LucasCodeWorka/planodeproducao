---
name: valor-antigo-na-tela-e-cache
description: "Se a gravação foi confirmada e a tela mostra o valor antigo, dizer 'é cache' de cara"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-28T13:10:33.253Z
---

Quando uma gravação já foi confirmada e o usuário manda print com o valor ANTIGO, a resposta
imediata é: "já gravamos, a API está com o valor novo, isso é cache do navegador — Ctrl+Shift+R".
Não abrir investigação.

**Why:** o usuário pediu explicitamente para eu avisar nessa situação em vez de sair medindo,
para não gastar token refazendo o que já está conferido. Em 28/10/2026 a projeção de mar/2027
já estava gravada (168.092) e eu fui conferir endpoint por endpoint antes de dizer o óbvio.

**How to apply:** antes de investigar "número não bate", checar se EU mesmo gravei esse número
nesta sessão. Se gravei e a API confirma, é cache — dizer isso em uma linha. Só investigar se o
usuário voltar dizendo que recarregou e continua errado. Vale também para o inverso: nunca
afirmar que algo está salvo sem ter visto a confirmação do script ou a leitura da API.
