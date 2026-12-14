# Jev Trade

[![Live desk](https://img.shields.io/badge/live-jev--trade.com-111)](https://www.jev-trade.com/)
[![@a2m-protocol/sdk](https://img.shields.io/npm/v/%40a2m-protocol%2Fsdk?label=%40a2m-protocol%2Fsdk&color=111)](https://www.npmjs.com/package/@a2m-protocol/sdk)
[![@a2m-protocol/core](https://img.shields.io/npm/v/%40a2m-protocol%2Fcore?label=%40a2m-protocol%2Fcore&color=111)](https://www.npmjs.com/package/@a2m-protocol/core)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](LICENSE)

I built a trading bot with Jev on Hyperliquid — powered by **[A2M (Agent-to-Markets)](https://a2m.dev)** managed execution with **zero exchange private keys in the bot**. Jev reads the live Hyperliquid book every tick and answers open, close, or hold. Orders are authorized and executed via [`@a2m-protocol/sdk`](https://www.npmjs.com/package/@a2m-protocol/sdk) (`https://api.finaiway.com`), and every Ed25519-signed decision is verified offline in both the bot and your browser via [`@a2m-protocol/core`](https://www.npmjs.com/package/@a2m-protocol/core).

```text
Hyperliquid WS (read-only book) ─▶ Jev (open / close / hold)
                                        │
                                        ▼
                       @a2m-protocol/sdk (limit + IOC)
                                        │
                                        ▼
                  FinaiWay Control Plane (Finn + FairX) ─▶ Hyperliquid
                                        │
                                        ▼
               @a2m-protocol/core (Ed25519 verify in bot & browser)
```

**[Watch the live desk](https://www.jev-trade.com/)**

[![Jev Trade live desk](assets/desk.png)](https://www.jev-trade.com/)

Jev makes the call. Hold is one of its answers, so a tick can end with no order. Position, balance, and PnL come from Hyperliquid.

Based on [jev-trader](https://github.com/jarrodwatts/jev-trader) by Jarrod Watts (MIT). Venue is Hyperliquid, not Monad / Kuru.

## What you are looking at

- Five isolated sleeves: BTC, ETH, SOL, DOGE, BNB. Each has its own wallet and its own Jev call.
- The left pane is the live book as candles. Green and red marks are fills. The entry line is the open position.
- The right pane is the latest Jev call and the tape of every tick.
- The table is Positions and Trades, the same split a futures desk uses.

A live key on testnet or mainnet sends real orders. Start with a dry run.

## How a tick works

1. The bot reads the book.
2. Jev picks long or short, then open, close, or hold.
3. An entry is a post-only Alo quote one tick inside the touch, so it sits on the maker side until a taker hits it.
4. An exit is an Ioc that crosses the touch and fills on the spot.
5. Hold sends no order and pulls any resting quote Jev no longer wants.

The bot is Bun on port 3000. The dashboard is Next in `web/` on port 3001. Keys, evaluate, and orders stay on the Bun process.

## Dry run

[Bun](https://bun.sh) 1.2 or newer. No `PRIVATE_KEY` means a dry run: real book, real decisions, simulated fills. Default `MODEL=mock` is a momentum stand-in and needs no API key.

```sh
cp .env.example .env
bun install
bun run start
```

Dashboard (second terminal):

```sh
cp web/.env.example web/.env.local
bun run dev:web
```

Open http://localhost:3001. The page reads `$NEXT_PUBLIC_API_URL/events` (default `http://localhost:3000`).

## Live Jev

Set `MODEL=jev` and pick an API. Official TypeSafe is the default.

```sh
MODEL=jev
JEV_PROVIDER=typesafe
TYPESAFE_API_KEY=
# JEV_MODEL_ID defaults to jev-latest
```

Get a key from [docs.typesafe.ai](https://docs.typesafe.ai/).

Vercel AI Gateway is still supported:

```sh
MODEL=jev
JEV_PROVIDER=gateway
AI_GATEWAY_API_KEY=
# JEV_MODEL_ID defaults to typesafe-ai/jev
```

If `JEV_PROVIDER` is unset, the bot uses TypeSafe when `TYPESAFE_API_KEY` is set, otherwise Gateway when `AI_GATEWAY_API_KEY` is set.

## A2M Managed Execution (Zero Venue Keys, Recommended)

Instead of giving the bot raw Hyperliquid private keys, run with `EXECUTION_PROVIDER=a2m` backed by [`@a2m-protocol/sdk`](https://www.npmjs.com/package/@a2m-protocol/sdk) and [`@a2m-protocol/core`](https://www.npmjs.com/package/@a2m-protocol/core):

```sh
EXECUTION_PROVIDER=a2m
A2M_BASE_URL=https://api.finaiway.com
A2M_AGENT_TOKEN=                 # shared FinaiWay agent key (no Hyperliquid private key needed)
A2M_WATCH_ADDRESS=0x...          # optional read-only Hyperliquid address for live WS balance/fills
HL_TESTNET=true
MODEL=jev
TYPESAFE_API_KEY=
DRY_RUN=false                    # set true to call client.check() for signed pre-trade checks without fills
```

- **Best-practice order flow**: Managed entries and exits both use slippage-bounded **`limit` + `ioc`** orders (`reduce_only: true` on closes, per-coin open cooldown `A2M_ORDER_COOLDOWN_MS=10000`, zero orphaned resting orders).
- **Cryptographic audit**: Every order carries an Ed25519 `SignedDecision` verified offline via `@a2m-protocol/core` in both the Bun bot and the Next.js dashboard (click any A2M badge in `CALLS` to inspect and copy a standalone verification snippet).

## Direct testnet orders (legacy local-key mode)

1. Keep `HL_TESTNET=true`.
2. Set `PRIVATE_KEY` for the first coin (BTC).
3. Copy `.wallets.example.json` to `.wallets.json` and put a key on each other sleeve. Or set `WALLETS_JSON`.
4. Get mock USDC from https://app.hyperliquid-testnet.xyz/drip. The faucet only pays addresses that have deposited on mainnet.
5. Leave `DRY_RUN=false`. A missing key on a sleeve still dry-runs that sleeve.

`HL_TESTNET=false` is mainnet. Do not flip that until you mean it.

## Tests

```sh
bun test
```

CI runs the same command on push and pull request.

## Env

See [`.env.example`](.env.example). The ones that change behavior:

| Variable | Default | Meaning |
| --- | --- | --- |
| `HL_COINS` | `BTC,ETH,SOL,DOGE,BNB` | Sleeves to run |
| `HL_TESTNET` | `true` | `false` is mainnet |
| `MODEL` | `mock` | `jev` needs a TypeSafe or Gateway key |
| `JEV_PROVIDER` | `typesafe` | `typesafe` or `gateway` |
| `TYPESAFE_API_KEY` | empty | Official TypeSafe key |
| `AI_GATEWAY_API_KEY` | empty | Vercel AI Gateway key |
| `PRIVATE_KEY` | empty | First coin. Empty is a dry run |
| `DRY_RUN` | `false` | `true` simulates every sleeve |
| `TICK_MS` | `2000` | Decision + requote cadence |
| `PRICE_MS` | `200` | Chart and mid prints. Does not call Jev |
| `QUOTE_USD` | `40` | Quote notional per tick |
| `CLOSE_SLIPPAGE_BPS` | `5` | How far an exit crosses the touch |
| `PORT` | `3000` | Bot SSE |

## Endpoints

- `GET /` snapshot: model, sleeves, latestByCoin
- `GET /history` last 1000 ticks per coin
- `GET /tape` all-time mid series plus fill marks per coin
- `GET /events` SSE: `snapshot` on connect (`historyByCoin`, `tapeByCoin`), then `block`, `quote`, `fill` keyed by coin

## Cloudflare

Production deploy steps (Container bot + OpenNext dashboard) are in [DEPLOY.md](DEPLOY.md). Default Cloudflare config is dry-run safe (`MODEL=mock`, no keys in repo).

## Layout

```
src/           Bun bot
test/          bun tests
web/           Next dashboard
assets/        README shots of the live desk
```

## License

MIT. Copyright 2026 aowang. Includes MIT code originally published as jev-trader by Jarrod Watts.
