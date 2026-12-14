"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import A2MInspector from "@/components/A2MInspector/A2MInspector";
import { verifyAuditInBrowser, type VerifyStatus } from "@/lib/a2mVerify";
import type { A2MQuoteAudit } from "@/lib/bot-types";
import type { BlockEvent, Meta } from "@/lib/types";
import { fmtClock, fmtPrice, shortTx, txUrl } from "@/lib/format";
import { Bone } from "@/components/Skeleton/Skeleton";
import styles from "./Feed.module.css";

const ROW_H = 26;
const MAX_ROWS = 40;

type Kind = "buy" | "sell" | "hold" | "late";

function kindOf(event: BlockEvent): Kind {
  const d = event.decision;
  if (!d || d.late) return "late";
  if (d.intent === "hold" || d.action === "hold") return "hold";
  if (d.bias === "short" || d.action === "sell") return "sell";
  if (d.bias === "long" || d.action === "buy") return "buy";
  return "late";
}

function fmtSize(size: number): string {
  if (size > 0 && size < 0.01) {
    return size.toLocaleString("en-US", { maximumFractionDigits: 5, minimumFractionDigits: 3 });
  }
  return size.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

const KIND_CLASS: Record<Kind, string> = {
  buy: styles.kindBuy,
  sell: styles.kindSell,
  hold: styles.kindHold,
  late: styles.kindLate,
};

function wordOf(event: BlockEvent, kind: Kind): string {
  const d = event.decision;
  if (kind === "late") return "LATE";
  if (kind === "hold") return "HOLD";
  if (d?.intent === "close") return "CLOSE";
  if (d?.intent === "open") return "OPEN";
  if (d?.action === "buy") return "BUY";
  if (d?.action === "sell") return "SELL";
  return "LATE";
}

function isCallRow(event: BlockEvent): boolean {
  return Boolean(event.decision && !event.decision.late);
}

export default function Feed({
  events,
  meta,
  waiting = false,
}: {
  events: BlockEvent[];
  meta?: Meta | null;
  waiting?: boolean;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [capacity, setCapacity] = useState(MAX_ROWS);
  const [verifiedMap, setVerifiedMap] = useState<Record<string, VerifyStatus>>({});
  const [inspected, setInspected] = useState<A2MQuoteAudit | null>(null);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;

    const measure = () => {
      const fits = Math.max(1, Math.min(MAX_ROWS, Math.floor(el.clientHeight / ROW_H)));
      setCapacity((prev) => (prev === fits ? prev : fits));
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const callRows = useMemo(() => events.filter(isCallRow), [events]);
  const visibleRows = useMemo(() => callRows.slice(-capacity).reverse(), [callRows, capacity]);
  const trustedKeys = meta?.a2m?.trustedKeys;

  useEffect(() => {
    const keys = trustedKeys ?? [];
    if (!keys.length) return;
    let cancelled = false;
    for (const ev of visibleRows) {
      const audit = ev.quote?.a2m;
      if (!audit) continue;
      if (verifiedMap[audit.decisionId]) continue;
      void verifyAuditInBrowser(audit, keys).then((status) => {
        if (cancelled) return;
        setVerifiedMap((prev) => (prev[audit.decisionId] === status ? prev : { ...prev, [audit.decisionId]: status }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [visibleRows, trustedKeys, verifiedMap]);

  return (
    <section className={styles.feed}>
      <div className={styles.railHead}>
        <span>CALLS</span>
        {meta?.a2m?.enabled ? <span className={styles.a2mRailTag}>A2M ED25519</span> : null}
      </div>
      <div className={styles.list} ref={listRef}>
        {waiting && callRows.length === 0 ? (
          <div aria-busy="true" aria-label="Loading calls">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className={styles.row}>
                <span className={`${styles.cell} ${styles.time}`}>
                  <Bone w={56} h={8} />
                </span>
                <span className={`${styles.cell} ${styles.word}`}>
                  <Bone w={40} h={8} />
                </span>
                <span className={`${styles.cell} ${styles.lat}`}>
                  <Bone w={28} h={8} />
                </span>
                <span className={`${styles.cell} ${styles.detail}`}>
                  <Bone w={i % 2 ? 88 : 120} h={8} />
                </span>
              </div>
            ))}
          </div>
        ) : callRows.length === 0 ? (
          <div className={styles.empty}>no calls yet</div>
        ) : (
          visibleRows.map((event, i) => {
            const kind = kindOf(event);
            const decision = event.decision;
            const quote = event.quote;
            const fill = event.fill;
            const audit = quote?.a2m;
            const verifyStatus: VerifyStatus = audit ? verifiedMap[audit.decisionId] ?? "pending" : "no-keys";
            const decided = kind !== "late";
            const kindClass = KIND_CLASS[kind];

            const lat = !decided || !decision ? "" : `${decision.latencyMs}ms`;

            let detail = "";
            let detailMuted = false;
            if (fill && fill.size > 0) {
              detail = `${fmtSize(fill.size)} @ ${fmtPrice(fill.price)}`;
            } else if (decided && quote) {
              const word = quote.taker ? "cross" : quote.side === "buy" ? "bid" : "ask";
              const lev = quote.taker || decision?.leverage == null ? "" : ` ${decision.leverage}x`;
              const bias = quote.taker || !decision?.bias ? "" : ` ${decision.bias}`;
              detail = `${word} ${fmtSize(quote.size)} @ ${fmtPrice(quote.price)}${bias}${lev}${quote.reduceOnly ? " reduce" : ""}`;
              if (audit?.verdict === "REJECT" && audit.code) {
                detail = `${audit.code} · ${detail}`;
              }
              detailMuted = quote.status === "reverted";
            } else if (decided && kind === "hold") {
              detail = event.position.side === "flat" ? "flat, no order" : "position held";
              detailMuted = true;
            } else if (decided && decision?.intent === "close" && event.position.side === "flat") {
              detail = "already flat";
              detailMuted = true;
            }

            const rowClass = [
              styles.row,
              kindClass,
              i === 0 ? styles.newest : "",
              fill ? styles.filled : "",
              audit ? styles.rowInteractive : "",
            ]
              .filter(Boolean)
              .join(" ");

            const a2mBadgeClass =
              audit?.verdict === "ACCEPT"
                ? styles.a2mAccept
                : audit?.verdict === "RESIZE"
                  ? styles.a2mResize
                  : audit?.verdict === "REJECT" || audit?.verdict === "PENDING_APPROVAL"
                    ? styles.a2mReject
                    : styles.a2mCheck;

            const a2mShortVerdict =
              audit?.verdict === "CHECK_PASS"
                ? "CHECK"
                : audit?.verdict === "PENDING_APPROVAL"
                  ? "HOLD"
                  : audit?.verdict ?? "";

            const verifyGlyph = verifyStatus === "valid" ? "✓" : verifyStatus === "invalid" ? "✗" : "…";

            return (
              <div
                key={event.block}
                className={rowClass}
                onClick={audit ? () => setInspected(audit) : undefined}
                title={audit ? "Click to inspect A2M Ed25519 signed decision" : undefined}
              >
                <span className={`${styles.cell} ${styles.time}`}>{fmtClock(event.ts, true)}</span>
                <span className={`${styles.cell} ${styles.word}`}>{wordOf(event, kind)}</span>
                <span className={`${styles.cell} ${styles.lat}`}>{lat}</span>
                <span
                  className={`${styles.cell} ${styles.detail}${detailMuted ? ` ${styles.muted}` : ""}`}
                >
                  {detail}
                </span>
                <span className={`${styles.cell} ${styles.tx}`}>
                  {audit ? (
                    <button
                      type="button"
                      className={`${styles.a2mBtn} ${a2mBadgeClass}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setInspected(audit);
                      }}
                      title={
                        verifyStatus === "valid"
                          ? "Ed25519 verified in your browser via @a2m-protocol/core"
                          : "Inspect A2M signed decision"
                      }
                    >
                      <span>{a2mShortVerdict}</span>
                      <span>{verifyGlyph}</span>
                    </button>
                  ) : fill && !fill.simulated && fill.txHash ? (
                    <a href={txUrl(fill.txHash, meta?.explorerTx)} target="_blank" rel="noreferrer" title="the taker's transaction">
                      {shortTx(fill.txHash)}
                    </a>
                  ) : quote && quote.status === "sim" ? (
                    <span className={styles.muted}>sim</span>
                  ) : quote && quote.txHash ? (
                    <a
                      className={quote.status === "placed" ? undefined : styles.muted}
                      title={quote.status}
                      href={txUrl(quote.txHash, meta?.explorerTx)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {quote.status === "reverted" ? "rev" : shortTx(quote.txHash)}
                    </a>
                  ) : null}
                </span>
              </div>
            );
          })
        )}
      </div>
      {inspected ? (
        <A2MInspector
          audit={inspected}
          status={verifiedMap[inspected.decisionId] ?? "pending"}
          baseUrl={meta?.a2m?.baseUrl ?? "https://api.finaiway.com"}
          onClose={() => setInspected(null)}
        />
      ) : null}
    </section>
  );
}
