"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import { applyLiveMid } from "./ohlc";
import type { A2MMeta, A2MPublicKey, LiveAccountSnapshot } from "./bot-types";
import type { BlockEvent, ConnectionState, FeedState, Fill, Meta, PricePoint, Quote, SleeveFeed } from "./types";

const CAP = 1000;
const RESTORATION_CAP = 50_000;
const TAPE_CAP = 200_000;
const BACKOFF_MIN = 1000;
const BACKOFF_MAX = 10_000;
const STALE_MS = 45_000;
/** First snapshot used to be multi-MB. Wait longer before calling the socket dead. */
const FIRST_EVENT_MS = 90_000;

interface Mark {
  ts: number;
  mid: number;
  bestBid: number;
  bestAsk: number;
  spreadBps: number;
}

interface SleeveMem extends SleeveFeed {
  latSum: number;
  latCount: number;
  mark: Mark | null;
}

interface State {
  meta: Meta | null;
  connection: ConnectionState;
  sleeves: Record<string, SleeveMem>;
  liveAccountsByCoin: Record<string, LiveAccountSnapshot>;
}

type Action =
  | { type: "snapshot"; meta: Meta | null; historyByCoin: Record<string, BlockEvent[]>; tapeByCoin: Record<string, PricePoint[]> }
  | { type: "history"; historyByCoin: Record<string, BlockEvent[]> }
  | { type: "block"; event: BlockEvent }
  | { type: "fill"; coin: string; block: number; fill: Fill; ts?: number }
  | { type: "quote"; coin: string; block: number; quote: Quote }
  | { type: "connection"; connection: ConnectionState }
  | { type: "tapes"; tapeByCoin: Record<string, PricePoint[]> }
  | { type: "price"; coin: string; mark: Mark }
  | { type: "account"; row: LiveAccountSnapshot }
  | { type: "accounts"; liveAccountsByCoin: Record<string, LiveAccountSnapshot> };

const emptySleeve = (): SleeveMem => ({
  events: [],
  tape: [],
  latest: null,
  avgLatencyMs: 0,
  latSum: 0,
  latCount: 0,
  mark: null,
});

function latencyOf(e: BlockEvent): number | null {
  const d = e?.decision;
  if (!d || d.late || typeof d.latencyMs !== "number" || !Number.isFinite(d.latencyMs)) return null;
  return d.latencyMs;
}

function indexOfBlock(events: BlockEvent[], block: number): number {
  for (let i = events.length - 1; i >= 0; i--) if (events[i].block === block) return i;
  return -1;
}

function avg(latSum: number, latCount: number): number {
  return latCount > 0 ? Math.round(latSum / latCount) : 0;
}

function insertFillPoint(tape: PricePoint[] | undefined, fill: Fill, ts: number): PricePoint[] {
  const cur = tape ?? [];
  const mark = { side: fill.side, price: fill.price, size: fill.size, dir: fill.dir, hash: fill.txHash ?? undefined };
  for (let i = cur.length - 1; i >= 0; i--) {
    const p = cur[i]!;
    if (p.fill && p.ts === ts && p.fill.side === fill.side && p.fill.price === fill.price && p.fill.size === fill.size) {
      return cur;
    }
  }
  const point: PricePoint = { ts, mid: fill.price, fill: mark };
  const next = cur.slice();
  let idx = next.length;
  for (let i = 0; i < next.length; i++) {
    if (next[i]!.ts > ts) {
      idx = i;
      break;
    }
  }
  next.splice(idx, 0, point);
  return next.length > TAPE_CAP ? next.slice(next.length - TAPE_CAP) : next;
}

function stubLatest(coin: string, mark: Mark): BlockEvent {
  return {
    coin,
    block: 0,
    ts: mark.ts,
    mid: mark.mid,
    bestBid: mark.bestBid,
    bestAsk: mark.bestAsk,
    spreadBps: mark.spreadBps,
    decision: null,
    quote: null,
    fill: null,
    resting: { bidSz: 0, askSz: 0 },
    position: { side: "flat", size: 0, entryPrice: null, leverage: null, unrealizedUsd: 0, unrealizedSz: 0 },
    totals: {
      blocks: 0, decisions: 0, quotes: 0, fills: 0, reverted: 0, lateBlocks: 0,
      jevUsd: 0, gasSz: 0, gasUsd: 0, realizedUsd: 0, pnlUsd: 0, pnlSz: 0, pnlPct: 0,
    },
  };
}

function lastRealDecision(s: SleeveMem): BlockEvent | null {
  if (s.latest?.decision && !s.latest.decision.late) return s.latest;
  for (let i = s.events.length - 1; i >= 0; i--) {
    const e = s.events[i]!;
    if (e.decision && !e.decision.late) return e;
  }
  return s.latest;
}

function paintLatest(coin: string, latest: BlockEvent | null, mark: Mark | null): BlockEvent | null {
  if (!mark) return latest;
  if (!latest) return stubLatest(coin, mark);
  if (mark.ts < latest.ts) return latest;
  return {
    ...latest,
    ts: mark.ts,
    mid: mark.mid,
    bestBid: mark.bestBid,
    bestAsk: mark.bestAsk,
    spreadBps: mark.spreadBps,
  };
}

function viewOf(s: SleeveMem): SleeveMem {
  return { ...s, avgLatencyMs: avg(s.latSum, s.latCount) };
}

function replaceSleeve(state: State, coin: string, next: SleeveMem): State {
  return { ...state, sleeves: { ...state.sleeves, [coin]: viewOf(next) } };
}

function eventCap(meta: Meta | null | undefined) {
  return meta?.restorationMode ? RESTORATION_CAP : CAP;
}

function fromHistory(history: BlockEvent[], tape: PricePoint[], meta?: Meta | null): SleeveMem {
  const cap = eventCap(meta);
  const events = history.length > cap ? history.slice(history.length - cap) : history;
  let latSum = 0;
  let latCount = 0;
  for (const e of events) {
    const l = latencyOf(e);
    if (l !== null) {
      latSum += l;
      latCount++;
    }
  }
  const latest = events.length ? events[events.length - 1]! : null;
  return viewOf({
    events,
    tape,
    latest,
    avgLatencyMs: 0,
    latSum,
    latCount,
    mark: latest
      ? { ts: latest.ts, mid: latest.mid, bestBid: latest.bestBid, bestAsk: latest.bestAsk, spreadBps: latest.spreadBps }
      : null,
  });
}

function applyBlock(s: SleeveMem, ev: BlockEvent, meta: Meta | null): SleeveMem {
  const prev = s.events;
  const last = prev.length ? prev[prev.length - 1] : null;

  if (last && ev.block <= last.block) {
    const idx = indexOfBlock(prev, ev.block);
    if (idx < 0) return s;
    const events = prev.slice();
    const old = events[idx]!;
    events[idx] = ev;
    let latSum = s.latSum;
    let latCount = s.latCount;
    const o = latencyOf(old);
    if (o !== null) {
      latSum -= o;
      latCount--;
    }
    const n = latencyOf(ev);
    if (n !== null) {
      latSum += n;
      latCount++;
    }
    return {
      ...s,
      events,
      latest: events[events.length - 1]!,
      latSum,
      latCount,
    };
  }

  let latSum = s.latSum;
  let latCount = s.latCount;
  const n = latencyOf(ev);
  if (n !== null) {
    latSum += n;
    latCount++;
  }
  let events = prev.concat(ev);
  const cap = eventCap(meta);
  if (events.length > cap) {
    const drop = events.length - cap;
    for (let i = 0; i < drop; i++) {
      const l = latencyOf(events[i]!);
      if (l !== null) {
        latSum -= l;
        latCount--;
      }
    }
    events = events.slice(drop);
  }
  return {
    ...s,
    events,
    latest: ev,
    latSum,
    latCount,
  };
}

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "price": {
      const s = state.sleeves[action.coin] ?? emptySleeve();
      return replaceSleeve(state, action.coin, {
        ...s,
        mark: action.mark,
        tape: applyLiveMid(s.tape, action.mark.mid, action.mark.ts),
      });
    }

    case "tapes": {
      let next = state;
      for (const [coin, tape] of Object.entries(action.tapeByCoin)) {
        if (!tape.length) continue;
        const s = next.sleeves[coin] ?? emptySleeve();
        if (tape.length <= (s.tape?.length ?? 0)) continue;
        next = replaceSleeve(next, coin, { ...s, tape: tape.length > TAPE_CAP ? tape.slice(tape.length - TAPE_CAP) : tape });
      }
      return next;
    }

    case "connection":
      return state.connection === action.connection ? state : { ...state, connection: action.connection };

    case "accounts":
      return { ...state, liveAccountsByCoin: { ...state.liveAccountsByCoin, ...action.liveAccountsByCoin } };

    case "account": {
      const row = action.row;
      return {
        ...state,
        liveAccountsByCoin: { ...state.liveAccountsByCoin, [row.coin]: row },
      };
    }

    case "snapshot": {
      const coins = new Set<string>([
        ...Object.keys(action.historyByCoin),
        ...Object.keys(action.tapeByCoin),
        ...(action.meta?.sleeves.map((s) => s.coin) ?? []),
      ]);
      const sleeves: Record<string, SleeveMem> = {};
      for (const coin of coins) {
        sleeves[coin] = fromHistory(action.historyByCoin[coin] ?? [], action.tapeByCoin[coin] ?? [], action.meta);
      }
      return {
        meta: action.meta ?? state.meta,
        connection: "live",
        sleeves,
        liveAccountsByCoin: action.meta?.liveAccountsByCoin ?? state.liveAccountsByCoin,
      };
    }

    case "history": {
      let next = state;
      for (const [coin, history] of Object.entries(action.historyByCoin)) {
        if (!history.length) continue;
        const s = next.sleeves[coin] ?? emptySleeve();
        const merged = fromHistory(history, s.tape, next.meta);
        next = replaceSleeve(next, coin, { ...merged, tape: s.tape.length > merged.tape.length ? s.tape : merged.tape });
      }
      return next;
    }

    case "block": {
      const ev = action.event;
      if (!ev || typeof ev.block !== "number") return state;
      const coin = ev.coin || state.meta?.coin;
      if (!coin) return state;
      return replaceSleeve(state, coin, applyBlock(state.sleeves[coin] ?? emptySleeve(), ev, state.meta));
    }

    case "fill": {
      const s = state.sleeves[action.coin] ?? emptySleeve();
      const ts = action.ts ?? Date.now();
      const idx = indexOfBlock(s.events, action.block);
      if (idx < 0) {
        return replaceSleeve(state, action.coin, { ...s, tape: insertFillPoint(s.tape, action.fill, ts) });
      }
      const events = s.events.slice();
      const updated: BlockEvent = { ...events[idx]!, fill: action.fill };
      events[idx] = updated;
      return replaceSleeve(state, action.coin, {
        ...s,
        events,
        tape: insertFillPoint(s.tape, action.fill, ts),
        latest: idx === events.length - 1 ? updated : s.latest,
      });
    }

    case "quote": {
      const s = state.sleeves[action.coin] ?? emptySleeve();
      const idx = indexOfBlock(s.events, action.block);
      if (idx < 0) return state;
      const events = s.events.slice();
      const updated: BlockEvent = { ...events[idx]!, quote: action.quote };
      events[idx] = updated;
      return replaceSleeve(state, action.coin, {
        ...s,
        events,
        latest: idx === events.length - 1 ? updated : s.latest,
      });
    }

    default:
      return state;
  }
}

function parseSleeves(raw: unknown): Meta["sleeves"] {
  if (!Array.isArray(raw)) return [];
  const out: Meta["sleeves"] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const s = item as Record<string, unknown>;
    if (typeof s.coin !== "string" || typeof s.pair !== "string" || typeof s.label !== "string") continue;
    out.push({
      coin: s.coin,
      pair: s.pair,
      label: s.label,
      wallet: typeof s.wallet === "string" ? s.wallet : null,
    });
  }
  return out;
}

function parseMeta(raw: Record<string, unknown> | null): Meta | null {
  if (!raw) return null;
  return {
    model: typeof raw.model === "string" ? raw.model : "",
    wallet: typeof raw.wallet === "string" ? raw.wallet : null,
    dryRun: Boolean(raw.dryRun),
    market: typeof raw.market === "string" ? raw.market : "BTC-USD",
    startedAt: typeof raw.startedAt === "number" ? raw.startedAt : Date.now(),
    venue: typeof raw.venue === "string" ? raw.venue : "hyperliquid",
    coin: typeof raw.coin === "string" ? raw.coin : "BTC",
    pair: typeof raw.pair === "string" ? raw.pair : "BTC-USD",
    explorerTx: typeof raw.explorerTx === "string" ? raw.explorerTx : "",
    tickMs: typeof raw.tickMs === "number" ? raw.tickMs : 2000,
    sleeves: parseSleeves(raw.sleeves),
    restorationMode: raw.restorationMode === true,
    executionEnabled: typeof raw.executionEnabled === "boolean" ? raw.executionEnabled : undefined,
    networkLabel: typeof raw.networkLabel === "string" ? raw.networkLabel : undefined,
    historicalThroughTs:
      typeof raw.historicalThroughTs === "number" ? raw.historicalThroughTs : raw.historicalThroughTs === null ? null : undefined,
    legacyUnscopedCoin: typeof raw.legacyUnscopedCoin === "string" ? raw.legacyUnscopedCoin : undefined,
    legacyUnscopedCount: typeof raw.legacyUnscopedCount === "number" ? raw.legacyUnscopedCount : undefined,
    liveAccountsByCoin: parseLiveAccountsMap(raw.liveAccountsByCoin),
    a2m: parseA2MMeta(raw.a2m),
  };
}

function parseA2MMeta(raw: unknown): A2MMeta | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (r.enabled !== true) return undefined;
  const keys: A2MPublicKey[] = [];
  if (Array.isArray(r.trustedKeys)) {
    for (const k of r.trustedKeys) {
      if (!k || typeof k !== "object") continue;
      const item = k as Record<string, unknown>;
      if (
        typeof item.key_id === "string" &&
        typeof item.algorithm === "string" &&
        typeof item.public_key === "string"
      ) {
        keys.push({ key_id: item.key_id, algorithm: item.algorithm, public_key: item.public_key });
      }
    }
  }
  return {
    enabled: true,
    mode: r.mode === "check" ? "check" : "managed",
    baseUrl: typeof r.baseUrl === "string" ? r.baseUrl : "https://api.finaiway.com",
    venue: typeof r.venue === "string" ? r.venue : "hyperliquid",
    keylessBot: r.keylessBot !== false,
    tif: "ioc",
    trustedKeys: keys,
  };
}

function parseLiveAccountsMap(raw: unknown): Record<string, LiveAccountSnapshot> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, LiveAccountSnapshot> = {};
  for (const [coin, row] of Object.entries(raw as Record<string, unknown>)) {
    const snap = parseLiveAccountRow(row);
    if (snap) out[coin] = { ...snap, coin };
  }
  return Object.keys(out).length ? out : undefined;
}

function parseLiveAccountRow(raw: unknown): LiveAccountSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const status = r.status === "ok" || r.status === "pending" || r.status === "unavailable" ? r.status : "pending";
  const coin = typeof r.coin === "string" ? r.coin : "";
  if (!coin) return null;
  return {
    coin,
    status,
    network: typeof r.network === "string" ? r.network : "",
    wallet: typeof r.wallet === "string" ? r.wallet : null,
    accountValue: typeof r.accountValue === "number" ? r.accountValue : null,
    withdrawable: typeof r.withdrawable === "number" ? r.withdrawable : null,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
    position: r.position && typeof r.position === "object" ? (r.position as LiveAccountSnapshot["position"]) : undefined,
  };
}

function asEvents(v: unknown): BlockEvent[] {
  return Array.isArray(v) ? (v as BlockEvent[]) : [];
}

function asTape(v: unknown): PricePoint[] {
  return Array.isArray(v) ? (v as PricePoint[]) : [];
}

function mapByCoin(raw: unknown): Record<string, unknown[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) out[k] = v;
  }
  return out;
}

function snapshotFrom(data: unknown): {
  meta: Meta | null;
  historyByCoin: Record<string, BlockEvent[]>;
  tapeByCoin: Record<string, PricePoint[]>;
} {
  const d = (data ?? {}) as Record<string, unknown>;
  const historyByCoin: Record<string, BlockEvent[]> = {};
  const tapeByCoin: Record<string, PricePoint[]> = {};
  const histMap = mapByCoin(d.historyByCoin);
  const tapeMap = mapByCoin(d.tapeByCoin);
  for (const [coin, rows] of Object.entries(histMap)) historyByCoin[coin] = asEvents(rows);
  for (const [coin, rows] of Object.entries(tapeMap)) tapeByCoin[coin] = asTape(rows);
  if (!Object.keys(historyByCoin).length && Array.isArray(d.history)) {
    const coin = typeof d.coin === "string" ? d.coin : "BTC";
    historyByCoin[coin] = asEvents(d.history);
    tapeByCoin[coin] = asTape(d.tape);
  }
  return { meta: parseMeta(d), historyByCoin, tapeByCoin };
}

/**
 * Live sleeve feed. First paint comes from gzipped GET /snapshot.
 * SSE is lite after that. The full candle tape hydrates right after the snapshot.
 */
export function useFeed(apiUrl: string): FeedState & { loadTape: () => void } {
  const [state, dispatch] = useReducer(reducer, {
    meta: null,
    connection: "connecting" as ConnectionState,
    sleeves: {},
    liveAccountsByCoin: {},
  });
  const loadTapeRef = useRef(() => {});
  const loadTape = useCallback(() => loadTapeRef.current(), []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof EventSource === "undefined") return;
    const base = (apiUrl || "").replace(/\/+$/, "");

    let closed = false;
    let attempt = 0;
    let haveSnapshot = false;
    let tapeStatus: "idle" | "loading" | "done" = "idle";
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let staleTimer: ReturnType<typeof setTimeout> | undefined;

    const armStaleTimer = (ms = STALE_MS) => {
      if (staleTimer) clearTimeout(staleTimer);
      staleTimer = setTimeout(() => {
        if (!closed) scheduleReconnect();
      }, ms);
    };

    const teardown = () => {
      if (es) {
        es.onopen = null;
        es.onerror = null;
        es.close();
        es = null;
      }
      if (staleTimer) clearTimeout(staleTimer);
    };

    const scheduleReconnect = () => {
      if (closed) return;
      teardown();
      dispatch({ type: "connection", connection: "reconnecting" });
      const delay = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** attempt);
      attempt++;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, delay);
    };

    const handle = (type: string, fn: (data: unknown) => void) => {
      es?.addEventListener(type, (raw: Event) => {
        armStaleTimer();
        const payload = (raw as MessageEvent).data;
        if (typeof payload !== "string" || !payload) return;
        let data: unknown;
        try {
          data = JSON.parse(payload);
        } catch {
          return;
        }
        fn(data);
      });
    };

    const hydrateAccounts = async () => {
      try {
        const r = await fetch(`${base}/accounts`);
        if (!r.ok) return;
        const raw = await r.json();
        const liveAccountsByCoin = parseLiveAccountsMap(raw);
        if (liveAccountsByCoin) dispatch({ type: "accounts", liveAccountsByCoin });
      } catch {
        // retry on next account SSE event
      }
    };

    const hydrateHistory = async (m: Meta | null) => {
      if (!m?.restorationMode) return;
      try {
        const r = await fetch(`${base}/history`);
        if (!r.ok) return;
        const raw = await r.json();
        const historyByCoin = mapByCoin(raw);
        if (Object.keys(historyByCoin).length) dispatch({ type: "history", historyByCoin: historyByCoin as Record<string, BlockEvent[]> });
      } catch {
        // keep snapshot slice
      }
    };

    const hydrateTape = async () => {
      if (tapeStatus !== "idle") return;
      tapeStatus = "loading";
      try {
        const r = await fetch(`${base}/tape`);
        if (!r.ok) {
          tapeStatus = "idle";
          return;
        }
        const raw = await r.json();
        const tapeByCoin: Record<string, PricePoint[]> = {};
        for (const [coin, rows] of Object.entries(mapByCoin(raw))) tapeByCoin[coin] = asTape(rows);
        if (Object.keys(tapeByCoin).length) dispatch({ type: "tapes", tapeByCoin });
        tapeStatus = "done";
      } catch {
        tapeStatus = "idle";
      }
    };
    loadTapeRef.current = hydrateTape;

    const applySnapshot = (data: unknown) => {
      const next = snapshotFrom(data);
      if (!Object.keys(next.historyByCoin).length && !Object.keys(next.tapeByCoin).length && !next.meta) return;
      haveSnapshot = true;
      dispatch({ type: "snapshot", ...next });
      if (!closed) {
        void hydrateTape();
        void hydrateHistory(next.meta);
        void hydrateAccounts();
      }
    };

    let snapInflight: Promise<boolean> | null = null;
    const pullSnapshot = (): Promise<boolean> => {
      if (snapInflight) return snapInflight;
      snapInflight = (async () => {
        try {
          const r = await fetch(`${base}/snapshot`);
          if (!r.ok) return false;
          applySnapshot(await r.json());
          return true;
        } catch {
          return false;
        } finally {
          snapInflight = null;
        }
      })();
      return snapInflight;
    };

    function connect() {
      if (closed) return;
      dispatch({ type: "connection", connection: attempt === 0 ? "connecting" : "reconnecting" });
      void pullSnapshot();
      es = new EventSource(`${base}/events?lite=1`);

      es.onopen = () => {
        attempt = 0;
        dispatch({ type: "connection", connection: "live" });
        armStaleTimer(haveSnapshot ? STALE_MS : FIRST_EVENT_MS);
        if (!haveSnapshot) void pullSnapshot();
      };
      es.onerror = () => {
        if (!closed) scheduleReconnect();
      };

      handle("snapshot", (data) => {
        applySnapshot(data);
      });
      handle("ready", () => {
        if (!haveSnapshot) void pullSnapshot();
      });
      handle("block", (data) => {
        dispatch({ type: "block", event: data as BlockEvent });
      });
      handle("price", (data) => {
        const d = (data ?? {}) as { coin?: string; ts?: number; mid?: number; bestBid?: number; bestAsk?: number; spreadBps?: number };
        if (typeof d.coin !== "string" || typeof d.mid !== "number" || typeof d.ts !== "number") return;
        dispatch({
          type: "price",
          coin: d.coin,
          mark: {
            ts: d.ts,
            mid: d.mid,
            bestBid: typeof d.bestBid === "number" ? d.bestBid : d.mid,
            bestAsk: typeof d.bestAsk === "number" ? d.bestAsk : d.mid,
            spreadBps: typeof d.spreadBps === "number" ? d.spreadBps : 0,
          },
        });
      });
      handle("fill", (data) => {
        const d = (data ?? {}) as { coin?: string; block?: number; fill?: Fill; ts?: number };
        if (typeof d.coin !== "string" || !d.fill) return;
        dispatch({
          type: "fill",
          coin: d.coin,
          block: typeof d.block === "number" ? d.block : 0,
          fill: d.fill,
          ts: typeof d.ts === "number" ? d.ts : undefined,
        });
      });
      handle("quote", (data) => {
        const d = (data ?? {}) as { coin?: string; block?: number; quote?: Quote };
        if (typeof d.coin !== "string" || typeof d.block !== "number" || !d.quote) return;
        dispatch({ type: "quote", coin: d.coin, block: d.block, quote: d.quote });
      });
      handle("ping", () => {
        dispatch({ type: "connection", connection: "live" });
      });
      handle("account", (data) => {
        const row = parseLiveAccountRow(data);
        if (!row) return;
        dispatch({ type: "account", row });
      });
    }

    connect();

    return () => {
      closed = true;
      loadTapeRef.current = () => {};
      if (retryTimer) clearTimeout(retryTimer);
      teardown();
    };
  }, [apiUrl]);

  const byCoin: Record<string, SleeveFeed> = {};
  for (const [coin, s] of Object.entries(state.sleeves)) {
    byCoin[coin] = {
      events: s.events,
      tape: s.tape,
      latest: paintLatest(coin, lastRealDecision(s), s.mark),
      avgLatencyMs: s.avgLatencyMs,
    };
  }

  return {
    meta: state.meta,
    connection: state.connection,
    byCoin,
    liveAccountsByCoin: state.liveAccountsByCoin,
    loadTape,
  };
}
