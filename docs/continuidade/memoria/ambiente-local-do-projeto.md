---
name: ambiente-local-do-projeto
description: "Portas, logs e regras de reinício do backend e do frontend deste projeto"
metadata: 
  node_type: memory
  type: project
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-10-07T18:44:25.211Z
---

Runbook do ambiente local (verificado em 2026-09-21):

- **Frontend** Next.js 14 na porta 3000 (`npm run dev` em `frontend/`).
  `frontend/.env.local` aponta `NEXT_PUBLIC_API_URL=http://127.0.0.1:8000`, ou seja, o
  localhost:3000 consome o backend local.
- **Backend** Express na porta 8000. Em 2026-10-07 estava rodando **com `node --watch src/index.js`**
  (processo pai supervisiona o filho que ouve a porta), então alteração em arquivo do backend
  recarrega sozinha — não precisa matar processo. Já rodou sem `--watch` antes: confirmar a
  linha de comando do pai (`Get-CimInstance Win32_Process`) antes de concluir que precisa reiniciar.
- **Logs vivos na raiz do projeto**, e são a melhor evidência em qualquer diagnóstico:
  `frontend.dev.log`, `frontend.dev.err.log`, `backend.dev.log`, `backend.dev.err.log`.
- **Login da API:** `POST /api/admin/login` com `{"password": <ADMIN_PASSWORD do .env>}`.
  O token devolvido é a própria senha, usada como `Authorization: Bearer`.

Cuidados aprendidos na prática:

- Já existiu **backend duplicado** — um `node --watch src/index.js` antigo brigando por
  porta com um `node src/index.js` novo, gerando `EADDRINUSE` em loop. Antes de matar
  qualquer processo, mapear a árvore (`Get-CimInstance Win32_Process`) e confirmar o PID
  que ouve a porta, para não derrubar o serviço errado.
- Reinício só pelo caminho rastreado (Bash com `run_in_background`). `Start-Process` já
  falhou em silêncio aqui, e um `Remove-Item` bloqueado por proteção de caminho abortou o
  comando inteiro sem deixar claro.
- Nunca buildar com o dev de pé: [[nunca-rodar-next-build-com-dev-server]].
