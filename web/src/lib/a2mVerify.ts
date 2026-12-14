"use client";

import { verifyDecision, type PublicKey, type SignedDecision } from "@a2m-protocol/core";
import type { A2MPublicKey, A2MQuoteAudit } from "./bot-types";

export type VerifyStatus = "pending" | "valid" | "invalid" | "no-keys";

const verifyCache = new Map<string, boolean>();

function cacheKey(audit: A2MQuoteAudit, keys: A2MPublicKey[]): string {
  const keySig = keys.map((k) => `${k.key_id}:${k.public_key}`).join(",");
  return `${audit.decisionId}:${audit.signedDecision.signature}:${keySig}`;
}

/**
 * Verifies an A2M SignedDecision directly in the visitor's browser using
 * `@a2m-protocol/core` (zero-dependency Web Crypto Ed25519).
 */
export async function verifyAuditInBrowser(
  audit: A2MQuoteAudit,
  trustedKeys: A2MPublicKey[],
): Promise<VerifyStatus> {
  if (!trustedKeys.length) return "no-keys";
  const key = cacheKey(audit, trustedKeys);
  const cached = verifyCache.get(key);
  if (cached !== undefined) return cached ? "valid" : "invalid";
  try {
    const ok = await verifyDecision(
      audit.signedDecision as unknown as SignedDecision,
      trustedKeys as unknown as PublicKey[],
    );
    verifyCache.set(key, ok);
    return ok ? "valid" : "invalid";
  } catch {
    verifyCache.set(key, false);
    return "invalid";
  }
}

export function buildVerifySnippet(audit: A2MQuoteAudit, baseUrl: string): string {
  const payload = JSON.stringify(audit.signedDecision, null, 2);
  return `// npm install @a2m-protocol/core
import { verifyDecision } from "@a2m-protocol/core";

const { keys } = await fetch("${baseUrl}/v2/trust/keys").then((r) => r.json());
const signedDecision = ${payload};

const valid = await verifyDecision(signedDecision, keys);
console.log("Ed25519 valid:", valid);`;
}
