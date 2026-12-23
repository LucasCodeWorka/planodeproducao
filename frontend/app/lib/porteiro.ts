// Entrada obrigatória pelo Liebe Hub (login central da Liebe). Roda no middleware do Next; sem dependência nova.
//
// Liga com LIEBE_HUB_OBRIGATORIO=1 (no planodeproducao-web E no planodeproducao-api) e:
//   planodeproducao-web: LIEBE_HUB_URL, LIEBE_HUB_CLIENT_ID, LIEBE_HUB_CLIENT_SECRET, LIEBE_HUB_RETORNO (https://planodeproducao-web.../auth/hub/volta),
//              PLANO_API_URL (https://planodeproducao-api...), LIEBE_PORTEIRO_CHAVE (a mesma no planodeproducao-api), LIEBE_HUB_SESSAO_HORAS (padrão 12)
//              e NEXT_PUBLIC_API_URL com o endereço do PRÓPRIO planodeproducao-web (vale no build): a tela passa a chamar /api daqui.
//   planodeproducao-api: LIEBE_PORTEIRO_CHAVE
// A tela vira a porta única: confere a sessão e repassa /api ao planodeproducao-api com a chave. A API recusa quem chega direto.
// Desligado (padrão), tudo funciona como antes.

export type Config = { url: string; clientId: string; clientSecret: string; retorno: string; api: string; chave: string; horas: number };
export type Pessoa = { sub: string; email: string; nome: string; permissoes: string[]; exp: number; visao?: { por: string } };
type Fluxo = { s: string; n: string; v: string; voltar: string; exp: number };

const COOKIE_FLUXO = "plano_hub_fluxo";
const COOKIE_SESSAO = "plano_hub_sessao";
const enc = new TextEncoder();

const b64 = (b: ArrayBuffer | Uint8Array) => {
  let s = "";
  for (const x of Array.from(new Uint8Array(b))) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const deB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const texto = (v: unknown) => b64(enc.encode(JSON.stringify(v)));
const objeto = (s: string) => JSON.parse(new TextDecoder().decode(deB64(s)));
const aleatorio = (n: number) => b64(crypto.getRandomValues(new Uint8Array(n)));
const agora = () => Math.floor(Date.now() / 1000);

export function caminhoInterno(v: unknown): string {
  return typeof v === "string" && /^\/(?![/\\])/.test(v) && v.length <= 2000 ? v : "/";
}

export const VERSAO_PORTEIRO = "2026-12-16.1";

// Fechado por padrão (em produção). Só abre com LIEBE_HUB_OBRIGATORIO=0 junto de LIEBE_HUB_SEM_PORTAO_ATE (data ISO, no máximo 24 h à frente):
// um 0 sem data válida é ignorado e o site continua fechado. Fora de produção (sem NODE_ENV=production nem RENDER) fica desligado.
// No build do Next não há configuração do Hub: não liga nem derruba.
export function configDoAmbiente(env: Record<string, string | undefined>, ts: number = Date.now(), log: (m: string) => void = console.warn): Config | null {
  if (env.NEXT_PHASE === "phase-production-build") return null;
  const chave = (env.LIEBE_HUB_OBRIGATORIO || "").trim();
  const producao = env.NODE_ENV === "production" || (env.RENDER || "") === "true";
  if (chave === "0") {
    const ate = Date.parse((env.LIEBE_HUB_SEM_PORTAO_ATE || "").trim());
    if (ate > ts && ate <= ts + 24 * 3600000) {
      log(`[hub] SEM PORTÃO até ${new Date(ate).toISOString()}: este site está ABERTO. Volte LIEBE_HUB_OBRIGATORIO para 1.`);
      return null;
    }
    log("[hub] LIEBE_HUB_OBRIGATORIO=0 ignorado: falta LIEBE_HUB_SEM_PORTAO_ATE válida (até 24 h à frente). O site continua fechado.");
  } else if (!chave && !producao) return null;
  const t = (k: string) => (env[k] || "").trim();
  const c: Config = {
    url: t("LIEBE_HUB_URL").replace(/\/$/, ""), clientId: t("LIEBE_HUB_CLIENT_ID"), clientSecret: t("LIEBE_HUB_CLIENT_SECRET"),
    retorno: t("LIEBE_HUB_RETORNO"), api: t("PLANO_API_URL").replace(/\/$/, ""), chave: t("LIEBE_PORTEIRO_CHAVE"),
    horas: Math.max(1, Number(t("LIEBE_HUB_SESSAO_HORAS")) || 12),
  };
  const falta = Object.entries(c).filter(([, v]) => !v).map(([k]) => k);
  // Pediu para ligar mas faltou configuração: não abre por engano.
  if (falta.length) throw new Error(`Porteiro do Liebe Hub ligado, mas faltam: ${falta.join(", ")}`);
  return c;
}

export type Decisao =
  | { tipo: "resposta"; resposta: Response }
  | { tipo: "seguir"; pessoa: Pessoa }
  | { tipo: "api"; pessoa: Pessoa; destino: string };

let chaves: { de: string; em: number; keys: (JsonWebKey & { kid?: string })[] } = { de: "", em: 0, keys: [] };

export function criarPorteiro(c: Config) {
  const segura = c.retorno.startsWith("https://");
  const origem = new URL(c.retorno).origin;
  const cookie = (nome: string, valor: string, maxSeg: number) =>
    `${nome}=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxSeg}${segura ? "; Secure" : ""}`;
  const chaveMac = crypto.subtle.importKey("raw", enc.encode(`app:${c.clientSecret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

  // O tipo (fluxo ou sessão) entra na assinatura: um cookie nunca vale no lugar do outro
  async function assinar(tipo: string, v: object) {
    const corpo = texto(v);
    return `${corpo}.${b64(await crypto.subtle.sign("HMAC", await chaveMac, enc.encode(`${tipo}:${corpo}`)))}`;
  }
  async function abrir<T extends { exp: number }>(tipo: string, req: Request): Promise<T | null> {
    const par = (req.headers.get("cookie") || "").split(";").map((x) => x.trim()).find((x) => x.startsWith(`${tipo}=`));
    const [corpo, mac] = par ? par.slice(tipo.length + 1).split(".") : [];
    if (!corpo || !mac) return null;
    try {
      if (!(await crypto.subtle.verify("HMAC", await chaveMac, deB64(mac), enc.encode(`${tipo}:${corpo}`)))) return null;
      const o = objeto(corpo) as T;
      return o.exp > agora() ? o : null;
    } catch { return null; }
  }

  const resposta = (status: number, corpo: string | null, cab: Record<string, string> = {}, cookies: string[] = []) => {
    const h = new Headers({ "cache-control": "no-store", ...cab });
    for (const k of cookies) h.append("set-cookie", k);
    return new Response(corpo, { status, headers: h });
  };
  const ir = (status: number, para: string, cookies: string[] = []) => resposta(status, null, { location: para }, cookies);
  const json = (status: number, v: object) => resposta(status, JSON.stringify(v), { "content-type": "application/json" });
  const pagina = (status: number, msg: string, link: string, rotulo: string, cookies: string[] = []) => {
    const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string);
    return resposta(status, `<!doctype html><meta charset="utf-8"><title>Liebe</title><body style="font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0;background:#f6f1f2"><div style="text-align:center"><p>${esc(msg)}</p><p><a href="${esc(link)}">${esc(rotulo)}</a></p></div>`,
      { "content-type": "text/html; charset=utf-8" }, cookies);
  };

  async function chavePublica(kid: string) {
    for (let i = 0; i < 2; i++) {
      if (i === 1 || chaves.de !== c.url || Date.now() - chaves.em > 3600000) {
        const r = await fetch(`${c.url}/oidc/jwks`, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`jwks ${r.status}`);
        chaves = { de: c.url, em: Date.now(), keys: (await r.json()).keys || [] };
      }
      const k = chaves.keys.find((x) => x.kid === kid);
      if (k) return crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    }
    throw new Error("chave desconhecida");
  }

  async function conferirIdToken(token: string, nonce: string) {
    const [h, p, s] = token.split(".");
    const cab = objeto(h);
    if (cab.alg !== "RS256") throw new Error("alg");
    if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", await chavePublica(cab.kid), deB64(s), enc.encode(`${h}.${p}`)))) throw new Error("assinatura");
    const d = objeto(p);
    if (d.iss !== c.url) throw new Error("iss");
    if (d.aud !== c.clientId) throw new Error("aud");
    if (!(d.exp > agora() - 120)) throw new Error("exp");
    if (!nonce || d.nonce !== nonce) throw new Error("nonce");
    return d;
  }

  async function mandarParaOHub(voltar: string) {
    const f: Fluxo = { s: aleatorio(16), n: aleatorio(16), v: aleatorio(32), voltar: caminhoInterno(voltar), exp: agora() + 600 };
    const desafio = b64(await crypto.subtle.digest("SHA-256", enc.encode(f.v)));
    const q = new URLSearchParams({ client_id: c.clientId, redirect_uri: c.retorno, response_type: "code", scope: "openid profile email",
      state: f.s, nonce: f.n, code_challenge: desafio, code_challenge_method: "S256" });
    return ir(302, `${c.url}/oidc/autorizar?${q}`, [cookie(COOKIE_FLUXO, await assinar(COOKIE_FLUXO, f), 600)]);
  }

  async function volta(req: Request, q: URLSearchParams) {
    const f = await abrir<Fluxo>(COOKIE_FLUXO, req);
    const limpa = cookie(COOKIE_FLUXO, "", 0);
    if (q.get("error") === "access_denied") return pagina(403, "Você ainda não tem acesso ao Plano de Produção. Peça à TI pelo Liebe Hub.", c.url, "Voltar", [limpa]);
    // Sem recomeçar sozinho: com cookies bloqueados, o navegador ficaria girando entre o site e o Hub
    if (!f || !q.get("state") || q.get("state") !== f.s) return pagina(400, "A entrada expirou ou foi aberta em outra aba.", f?.voltar || "/", "Entrar de novo", [limpa]);
    if (q.get("error") || !q.get("code")) return pagina(400, "A entrada pelo Liebe Hub não terminou. Tente de novo.", "/", "Entrar de novo", [limpa]);
    try {
      const r = await fetch(`${c.url}/oidc/token`, { method: "POST", signal: AbortSignal.timeout(15000), headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code: q.get("code") as string, redirect_uri: c.retorno, client_id: c.clientId, client_secret: c.clientSecret, code_verifier: f.v, porteiro_versao: VERSAO_PORTEIRO }).toString() });
      if (!r.ok) throw new Error(`token ${r.status}`);
      const d = await conferirIdToken((await r.json()).id_token, f.n);
      // "Ver como": um super admin vendo este site com a visão de outra pessoa. Só leitura, e a sessão não passa do fim da visão.
      const visao = d.liebe_somente_leitura === true && d.liebe_visto_por && d.liebe_visao_ate ? { por: String(d.liebe_visto_por), ate: Number(d.liebe_visao_ate) } : null;
      const seg = visao ? Math.max(1, Math.min(c.horas * 3600, visao.ate - agora())) : c.horas * 3600;
      const pessoa: Pessoa = { sub: d.sub, email: d.email, nome: d.name || d.email, permissoes: d.liebe_permissoes || [], exp: agora() + seg, ...(visao ? { visao: { por: visao.por } } : {}) };
      conferidos.delete(chaveConferida(pessoa));
      return ir(303, origem + f.voltar, [limpa, cookie(COOKIE_SESSAO, await assinar(COOKIE_SESSAO, pessoa), seg)]);
    } catch (e) {
      console.error("[hub] entrada falhou:", (e as Error).message);
      return pagina(502, "Não deu para confirmar a entrada com o Liebe Hub. Tente de novo.", "/", "Entrar de novo", [limpa]);
    }
  }

  // De 10 em 10 minutos pergunta ao Hub se a pessoa ainda pode entrar: perder o acesso (ou o super admin) vale logo, sem
  // esperar a sessão vencer. Hub fora do ar: vale a última resposta por até 2 h; sem resposta, o site NÃO deixa passar (503).
  type Resposta = { entra: boolean; liebe_permissoes?: string[] } | null;
  const conferidos = new Map<string, { em: number; vale: number; bom?: { r: Resposta; em: number }; p: Promise<Resposta> }>();
  const VALIDADE_SEM_HUB = 2 * 3600000;
  const chaveConferida = (p: { sub: string; visao?: { por: string } }) => `${p.sub}:${p.visao?.por || ""}`; // a visão de alguém não se mistura com a sessão da própria pessoa
  function conferir(p: Pessoa): Promise<Resposta> {
    const sub = p.sub;
    const chave = chaveConferida(p);
    const agoraMs = Date.now();
    let x = conferidos.get(chave);
    if (!x || agoraMs - x.em > x.vale) {
      if (conferidos.size > 5000) conferidos.clear();
      const antes = x?.bom;
      const nx: { em: number; vale: number; bom?: { r: Resposta; em: number }; p: Promise<Resposta> } = { em: agoraMs, vale: p.visao ? 60000 : 600000, bom: antes, p: Promise.resolve(null) }; // a visão confere a cada minuto: ao voltar a ser o admin, o site derruba logo
      nx.p = fetch(`${c.url}/oidc/conferir`, { method: "POST", signal: AbortSignal.timeout(5000), headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, sub, porteiro_versao: VERSAO_PORTEIRO, ...(p.visao ? { visto_por: p.visao.por } : {}) }) })
        .then(async (r) => { if (!r.ok) throw new Error(`conferir ${r.status}`); const j = (await r.json()) as Resposta; nx.bom = { r: j, em: agoraMs }; return j; })
        .catch(() => { nx.vale = 15000; return !p.visao && antes && agoraMs - antes.em <= VALIDADE_SEM_HUB ? antes.r : null; }); // Hub fora: tenta de novo em 15 s; a visão nunca vale com o Hub fora
      conferidos.set(chave, nx);
      x = nx;
    }
    return x.p;
  }
  // "sem-hub": o Hub não respondeu e não há resposta recente para valer
  const pessoaDe = async (req: Request): Promise<Pessoa | null | "sem-hub"> => {
    const pessoa = await abrir<Pessoa>(COOKIE_SESSAO, req);
    if (!pessoa) return null;
    if (!pessoa.sub) return null;
    const r = await conferir(pessoa);
    if (!r) return "sem-hub";
    return r.entra ? { ...pessoa, permissoes: r.liebe_permissoes || [] } : null;
  };

  // Decide o que fazer com cada pedido. `caminho` é o pathname já tratado pelo Next.
  async function decidir(req: Request, caminho: string, busca: string): Promise<Decisao> {
    const fim = (resposta: Response): Decisao => ({ tipo: "resposta", resposta });
    if (caminho === "/auth/hub/versao" && req.method === "GET") { // o vigia confere o que está no ar; só dados públicos
      return fim(json(200, { commit: (process.env.RENDER_GIT_COMMIT || "").slice(0, 7), branch: process.env.RENDER_GIT_BRANCH || "", porteiro: VERSAO_PORTEIRO }));
    }
    if (caminho === "/auth/hub/volta") return fim(await volta(req, new URLSearchParams(busca)));
    if (caminho === "/auth/hub/painel") return fim(ir(302, `${c.url}/`)); // volta ao Hub, sem sair
    if (caminho === "/auth/hub/sair") return fim(ir(302, `${c.url}/oidc/sair?client_id=${encodeURIComponent(c.clientId)}`, [cookie(COOKIE_SESSAO, "", 0)])); // sai de vez: deste site e do Hub
    const ehApi = /^\/api(\/|$)/i.test(caminho);
    const pessoa = await pessoaDe(req);
    if (pessoa === "sem-hub") {
      const abrindo = req.method === "GET" && !ehApi && !caminho.startsWith("/auth/") && (req.headers.get("accept") || "").includes("text/html");
      return fim(abrindo ? pagina(503, "O Liebe Hub está acordando. Tente de novo em 1 minuto.", caminho + busca, "Tentar de novo") : json(503, { detail: "O Liebe Hub não respondeu. Tente de novo em 1 minuto." }));
    }
    if (!pessoa) {
      // Só abrir uma página leva ao Hub. Imagem, script e API não: trocariam o cookie do login em andamento.
      const abrindo = req.method === "GET" && !ehApi && !caminho.startsWith("/auth/") && (req.headers.get("accept") || "").includes("text/html");
      return fim(abrindo ? await mandarParaOHub(caminho + busca) : json(401, { detail: "Entre pelo Liebe Hub." }));
    }
    // Visão de outra pessoa: nada que não seja leitura passa, nem para as telas nem para a API
    if (pessoa.visao && !["GET", "HEAD", "OPTIONS"].includes(req.method)) return fim(json(403, { detail: "Modo visualização: nada pode ser enviado. Volte a ser você no Liebe Hub." }));
    if (caminho === "/auth/hub/eu") return fim(json(200, { nome: pessoa.nome, email: pessoa.email }));
    if (!pessoa.permissoes.includes("acessar")) return fim(json(403, { detail: "Você não tem permissão para isto." }));
    return ehApi ? { tipo: "api", pessoa, destino: c.api + caminho + busca } : { tipo: "seguir", pessoa };
  }

  // Cabeçalhos do pedido à API: prova de que passou pela porta e quem é. Os cookies não seguem para lá.
  function cabecalhosDaApi(originais: Headers, pessoa: Pessoa) {
    const h = new Headers(originais);
    for (const k of ["cookie", "authorization", "x-usuario"]) h.delete(k);
    h.set("x-liebe-porteiro", c.chave);
    h.set("x-liebe-usuario", encodeURIComponent(pessoa.nome));
    return h;
  }

  return { decidir, cabecalhosDaApi };
}
