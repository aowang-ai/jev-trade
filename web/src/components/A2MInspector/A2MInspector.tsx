"use client";

import { useEffect, useState } from "react";
import { buildVerifySnippet, type VerifyStatus } from "@/lib/a2mVerify";
import type { A2MQuoteAudit } from "@/lib/bot-types";
import styles from "./A2MInspector.module.css";

export interface A2MInspectorProps {
  audit: A2MQuoteAudit;
  status: VerifyStatus;
  baseUrl: string;
  onClose: () => void;
}

export default function A2MInspector({ audit, status, baseUrl, onClose }: A2MInspectorProps) {
  const [tab, setTab] = useState<"snippet" | "json">("snippet");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const dec = audit.signedDecision.decision;
  const codeText = tab === "snippet" ? buildVerifySnippet(audit, baseUrl) : JSON.stringify(audit.signedDecision, null, 2);

  const verdictClass =
    audit.verdict === "ACCEPT" || audit.verdict === "CHECK_PASS"
      ? styles.verdictAccept
      : audit.verdict === "RESIZE"
        ? styles.verdictResize
        : styles.verdictReject;

  const bannerClass =
    status === "valid"
      ? `${styles.banner} ${styles.bannerOk}`
      : status === "invalid"
        ? `${styles.banner} ${styles.bannerBad}`
        : styles.banner;

  const bannerLabel =
    status === "valid"
      ? "Ed25519 signature verified in your browser via @a2m-protocol/core"
      : status === "invalid"
        ? "Ed25519 signature verification failed"
        : status === "no-keys"
          ? "No trusted Ed25519 keys available"
          : "Verifying Ed25519 signature with Web Crypto...";

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className={styles.backdrop} role="dialog" aria-modal="true" aria-label="A2M Signed Decision Audit" onClick={onClose}>
      <div className={styles.dialog} onClick={(e) => e.stopPropagation()}>
        <div className={styles.head}>
          <span>A2M SIGNED DECISION AUDIT</span>
          <button type="button" className={styles.close} onClick={onClose}>
            ESC
          </button>
        </div>

        <div className={styles.body}>
          <div className={bannerClass}>
            <strong>{bannerLabel}</strong>
            <span>{status === "valid" ? "✓" : status === "invalid" ? "✗" : "…"}</span>
          </div>

          <div className={styles.grid}>
            <div className={styles.kv}>
              <span className={styles.k}>Verdict</span>
              <span className={`${styles.v} ${verdictClass}`}>
                {audit.verdict} ({audit.mode})
              </span>
            </div>
            <div className={styles.kv}>
              <span className={styles.k}>Order</span>
              <span className={styles.v}>
                {dec.side?.toUpperCase()} {audit.approvedQty ?? dec.qty} {dec.instrument} @ {dec.limit_price ?? "mkt"}{" "}
                ({dec.time_in_force.toUpperCase()}
                {dec.reduce_only ? ", reduce_only" : `, ${dec.leverage}x`})
              </span>
            </div>
            <div className={styles.kv}>
              <span className={styles.k}>Decision ID</span>
              <span className={styles.v}>{audit.decisionId}</span>
            </div>
            <div className={styles.kv}>
              <span className={styles.k}>Ed25519 Key ID</span>
              <span className={styles.v}>{audit.keyId}</span>
            </div>
            {audit.clientOrderId ? (
              <div className={styles.kv}>
                <span className={styles.k}>Client Order ID</span>
                <span className={styles.v}>{audit.clientOrderId}</span>
              </div>
            ) : null}
            {audit.orderState ? (
              <div className={styles.kv}>
                <span className={styles.k}>Execution State</span>
                <span className={styles.v}>{audit.orderState}</span>
              </div>
            ) : null}
            <div className={styles.kv}>
              <span className={styles.k}>Enforcement</span>
              <span className={styles.v}>{audit.enforcement ?? dec.enforcement}</span>
            </div>
            <div className={styles.kv}>
              <span className={styles.k}>Issued At</span>
              <span className={styles.v}>{dec.issued_at}</span>
            </div>
          </div>

          {audit.code || audit.message ? (
            <div className={styles.reasonBox}>
              <strong>{audit.code ?? "A2M"}</strong>
              {audit.message ? `: ${audit.message}` : ""}
            </div>
          ) : null}

          <div className={styles.codeHead}>
            <div className={styles.codeTabs}>
              <button
                type="button"
                className={`${styles.codeTab}${tab === "snippet" ? ` ${styles.codeTabActive}` : ""}`}
                onClick={() => setTab("snippet")}
              >
                Verify offline (@a2m-protocol/core)
              </button>
              <button
                type="button"
                className={`${styles.codeTab}${tab === "json" ? ` ${styles.codeTabActive}` : ""}`}
                onClick={() => setTab("json")}
              >
                SignedDecision JSON
              </button>
            </div>
            <button type="button" className={styles.copyBtn} onClick={handleCopy}>
              {copied ? "COPIED" : "COPY"}
            </button>
          </div>

          <pre className={styles.pre}>{codeText}</pre>
        </div>

        <div className={styles.foot}>
          <span>Zero Hyperliquid keys in bot · Managed via {baseUrl}</span>
          <span className={styles.sdkLinks}>
            <a href="https://www.npmjs.com/package/@a2m-protocol/sdk" target="_blank" rel="noreferrer">
              @a2m-protocol/sdk
            </a>
            <a href="https://www.npmjs.com/package/@a2m-protocol/core" target="_blank" rel="noreferrer">
              @a2m-protocol/core
            </a>
            <a href="https://a2m.dev" target="_blank" rel="noreferrer">
              a2m.dev
            </a>
          </span>
        </div>
      </div>
    </div>
  );
}
