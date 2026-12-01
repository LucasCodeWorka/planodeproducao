---
name: sucesso-na-tela-nao-prova-lugar-no-totvs
description: Aviso de sucesso de tela TOTVS não prova que gravou no lugar certo; conferir pelo espelho (vr_fcp_planoctai etc.) antes de seguir para a próxima etapa
metadata:
  node_type: memory
  type: feedback
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-11-26T00:29:23.737Z
---

Em 25/11/2026 o vinculador do FCPFM043 marcou 143 despesas como CONFIRMADO (aviso de
sucesso visto na tela), mas 118 caíram na **raiz** do plano 500 (nr_nivel 1, sem pai, sem
CC), não sob "PCP / CC 506" (nr_seqplanoctai 26081). Causa: eu afrouxei a checagem do pai
para aceitar "Sequência" vazia; vazio = nada selecionado = TOTVS inclui na raiz. O
lançador do FCPFM017 depois travou nelas ("consulta não carregou": a grade mostra a
despesa solta, sem a linha "PCP / CC: 506").

**Why:** mesmo padrão do CMPFM045 ([[cmpfm045-despesa-item-pedido]]): a tela diz OK e o
dado não está onde precisa. O roteiro da noite confiou no `--vinculadas` (resultado do bot)
em vez do espelho.

**How to apply:** depois de qualquer lote em tela, conferir no espelho o LUGAR (pai, CC,
nível), não só a existência. No FCPFM043, pai válido é só a sequência 26081. Não usar
resultado de bot como substituto do espelho; se o espelho atrasar, esperar.
