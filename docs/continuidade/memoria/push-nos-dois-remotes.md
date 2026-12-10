---
name: push-nos-dois-remotes
description: "push" neste projeto significa os dois remotes, e a confirmação é via git ls-remote
metadata:
  type: project
---

Quando o usuário pede "push" (ou "push nos gits"), significa **os dois remotes**:
`origin` (SSH, LIEBEGIT/plano_producao) e `lucas` (HTTPS, LucasCodeWorka/planodeproducao),
ambos no branch `master`.

**Why:** são dois repositórios espelhados e o usuário acompanha os dois. Confirmar o push
pela saída do comando não basta — vale consultar os remotes diretamente com
`git ls-remote`, porque o cache local de refs pode mostrar um estado que não é o do
servidor.

"Publica" também quer dizer push — e o que vale para publicar é o **lucas** (30/11/2026:
"tem que ir para git do lucas"). Mandar para os dois no mesmo passo, nunca só o origin.

**How to apply:** commitar só quando pedido. Excluir sempre dos commits
`.claude/settings.local.json` e os CSVs `data/backup_projecoes_antes_*.csv` (ver
[[sem-escrita-no-banco-sem-aprovacao]]). Depois do push, conferir que
`git rev-parse HEAD`, `git ls-remote origin master` e `git ls-remote lucas master`
apontam para o mesmo commit. Mensagens de commit em português, no estilo do repositório
(`fix:`, `feat:`, `perf:`), sem acentos no assunto.
