// Porteiro do Hub (Next): fechado por padrão e sem passar quando o Hub não responde. Roda com: node --test frontend/tests/
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { configDoAmbiente, criarPorteiro } from "../app/lib/porteiro.ts";

const HUB = { LIEBE_HUB_URL: "http://127.0.0.1:9", LIEBE_HUB_CLIENT_ID: "plano-producao", LIEBE_HUB_CLIENT_SECRET: "segredo", LIEBE_HUB_RETORNO: "http://localhost/auth/hub/volta",
  PLANO_API_URL: "http://127.0.0.1:9", LIEBE_PORTEIRO_CHAVE: "x".repeat(32) };
const AGORA = Date.parse("2026-12-14T12:00:00Z");
const em = (h) => new Date(AGORA + h * 3600000).toISOString();

test("em produção, sem a chave, liga sozinho; fora de produção fica desligado", () => {
  assert.ok(configDoAmbiente({ ...HUB, NODE_ENV: "production" }, AGORA, () => {}));
  assert.equal(configDoAmbiente({}, AGORA, () => {}), null);
});
test("ligado sem configuração: não sobe aberto", () => {
  assert.throws(() => configDoAmbiente({ NODE_ENV: "production" }, AGORA, () => {}), /faltam/);
});
test("OBRIGATORIO=0 só vale com data de até 24 h; senão é ignorado", () => {
  for (const ate of [undefined, em(-1), em(25), "amanhã"]) {
    assert.ok(configDoAmbiente({ ...HUB, NODE_ENV: "production", LIEBE_HUB_OBRIGATORIO: "0", LIEBE_HUB_SEM_PORTAO_ATE: ate }, AGORA, () => {}), String(ate));
  }
  assert.equal(configDoAmbiente({ ...HUB, LIEBE_HUB_OBRIGATORIO: "0", LIEBE_HUB_SEM_PORTAO_ATE: em(5) }, AGORA, () => {}), null);
});
test("no build do Next não liga nem derruba", () => {
  assert.equal(configDoAmbiente({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" }, AGORA, () => {}), null);
});

async function comHub(resposta, fn) {
  const hub = { fora: false };
  const srv = http.createServer((req, res) => { req.resume(); if (hub.fora) { res.statusCode = 503; return res.end(); } res.setHeader("content-type", "application/json"); res.end(JSON.stringify(resposta)); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const porteiro = criarPorteiro(configDoAmbiente({ ...HUB, LIEBE_HUB_URL: url, LIEBE_HUB_OBRIGATORIO: "1" }, AGORA, () => {}));
  const chave = Buffer.from("app:segredo"); // no Next a chave é o texto "app:<segredo>" (no kit Node é o SHA-256 dele)
  const cookie = (sub) => {
    const v = Buffer.from(JSON.stringify({ sub, email: "a@b", nome: "A", permissoes: ["velha"], exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    return `plano_hub_sessao=${v}.${crypto.createHmac("sha256", chave).update(`plano_hub_sessao:${v}`).digest("base64url")}`;
  };
  try { await fn({ hub, porteiro, cookie }); } finally { srv.close(); }
}
const pedido = (caminho, cookie, accept = "application/json") => new Request(`http://localhost${caminho}`, { headers: { cookie, accept } });

test("com o Hub fora do ar e sem resposta anterior: 503, nunca passa", async () => {
  await comHub({ entra: true, liebe_permissoes: ["acessar"] }, async ({ hub, porteiro, cookie }) => {
    hub.fora = true;
    const d = await porteiro.decidir(pedido("/api/dados", cookie("u1")), "/api/dados", "");
    assert.equal(d.tipo, "resposta");
    assert.equal(d.resposta.status, 503);
    const p = await porteiro.decidir(pedido("/", cookie("u2"), "text/html"), "/", "");
    assert.equal(p.resposta.status, 503);
  });
});
test("Hub responde: passa com as permissões de agora; Hub diz que não entra: 401", async () => {
  await comHub({ entra: true, liebe_permissoes: ["acessar"] }, async ({ porteiro, cookie }) => {
    const d = await porteiro.decidir(pedido("/api/dados", cookie("u3")), "/api/dados", "");
    assert.equal(d.tipo, "api");
    assert.deepEqual(d.pessoa.permissoes, ["acessar"]);
  });
  await comHub({ entra: false }, async ({ porteiro, cookie }) => {
    const d = await porteiro.decidir(pedido("/api/dados", cookie("u4")), "/api/dados", "");
    assert.equal(d.resposta.status, 401);
  });
});
test("/auth/hub/versao é livre e devolve só commit, branch e versão", async () => {
  await comHub({}, async ({ porteiro }) => {
    const d = await porteiro.decidir(pedido("/auth/hub/versao", ""), "/auth/hub/versao", "");
    assert.equal(d.resposta.status, 200);
    assert.deepEqual(Object.keys(await d.resposta.json()).sort(), ["branch", "commit", "porteiro"]);
  });
});

// ---- Visão "ver como": um super admin vendo o site com a visão de outra pessoa, só leitura ----
const ADMIN = "11111111-1111-4111-8111-111111111111";
function cookieVisao(extra = {}) {
  const chave = Buffer.from("app:segredo");
  const v = Buffer.from(JSON.stringify({ sub: "u9", email: "a@b", nome: "A", permissoes: ["velha"], exp: Math.floor(Date.now() / 1000) + 3600, visao: { por: ADMIN }, ...extra })).toString("base64url");
  return `plano_hub_sessao=${v}.${crypto.createHmac("sha256", chave).update(`plano_hub_sessao:${v}`).digest("base64url")}`;
}
const pedidoCom = (metodo, caminho, cookie) => new Request(`http://localhost${caminho}`, { method: metodo, headers: { cookie, accept: "application/json" } });

test("visão: leitura passa, qualquer envio é recusado (telas e API)", async () => {
  await comHub({ entra: true, liebe_permissoes: ["acessar"] }, async ({ porteiro }) => {
    assert.equal((await porteiro.decidir(pedidoCom("GET", "/api/dados", cookieVisao()), "/api/dados", "")).tipo, "api");
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
      const d = await porteiro.decidir(pedidoCom(m, "/api/dados", cookieVisao()), "/api/dados", "");
      assert.equal(d.tipo, "resposta", m);
      assert.equal(d.resposta.status, 403, m);
    }
  });
});
test("visão: o porteiro conta ao Hub a versão e quem está vendo; Hub diz que acabou: 401; Hub fora: 503 (sem resposta antiga)", async () => {
  const corpos = [];
  const srv = http.createServer((req, res) => { let b = ""; req.on("data", (x) => { b += x; }); req.on("end", () => { corpos.push(new URLSearchParams(b)); res.setHeader("content-type", "application/json"); res.end(JSON.stringify(corpos.length === 1 ? { entra: true, liebe_permissoes: ["acessar"] } : { entra: false })); }); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const porteiro = criarPorteiro(configDoAmbiente({ ...HUB, LIEBE_HUB_URL: `http://127.0.0.1:${srv.address().port}`, LIEBE_HUB_OBRIGATORIO: "1" }, AGORA, () => {}));
    const ok = await porteiro.decidir(pedidoCom("GET", "/api/dados", cookieVisao()), "/api/dados", "");
    assert.equal(ok.tipo, "api");
    assert.equal(corpos[0].get("visto_por"), ADMIN);
    assert.match(corpos[0].get("porteiro_versao"), /^\d{4}-\d{2}-\d{2}\.\d+$/);
    const outro = await porteiro.decidir(pedidoCom("GET", "/api/dados", cookieVisao({ sub: "u10" })), "/api/dados", "");
    assert.equal(outro.resposta.status, 401);
  } finally { srv.close(); }
});
