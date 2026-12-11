"use client";

import { useEffect, useState } from "react";

// Com o login do Liebe Hub ligado: mostra quem entrou (clique: voltar ao Hub ou sair); se a sessão vencer, recarrega (entra pelo Hub e volta).
export function PessoaHub({ collapsed }: { collapsed: boolean }) {
  const [nome, setNome] = useState<string | null>(null);
  const [aberto, setAberto] = useState(false);

  useEffect(() => {
    let original: typeof window.fetch | null = null;
    let vivo = true;
    fetch("/auth/hub/eu", { cache: "no-store" })
      .then(async (r) => {
        if (!vivo || !r.ok || !(r.headers.get("content-type") || "").includes("json")) return; // Hub desligado
        setNome((await r.json()).nome);
        original = window.fetch;
        const base = original;
        window.fetch = async (...a) => {
          const resp = await base(...a);
          if (resp.status === 401 && new URL(resp.url, location.href).origin === location.origin) location.reload();
          return resp;
        };
      })
      .catch(() => {});
    return () => {
      vivo = false;
      if (original) window.fetch = original;
    };
  }, []);

  if (!nome || collapsed) return null;
  return (
    <div style={{ padding: "8px 16px", fontSize: 12, color: "rgba(255,255,255,0.8)" }}>
      <button type="button" onClick={() => setAberto(!aberto)} aria-expanded={aberto} style={{ all: "unset", cursor: "pointer" }}>{nome}</button>
      {aberto ? (
        <div style={{ display: "flex", gap: 16, marginTop: 8 }}>
          <a href="/auth/hub/painel">Voltar ao Hub</a>
          <a href="/auth/hub/sair">Sair</a>
        </div>
      ) : null}
    </div>
  );
}
