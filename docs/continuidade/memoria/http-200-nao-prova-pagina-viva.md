---
name: http-200-nao-prova-pagina-viva
description: "Quando o usuário diz que a tela não carrega, conferir os chunks JS no log do dev, não só o status do GET /"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-09-21T19:47:44.318Z
---

"Responde 200" não é o mesmo que "funciona". Ao diagnosticar tela que não carrega,
conferir o status de `/_next/static/chunks/*` no `frontend.dev.log`, não apenas o
`GET /`.

**Why:** em 2026-09-21 o usuário relatou a tela parada em "Carregando dados...". Eu medi
`GET /` → 200 em 0,06s, o backend → 200, produção → 200, e concluí que estava tudo
saudável. Estava errado: o HTML era servido normalmente, mas os bundles de JavaScript
davam 404, então a página nunca hidratava e jamais chegava a pedir dado algum. A pista
estava no log do dev desde o começo e eu passei por cima dela. Diagnóstico raso custou
cerca de 40 minutos de aplicação fora do ar.

**How to apply:** a evidência decisiva é `tail frontend.dev.log` procurando linhas
`GET /_next/static/chunks/... 404`. Sintoma característico: HTML 200 + chunks 404 =
página morta, não página lenta. Distinguir isso de lentidão real, onde as chamadas de API
aparecem e demoram. Causa mais provável dos chunks 404 neste projeto:
[[nunca-rodar-next-build-com-dev-server]].
