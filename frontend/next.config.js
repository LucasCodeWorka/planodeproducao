/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Com o login do Hub a tela repassa /api à API; há cálculos que passam de 30 s (o padrão do Next)
  experimental: { proxyTimeout: 600_000 },
  // Vale no build: avisa as telas que o login é pelo Hub
  env: { NEXT_PUBLIC_LIEBE_HUB: process.env.LIEBE_HUB_OBRIGATORIO || '' },
}

module.exports = nextConfig
