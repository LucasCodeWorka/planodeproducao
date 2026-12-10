---
name: sem-teste-de-navegador
description: Não usar automação de navegador para testar as telas — o usuário validou visualmente por conta própria
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 6b446f95-4465-4d2e-8f17-1e34b3c2edda
  modified: 2026-09-21T19:47:57.722Z
---

Não abrir navegador automatizado (Playwright/chromium) para validar as telas. A
verificação fica nos checks estáticos e o julgamento visual é do usuário.

**Why:** instrução dada pelo usuário em sessão anterior e mantida desde então. O usuário
tem o painel aberto na frente dele e valida na hora; automação de navegador aqui só
consome tempo e atrapalha.

**How to apply:** verificar com `npx tsc --noEmit`, grep de referências órfãs, medição de
endpoints com `curl` e leitura dos logs de dev. Para conferir que uma mudança de UI chegou
de fato ao ar, dá para inspecionar o HTML servido (`curl -s localhost:3000/ | grep ...`)
sem abrir navegador. Depois, entregar o que mudou e pedir que ele olhe — e dizer
explicitamente o que pode ter ficado feio, para ele conferir de propósito.
Cuidado com o falso positivo descrito em [[http-200-nao-prova-pagina-viva]].
