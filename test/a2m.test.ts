import { expect, test } from "bun:test";
import { signDecision, type Decision, type PublicKey, type SignedDecision } from "@a2m-protocol/core";
import type { Client, DecisionResult, OrderDetail, PlaceResult } from "@a2m-protocol/sdk";
import { A2MManagedExecutor, accountAddressFromDecision, buildHyperliquidIntent } from "../src/a2m";
import { assertA2MSafety, resolveExecutionProvider } from "../src/config";
import { loadSleeves, parseA2MTokensJson } from "../src/sleeves";

async function makeKeyPair(): Promise<{ privateKey: CryptoKey; pub: PublicKey }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const hex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
  return {
    privateKey: pair.privateKey,
    pub: { key_id: hex.slice(0, 16), algorithm: "Ed25519", public_key: hex },
  };
}

function sampleDecision(keyId: string, overrides: Partial<Decision> = {}): Decision {
  return {
    schema_version: 2,
    key_id: keyId,
    decision_id: "dec_test_1",
    intent_id: "int_test_1",
    verdict: "ACCEPT",
    enforcement: "custodial_fairx",
    tenant_id: "ten_1",
    user_id: "usr_1",
    agent_id: "agt_1",
    mandate_id: "mnd_1",
    mandate_version: 1,
    account_id: "acc_1",
    account_key: {
      venue: "hyperliquid",
      environment: "testnet",
      account_ref: "0x1dc5bDcFcd24B1b0Fbc7bEB2bb1585c1937Cc475",
    },
    client_order_id: "ord_1",
    instrument: "BTC",
    asset_class: "crypto",
    product_class: "perpetual",
    currency: "USDC",
    side: "buy",
    qty: "0.001",
    requested_qty: "0.001",
    order_type: "limit",
    limit_price: "90050",
    time_in_force: "ioc",
    trading_session: "continuous",
    order_class: "simple",
    reduce_only: false,
    leverage: "5",
    margin_mode: "cross",
    reference_price: "90000",
    price_collar_bps: 50,
    reserved_notional: "90.05",
    issued_at: "2026-12-14T00:00:00Z",
    expires_at: "2026-12-14T00:01:00Z",
    ...overrides,
  };
}

function fakeClient(opts: {
  keys: PublicKey[];
  place?: (intent: Parameters<Client["place"]>[0]) => Promise<PlaceResult>;
  check?: (intent: Parameters<Client["check"]>[0]) => Promise<DecisionResult>;
  getOrder?: (id: string) => Promise<OrderDetail>;
}): Client {
  return {
    keys: async () => opts.keys,
    place: opts.place ?? (async () => { throw new Error("unexpected place"); }),
    check: opts.check ?? (async () => { throw new Error("unexpected check"); }),
    getOrder: opts.getOrder ?? (async () => { throw new Error("unexpected getOrder"); }),
    authorize: async () => { throw new Error("unexpected authorize"); },
    getDecision: async () => { throw new Error("unexpected getDecision"); },
    getApproval: async () => { throw new Error("unexpected getApproval"); },
    reportExecution: async () => { throw new Error("unexpected reportExecution"); },
  };
}

test("buildHyperliquidIntent emits decimal IOC limit with leverage on open and omits leverage on close", () => {
  const open = buildHyperliquidIntent({
    coin: "BTC",
    side: "buy",
    size: 0.00123,
    price: 90123.4,
    szDecimals: 5,
    reduceOnly: false,
    leverage: 5,
    intentId: "int-open",
  });
  expect(open).toEqual({
    intent_id: "int-open",
    venue: "hyperliquid",
    instrument: "BTC",
    side: "buy",
    qty: "0.00123",
    order_type: "limit",
    limit_price: "90123",
    time_in_force: "ioc",
    leverage: "5",
  });

  const close = buildHyperliquidIntent({
    coin: "BTC",
    side: "sell",
    size: 0.00123,
    price: 90000,
    szDecimals: 5,
    reduceOnly: true,
    leverage: 10,
    intentId: "int-close",
  });
  expect(close.reduce_only).toBe(true);
  expect(close.leverage).toBeUndefined();
});

test("A2MManagedExecutor verifies Ed25519 signature, polls fill, and discovers Hyperliquid address", async () => {
  const { privateKey, pub } = await makeKeyPair();
  const signed = await signDecision(sampleDecision(pub.key_id), privateKey);
  let polled = 0;
  const client = fakeClient({
    keys: [pub],
    place: async () => ({
      decision: signed,
      client_order_id: "ord_1",
      order: {
        client_order_id: "ord_1",
        venue_order_id: "987654",
        decision_id: "dec_test_1",
        intent_id: "int_test_1",
        tenant_id: "ten_1",
        user_id: "usr_1",
        agent_id: "agt_1",
        account_id: "acc_1",
        account_key: signed.decision.account_key,
        instrument: "BTC",
        side: "buy",
        qty: "0.001",
        order_type: "limit",
        limit_price: "90050",
        time_in_force: "ioc",
        order_class: "simple",
        state: "acked",
        filled_qty: "0",
        arrival_px: "90000",
        fees: "0",
        reduce_only: false,
        submit_attempts: 1,
        missing_reconcile_count: 0,
        origin: "agent",
        created_at: "2026-12-14T00:00:00Z",
        updated_at: "2026-12-14T00:00:00Z",
      },
    }),
    getOrder: async () => {
      polled++;
      return {
        order: {
          client_order_id: "ord_1",
          venue_order_id: "987654",
          decision_id: "dec_test_1",
          intent_id: "int_test_1",
          tenant_id: "ten_1",
          user_id: "usr_1",
          agent_id: "agt_1",
          account_id: "acc_1",
          account_key: signed.decision.account_key,
          instrument: "BTC",
          side: "buy",
          qty: "0.001",
          order_type: "limit",
          limit_price: "90050",
          time_in_force: "ioc",
          order_class: "simple",
          state: "filled",
          filled_qty: "0.001",
          avg_px: "90010.5",
          arrival_px: "90000",
          fees: "0.03",
          reduce_only: false,
          submit_attempts: 1,
          missing_reconcile_count: 0,
          origin: "agent",
          created_at: "2026-12-14T00:00:00Z",
          updated_at: "2026-12-14T00:00:01Z",
        },
        fills: [
          {
            fill_id: "fill_1",
            instrument: "BTC",
            side: "buy",
            qty: "0.001",
            price: "90010.5",
            fee: "0.03",
            fee_currency: "USDC",
            tx_hash: "0xabc123",
            executed_at: "2026-12-14T00:00:01Z",
          },
        ],
        tca: {},
      };
    },
  });

  const exec = new A2MManagedExecutor({
    baseUrl: "https://api.finaiway.com",
    token: "tok_test",
    pollAttempts: 2,
    pollIntervalMs: 20,
    client,
  });
  await exec.init();
  const out = await exec.submit({
    coin: "BTC",
    side: "buy",
    size: 0.001,
    price: 90050,
    szDecimals: 5,
    reduceOnly: false,
    leverage: 5,
    dryRun: false,
  });

  expect(polled).toBe(1);
  expect(out.accountAddress).toBe("0x1dc5bDcFcd24B1b0Fbc7bEB2bb1585c1937Cc475");
  expect(out.quote.status).toBe("placed");
  expect(out.quote.price).toBe(90010.5);
  expect(out.quote.size).toBe(0.001);
  expect(out.quote.txHash).toBe("0xabc123");
  expect(out.quote.a2m?.serverVerified).toBe(true);
  expect(out.quote.a2m?.verdict).toBe("ACCEPT");
  expect(out.filled?.feeUsd).toBe(0.03);
});

test("A2MManagedExecutor fails closed on tampered Ed25519 signature and maps REJECT cleanly", async () => {
  const { privateKey, pub } = await makeKeyPair();
  const validReject = await signDecision(
    sampleDecision(pub.key_id, {
      verdict: "REJECT",
      code: "A2M_LEVERAGE",
      message: "leverage 20 exceeds mandate max 5",
    }),
    privateKey,
  );
  const execReject = new A2MManagedExecutor({
    baseUrl: "https://api.finaiway.com",
    token: "tok_test",
    client: fakeClient({
      keys: [pub],
      place: async () => ({ decision: validReject }),
    }),
  });
  const rejected = await execReject.submit({
    coin: "BTC",
    side: "buy",
    size: 0.001,
    price: 90050,
    szDecimals: 5,
    reduceOnly: false,
    leverage: 20,
    dryRun: false,
  });
  expect(rejected.quote.status).toBe("reverted");
  expect(rejected.quote.a2m?.serverVerified).toBe(true);
  expect(rejected.quote.a2m?.verdict).toBe("REJECT");
  expect(rejected.quote.a2m?.code).toBe("A2M_LEVERAGE");

  const validAccept = await signDecision(sampleDecision(pub.key_id), privateKey);
  const tampered: SignedDecision = {
    ...validAccept,
    decision: { ...validAccept.decision, qty: "999" },
  };
  const execTampered = new A2MManagedExecutor({
    baseUrl: "https://api.finaiway.com",
    token: "tok_test",
    client: fakeClient({
      keys: [pub],
      place: async () => ({ decision: tampered }),
    }),
  });
  const bad = await execTampered.submit({
    coin: "BTC",
    side: "buy",
    size: 0.001,
    price: 90050,
    szDecimals: 5,
    reduceOnly: false,
    leverage: 5,
    dryRun: false,
  });
  expect(bad.quote.status).toBe("reverted");
  expect(bad.quote.a2m?.serverVerified).toBe(false);
});

test("A2MManagedExecutor dryRun calls check() and preserves signed CHECK_PASS audit", async () => {
  const { privateKey, pub } = await makeKeyPair();
  const checked = await signDecision(sampleDecision(pub.key_id, { verdict: "CHECK_PASS" }), privateKey);
  let calledCheck = false;
  const exec = new A2MManagedExecutor({
    baseUrl: "https://api.finaiway.com",
    token: "tok_test",
    client: fakeClient({
      keys: [pub],
      check: async () => {
        calledCheck = true;
        return { decision: checked };
      },
    }),
  });
  const res = await exec.submit({
    coin: "ETH",
    side: "sell",
    size: 0.02,
    price: 3000,
    szDecimals: 4,
    reduceOnly: false,
    leverage: 3,
    dryRun: true,
  });
  expect(calledCheck).toBe(true);
  expect(res.quote.status).toBe("sim");
  expect(res.quote.a2m?.mode).toBe("check");
  expect(res.quote.a2m?.verdict).toBe("CHECK_PASS");
  expect(res.quote.a2m?.serverVerified).toBe(true);
  expect(accountAddressFromDecision(checked)).toBe("0x1dc5bDcFcd24B1b0Fbc7bEB2bb1585c1937Cc475");
});

test("config & sleeve helpers enforce zero private keys in A2M mode", () => {
  expect(resolveExecutionProvider({ A2M_AGENT_TOKEN: "tok" })).toBe("a2m");
  expect(resolveExecutionProvider({})).toBe("direct");
  expect(() => assertA2MSafety({ EXECUTION_PROVIDER: "a2m" })).toThrow(/A2M_AGENT_TOKEN/);
  expect(() => assertA2MSafety({ EXECUTION_PROVIDER: "a2m", A2M_AGENT_TOKEN: "tok" })).not.toThrow();
  expect(parseA2MTokensJson('{"BTC":"t1","ETH":"t2"}').get("ETH")).toBe("t2");

  const prev = {
    EXECUTION_PROVIDER: process.env.EXECUTION_PROVIDER,
    A2M_AGENT_TOKEN: process.env.A2M_AGENT_TOKEN,
    A2M_WATCH_ADDRESS: process.env.A2M_WATCH_ADDRESS,
    PRIVATE_KEY: process.env.PRIVATE_KEY,
    HL_COINS: process.env.HL_COINS,
    RESTORATION_MODE: process.env.RESTORATION_MODE,
  };
  try {
    process.env.RESTORATION_MODE = "false";
    process.env.EXECUTION_PROVIDER = "a2m";
    process.env.A2M_AGENT_TOKEN = "shared-tok";
    process.env.A2M_WATCH_ADDRESS = "0x1dc5bDcFcd24B1b0Fbc7bEB2bb1585c1937Cc475";
    process.env.PRIVATE_KEY = "0x1111111111111111111111111111111111111111111111111111111111111111";
    process.env.HL_COINS = "BTC,ETH";
    const sleeves = loadSleeves();
    expect(sleeves).toHaveLength(2);
    expect(sleeves.every((s) => s.privateKey === undefined)).toBe(true);
    expect(sleeves.every((s) => s.a2mToken === "shared-tok")).toBe(true);
    expect(sleeves.every((s) => s.watchAddress === "0x1dc5bDcFcd24B1b0Fbc7bEB2bb1585c1937Cc475")).toBe(true);
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
