---
name: validar-por-ordem-de-grandeza
description: "Conferir todo número contra uma conta macro antes de apresentar — é assim que o usuário valida, e foi assim que ele pegou dois erros meus"
metadata: 
  node_type: memory
  type: feedback
  originSessionId: f605fefc-5f53-4795-b211-e7685802a1b5
  modified: 2026-10-08T13:52:53.717Z
---

Antes de apresentar qualquer número calculado, fazer a conta macro de guardanapo e ver se
fecha. O usuário faz exatamente isso: em 2026-10-07 ele conferiu dias de produção com
"~8 mil peças/dia" (141.040 pcs → 17,63 dias) e derrubou dois diagnósticos meus que estavam
errados.

**Why:** nessa sessão eu errei duas vezes por afirmar sem medir — conclui que não existia
projeção de 2027 lendo CSVs velhos de `data/` (ver [[projecoes-sem-ano]]), e acusei a tela de
Capacidade de contar o em-processo em dobro por ter lido o `cargaMA` da estrutura errada. Nos
dois casos a conta macro teria mostrado o furo na hora. O número certo só apareceu quando
bati contra um valor conhecido da tela dele (57.889 de capacidade diária, 14,8 dias em nov).

**How to apply:** quando o cálculo tem um equivalente já exibido em alguma tela do projeto,
reproduzir esse valor **exato** é o teste de aceite — não "a ordem de grandeza bate". Se não
fechar, a diferença tem explicação nomeável (população diferente, simulação aplicada,
item faltando na soma); enquanto não souber qual é, dizer que não sabe em vez de teorizar.
Relacionado: [[medir-campos-antes-de-formula]], [[usuario-pcp-liebe]]
