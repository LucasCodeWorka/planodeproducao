import { NextResponse, type NextRequest } from "next/server";
import { configDoAmbiente, criarPorteiro } from "./app/lib/porteiro";

// Porta do site: com LIEBE_HUB_OBRIGATORIO=1 tudo passa pelo login do Liebe Hub (ver app/lib/porteiro.ts)
const config_ = configDoAmbiente(process.env);
const porteiro = config_ && criarPorteiro(config_);

export async function middleware(req: NextRequest) {
  if (!porteiro) return NextResponse.next();
  const d = await porteiro.decidir(req, req.nextUrl.pathname, req.nextUrl.search);
  if (d.tipo === "resposta") return d.resposta;
  if (d.tipo === "api") return NextResponse.rewrite(new URL(d.destino), { request: { headers: porteiro.cabecalhosDaApi(req.headers, d.pessoa) } });
  // Com o Hub não existe tela de senha
  if (req.nextUrl.pathname === "/login") return NextResponse.redirect(new URL("/", config_!.retorno));
  return NextResponse.next();
}

// Só o código estático do Next fica de fora (não tem dado nenhum)
export const config = { matcher: ["/((?!_next/static/).*)"] };
