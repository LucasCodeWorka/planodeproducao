---
name: espelho-sincroniza-no-minuto-45
description: O espelho do ERP (vr_fcp_*, Postgres) atualiza no minuto 45 de cada hora, não "45 min depois"
metadata:
  type: reference
---

O usuário confirmou em 27/11/2026: a sincronização do espelho roda **no minuto :45 de cada
hora**. Em 26/11, movimentos feitos às 17:01–17:09 apareceram só entre 17:41 e 17:55.

Medido em 27/11: a rodada começa no :45 mas os dados só ficam visíveis uns 10–15 min
depois (gravado até 08:37 → ausente às 08:53, presente às 09:02; às 09:50 ainda nada).

**How to apply:** depois de gravar algo no TOTVS, conferir no espelho a partir de HH:50
(minuto 45 + folga). Não ficar consultando a cada minuto nem dizer "uns 45 minutos". Em
roteiros que esperam o espelho, agendar a checagem para o próximo :50. Ver
[[sucesso-na-tela-nao-prova-lugar-no-totvs]].
