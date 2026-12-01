# Continuar o trabalho em outra máquina (notebook com TOTVS)

Atualizado em 01/12/2026. Tudo do projeto está no git, inclusive os robôs do orçamento
(`.agents/totvs_agent_minimo`), a rotina e a tela "Orçamento no TOTVS". Três coisas **não**
vão pelo git e precisam ser levadas à mão.

## 1. Código

```
git clone <origin ou lucas> "C:\Users\<usuario>\...\planodeproducao"   # ou git pull, se já existir
npm install                 # raiz (backend)
cd frontend && npm install
pip install -r .agents/totvs_agent_minimo/requirements.txt
```

Para a conversa continuar igual (passo 3), use **o mesmo caminho de pasta** desta máquina:
`C:\Users\ce_lu\OneDrive\Documentos\Nova pasta (4)\planodeproducao`.

## 2. O que NÃO está no git (copiar à mão)

- **`.env` da raiz e `frontend/.env.local`**: senhas do banco, do TOTVS, `ADMIN_PASSWORD` e o
  Telegram. Copie por pendrive ou OneDrive. Nunca vão para o git.
- **Prints de execução** (`.agents/totvs_agent_minimo/shots/*/` e `ag_*.png`) não são
  necessários. Os prints de **referência** que os robôs comparam já estão no git.

## 3. Continuar a mesma conversa do Claude Code

A conversa e a memória ficam no perfil do usuário, fora do projeto:
`C:\Users\<usuario>\.claude\projects\<pasta-do-projeto-codificada>\`

O nome da pasta é o caminho do projeto com `:`, `\`, espaço e parênteses trocados por `-`.
Para este caminho: `c--Users-ce-lu-OneDrive-Documentos-Nova-pasta--4--planodeproducao`.

1. **Memória**: copie `docs/continuidade/memoria/*.md` para
   `C:\Users\<usuario>\.claude\projects\<pasta>\memory\`.
2. **Conversa**: copie `.continuidade/5c31d147-41aa-4f89-9c6f-2c708c4a58d1.jsonl` (fica na
   pasta do projeto, fora do git e sincronizada pelo OneDrive) para
   `C:\Users\<usuario>\.claude\projects\<pasta>\`.
3. Abra o Claude Code na pasta do projeto e rode `claude --resume`. A sessão do orçamento
   aparece na lista.

Se o caminho ou o usuário do notebook forem diferentes, a memória (passo 1) basta: abra uma
conversa nova e peça "leia docs/continuidade/README.md e docs/orcamento-mp/processo.md".

## 4. TOTVS no notebook

- Os robôs trabalham por **coordenada de tela**: a janela do TOTVS precisa estar em
  **1382×752** (a captura avisa o tamanho em `python .agents/totvs_agent_minimo/main.py ver-tela`),
  com a mesma escala de exibição do Windows.
- Antes de qualquer lote, rode `ver-tela` e confira a captura.
- Não tocar no CDFFM011 (fechamento diário), que abre sozinho no primeiro login do dia.

## 5. Onde estamos (01/12/2026)

| Componente | Situação |
|---|---|
| FCPFM003 despesas | ok, exceto 11262 bloqueada no cadastro (decisão humana) |
| FCPFM043 vínculo plano 500/CC 506 | ok, exceto a 11262 |
| FCPFM017 valores | 945 iguais; 52 com pequeno ajuste do dia (rotina semanal cuida) |
| Produtos (despesa padrão) | **próxima frente**: 0 de 717 certos (565 sem padrão, 152 na genérica 3/CC1) |
| Pedidos em aberto (CMPFM045) | impedido: 1.220 itens, R$ 1,69 mi apontando para despesa errada |

Processo completo: `docs/orcamento-mp/processo.md`. Tela: `/orcamento-totvs`.
A rotina semanal está agendada só **nesta** máquina (tarefa do Windows "Liebe - Orcamento MP x
TOTVS"). No notebook, recrie com:

```
schtasks /Create /TN "Liebe - Orcamento MP x TOTVS" /TR "\"<caminho>\scripts\rotina-orcamento-mp.cmd\"" /SC WEEKLY /D MON /ST 07:00 /F
```

Desligue a desta máquina para as duas não rodarem juntas.
