---
name: orcamento-painel-e-o-pai
description: Norte do orçamento MP: o painel /orcamento-mp é a fonte; despesas vêm dele e o FCPFM017 tem que bater 100% com ele — diferença é inaceitável
metadata:
  type: feedback
---

Regra do usuário (27/11/2026), "sempre nosso norte":
1. A lista de despesas é buscada SEMPRE do painel (/orcamento-mp, lib `orcamentoMp.ts`).
   MP do painel sem despesa → criar (FCPFM003) e relacionar (app_mp_despesa + FCPFM043 em
   PCP/CC 506 sob 26081).
2. Com tudo criado, o valor no TOTVS (FCPFM017, plano 500/orçamento 1) tem que bater 100%
   com o painel, despesa × mês. Se o painel estiver errado, os dois estão errados — mas
   ficarem diferentes é inaceitável. Despesa no plano que o painel não usa = orçado 0.

**Why:** ele percebeu que eu reportava "concluído" quando só uma etapa (lançar célula vazia)
tinha terminado, com 808 células divergentes e 41 despesas sobrando. Isso faz parecer que o
processo acabou.

**How to apply:** nunca chamar o orçamento de pronto/concluído enquanto houver divergência
painel × espelho. Todo status termina com o placar de paridade (lista: faltam X; valores:
Y células diferentes, R$ subir/descer; extras com valor). "Etapa concluída" ≠ "processo
concluído". A conferência é no espelho (ver [[espelho-sincroniza-no-minuto-45]],
[[sucesso-na-tela-nao-prova-lugar-no-totvs]]).
