# Plano de Produção: projeções, capacidade, sugestão de plano e orçamento de matéria-prima

Branch publicada no Render: **`master`**.

## Rodar e testar

```
npm ci && npm test && npm start          # API
cd frontend && npm install && npm run dev  # telas
```

## Onde está cada coisa

| Pasta ou arquivo | O que tem |
|---|---|
| `src/routes/` | as APIs |
| `src/services/` | cálculos e cache |
| `frontend/app/` | telas em Next.js |
| `.agents/` | agente do orçamento; também gera arquivos aqui |

## Cuidados

- **Publica a `master`.** O serviço no ar lê o espelho `LucasCodeWorka/planodeproducao`: só muda quando o espelho é atualizado.
- Leia também `AGENTS.md`.
- **Login:** é pelo Liebe Hub. `src/liebe-hub*` é cópia do `Liebe_Hub/sdk`: mude lá, não aqui.
- **Conexões:** o banco aceita 97 para todos os sites juntos. O teto daqui é 10 e muda por `DB_POOL_MAX`. Não aumente sem conferir quantas estão em uso.
- **Erros:** `src/erro-seguro.js` tira a mensagem técnica da resposta e põe um código. Para achar a causa, procure `[erro CÓDIGO]` no log do Render.

## Regras

- Português na tela, no código e nos commits. Telas simples.
- O banco é o da empresa: só leitura, salvo as tabelas do próprio sistema.
- Senha e chave só em variável de ambiente. Nunca no Git, em mensagem ou em log.
- Push na branch publicada atualiza o site no ar: só com autorização do Pedro.
- Nunca use `LIEBE_HUB_OBRIGATORIO=0` para contornar erro de permissão: em 14/12/2026 isso deixou o LancHR aberto.
