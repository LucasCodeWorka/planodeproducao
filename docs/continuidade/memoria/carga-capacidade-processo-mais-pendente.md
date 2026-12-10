---
name: carga-capacidade-processo-mais-pendente
description: Carga da capacidade = processo (OP aberta) + plano PENDENTE de cada mês (lote − gerou OP); nunca o lote cheio. Usuário já explicou muitas vezes
metadata:
  node_type: memory
  type: feedback
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-11-25T19:53:05.111Z
---

A capacidade tem de ser o REAL: a carga parte do PROCESSO (o que já virou OP e está em
produção), depois o plano PENDENTE de nov, o pendente de dez, o pendente de jan e assim
por diante. O processo é uma COLUNA PRÓPRIA no início e é consumido primeiro (vai ser
executado antes de janeiro começar) — não se espalha pelo mês do lote: jan/27 carrega só
o pendente dele, 122.200. Pendente = lote do mês − o que já gerou OP (o "plano" da matriz é exatamente
isso). Até onde há lote lançado (em 25/11/2026: até jun/27) é tudo dado real do ERP;
simulação só preenche mês sem lote.

Nunca usar o LOTE CHEIO como carga: a parte dele que já virou OP está dentro do processo e
contaria duas vezes (jan/27: lote 140.300, OP 18.100, pendente 122.200).

**Why:** em 25/11/2026 a Projeção x Capacidade mostrava "Plano" = lote cheio (144.287 em
jan com a Move) e o laboratório usava uma simulação de 05/11 por cima dos lotes reais; o
usuário disse "já te expliquei essa lógica para um caralho" e "estou cansado de explicar".

**How to apply:** em qualquer tela/rota de capacidade, conferir que a carga é
processo + pendente por mês, que o processo entra uma vez só, e que o rótulo "Plano" não é
o lote lançado. Ver [[capacidade-sempre-acumulada]] e [[capacidade-em-pecas-vem-do-medido]].
