---
name: sem-escrita-no-banco-sem-aprovacao
description: "Gravar no banco só em tabela criada por nós (app_*); tabela do ERP nunca; app_projecoes com backup e aprovação"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-11-25T13:09:02.207Z
---

Regra atualizada pelo usuário em 25/11/2026: **pode gravar dados no banco, contanto que
seja em tabela que nós criamos** (as `app_*` do projeto, ou uma nova que eu crie para o
trabalho). Tabela/view do ERP (`vr_*`, `pcp_*`, `prd_*`, o que vem do TOTVS) nunca.

Continua pedindo aprovação na hora, com backup em CSV antes:
- `app_projecoes` — alimenta o plano que o PCP usa para decidir produção real;
  `/api/projecao-permanentes/aplicar` é o único caminho de escrita de projeções.
- Qualquer coisa que saia para o TOTVS (lançamento via bot, F3/F5/F8 no Virtual Age).

**Why:** em 21/09 a regra era "nada sem aprovação"; em 25/11, trabalhando o orçamento de
MP com os bots, ele liberou escrita nas tabelas nossas para não travar o fluxo. O banco é
o de produção da fábrica, por isso o ERP segue intocável.

**How to apply:** criar tabela `app_*` nova e gravar nela é livre; mexer numa `app_*`
existente que outra tela/serviço lê, avisar o que muda. Backups ficam em `data/` fora dos
commits (`data/backup_projecoes_antes_*.csv`, `.claude/settings.local.json` também fora).
