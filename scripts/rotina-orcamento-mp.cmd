@echo off
rem Rotina semanal do orcamento de MP x TOTVS (agendada no Agendador de Tarefas do Windows,
rem tarefa "Liebe - Orcamento MP x TOTVS", segunda 07:00). So le, compara e registra o
rem historico em app_orcamento_rotina; nao grava no TOTVS. Saida em
rem .agents\totvs_agent_minimo\data\rotina-orcamento\rotina-agendada.log
cd /d "%~dp0.."
"C:\Program Files\nodejs\node.exe" scripts\rotina-orcamento-mp.mjs >> ".agents\totvs_agent_minimo\data\rotina-orcamento\rotina-agendada.log" 2>&1
