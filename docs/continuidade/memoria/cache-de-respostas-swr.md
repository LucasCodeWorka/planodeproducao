---
name: cache-de-respostas-swr
description: "Since 23/11/2026, slow GET routes are served from an in-process stale-while-revalidate cache; check X-Cache headers before blaming a formula"
metadata:
  node_type: memory
  type: project
  originSessionId: 5c31d147-41aa-4f89-9c6f-2c708c4a58d1
  modified: 2026-11-23T13:35:32.718Z
---

Since 23/11/2026 `src/services/cacheRespostas.js` serves slow GET routes (distribution, plano-ano, plano-por-mes-real, min-peca-move, EL, gap-mensal and others) immediately, even when stale, and redoes them in the background.
- **Headers:** `X-Cache: HIT/STALE` and `X-Cache-Idade`.
- **Inspection:** `GET /api/cache-respostas` lists the stored entries.
- **Bypass:** `refresh=true` skips the cache.
- **Clearing:** any POST, PUT or DELETE that is not read-only clears it.

The distribution also keeps its database reads in `baseDistribuicao`, so a scenario change costs about 0.3 s instead of about 29 s.

The shared database has refused connections ("remaining connection slots are reserved"). That is why warm-up and refresh run one route at a time.

**Why:** the PCP needs the Plano 2027 pela lista view to open quickly. Cold, it took about 100 s, about 70 s of which was the Visão Geral plan.

**How to apply:** when a number on screen looks old, look at `X-Cache-Idade` first; this extends [[valor-antigo-na-tela-e-cache]]. Never add parallel warm-up. After a Render deploy the cache is empty until the boot warm-up finishes, which took about 7 min locally; see [[disco-do-render-e-efemero]].
