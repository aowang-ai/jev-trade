import { verifyDecision, type OrderIntent, type PublicKey, type SignedDecision } from "@a2m-protocol/core";
import { A2MError, createClient, type Client, type DecisionResult, type OrderDetail, type PlaceResult } from "@a2m-protocol/sdk";
import { formatPrice, formatSize } from "@nktkas/hyperliquid/utils";
import type { A2MMeta, A2MQuoteAudit, A2MSignedDecision, Quote, Side } from "./types";

const TERMINAL_ORDER_STATES = new Set(["filled", "cancelled", "rejected", "expired", "replaced"]);
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;

export interface A2MSubmitParams {
  coin: string;
  side: Side;
  size: number;
  price: number;
  szDecimals: number;
  reduceOnly: boolean;
  leverage?: number;
  dryRun: boolean;
  intentId?: string;
}

export interface A2MSubmitOutcome {
  quote: Quote;
  accountAddress?: `0x${string}`;
  filled?: {
    price: number;
    size: number;
    txHash: string | null;
    feeUsd?: number;
  };
}

export interface A2MExecutorOptions {
  baseUrl: string;
  token: string;
  venue?: string;
  pollAttempts?: number;
  pollIntervalMs?: number;
  /** Optional custom client for testing. */
  client?: Client;
}

export function buildHyperliquidIntent(params: {
  coin: string;
  side: Side;
  size: number;
  price: number;
  szDecimals: number;
  reduceOnly: boolean;
  leverage?: number;
  venue?: string;
  intentId?: string;
}): OrderIntent {
  const qty = formatSize(params.size, params.szDecimals);
  const limitPrice = formatPrice(params.price, params.szDecimals);
  const intent: OrderIntent = {
    intent_id: params.intentId ?? crypto.randomUUID(),
    venue: params.venue ?? "hyperliquid",
    instrument: params.coin,
    side: params.side,
    qty,
    order_type: "limit",
    limit_price: limitPrice,
    time_in_force: "ioc",
  };
  if (params.reduceOnly) {
    intent.reduce_only = true;
  } else if (params.leverage != null && Number.isFinite(params.leverage) && params.leverage >= 1) {
    intent.leverage = String(Math.round(params.leverage));
  }
  return intent;
}

export function accountAddressFromDecision(signed: SignedDecision): `0x${string}` | undefined {
  const ref = signed?.decision?.account_key?.account_ref;
  if (typeof ref === "string" && EVM_ADDR_RE.test(ref.trim())) {
    return ref.trim() as `0x${string}`;
  }
  const sub = signed?.decision?.account_key?.subaccount_ref;
  if (typeof sub === "string" && EVM_ADDR_RE.test(sub.trim())) {
    return sub.trim() as `0x${string}`;
  }
  return undefined;
}

function numericOrderId(raw: string | undefined): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function positiveNum(raw: string | undefined, fallback: number): number {
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function nonNegNum(raw: string | undefined): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * Managed execution adapter powered by `@a2m-protocol/sdk` and verified locally via
 * `@a2m-protocol/core` (zero Hyperliquid private keys in the bot process).
 */
export class A2MManagedExecutor {
  readonly baseUrl: string;
  readonly venue: string;
  private readonly client: Client;
  private readonly pollAttempts: number;
  private readonly pollIntervalMs: number;
  private cachedKeys: PublicKey[] = [];

  constructor(opts: A2MExecutorOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.venue = opts.venue ?? "hyperliquid";
    this.pollAttempts = Math.max(0, opts.pollAttempts ?? 2);
    this.pollIntervalMs = Math.max(20, opts.pollIntervalMs ?? 250);
    this.client = opts.client ?? createClient({ baseUrl: this.baseUrl, token: opts.token });
  }

  get trustedKeys(): PublicKey[] {
    return this.cachedKeys.slice();
  }

  async init(): Promise<PublicKey[]> {
    return this.refreshKeys();
  }

  async refreshKeys(): Promise<PublicKey[]> {
    const keys = await this.client.keys();
    this.cachedKeys = keys;
    return keys;
  }

  meta(dryRun: boolean): A2MMeta {
    return {
      enabled: true,
      mode: dryRun ? "check" : "managed",
      baseUrl: this.baseUrl,
      venue: this.venue,
      keylessBot: true,
      tif: "ioc",
      trustedKeys: this.trustedKeys,
    };
  }

  private async verify(signed: SignedDecision): Promise<boolean> {
    const keyId = signed.decision?.key_id;
    if (!this.cachedKeys.length || (keyId && !this.cachedKeys.some((k) => k.key_id === keyId))) {
      await this.refreshKeys().catch(() => {});
    }
    if (!this.cachedKeys.length) return false;
    try {
      return await verifyDecision(signed, this.cachedKeys);
    } catch {
      return false;
    }
  }

  private async settleOrder(clientOrderId: string, initial: PlaceResult["order"]): Promise<OrderDetail | null> {
    if (initial && TERMINAL_ORDER_STATES.has(initial.state)) return null;
    let latest: OrderDetail | null = null;
    for (let i = 0; i < this.pollAttempts; i++) {
      if (i > 0) await Bun.sleep(this.pollIntervalMs);
      try {
        latest = await this.client.getOrder(clientOrderId);
        if (TERMINAL_ORDER_STATES.has(latest.order.state)) return latest;
      } catch {
        return latest;
      }
    }
    return latest;
  }

  async submit(params: A2MSubmitParams): Promise<A2MSubmitOutcome> {
    const intent = buildHyperliquidIntent({
      coin: params.coin,
      side: params.side,
      size: params.size,
      price: params.price,
      szDecimals: params.szDecimals,
      reduceOnly: params.reduceOnly,
      leverage: params.leverage,
      venue: this.venue,
      intentId: params.intentId,
    });
    const mode: "managed" | "check" = params.dryRun ? "check" : "managed";

    let reply: DecisionResult | PlaceResult;
    try {
      reply = params.dryRun ? await this.client.check(intent) : await this.client.place(intent);
    } catch (e) {
      const msg = e instanceof A2MError ? `${e.code}: ${e.message}` : (e as Error).message;
      console.warn(`${params.coin} a2m ${mode}: ${msg.slice(0, 180)}`);
      return {
        quote: {
          side: params.side,
          price: params.price,
          size: params.size,
          txHash: null,
          cancel: [],
          status: "reverted",
          orderId: null,
          capped: false,
          reduceOnly: params.reduceOnly,
          taker: true,
        },
      };
    }

    const signed = reply.decision;
    const dec = signed.decision;
    const serverVerified = await this.verify(signed);
    const accountAddress = accountAddressFromDecision(signed);
    const verdict = dec.verdict;
    const approvedSize = positiveNum(dec.qty, params.size);
    const capped = verdict === "RESIZE";

    const placeReply = reply as PlaceResult;
    let order = placeReply.order;
    const clientOrderId = order?.client_order_id ?? placeReply.client_order_id ?? dec.client_order_id;
    let detail: OrderDetail | null = null;
    if (!params.dryRun && serverVerified && (verdict === "ACCEPT" || verdict === "RESIZE") && clientOrderId) {
      detail = await this.settleOrder(clientOrderId, order);
      if (detail?.order) order = detail.order;
    }

    const firstFill = detail?.fills?.[0];
    const txHash = firstFill?.tx_hash ?? null;
    const filledQty = nonNegNum(order?.filled_qty) ?? 0;
    const avgPx = positiveNum(order?.avg_px, params.price);
    const feeUsd = nonNegNum(order?.fees);

    const audit: A2MQuoteAudit = {
      mode,
      decisionId: dec.decision_id,
      intentId: dec.intent_id,
      ...(clientOrderId ? { clientOrderId } : {}),
      ...(order?.venue_order_id ? { venueOrderId: order.venue_order_id } : {}),
      ...(order?.state ? { orderState: order.state } : {}),
      verdict,
      enforcement: dec.enforcement,
      ...(dec.code ? { code: dec.code } : reply.error?.code ? { code: reply.error.code } : {}),
      ...(dec.message ? { message: dec.message } : reply.error?.message ? { message: reply.error.message } : {}),
      requestedQty: dec.requested_qty ?? intent.qty,
      ...(dec.qty ? { approvedQty: dec.qty } : {}),
      serverVerified,
      keyId: dec.key_id,
      signedDecision: signed as unknown as A2MSignedDecision,
    };

    if (!serverVerified) {
      console.warn(`${params.coin} a2m signature verification FAILED for decision ${dec.decision_id}`);
      return {
        accountAddress,
        quote: {
          side: params.side,
          price: params.price,
          size: approvedSize,
          txHash: null,
          cancel: [],
          status: "reverted",
          orderId: null,
          capped,
          reduceOnly: params.reduceOnly,
          taker: true,
          a2m: audit,
        },
      };
    }

    if (params.dryRun) {
      const ok = verdict === "CHECK_PASS" || verdict === "ACCEPT" || verdict === "RESIZE";
      return {
        accountAddress,
        quote: {
          side: params.side,
          price: params.price,
          size: approvedSize,
          txHash: null,
          cancel: [],
          status: ok ? "sim" : "reverted",
          orderId: null,
          capped,
          reduceOnly: params.reduceOnly,
          taker: true,
          a2m: audit,
        },
      };
    }

    if (verdict !== "ACCEPT" && verdict !== "RESIZE") {
      return {
        accountAddress,
        quote: {
          side: params.side,
          price: params.price,
          size: approvedSize,
          txHash: null,
          cancel: [],
          status: "reverted",
          orderId: null,
          capped,
          reduceOnly: params.reduceOnly,
          taker: true,
          a2m: audit,
        },
      };
    }

    const rejectedAtVenue =
      order != null &&
      (order.state === "rejected" || order.state === "cancelled" || order.state === "expired") &&
      filledQty <= 0;

    if (rejectedAtVenue) {
      return {
        accountAddress,
        quote: {
          side: params.side,
          price: params.price,
          size: approvedSize,
          txHash,
          cancel: [],
          status: "reverted",
          orderId: numericOrderId(order?.venue_order_id),
          capped,
          reduceOnly: params.reduceOnly,
          taker: true,
          a2m: audit,
        },
      };
    }

    return {
      accountAddress,
      quote: {
        side: params.side,
        price: filledQty > 0 ? avgPx : params.price,
        size: filledQty > 0 ? filledQty : approvedSize,
        txHash,
        cancel: [],
        status: "placed",
        orderId: numericOrderId(order?.venue_order_id),
        capped,
        reduceOnly: params.reduceOnly,
        taker: true,
        a2m: audit,
      },
      ...(filledQty > 0
        ? {
            filled: {
              price: avgPx,
              size: filledQty,
              txHash,
              ...(feeUsd != null ? { feeUsd } : {}),
            },
          }
        : {}),
    };
  }
}
