// Porta da API com o login do Liebe Hub (LIEBE_HUB_OBRIGATORIO=1). Desligado (padrão), nada muda.
// Quem faz o login é a tela (planodeproducao-web, ver frontend/app/lib/porteiro.ts): ela repassa cada pedido com a chave
// LIEBE_PORTEIRO_CHAVE (a mesma nos dois serviços). Sem a chave, o pedido é recusado: ninguém usa a API direto.
const crypto = require("crypto");

function protegerApi(app, env = process.env) {
  if (String(env.LIEBE_HUB_OBRIGATORIO || "").trim() !== "1") return false;
  const chave = String(env.LIEBE_PORTEIRO_CHAVE || "").trim();
  const senha = String(env.ADMIN_PASSWORD || "").trim();
  // Pediu para ligar mas faltou configuração: não sobe aberto por engano.
  if (chave.length < 32) throw new Error("LIEBE_HUB_OBRIGATORIO=1, mas LIEBE_PORTEIRO_CHAVE falta ou é curta (mínimo 32).");
  const hash = (v) => crypto.createHash("sha256").update(String(v || "")).digest();
  const esperado = hash(chave);
  app.use((req, res, next) => {
    if (req.path === "/health" && (req.method === "GET" || req.method === "HEAD")) return next(); // checagem do Render
    if (!crypto.timingSafeEqual(hash(req.headers["x-liebe-porteiro"]), esperado)) return res.status(401).json({ error: "Entre pelo Liebe Hub." });
    if (req.path.toLowerCase().startsWith("/api/admin/login")) return res.status(404).json({ error: "Entre pelo Liebe Hub." }); // a senha antiga não vale mais
    // Quem tem acesso no Hub faz tudo, como quem tinha a senha: as rotas continuam conferindo a senha, posta aqui.
    req.headers.authorization = `Bearer ${senha}`;
    return next();
  });
  return true;
}

// Para os pedidos que a API faz a si mesma (aquecer o cache): eles também passam pela porta.
function cabecalhoInterno(env = process.env) {
  return String(env.LIEBE_HUB_OBRIGATORIO || "").trim() === "1" ? { "x-liebe-porteiro": String(env.LIEBE_PORTEIRO_CHAVE || "").trim() } : {};
}

module.exports = { protegerApi, cabecalhoInterno };
