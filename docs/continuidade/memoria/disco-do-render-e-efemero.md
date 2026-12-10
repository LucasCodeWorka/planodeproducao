---
name: disco-do-render-e-efemero
description: Config salva em data/*.json some a cada deploy no Render; só o banco persiste
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-27T18:58:10.207Z
---

O `render.yaml` deste projeto **não declara disco persistente**. Qualquer rota que grave em
`data/*.json` perde o conteúdo no deploy seguinte, voltando para a versão commitada.

Em 27/10/2026 isto foi corrigido para `capacidade/grupos` e `capacidade/dias` (passaram para
`app_capacidade_grupos` e `app_capacidade_dias`), juntando-se a `capacidade/grupo-refs`, que já
estava no banco. **A mudança não foi commitada nem deployada** — ver
`TAREFA_CAPACIDADE_PERSISTENCIA.md` na raiz do repositório.

**Why:** o Fagner reportou "o painel perdeu as informações que subi", e dois sintomas que
pareciam bugs independentes eram o mesmo problema: `capacidade_dias.json` dizendo que outubro
tinha 12 dias úteis (quando restavam 4) e `capacidade_grupos.json` com código de referência de
produto no lugar de minutos — ambos são o arquivo commitado voltando.

**How to apply:** antes de debugar "config que não salva" ou "número que voltou ao antigo"
neste projeto, verificar se a rota grava em arquivo ou no banco. Se for arquivo, o dado está
condenado. Ao migrar, decidir conscientemente se semeia o banco com o arquivo: para capacidade
por grupo foi decidido NÃO semear, porque o arquivo commitado está corrompido e semear tornaria
o lixo permanente. Ver [[capacidade-grupos-json-esta-corrompido]].
