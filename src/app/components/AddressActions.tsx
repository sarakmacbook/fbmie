"use client";

import { useEffect, useRef, useState } from "react";
import { Bug, Check, Eye } from "lucide-react";
import { googleSearchUrl, xSearchUrl } from "@/lib/osint";
import { addToWatchlist, WatchlistKind } from "@/lib/watchlist";

interface AddressActionsProps {
  address: string;
  chain?: string;
  /** Short attribution label (finding title / intel label / case label). */
  label?: string;
  /** Where this action originated: shown in the watchlist "source" column. */
  source?: string;
  /** Extra context stored on watchlist entries. */
  note?: string;
  riskScore?: number;
  riskTier?: string;
  linkedCases?: number;
  category?: string;
  /** Compact icon-only buttons (tables). Default true. */
  compact?: boolean;
  /** Show text labels next to icons (panels, report rail). */
  showLabels?: boolean;
  className?: string;
}

function XLogo({ className }: { className?: string }) {
  // Stylized X mark (not the official logo asset)
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M1.75 1.5h3.1l3.55 5.1 4.1-5.1h2.15L10.4 7.9l4.85 6.6h-3.1l-3.75-5.4-4.3 5.4H2L6.25 8 1.75 1.5z" />
    </svg>
  );
}

function GoogleG({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={className}>
      <path
        fill="#4285F4"
        d="M15.6 8.18c0-.53-.05-1.04-.14-1.54H8v2.92h4.28a3.67 3.67 0 0 1-1.6 2.4v2h2.58c1.51-1.39 2.34-3.44 2.34-5.78z"
      />
      <path
        fill="#34A853"
        d="M8 16c2.16 0 3.97-.72 5.3-1.94l-2.58-2c-.72.48-1.64.77-2.72.77-2.1 0-3.87-1.41-4.5-3.32H.85v2.07A8 8 0 0 0 8 16z"
      />
      <path
        fill="#FBBC05"
        d="M3.5 9.5a4.8 4.8 0 0 1 0-3.07V4.36H.85a8 8 0 0 0 0 7.21l2.65-2.07z"
      />
      <path
        fill="#EA4335"
        d="M8 3.16c1.18 0 2.24.4 3.07 1.2l2.3-2.3A8 8 0 0 0 .85 4.36l2.65 2.07C4.13 4.57 5.9 3.16 8 3.16z"
      />
    </svg>
  );
}

export function AddressActions({
  address,
  chain,
  label,
  source,
  note,
  riskScore,
  riskTier,
  linkedCases,
  category,
  compact = true,
  showLabels = false,
  className,
}: AddressActionsProps) {
  const [added, setAdded] = useState<WatchlistKind | null>(null);
  const [duplicate, setDuplicate] = useState<WatchlistKind | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const sendToWatchlist = (kind: WatchlistKind) => {
    const result = addToWatchlist(kind, {
      address,
      chain: chain || "unknown",
      label: label || "Unlabeled address",
      category,
      source: source || "FBMIE",
      note,
      riskScore,
      riskTier,
      linkedCases,
    });
    if (result.added) {
      setAdded(kind);
      setDuplicate(null);
    } else {
      setDuplicate(kind);
      setAdded(null);
    }
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setAdded(null);
      setDuplicate(null);
    }, 1800);
    // Note: saveWatchlist() dispatches WATCHLIST_CHANGED_EVENT on mutation.
  };

  const iconSize = compact && !showLabels ? "h-3.5 w-3.5" : "h-4 w-4";
  const buttonBase =
    "no-print inline-flex items-center justify-center gap-1.5 rounded-md border transition-colors focus:outline-none focus:ring-2 focus:ring-sky-500/40";
  const iconOnly = `${buttonBase} p-1.5`;
  const withLabel = `${buttonBase} px-2.5 py-1.5 text-[11px] font-medium`;

  const btnClass = (kind: "x" | "google" | "hacker" | "suspicious") => {
    const mode = showLabels ? withLabel : iconOnly;
    switch (kind) {
      case "x":
        return `${mode} border-[#253145] bg-[#0B0F16] text-slate-200 hover:border-slate-400/50 hover:text-white`;
      case "google":
        return `${mode} border-[#253145] bg-[#0B0F16] text-slate-200 hover:border-sky-500/50 hover:text-sky-200`;
      case "hacker":
        return `${mode} border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 hover:text-rose-200`;
      case "suspicious":
        return `${mode} border-amber-500/30 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200`;
    }
  };

  const renderWatchlistIcon = (kind: WatchlistKind, Icon: typeof Bug) => {
    if (added === kind) return <Check className={`${iconSize} text-emerald-400`} />;
    if (duplicate === kind) return <Check className={`${iconSize} text-sky-400`} />;
    return <Icon className={iconSize} />;
  };

  return (
    <div className={`inline-flex flex-wrap items-center gap-1 ${className ?? ""}`}>
      <a
        href={xSearchUrl(address)}
        target="_blank"
        rel="noopener noreferrer"
        title="Search this address on X (Twitter) — exact-phrase live search"
        aria-label="Search on X"
        className={btnClass("x")}
      >
        <XLogo className={iconSize} />
        {showLabels && <span>Search on X</span>}
      </a>
      <a
        href={googleSearchUrl(address)}
        target="_blank"
        rel="noopener noreferrer"
        title="Search this address on Google — exact-phrase web search"
        aria-label="Search on Google"
        className={btnClass("google")}
      >
        <GoogleG className={iconSize} />
        {showLabels && <span>Google</span>}
      </a>
      <button
        type="button"
        onClick={() => sendToWatchlist("hacker")}
        title={
          added === "hacker"
            ? "Added to Hacker watchlist"
            : duplicate === "hacker"
              ? "Already on the Hacker watchlist"
              : "Send this address to the Hacker watchlist (hacks, ransomware, exploits, darknet)"
        }
        aria-label="Send to Hacker watchlist"
        className={btnClass("hacker")}
      >
        {renderWatchlistIcon("hacker", Bug)}
        {showLabels && (
          <span>
            {added === "hacker" ? "Added to Hacker" : duplicate === "hacker" ? "Already listed" : "Send to Hacker"}
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={() => sendToWatchlist("suspicious")}
        title={
          added === "suspicious"
            ? "Added to Suspicious watchlist"
            : duplicate === "suspicious"
              ? "Already on the Suspicious watchlist"
              : "Send this address to the Suspicious watchlist (hubs, 1-hop taint, structuring, elevated risk)"
        }
        aria-label="Send to Suspicious watchlist"
        className={btnClass("suspicious")}
      >
        {renderWatchlistIcon("suspicious", Eye)}
        {showLabels && (
          <span>
            {added === "suspicious"
              ? "Added to Suspicious"
              : duplicate === "suspicious"
                ? "Already listed"
                : "Send to Suspicious"}
          </span>
        )}
      </button>
    </div>
  );
}
