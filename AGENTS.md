# AGENTS.md — instruções para agentes (Codex, Claude) neste projeto

Plano de produção e orçamento de MP da Liebe Lingerie. Backend Node/Express em `src/` (porta
8000), frontend Next.js em `frontend/` (porta 3001; a 3000 é de outro projeto). Robôs do TOTVS
em `.agents/totvs_agent_minimo/` (Python, clicam por coordenada de tela).

Responda e escreva em **português**. O usuário é o PCP da Liebe: espera número medido, não
teoria, e mudança reversível.

## Regras que não se quebram

- **Banco**: escrever só em tabelas nossas (`app_*`). Tabelas do ERP (`vr_*`, `pcp_*`, `prd_*`…)
  são **só leitura**. `app_projecoes` e qualquer gravação no **TOTVS** exigem aprovação do usuário.
- **Nunca** rodar `next build` com o dev server de pé (corrompe o `.next`). Validar com
  `cd frontend && npx tsc --noEmit -p .` e `node -e "require('./src/routes/<rota>.js')"`.
- **Sem teste de navegador**: validação estática; o olho na tela é do usuário.
- **Git**: commitar só quando pedido. "Publicar"/"push" = **os dois remotes**:
  `git push origin HEAD:master HEAD:main` e `git push lucas HEAD:master HEAD:main` (o Render
  publica pelo **main**), conferidos com `git ls-remote origin main master` /
  `git ls-remote lucas main master`. Nunca commitar `.env`,
  `.claude/settings.local.json` nem `data/backup_projecoes_antes_*.csv`.
- **Não usar modais de pergunta**: investigar e agir; perguntar em texto, uma coisa por vez.
- **TOTVS**: antes de soltar robô, `python .agents/totvs_agent_minimo/main.py ver-tela` e conferir
  a captura (janela 1382×752). Nunca mexer no **CDFFM011** (fechamento diário, abre sozinho no
  1º login do dia). Aviso inesperado na tela = parar.
- **Banco lento/compartilhado** com Power BI ("Mashup Engine") e outros apps (77/100 conexões em
  01/12). Não cancelar consultas de terceiros; reportar.
- O **espelho do ERP** sincroniza no minuto 45 de cada hora; o dado aparece ~10-15 min depois.
  Sucesso na tela do TOTVS não prova o lugar: confirmar no espelho.

Memória completa do projeto (decisões e armadilhas): `docs/continuidade/memoria/*.md`
(índice em `MEMORY.md`). Leia antes de propor fórmula ou mexer em capacidade/projeção.

## Orçamento de MP no TOTVS — onde estamos (01/12/2026 13:30)

Processo completo: **`docs/orcamento-mp/processo.md`**. Tela: **`/orcamento-totvs`**
(lê `public.app_orcamento_rotina`). Regra-mãe: o painel `/orcamento-mp` é o pai; o TOTVS tem que
bater 100% (critério: orçamento futuro + comprado, por despesa × mês, plano 500 / CC 506).

| Componente | Situação |
|---|---|
| FCPFM003 despesas | ✅ ok. Única exceção: **11262** VIES INTIME 15MM CHOCOLATE U, **bloqueada** no cadastro (op. 640, 13/08). Desbloquear é decisão do usuário/Fagner |
| FCPFM043 vínculo plano 500/CC 506 | ✅ ok, exceto a 11262 |
| FCPFM017 valores | ✅ sincronizado com o painel das 11:44 (68 células às 12:18). Às 13:10 o painel já andou: 78 diferenças pequenas do dia. A próxima rodada pega |
| **Produtos** (despesa padrão, `vr_prd_prddesp`) | ❌ **próxima frente**: 0 de 717 certos (565 sem padrão, 152 na genérica 3/CC1). Pedido novo herda isso |
| **Pedidos** em aberto (CMPFM045) | ❌ impedido: 1.223 itens, R$ 1,70 mi apontando para despesa errada. O Confirmar do CMPFM045 não grava e a troca vale para o grupo inteiro. **Não automatizar** sem resolver com o usuário |

### Como rodar

- **Comparar (só leitura + histórico):** `node scripts/rotina-orcamento-mp.mjs [--sem-aviso]`.
  Gera `.agents/totvs_agent_minimo/data/rotina-orcamento/AAAA-MM-DD_HHMM/` (resumo.md,
  divergencias.csv, lote de paridade) e uma linha em `app_orcamento_rotina`. Agendada no Windows
  (segunda 07:00, tarefa "Liebe - Orcamento MP x TOTVS") **só na máquina antiga**.
- **Sincronizar (grava no TOTVS, com aprovação):**
  `python .agents/totvs_agent_minimo/scripts/noite_paridade.py --rotina <pasta> --desde 2`.
  Vai em ordem pelos componentes, espera o espelho e faz a conferência final. Retoma de onde
  parou e só sobrescreve célula cujo valor na tela é o que o espelho mostrava.
- Melhor sincronizar **à noite**: o painel anda o dia todo e o banco fica lento em horário comercial.

### Armadilhas já pagas

- **Virada mensal**: no último dia do mês o app já trata o mês seguinte como MA, mas os lotes do ERP
  só viram quando o Fagner vira. `src/services/viradaLotesService.js` detecta e simula. Em
  01/12 a virada oficial bateu com a simulação **até o centavo**.
- **Matriz sempre fresca na rotina** (`--matriz-fresca`): em 01/12 às 11:38, a rotina viu os lotes
  virados mas leu o plano do cache antigo e saiu um mês atrasada (724 células "erradas"; o robô
  foi parado antes de gravar). Nunca orçar com o cache da matriz.
- TOTVS lento à noite: aviso de sucesso pode passar de 12 s (o vinculador espera 40 s); par
  interrompido no FCPFM017 é descartado e refeito.

## Banco lento (01/12, pendente com o dono do banco)

77/100 conexões. Consulta do Power BI rodando há 2h (referência × MP). `CREATE TABLE
media_venda_12m_consideravel__nova` há 47 min, sem dono identificado. `REFRESH CONCURRENTLY
mv_pcp_estoque_atual_lojas` frequente, com índice de 266 MB contra 45 MB de dados (pede
`REINDEX`). Sessões paradas antigas (pgAdmin de 4 dias). Só leitura nossa; quem resolve é o
dono do banco ou do Power BI.

Continuidade em outra máquina: `docs/continuidade/README.md`.
