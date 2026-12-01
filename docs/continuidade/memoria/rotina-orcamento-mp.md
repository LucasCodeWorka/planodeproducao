---
name: rotina-orcamento-mp
description: Orçamento MP virou manutenção contínua — rotina semanal agendada compara painel × TOTVS; paridade roda só após validação
metadata:
  node_type: memory
  type: project
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-12-01T16:49:47.102Z
---

Desde 30/11/2026 o orçamento no TOTVS é mantido assim, sem recadastro:
- `scripts/rotina-orcamento-mp.mjs` (agendada no Windows, segunda 07:00, tarefa "Liebe - Orcamento MP x TOTVS") faz recálculo, comparação, `divergencias.csv` por componente/despesa/competência e lote de paridade.
- O histórico fica em `app_orcamento_rotina` (tabela nossa).
- Ela não grava no TOTVS.
- Depois de validar, `noite_paridade.py --rotina <pasta>` segue os componentes em ordem: FCPFM003 → FCPFM043 → FCPFM017 (`--ajustar`).

**Why:** o usuário cansou de recomeçar o processo a cada divergência. Pediu componente a componente, pendências registradas e manutenção semanal para não acumular no fechamento.

**How to apply:** antes de propor qualquer passo do orçamento, rode/leia a última rotina (`data/rotina-orcamento/*/resumo.md`) em vez de recalcular à mão. Impedimentos ficam em `docs/orcamento-mp/processo.md`. Ver [[virada-mensal-dos-lotes]], [[orcamento-painel-e-o-pai]], [[espelho-sincroniza-no-minuto-45]].

Rotina usa `--matriz-fresca` desde 01/12/2026: com o cache da matriz, a rotina das 11:38 leu lotes virados contra plano velho e saiu um mês atrasada. Estado atual e regras para o Codex em `AGENTS.md` (raiz).
