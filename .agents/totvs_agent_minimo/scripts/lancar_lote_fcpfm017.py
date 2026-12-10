"""Lança somente o lote PRONTA no FCPFM017, por competência.

O arquivo de entrada foi conciliado separadamente. Este script nunca cria
despesas nem altera valores preexistentes divergentes: para e pede revisão.
Cada par (ano, despesa) é reconsultado após gravar e só então registrado como
verificado. Use --limit no primeiro teste.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image

RAIZ = Path(__file__).resolve().parents[1]
FONTE = RAIZ / "data" / "lote-pronto-fcpfm017-2026-10-15.json"
RESULTADO = RAIZ / "data" / "resultado-lote-fcpfm017-2026-10-15.jsonl"
CAPTURAS = RAIZ / "shots" / "lote_fcpfm017_20261015"

sys.path.insert(0, str(RAIZ))
from va_core import input as inp  # noqa: E402
from va_core import session  # noqa: E402
from va_core.capture import capture, find_window, rect  # noqa: E402
from ocr_fcpfm017 import construir_modelo, ler_valor  # noqa: E402


def tirar(hwnd) -> Image.Image:
    img, metodo = capture(hwnd, allow_foreground=False)
    if img is None or img.size != (1382, 752):
        raise RuntimeError(f"Captura ou resolução inesperada: {getattr(img, 'size', None)}; {metodo}")
    return img


def printar(img: Image.Image, nome: str) -> None:
    CAPTURAS.mkdir(parents=True, exist_ok=True)
    img.save(CAPTURAS / nome)


def modal_confirmacao(img: Image.Image) -> bool:
    r, g, b = img.convert("RGB").getpixel((633, 441))
    return r < 80 and g > 100 and b > 130


def consultar(hwnd, ano: int, despesa: int, modelos) -> Image.Image:
    inp.key(hwnd, "f4")
    # Pode haver aviso de consulta (quando a tela tem manutencao pendente) ou
    # a consulta pode carregar diretamente. Nos dois casos, so aceitar a tela
    # quando ano e codigo da despesa forem os esperados.
    inicio = time.monotonic()
    prazo = inicio + 40
    # 25/11/2026: com o TOTVS lento o F4 se perdeu e a grade ficou na despesa anterior.
    # Sem aviso e sem a grade mudar, o F4 é repetido (consultar de novo não grava nada).
    reenvios = [inicio + 10, inicio + 20, inicio + 30]
    correspondencia_desde = None
    while time.monotonic() < prazo:
        if correspondencia_desde is None and reenvios and time.monotonic() >= reenvios[0]:
            reenvios.pop(0)
            inp.key(hwnd, "f4")
            time.sleep(1)
        img = tirar(hwnd)
        if modal_confirmacao(img):
            correspondencia_desde = None
            # Um clique pode cair enquanto a janela ainda processa o F4.
            # So prossiga quando a captura mostrar que o aviso fechou.
            for _ in range(12):
                inp.click(hwnd, 633, 441)
                time.sleep(0.6)
                img = tirar(hwnd)
                if not modal_confirmacao(img):
                    break
            else:
                printar(img, "ERRO_aviso_consulta_nao_fechou.png")
                raise RuntimeError("Aviso de consulta nao fechou apos confirmacoes")
            continue
        try:
            ano_lido = ler(img, 246, modelos)
            codigo_lido = ler(img, 342, modelos, 20, 80)
            if ano_lido == str(ano) and codigo_lido == str(despesa):
                if correspondencia_desde is None:
                    correspondencia_desde = time.monotonic()
                # O aviso do TOTVS pode aparecer depois de a grade ja mostrar
                # o filtro novo. Aguarde estabilizar para nao clicar atras dele.
                if time.monotonic() - correspondencia_desde >= 1.5:
                    return img
            else:
                correspondencia_desde = None
        except RuntimeError:
            correspondencia_desde = None
        time.sleep(0.3)
    printar(img, f"ERRO_{ano}_{despesa}_consulta_nao_carregou.png")
    raise RuntimeError(f"Consulta nao carregou ano={ano}, despesa={despesa}")


def aguardar_linha(hwnd, ano: int, despesa: int, modelos, img: Image.Image) -> Image.Image:
    for _ in range(40):
        if modal_confirmacao(img):
            raise RuntimeError("Aviso de consulta ainda aberto apos confirmacao")
        ano_lido = ler(img, 246, modelos)
        codigo_lido = ler(img, 342, modelos, 20, 80)
        if ano_lido == str(ano) and codigo_lido == str(despesa):
            return img
        time.sleep(0.5)
        img = tirar(hwnd)
    printar(img, f"ERRO_{ano}_{despesa}_filtro.png")
    raise RuntimeError(f"Filtro não corresponde: ano={ano_lido!r} despesa={codigo_lido!r}")


def ler(img: Image.Image, y: int, modelos, x0=798, x1=884) -> str:
    valor, distancias = ler_valor(img, y, modelos, x0, x1)
    if any(distancia > 3 for distancia in distancias):
        raise RuntimeError(f"OCR incerto em {x0}:{x1}, y={y}: {valor!r}, {distancias}")
    return valor


def formatar_centavos(centavos: int) -> str:
    return f"{centavos // 100:,}".replace(",", ".") + f",{centavos % 100:02d}"


def fechar_aviso_nao_salvos(hwnd) -> None:
    """Fecha "Existem dados na tela que podem não ter sido salvos. Continuar?" com Sim.

    Só é chamado ANTES de digitar o filtro de um item novo: o item anterior já foi
    relido depois do F4 (VERIFICADO), então não há nada pendente a perder.
    25/11/2026: o aviso surgiu entre 11070 e 11072 e travou a digitação do filtro.
    """
    for _ in range(12):
        if not modal_confirmacao(tirar(hwnd)):
            return
        inp.click(hwnd, 633, 441)
        time.sleep(0.6)
    printar(tirar(hwnd), "ERRO_aviso_nao_salvos_nao_fechou.png")
    raise RuntimeError("Aviso de dados não salvos não fechou")


def fechar_alerta_vermelho(hwnd) -> None:
    """27/11/2026 (1471): a despesa caiu no campo Ano, o TOTVS abriu "Ano inválido!" (alerta
    vermelho) e as tentativas seguintes digitavam por baixo dele. Fecha no X antes de digitar."""
    for _ in range(5):
        r, g, b = tirar(hwnd).convert("RGB").getpixel((300, 330))
        if not (r > 170 and g < 110 and b < 110):
            return
        inp.click(hwnd, 1079, 331)
        time.sleep(0.8)
    raise RuntimeError("Alerta vermelho do TOTVS não fechou")


def configurar_filtro(hwnd, ano: int, despesa: int, modelos) -> None:
    for tentativa in range(1, 4):
        fechar_aviso_nao_salvos(hwnd)
        fechar_alerta_vermelho(hwnd)
        inp.set_field(hwnd, 136, 182, str(ano))
        inp.key(hwnd, "tab")
        time.sleep(0.6)              # o Ano recarrega a tela; clicar cedo devolvia o foco ao Ano
        inp.set_field(hwnd, 138, 246, str(despesa))
        inp.key(hwnd, "tab")
        inp.set_field(hwnd, 249, 246, str(despesa))
        inp.key(hwnd, "tab")
        time.sleep(0.5)
        img = tirar(hwnd)
        try:
            inferior = ler(img, 246, modelos, 110, 172).replace(".", "")
            superior = ler(img, 246, modelos, 222, 284).replace(".", "")
        except RuntimeError:
            if tentativa == 3:
                printar(img, f"ERRO_{ano}_{despesa}_ocr_filtro.png")
                raise
            time.sleep(0.4)
            continue
        try:
            ano_lido = ler(img, 182, modelos, 104, 172).replace(".", "")
        except RuntimeError:
            ano_lido = ""
        if inferior == superior == str(despesa) and ano_lido == str(ano):
            return
        if tentativa == 3:
            printar(img, f"ERRO_{ano}_{despesa}_campos_filtro.png")
            raise RuntimeError(
                f"Filtro digitado incorretamente: {inferior!r} a {superior!r}, esperado {despesa}"
            )
        time.sleep(0.4)


def chaves_anteriores() -> dict[tuple[int, int], dict[int, int]]:
    """Meses já conferidos por par ano/despesa. Pular pelo PAR deixava de fora mês novo da
    mesma despesa (27/11/2026: 11349 e 11350 tinham só março; o lote pediu jan/fev)."""
    feitos: dict[tuple[int, int], dict[int, int]] = {}
    if not RESULTADO.exists():
        return feitos
    for linha in RESULTADO.read_text(encoding="utf-8").splitlines():
        if not linha.strip():
            continue
        item = json.loads(linha)
        if item.get("status") in {"VERIFICADO", "JA_EXISTIA_CORRETO"}:
            meses = feitos.setdefault((int(item["ano"]), int(item["despesa"])), {})
            meses.update({int(m): int(v) for m, v in (item.get("mesesCentavos") or {}).items()})
    return feitos


def registrar(item: dict) -> None:
    with RESULTADO.open("a", encoding="utf-8") as arquivo:
        arquivo.write(json.dumps(item, ensure_ascii=False) + "\n")
        arquivo.flush()


def grupos_do_lote(ano: int | None, despesa: int | None):
    lote = json.loads(FONTE.read_text(encoding="utf-8"))
    entradas = lote.get("lancamentos", [])
    codigos = {item.get("despesa") for item in entradas}
    total = sum(item.get("valorCentavos", 0) for item in entradas)
    if (lote.get("status") != "PREPARADO_NAO_LANCADO"
            or lote.get("plano") != 500 or lote.get("centroCusto") != 506
            or lote.get("despesas") != len(codigos)
            or lote.get("entradas") != len(entradas)
            or lote.get("totalCentavos") != total):
        raise RuntimeError("Arquivo de lote inesperado")
    grupos = {}
    for item in entradas:
        if ano is not None and item["ano"] != ano:
            continue
        if despesa is not None and item["despesa"] != despesa:
            continue
        chave = (item["ano"], item["despesa"])
        grupos.setdefault(chave, {})[item["mes"]] = item["valorCentavos"]
        if "totvsCentavos" in item:
            ANTERIOR[(item["ano"], item["despesa"], item["mes"])] = int(item["totvsCentavos"])
    return sorted(grupos.items())


# Modo --ajustar (27/11/2026, PCP: o FCPFM017 tem que bater 100% com o painel). Só sobrescreve
# a célula se a tela mostrar EXATAMENTE o valor que o espelho tinha quando o lote foi montado
# (totvsCentavos do lote); outro valor = alguém mexeu depois, e o lançador para.
ANTERIOR: dict[tuple[int, int, int], int] = {}


def mesmo_valor(lido: str, esperado: str) -> bool:
    """Vazio e 0,00 são a mesma célula zerada."""
    zero = {"", "0,00"}
    return lido == esperado or (lido in zero and esperado in zero)


def executar(args):
    global FONTE, RESULTADO, CAPTURAS
    if args.fonte:
        FONTE = Path(args.fonte).resolve()
    if args.resultado:
        RESULTADO = Path(args.resultado).resolve()
    if args.capturas:
        CAPTURAS = Path(args.capturas).resolve()
    grupos = grupos_do_lote(args.ano, args.despesa)
    feitos = chaves_anteriores()
    pendentes = [(chave, meses) for chave, meses in grupos
                 if any(feitos.get(chave, {}).get(int(m)) != int(v) for m, v in meses.items())]
    if args.limit is not None:
        pendentes = pendentes[:args.limit]
    print(f"Lote {len(grupos)} pares ano/despesa; pendentes nesta execução {len(pendentes)}", flush=True)
    if args.dry_run or not pendentes:
        for chave, meses in pendentes:
            print(chave, {mes: formatar_centavos(valor) for mes, valor in meses.items()}, flush=True)
        return

    hwnd = find_window(session.TITLE)
    if hwnd is None:
        raise RuntimeError("TOTVS fechado")
    estado, detalhe = session.estado_tela(hwnd)
    if estado != "logado":
        raise RuntimeError(f"TOTVS não confirmado como logado: {estado} {detalhe}")
    tamanho = rect(hwnd)
    if (tamanho["w"], tamanho["h"]) != (1382, 752):
        raise RuntimeError(f"Janela mudou de tamanho: {tamanho}")
    modelos = construir_modelo(RAIZ / "shots")

    for indice, ((ano, despesa), meses) in enumerate(pendentes, 1):
        print(f"[{indice}/{len(pendentes)}] {ano}/{despesa}: {meses}", flush=True)
        configurar_filtro(hwnd, ano, despesa, modelos)
        img = aguardar_linha(hwnd, ano, despesa, modelos, consultar(hwnd, ano, despesa, modelos))

        inp.click(hwnd, 385, 342)
        time.sleep(0.2)
        img = tirar(hwnd)
        printar(img, f"{ano}_{despesa}_antes.png")
        faltantes = {}
        anteriores = {}
        for mes, centavos in meses.items():
            lido = ler(img, 262 + (mes - 1) * 16, modelos)
            esperado = formatar_centavos(centavos)
            if mesmo_valor(lido, esperado):
                continue
            if lido not in {"", "0,00"}:
                antes = ANTERIOR.get((ano, despesa, mes))
                if not args.ajustar or antes is None or not mesmo_valor(lido, formatar_centavos(antes)):
                    raise RuntimeError(f"Valor preexistente diferente em {ano}/{despesa}/{mes}: {lido!r} != {esperado!r}"
                                       + (f" (espelho tinha {formatar_centavos(antes)})" if antes is not None else ""))
                anteriores[mes] = antes
            faltantes[mes] = centavos

        if faltantes:
            for mes, centavos in faltantes.items():
                esperado = formatar_centavos(centavos)
                for tentativa in range(1, 4):
                    inp.set_field(hwnd, 845, 262 + (mes - 1) * 16, esperado)
                    inp.key(hwnd, "tab")
                    time.sleep(0.5)
                    img = tirar(hwnd)
                    if modal_confirmacao(img):
                        printar(img, f"ERRO_{ano}_{despesa}_{mes}_aviso_na_digitacao.png")
                        raise RuntimeError(f"Aviso inesperado durante digitacao de {ano}/{despesa}/{mes}")
                    lido = ler(img, 262 + (mes - 1) * 16, modelos)
                    if lido == "" and esperado == "0,00":
                        # 27/11/2026 (2027/11018): campo selecionado lê vazio mesmo com o valor
                        # antigo embaixo. Zero só vale depois de uma releitura sem seleção.
                        time.sleep(0.8)
                        lido = ler(tirar(hwnd), 262 + (mes - 1) * 16, modelos)
                    if mesmo_valor(lido, esperado):
                        break
                    if tentativa == 3:
                        printar(img, f"ERRO_{ano}_{despesa}_{mes}_digitacao.png")
                        raise RuntimeError(f"Valor nao entrou em {ano}/{despesa}/{mes}: {lido!r} != {esperado!r}")
            # 26/11/2026 (1538): o último campo às vezes volta a ficar selecionado (azul) e o OCR
            # lê vazio. Reler algumas vezes antes de concluir que o valor não está lá.
            # 27/11/2026 (2027/11018): um mês continuou com o valor antigo; redigitar o mês
            # errado (até 2 vezes) antes de desistir. Nada é gravado sem esta conferência bater.
            for leitura in range(1, 9):
                img = tirar(hwnd)
                erradas = [(mes, ler(img, 262 + (mes - 1) * 16, modelos), formatar_centavos(c))
                           for mes, c in meses.items()]
                erradas = [e for e in erradas if not mesmo_valor(e[1], e[2])]
                if not erradas:
                    break
                if leitura in (4, 6):
                    for mes, _, esperado in erradas:
                        inp.set_field(hwnd, 845, 262 + (mes - 1) * 16, esperado)
                        inp.key(hwnd, "tab")
                        time.sleep(0.6)
                time.sleep(0.8)
            if erradas:
                mes, lido, esperado = erradas[0]
                printar(img, f"ERRO_{ano}_{despesa}_antes_gravar.png")
                raise RuntimeError(f"Valor digitado não confere em {ano}/{despesa}/{mes}: {lido!r} != {esperado!r}")
            inp.click(hwnd, 100, 96)
            time.sleep(0.5)

        img = aguardar_linha(hwnd, ano, despesa, modelos, consultar(hwnd, ano, despesa, modelos))
        # 27/11/2026 (2027/1477): o clique caiu numa linha vazia da grade (ela ainda se
        # redesenhava), o quadro de meses ficou em branco e o valor gravado pareceu sumido.
        # Clicar de novo e reler antes de concluir que não persistiu.
        for leitura in range(1, 5):
            inp.click(hwnd, 385, 342)
            time.sleep(0.2 + 0.4 * leitura)
            img = tirar(hwnd)
            erradas = [(mes, ler(img, 262 + (mes - 1) * 16, modelos), formatar_centavos(c)) for mes, c in meses.items()]
            # 27/11/2026: 4 zeros "conferidos" como vazio não gravaram (11421, 1465, 11388): o
            # quadro de meses em branco (linha errada selecionada) também lê vazio. Se a
            # célula tinha valor, o zero só vale escrito na tela: "0,00".
            erradas = [e for e in erradas if not (
                e[1] == e[2] if e[2] == "0,00" and ANTERIOR.get((ano, despesa, e[0]), 0) else mesmo_valor(e[1], e[2]))]
            if not erradas:
                break
        printar(img, f"{ano}_{despesa}_verificado.png")
        if erradas:
            mes, lido, esperado = erradas[0]
            raise RuntimeError(f"Valor não persistiu em {ano}/{despesa}/{mes}: {lido!r} != {esperado!r}")
        status = "VERIFICADO" if faltantes else "JA_EXISTIA_CORRETO"
        registrar({"status": status, "ano": ano, "despesa": despesa,
                   "mesesCentavos": meses, **({"anterioresCentavos": anteriores} if anteriores else {}),
                   "verificadoEm": datetime.now(timezone.utc).isoformat()})
        print(f"  {status}: {sum(meses.values()) / 100:.2f}", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--year", "--ano", type=int, dest="ano", choices=[2026, 2027])
    parser.add_argument("--despesa", type=int)
    parser.add_argument("--limit", type=int)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--ajustar", action="store_true",
                        help="sobrescreve célula preenchida se a tela mostrar o totvsCentavos do lote")
    parser.add_argument("--fonte", type=str, help="Lote JSON; padrao e o lote original de 197 despesas")
    parser.add_argument("--resultado", type=str, help="Arquivo JSONL de resultado")
    parser.add_argument("--capturas", type=str, help="Pasta das capturas de verificacao")
    executar(parser.parse_args())
