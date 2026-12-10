---
name: cmpfm045-despesa-item-pedido
description: "CMPFM045 (despesa do item de pedido): o Confirmar não grava no ERP e a troca vale para o grupo inteiro do pedido — não automatizar sem resolver isso"
metadata:
  node_type: memory
  type: project
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-11-25T21:23:20.255Z
---

Caminho da tela: CMPFM020 (número + Tab) → Item... → CMPFM021 → clicar na célula do
TAMANHO na grade → Rateio despesa... → CMPFM045 (Manutenção de Despesa de Item de Pedido
de Compra).

Descoberto em 25/11/2026, rodando o bot no pedido 19509:
- O **Confirmar do CMPFM045 não grava no ERP**: a mudança fica só na sessão aberta (reabrir
  o rateio mostra o valor novo), e ao fechar o pedido tudo volta. Os "pilotos" de 19156 e
  19608 pareciam gravados e não estavam — conferir SEMPRE fechando e reabrindo o pedido, ou
  pelo banco depois da sincronização, nunca reabrindo o rateio na mesma sessão.
- A **troca vale para o grupo inteiro do pedido** (todas as cores e tamanhos do grupo), não
  só para o produto: depois de trocar um elástico, outro de outra cor já mostrava a despesa
  nova. Uma despesa por MP+cor (o cadastro do orçamento) não cabe nessa tela num pedido com
  várias cores no mesmo grupo.
- A cópia `vr_cmp_pedidoidesp` no banco não reflete na hora (às 18h ainda não tinha nada do dia).

**Why:** o roteiro da noite marcou itens como CONFIRMADO sem nada ter persistido; parei antes
de dano. **How to apply:** antes de qualquer lote de pedidos, descobrir com o PCP como salvar
(F3 no CMPFM021?) e se há como ratear por cor ("Somente cor solicitada", rateio da capa no
CMPFM020). Bot: `.agents/totvs_agent_minimo/scripts/trocar_despesa_itens_cmpfm045.py`.
