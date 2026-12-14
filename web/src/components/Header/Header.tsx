"use client";

import { useEffect, useRef, useState } from "react";
import type { A2MMeta } from "@/lib/bot-types";
import { fmtSignedUsd, fmtUsd } from "@/lib/format";
import Logo from "@/components/Logo/Logo";
import { Bone } from "@/components/Skeleton/Skeleton";
import styles from "./Header.module.css";

export interface HeaderProps {
  connection: "connecting" | "live" | "reconnecting";
  balance: number | null;
  balancePending?: boolean;
  balanceUnavailable?: boolean;
  unrealized: number | null;
  realized: number | null;
  a2m?: A2MMeta;
}

function Score({
  label,
  value,
  signed = true,
  placeholder,
}: {
  label: string;
  value: number | null;
  signed?: boolean;
  placeholder?: string;
}) {
  const color = !signed || value == null ? undefined : value >= 0 ? "var(--pnl-pos)" : "var(--pnl-neg)";
  return (
    <span className={styles.score}>
      <span className={styles.scoreKey}>{label}</span>
      <span className={styles.scoreVal} style={color ? { color } : undefined}>
        {value == null
          ? placeholder
            ? placeholder
            : <Bone w={64} h={16} />
          : signed
            ? fmtSignedUsd(value, 2)
            : fmtUsd(value, 2)}
      </span>
    </span>
  );
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"
      />
    </svg>
  );
}

export default function Header({
  connection,
  balance,
  balancePending,
  balanceUnavailable,
  unrealized,
  realized,
  a2m,
}: HeaderProps) {
  const live = connection === "live";
  const [showA2M, setShowA2M] = useState(false);
  const popRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!showA2M) return;
    const onDocClick = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setShowA2M(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowA2M(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [showA2M]);

  return (
    <div className={styles.header}>
      <span className={styles.brandLockup}>
        <Logo size={20} />
        <h1 className={styles.brand}>Jev Trade</h1>
        <p className={styles.tagline}>Live Jev trading bot</p>
        {a2m?.enabled ? (
          <span className={styles.a2mWrap} ref={popRef}>
            <button
              type="button"
              className={styles.a2mBadge}
              onClick={() => setShowA2M((v) => !v)}
              aria-expanded={showA2M}
              title="Managed execution via @a2m-protocol/sdk · Browser Ed25519 verification via @a2m-protocol/core"
            >
              <span>A2M</span>
              <span>·</span>
              <span>{a2m.mode === "check" ? "CHECK" : "0 KEYS"}</span>
            </button>
            {showA2M ? (
              <div className={styles.a2mPopover} role="dialog" aria-label="A2M Protocol Managed Execution">
                <div className={styles.a2mPopTitle}>MANAGED BY A2M PROTOCOL</div>
                <div className={styles.a2mPopDesc}>
                  Zero Hyperliquid private keys in this bot. Orders are authorized and executed via{" "}
                  <code>@a2m-protocol/sdk</code> and Ed25519-verified in your browser via{" "}
                  <code>@a2m-protocol/core</code>.
                </div>
                <div className={styles.a2mPopMeta}>
                  <span>Mode: {a2m.mode === "check" ? "pre-trade check (dry-run)" : "managed IOC execution"}</span>
                  <span>Control plane: {a2m.baseUrl}</span>
                  <span>
                    Keys:{" "}
                    {a2m.trustedKeys.length
                      ? a2m.trustedKeys.map((k) => k.key_id).join(", ")
                      : "loading..."}
                  </span>
                </div>
                <div className={styles.a2mPopLinks}>
                  <a href="https://www.npmjs.com/package/@a2m-protocol/sdk" target="_blank" rel="noreferrer">
                    @a2m-protocol/sdk
                  </a>
                  <a href="https://www.npmjs.com/package/@a2m-protocol/core" target="_blank" rel="noreferrer">
                    @a2m-protocol/core
                  </a>
                  <a href="https://a2m.dev" target="_blank" rel="noreferrer">
                    a2m.dev
                  </a>
                </div>
              </div>
            ) : null}
          </span>
        ) : null}
        <span className={styles.links}>
          <a
            className={styles.link}
            href="https://github.com/aowang-ai/jev-trade"
            target="_blank"
            rel="noreferrer"
            aria-label="jev-trade on GitHub"
          >
            <GitHubMark />
          </a>
        </span>
      </span>
      <span className={styles.status} data-live={live ? "true" : "false"}>
        <span className={styles.dot} aria-hidden="true" />
        <span>{live ? "Live" : "Offline"}</span>
      </span>
      <span className={styles.scores}>
        <Score
          label="balance"
          value={balance}
          signed={false}
          placeholder={balanceUnavailable ? "n/a" : balancePending ? undefined : undefined}
        />
        <Score label="unrealized" value={unrealized} />
        <Score label="realized" value={realized} />
      </span>
    </div>
  );
}
