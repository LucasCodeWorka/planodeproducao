// A API do Plano fica fechada por padrão em produção: sem a chave do porteiro, ninguém entra direto.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import express from "express";
const { protegerApi, ligadaPeloAmbiente } = createRequire(import.meta.url)("../src/liebe-hub.js");

const CHAVE = "k".repeat(32);
const AGORA = Date.parse("2026-12-14T12:00:00Z");
const em = (h) => new Date(AGORA + h * 3600000).toISOString();

test("em produção, sem a variável, a API liga sozinha (e exige a chave)", () => {
  assert.equal(ligadaPeloAmbiente({ NODE_ENV: "production" }, AGORA, () => {}), true);
  assert.equal(ligadaPeloAmbiente({}, AGORA, () => {}), false);
});
test("OBRIGATORIO=0 só vale com data de até 24 h", () => {
  assert.equal(ligadaPeloAmbiente({ NODE_ENV: "production", LIEBE_HUB_OBRIGATORIO: "0" }, AGORA, () => {}), true);
  assert.equal(ligadaPeloAmbiente({ NODE_ENV: "production", LIEBE_HUB_OBRIGATORIO: "0", LIEBE_HUB_SEM_PORTAO_ATE: em(25) }, AGORA, () => {}), true);
  assert.equal(ligadaPeloAmbiente({ NODE_ENV: "production", LIEBE_HUB_OBRIGATORIO: "0", LIEBE_HUB_SEM_PORTAO_ATE: em(3) }, AGORA, () => {}), false);
});
test("ligada sem a chave do porteiro: não sobe", () => {
  assert.throws(() => protegerApi(express(), { NODE_ENV: "production" }), /LIEBE_PORTEIRO_CHAVE/);
});
test("ligada: sem a chave 401; com a chave passa; /health livre", async () => {
  const app = express();
  protegerApi(app, { NODE_ENV: "production", LIEBE_PORTEIRO_CHAVE: CHAVE, ADMIN_PASSWORD: "x" });
  app.get("/api/dado", (_q, r) => r.json({ ok: 1 }));
  app.get("/health", (_q, r) => r.json({ ok: 1 }));
  const s = await new Promise((ok) => { const x = app.listen(0, () => ok(x)); });
  const base = `http://127.0.0.1:${s.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/dado`)).status, 401);
    assert.equal((await fetch(`${base}/api/dado`, { headers: { "x-liebe-porteiro": "errada" } })).status, 401);
    assert.equal((await fetch(`${base}/api/dado`, { headers: { "x-liebe-porteiro": CHAVE } })).status, 200);
    assert.equal((await fetch(`${base}/health`)).status, 200);
  } finally { s.close(); }
});
