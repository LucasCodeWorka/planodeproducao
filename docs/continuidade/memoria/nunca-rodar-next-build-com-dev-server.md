---
name: nunca-rodar-next-build-com-dev-server
description: "Nunca rodar `next build` enquanto o `next dev` estiver de pé — corrompe o .next e derruba a aplicação"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-09-21T19:47:35.910Z
---

Nunca rodar `npx next build` com o dev server (`npm run dev`) em execução. Para validar
mudanças no frontend, usar `npx tsc --noEmit`, que não encosta no `.next`.

**Why:** os dois processos disputam a mesma pasta `frontend/.next`. Em 2026-09-21 rodei
`next build` com o dev vivo; o build morreu com `EPERM` no `.next/trace` e deixou o cache
do webpack pela metade (arquivos terminando em `.pack.gz_`, que é o nome temporário de um
pack nunca finalizado). O resultado foi pior do que um erro visível: o HTML continuou
respondendo 200, mas `/_next/static/chunks/main-app.js` e `app-pages-internals.js`
passaram a dar 404. Sem esses bundles o React não hidrata, então a tela travou em
"Carregando dados..." indefinidamente — e ficou assim por cerca de 40 minutos até eu
achar a causa. Ver [[http-200-nao-prova-pagina-viva]].

**How to apply:** verificação normal = `npx tsc --noEmit`. Se for mesmo necessário validar
o build de produção, parar o dev server antes ou buildar em cópia separada do repositório.
Conserto quando já aconteceu: matar só os processos do frontend, `rm -rf frontend/.next`,
e subir `npm run dev` de novo — o boot limpo leva ~28s e a primeira compilação ~70s, o que
é normal e não deve ser confundido com nova falha. Detalhes do ambiente em
[[ambiente-local-do-projeto]].
