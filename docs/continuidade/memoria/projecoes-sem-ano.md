---
name: projecoes-sem-ano
description: O mapa de projeções do /api/projecoes é indexado só por mês (1-12); o ano é descartado e o resultado depende de quais anos têm linha
metadata: 
  node_type: memory
  type: project
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-07T17:24:48.235Z
---

O mapa de projeções que o frontend consome tem apenas 12 chaves (`"1"`..`"12"`): o `ano` é
lido no SELECT e descartado em `src/services/projecoesService.js`
(`data[id][String(row.mes)] = ...`). `src/routes/projecoes.js` busca `[anoAtual, anoAtual+1]`
com `ORDER BY idproduto, ano, mes` — então, para um mesmo número de mês, **o ano maior
sobrescreve o menor**.

Consequência: qual ano cada mês representa depende de quais anos têm linha em
`app_projecoes`. Hoje isso funciona por coincidência da distribuição dos dados (2027 cobrindo
os meses do começo do ano, 2026 o resto). Fica frágil: no dia em que 2027 ganhar out/nov/dez,
esses meses viram 2027 em silêncio, sem erro nenhum.

**Why:** o frontend não tem ano em lugar nenhum — `mesesDoPlano()` devolve número de mês puro
(1-12) e `calcularDisp()` caminha 6 meses pra frente atravessando a virada de ano lendo
`proj[String(mes)]`. Não há como distinguir jan/2027 de jan/2026.

**How to apply:** desconfiar deste mapa em qualquer cálculo que atravesse dezembro, e **medir
antes de afirmar** — em 2026-10-07 eu conclui "só existe 2026" a partir dos CSVs em `data/`
(de 18/09) e errei: `visao-geral-2/page.tsx` registra que jan-jun/2027 foi carregado em
30/09, depois daqueles backups. Os arquivos de `data/` são fotografias velhas, não o estado
do banco. Correção real exige indexar por `ano-mês` e fazer os períodos carregarem o ano.

Relacionado: [[medir-campos-antes-de-formula]], [[origem-das-projecoes-e-a-trilha-de-auditoria]]
