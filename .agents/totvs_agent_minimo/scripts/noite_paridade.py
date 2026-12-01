"""Roteiro de paridade do orçamento de MP (30/11/2026): leva o TOTVS até bater com o painel,
componente a componente, a partir de uma execução da rotina (scripts/rotina-orcamento-mp.mjs).

Ordem (cada etapa só começa quando a anterior terminou; cada uma avisa no Telegram):
  1. FCPFM043 — vincula ao plano 500/CC 506 as despesas existentes fora do plano (--vincular).
  2. FCPFM017 — roda o lote de paridade da rotina (lançar/ajustar/zerar) com --ajustar.
  3. Espera a sincronização das despesas criadas no FCPFM003 (--criacao) e grava app_mp_despesa.
  4. FCPFM043 — vincula as despesas recém-criadas.
  5. Espera a sincronização dos vínculos e dos valores (minuto 45 de cada hora + folga).
  6. Refaz a rotina e lança o que ainda diverge (o que dependia das despesas novas).
  7. Rotina final: fica no histórico (app_orcamento_rotina) como o retrato da manhã.

Reaproveita as travas do roteiro de 25/11 (noite_orcamento.py): troca de tela só a partir da
tela inicial, aviso aberto PARA tudo, lançador retomado até 3 vezes. Não toca no CDFFM011.
Uso:
  python scripts/noite_paridade.py --rotina PASTA_DA_ROTINA [--vincular LOTE043.json]
         [--criacao LOTE003.json RESULTADO003.jsonl] [--desde N]
"""
from __future__ import annotations

import argparse
import ctypes
import json
import subprocess
import time
from datetime import datetime, timedelta
from pathlib import Path

import noite_orcamento as noite  # helpers de tela, log e aviso (variáveis redirecionadas abaixo)

ROOT = noite.ROOT
REPO = noite.REPO


def preparar_pastas(rotina: Path) -> Path:
    pasta = rotina / "noite"
    pasta.mkdir(parents=True, exist_ok=True)
    noite.NOITE = pasta
    noite.LOG = pasta / "log.txt"
    noite.SHOTS = ROOT / "shots" / f"paridade_{datetime.now():%Y%m%d}"
    return pasta


def esperar_espelho(depois_de: datetime, folga_min: int = 20) -> None:
    """O espelho do ERP sincroniza no minuto 45 de cada hora e mostra o dado ~10-15 min depois."""
    alvo = depois_de.replace(minute=45, second=0, microsecond=0)
    if alvo <= depois_de:
        alvo += timedelta(hours=1)
    alvo += timedelta(minutes=folga_min)
    noite.log(f"esperando o espelho sincronizar (até {alvo:%H:%M})")
    while datetime.now() < alvo:
        time.sleep(30)


def modal_aberto() -> bool:
    """Pergunta Sim/Não ou Sair/Cancelar do TOTVS: botão escuro da esquerda em (633,441)."""
    img, _ = noite.capture(noite.hwnd(), allow_foreground=False)
    r, g, b = img.convert("RGB").getpixel((633, 441))
    return r < 80 and g > 100 and b > 130


def sair_do_017_descartando() -> None:
    """Depois de uma parada do lançador, o FCPFM017 fica com o par em andamento digitado e
    não conferido ("dados não salvos" / "manutenções pendentes"). Descartar é o certo: par
    sem VERIFICADO no resultado é sempre refeito do que está gravado (01/12/2026: a trava do
    ir_para parava o roteiro inteiro por causa disso). Só vale para o FCPFM017."""
    if not noite.tela_e("FCPFM017"):
        return
    h = noite.hwnd()
    for _ in range(3):
        if modal_aberto():
            noite.inp.click(h, 633, 441)      # "Sim" (continuar sem salvar)
            time.sleep(1.5)
    noite.inp.click(h, 1007, 67)              # fecha o FCPFM017
    for _ in range(30):
        time.sleep(1)
        if noite.na_inicial():
            noite.log("FCPFM017 fechado (par não conferido descartado)")
            return
        if modal_aberto():
            noite.inp.click(h, 633, 441)      # "Sair" e perder o par não conferido
    raise noite.Parar("FCPFM017 não fechou")


def vincular(lote: Path, rotulo: str) -> bool:
    itens = json.loads(lote.read_text(encoding="utf-8")).get("itens", [])
    if not itens:
        noite.avisar(f"FCPFM043 ({rotulo}): nada a vincular")
        return True
    sair_do_017_descartando()
    noite.ir_para("FCPFM043")
    noite.outubro.garantir_plano_500(noite.hwnd())
    resultado = noite.NOITE / f"resultado-fcpfm043-{rotulo}.jsonl"
    cod, saida = noite.rodar(f"fcpfm043_{rotulo}", ["python", str(ROOT / "scripts" / "vincular_42_fcpfm043_2026_10_16.py"),
                             "--lote", str(lote), "--resultado", str(resultado), "--capturas", str(noite.SHOTS / f"fcpfm043_{rotulo}")])
    res = noite.contar(resultado, lambda r: r["codigo"])
    noite.avisar((f"FCPFM043 ({rotulo}) parou: " + saida[-300:] if cod else f"FCPFM043 ({rotulo}) concluído") + f"\nResultado: {res}",
                 noite.print_tela(f"fcpfm043_{rotulo}_parou") if cod else None)
    return cod == 0


def lancar(lote: Path, rotulo: str) -> bool:
    dados = json.loads(lote.read_text(encoding="utf-8"))
    n = dados.get("entradas", 0)
    if not n:
        noite.avisar(f"FCPFM017 ({rotulo}): nenhuma célula diverge")
        return True
    sair_do_017_descartando()
    noite.ir_para("FCPFM017")
    noite.outubro.garantir_orcamento_500_1(noite.hwnd())
    resultado = noite.NOITE / f"resultado-fcpfm017-{rotulo}.jsonl"
    cod, saida = 1, ""
    # O lançador retoma de onde parou (pula o que já está VERIFICADO no resultado).
    for tentativa in range(1, 4):
        cod, saida = noite.rodar(f"fcpfm017_{rotulo}", ["python", str(ROOT / "scripts" / "lancar_lote_fcpfm017.py"),
                                 "--fonte", str(lote), "--resultado", str(resultado), "--ajustar",
                                 "--capturas", str(noite.SHOTS / f"fcpfm017_{rotulo}")], timeout=10 * 3600)
        if not cod:
            break
        if tentativa < 3:
            noite.log(f"FCPFM017 parou (tentativa {tentativa}); retomando: {saida[-160:]}")
            time.sleep(5)
    res = noite.contar(resultado, lambda r: (r["ano"], r["despesa"]))
    noite.avisar((f"FCPFM017 ({rotulo}) parou: " + saida[-300:] if cod else f"FCPFM017 ({rotulo}) concluído: {n} células")
                 + f"\nPares despesa×ano: {res}", noite.print_tela(f"fcpfm017_{rotulo}_parou") if cod else None)
    return cod == 0


def rotina(rotulo: str) -> Path | None:
    """Roda a rotina de comparação e devolve a pasta da execução nova."""
    base = ROOT / "data" / "rotina-orcamento"
    antes = set(base.iterdir()) if base.exists() else set()
    cod, saida = noite.rodar(f"rotina_{rotulo}", ["node", "scripts/rotina-orcamento-mp.mjs", "--sem-aviso"], timeout=3600)
    novas = sorted(set(base.iterdir()) - antes, key=lambda p: p.stat().st_mtime)
    if cod or not novas:
        noite.avisar(f"rotina ({rotulo}) falhou: {saida[-300:]}")
        return None
    pasta = novas[-1]
    resumo = json.loads((pasta / "resumo.json").read_text(encoding="utf-8"))
    c = resumo["componentes"]
    noite.avisar(f"rotina ({rotulo}): FCPFM003 {c['FCPFM003']['pendentes']} · FCPFM043 {c['FCPFM043']['pendentes']} · "
                 f"FCPFM017 {c['FCPFM017']['iguais']} iguais, {c['FCPFM017']['lancar']} lançar, "
                 f"{c['FCPFM017']['subir'] + c['FCPFM017']['descer']} ajustar, {c['FCPFM017']['zerar']} zerar, "
                 f"{c['FCPFM017']['bloqueadas']} bloqueadas")
    return pasta


def conferidor(lote: Path, resultado: Path, gravar: bool) -> dict:
    cmd = ["node", "scripts/conferir-criacao-despesas-fcpfm003.mjs", str(lote), str(resultado)] + (["--gravar"] if gravar else [])
    _, saida = noite.rodar("conferidor", cmd, timeout=600)
    i = saida.find("{\n")
    try:
        return json.loads(saida[i:saida.rindex("}") + 1])
    except Exception:
        return {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rotina", type=Path, required=True)
    ap.add_argument("--vincular", type=Path)
    ap.add_argument("--criacao", nargs=2, type=Path, metavar=("LOTE", "RESULTADO"))
    ap.add_argument("--desde", type=int, default=1)
    args = ap.parse_args()
    preparar_pastas(args.rotina)
    ctypes.windll.kernel32.SetThreadExecutionState(0x80000000 | 0x00000001 | 0x00000002)  # PC acordado
    paridade = next(args.rotina.glob("lote-fcpfm017-*-paridade.json"))
    noite.avisar(f"começando a paridade do orçamento (etapa {args.desde}); lote {paridade.name}")
    falhas: list[str] = []
    try:
        if args.desde <= 1 and args.vincular:
            if not vincular(args.vincular, "inicial"):
                falhas.append("FCPFM043 inicial")
        if args.desde <= 2:
            if not lancar(paridade, "paridade"):
                falhas.append("FCPFM017 paridade")
        fim_valores = datetime.now()
        if args.desde <= 4 and args.criacao:
            lote003, res003 = args.criacao
            total = len(json.loads(lote003.read_text(encoding="utf-8")).get("itens", []))
            ok = noite.esperar("sincronizacao_despesas", lambda: conferidor(lote003, res003, False).get("ok", 0) >= total, 3.0)
            r = conferidor(lote003, res003, True)
            noite.avisar(f"despesas criadas: {r.get('ok', 0)} de {total} conferidas e ligadas em app_mp_despesa"
                         + ("" if ok else " (nem todas sincronizaram em 3h)"))
            nova = rotina("pos_criacao")
            if nova:
                cls = subprocess.run(["node", "scripts/classificar-despesas-orcamento-mp.mjs", str(nova / "preparo.json"), str(nova)],
                                     cwd=REPO, capture_output=True, text=True, encoding="utf-8", errors="replace")
                arq = sorted(nova.glob("classificacao-despesas-orcamento-mp-*.json"))
                if cls.returncode == 0 and arq:
                    lote043 = nova / "lote-fcpfm043-novas.json"
                    noite.rodar("preparar_vinculos_novas", ["node", "scripts/preparar-vinculos-fcpfm043.mjs", str(arq[-1]),
                                "VINCULAR_PLANO", "--saida", str(lote043)], timeout=600)
                    if lote043.exists():
                        if not vincular(lote043, "novas"):
                            falhas.append("FCPFM043 novas")
                        fim_valores = max(fim_valores, datetime.now())
                        noite.esperar("sincronizacao_vinculos", lambda: noite.vinculos_sincronizados(lote043), 3.0)
        if args.desde <= 6:
            esperar_espelho(fim_valores)
            nova = rotina("conferencia")
            if nova:
                restante = next(nova.glob("lote-fcpfm017-*-paridade.json"))
                if json.loads(restante.read_text(encoding="utf-8")).get("entradas", 0):
                    if not lancar(restante, "restante"):
                        falhas.append("FCPFM017 restante")
                    esperar_espelho(datetime.now())
        final = rotina("final")
        noite.avisar(("paridade concluída ✅" if not falhas else f"terminou COM FALHA em {', '.join(falhas)} ⚠️")
                     + (f"\nRetrato final: {final}" if final else ""), noite.print_tela("fim"))
    except noite.Parar as e:
        noite.avisar(f"PAREI por segurança: {e}", noite.print_tela("parei"))
        return 1
    except Exception as e:
        noite.avisar(f"ERRO inesperado: {type(e).__name__}: {e}", noite.print_tela("erro"))
        raise
    return 0 if not falhas else 1


if __name__ == "__main__":
    raise SystemExit(main())
