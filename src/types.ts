/** Wire types. Copied to web/src/lib/bot-types.ts. Keep both files identical. */
export type Action = "buy" | "sell" | "hold";
export type Side = "buy" | "sell";
export type Bias = "long" | "short";
/** `hold` posts nothing and pulls any resting quote. */
export type Intent = "open" | "close" | "hold";

export interface Book {
  block: number;
  bid: number;
  ask: number;
  mid: number;
  spreadBps: number;
  /** (bidDepth - askDepth) / (bidDepth + askDepth) within 1% of mid. -1..1 */
  imbalance: number;
  levels: { bids: [number, number][]; asks: [number, number][] };
  depthBps: { [band: string]: { bid: number; ask: number } };
}

export interface A2MPublicKey {
  key_id: string;
  algorithm: string;
  public_key: string;
}

export interface A2MSignedDecision {
  decision: Record<string, unknown> & {
    schema_version: number;
    key_id: string;
    decision_id: string;
    intent_id: string;
    verdict: string;
    enforcement: string;
    instrument: string;
    side?: Side;
    qty?: string;
    requested_qty?: string;
    order_type: string;
    limit_price?: string;
    time_in_force: string;
    reduce_only: boolean;
    leverage: string;
    code?: string;
    message?: string;
    issued_at: string;
    expires_at: string;
  };
  signature: string;
}

export interface A2MQuoteAudit {
  mode: "managed" | "check";
  decisionId: string;
  intentId: string;
  clientOrderId?: string;
  venueOrderId?: string;
  orderState?: string;
  verdict: string;
  enforcement?: string;
  code?: string;
  message?: string;
  requestedQty?: string;
  approvedQty?: string;
  serverVerified: boolean;
  keyId: string;
  signedDecision: A2MSignedDecision;
}

export interface A2MMeta {
  enabled: boolean;
  mode: "managed" | "check";
  baseUrl: string;
  venue: string;
  keylessBot: boolean;
  tif: "ioc";
  trustedKeys: A2MPublicKey[];
}

/** This tick's order. Direct entries rest post-only; exits and A2M managed orders cross as Ioc. */
export interface Quote {
  side: Side;
  price: number;
  size: number;
  txHash: string | null;
  cancel: number[];
  status: "placed" | "reverted" | "sim";
  orderId: number | null;
  capped: boolean;
  reduceOnly?: boolean;
  unchanged?: boolean;
  /** Ioc order that crossed the touch instead of resting on it. */
  taker?: boolean;
  /** A2M managed execution / pre-trade authorization audit payload. */
  a2m?: A2MQuoteAudit;
}

/** A taker hit one of our resting orders. */
export interface Fill {
  side: Side;
  size: number;
  price: number;
  txHash: string | null;
  orderId: number;
  simulated: boolean;
  feeUsd?: number;
  closedPnl?: number;
  dir?: "open" | "close" | "flip";
}

/** Compact tape print. Candles carry o/h/l/c. Fills sit on this series. */
export interface PricePoint {
  ts: number;
  mid: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  bar?: "1s" | "1m" | "15m";
  block?: number;
  fill?: {
    side: Side;
    price: number;
    size: number;
    dir?: "open" | "close" | "flip";
    hash?: string;
    closedPnl?: number;
    feeUsd?: number;
  };
}

export interface Decision {
  action: Action;
  intent?: Intent;
  bias?: Bias;
  leverage?: number;
  probabilities: {
    buy: number;
    sell: number;
    hold: number;
    long?: number;
    short?: number;
    open?: number;
    close?: number;
  };
  upIn10: number;
  latencyMs: number;
  late: boolean;
}

export interface Position {
  side: "long" | "short" | "flat";
  size: number;
  entryPrice: number | null;
  leverage: number | null;
  unrealizedUsd: number;
  unrealizedSz: number;
}

export interface Totals {
  blocks: number;
  decisions: number;
  quotes: number;
  fills: number;
  reverted: number;
  lateBlocks: number;
  jevUsd: number;
  gasSz: number;
  gasUsd: number;
  realizedUsd: number;
  pnlUsd: number;
  pnlSz: number;
  pnlPct: number;
}

export interface BlockEvent {
  coin: string;
  block: number;
  ts: number;
  mid: number;
  bestBid: number;
  bestAsk: number;
  spreadBps: number;
  decision: Decision | null;
  quote: Quote | null;
  fill: Fill | null;
  resting: { bidSz: number; askSz: number };
  position: Position;
  totals: Totals;
  /** Hyperliquid account equity for this sleeve wallet. */
  accountValue?: number | null;
  withdrawable?: number | null;
}

export interface SleeveMeta {
  coin: string;
  pair: string;
  label: string;
  wallet: string | null;
}

export type LiveAccountStatus = "ok" | "pending" | "unavailable";

/** Live Hyperliquid account row. Distinct from archived BlockEvent.accountValue. */
export interface LiveAccountSnapshot {
  coin: string;
  status: LiveAccountStatus;
  network: string;
  wallet: string | null;
  accountValue: number | null;
  withdrawable: number | null;
  updatedAt: number;
  position?: Position;
}

export interface Meta {
  model: string;
  wallet: string | null;
  dryRun: boolean;
  market: string;
  startedAt: number;
  venue: string;
  coin: string;
  pair: string;
  explorerTx: string;
  tickMs: number;
  sleeves: SleeveMeta[];
  /** Historical replay without trading or mock decision ticks. */
  restorationMode?: boolean;
  executionEnabled?: boolean;
  /** e.g. hyperliquid-testnet */
  networkLabel?: string;
  /** Latest imported block event timestamp (ms), when known. */
  historicalThroughTs?: number | null;
  /** Key under historyByCoin for legacy events.jsonl rows (no top-level coin). */
  legacyUnscopedCoin?: string;
  legacyUnscopedCount?: number;
  liveAccountsByCoin?: Record<string, LiveAccountSnapshot>;
  /** A2M managed execution status and Ed25519 trust keys for browser verification. */
  a2m?: A2MMeta;
}

export interface Timing {
  readMs: number;
  loopMs: number;
}
