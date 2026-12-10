---
name: mv-geo3-usa-mesma-base-do-plano
description: "arquitetura real de mv_geo3 — view geo3 + materialized view + refresh a cada 2h, tudo mantido pelo projeto geo2; MG é par deliberado de MA, não bug"
metadata: 
  node_type: memory
  type: project
  originSessionId: f42b053f-1a3a-4184-a393-25242bfbaa65
  modified: 2026-11-13T11:55:01.741Z
---

A disponibilidade de venda não é um cálculo isolado dentro de `planodeproducao` —
é uma cadeia de 3 peças, só a última visível de dentro deste repo:

1. **`geo3`**: uma `VIEW` comum (não materializada) no Postgres do ERP, cuja
   definição SQL só existe versionada no projeto irmão `geo2`, não em
   `planodeproducao`. Soma `saldo_dep1/7 - pedidos_pendentes + OPs + lotes de
   plano` em três faixas (30/60/90 dias), reconstruindo a partir das mesmas
   fontes que o plano de produção usa (`pcp_lotepv.cd_auxiliar`, `vr_pcp_opi/opc`,
   `vr_ped_pedidoi`).
2. **`mv_geo3`**: `MATERIALIZED VIEW` que espelha `geo3` (snapshot, para
   consulta rápida). É essa que o `dashboard-disponibilidade/` do
   `planodeproducao` lê.
3. **Refresh**: `REFRESH MATERIALIZED VIEW mv_geo3` rodado a cada 2 horas por
   uma tarefa agendada do Windows (`schtasks`, nome `RefreshMvGeo3`/
   `Refresh_mv_geo3`) que executa `refresh_unico.py`, ambos dentro de
   `C:\Users\ce_lu\OneDrive\Documentos\geo2`. Ou seja, `mv_geo3` depende de um
   processo local rodando numa máquina Windows específica — se a tarefa parar
   (máquina desligada, tarefa removida), `mv_geo3` fica parada silenciosamente
   até alguém notar.

**`cd_auxiliar IN ('MA','MG')` é decisão deliberada da view, confirmada com o
PCP — não é lacuna nem bug**: a view sempre tratou `MA` e `MG` juntos como o
balde "disponível agora", desde a versão mais antiga encontrada
(`criar_mv_geovendas.sql`) até a atual (`geo3` em produção). Hoje existem só 2
lotes com esse código (`nr_lote=37641` "OUTLET ESTOQUE LOJA FORTALEZA -5
PECAS" e `nr_lote=35801` "ADERENTE"), ambos ativos, somando 287 produtos/41.366
peças. **Confirmado com o PCP em 2026-11-13**: faz sentido estar na `mv_geo3`
(é estoque real sendo oferecido) e faz sentido não estar no plano de produção
(`PERIODOS_PLANO` não inclui `'MG'`) porque não é produção de fato — não gera
OP. Caso encerrado, nenhuma ação necessária.

**As datas hardcoded na view não são um descuido** — pelo menos a de 60 dias:
`alterar_geo3_prazo_60.py` (em `geo2`) documenta que a trava
`CASE WHEN CURRENT_DATE <= '2026-11-29' THEN '2026-12-15' ELSE CURRENT_DATE+60
END` foi aplicada deliberadamente em 2026-11-03 (decisão comercial: só entrega
até 15/12 no fim de ano) e foi desenhada para se auto-desarmar em 30/11/2026
(depois disso volta sozinha para `CURRENT_DATE+60`). Existe até backup da
definição original (`geo3_baseline_2026-11-03.sql`) para rollback. **Ponto de
atenção real**: essa trava expira em breve e o próprio script comenta que "a
regra de fim de ano precisa ser rediscutida" — vale perguntar ao usuário se já
foi rediscutida. Já o corte de pronta-entrega em `2026-05-19` (OPs de
continuidade incluídas até essa data) não encontrei explicação em `geo2` —
esse sim pode valer confirmar se é proposital.

**Por quê isso importa**: antes de propor qualquer mudança na "escada de
disponibilidade" dentro de `planodeproducao`, ler primeiro o que já existe em
`geo2` (ver [[localizacao-projeto-geo2]]) — ele já resolveu/documentou boa
parte do que pareceria lacuna a quem olha só `planodeproducao`.
