/**
 * FBMIE — Local Hacker / Suspicious watchlists.
 *
 * Watchlists are stored exclusively in the browser's localStorage — they never
 * leave the investigator's device and require no account. Entries can be
 * exported at any time as CSV or JSON dossiers.
 */

import { normalizeForLookup } from "./chains";

export type WatchlistKind = "hacker" | "suspicious";

export interface WatchlistEntry {
  id: string;
  address: string;
  chain: string;
  label: string;
  category?: string; // classification bucket, e.g. "ransomware", "hub", "1hop"
  source: string; // where the entry was sent from (report id, batch, intel registry, hub detector…)
  note?: string;
  addedAt: string; // ISO timestamp
  riskScore?: number;
  riskTier?: string;
  linkedCases?: number; // populated for hub-derived entries
}

const STORAGE_KEYS: Record<WatchlistKind, string> = {
  hacker: "fbmie_watchlist_hacker_v1",
  suspicious: "fbmie_watchlist_suspicious_v1",
};

/** Fired on window whenever a watchlist mutates so open panels can refresh. */
export const WATCHLIST_CHANGED_EVENT = "fbmie:watchlist-changed";

export const WATCHLIST_META: Record<WatchlistKind, { title: string; short: string; description: string }> = {
  hacker: {
    title: "Hacker Watchlist",
    short: "Hacker",
    description:
      "Wallets attributed to hacks, ransomware crews, exploit operators, drainers and darknet services.",
  },
  suspicious: {
    title: "Suspicious Watchlist",
    short: "Suspicious",
    description:
      "Wallets flagged for elevated-but-unconfirmed risk: hubs linked to many flagged cases, 1-hop taint, structuring and mixed signals.",
  },
};

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function notifyChanged(kind: WatchlistKind) {
  if (!isBrowser()) return;
  try {
    window.dispatchEvent(new CustomEvent(WATCHLIST_CHANGED_EVENT, { detail: { kind } }));
  } catch {
    // CustomEvent unsupported — panels simply won't live-refresh
  }
}

export function loadWatchlist(kind: WatchlistKind): WatchlistEntry[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS[kind]);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e) => e && typeof e.address === "string");
  } catch {
    return [];
  }
}

export function saveWatchlist(kind: WatchlistKind, entries: WatchlistEntry[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS[kind], JSON.stringify(entries));
  } catch {
    // Quota exceeded — surface a console warning rather than corrupting state
    console.warn(`[FBMIE] Unable to persist ${kind} watchlist to localStorage (quota?).`);
  }
  notifyChanged(kind);
}

export interface AddWatchlistResult {
  entries: WatchlistEntry[];
  added: boolean; // false when the address was already on the list
}

export function addToWatchlist(
  kind: WatchlistKind,
  entry: Omit<WatchlistEntry, "id" | "addedAt">
): AddWatchlistResult {
  const entries = loadWatchlist(kind);
  const key = normalizeForLookup(entry.address);
  const existing = entries.find((e) => normalizeForLookup(e.address) === key);
  if (existing) {
    return { entries, added: false };
  }
  const next: WatchlistEntry = {
    ...entry,
    label: (entry.label || "Unlabeled address").slice(0, 200),
    source: (entry.source || "FBMIE").slice(0, 120),
    id: `${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    addedAt: new Date().toISOString(),
  };
  const updated = [next, ...entries];
  saveWatchlist(kind, updated);
  return { entries: updated, added: true };
}

export function removeFromWatchlist(kind: WatchlistKind, id: string): WatchlistEntry[] {
  const updated = loadWatchlist(kind).filter((e) => e.id !== id);
  saveWatchlist(kind, updated);
  return updated;
}

export function clearWatchlist(kind: WatchlistKind): WatchlistEntry[] {
  saveWatchlist(kind, []);
  return [];
}

export function watchlistCounts(): { hacker: number; suspicious: number } {
  return { hacker: loadWatchlist("hacker").length, suspicious: loadWatchlist("suspicious").length };
}

function csvEscape(value: unknown): string {
  const s = String(value ?? "");
  return `"${s.replace(/"/g, '""')}"`;
}

export function watchlistToCsv(entries: WatchlistEntry[]): string {
  const headers = [
    "address",
    "chain",
    "label",
    "category",
    "risk_tier",
    "risk_score",
    "linked_cases",
    "source",
    "note",
    "added_at",
  ];
  const rows = entries.map((e) =>
    [
      e.address,
      e.chain,
      e.label,
      e.category ?? "",
      e.riskTier ?? "",
      e.riskScore ?? "",
      e.linkedCases ?? "",
      e.source,
      e.note ?? "",
      e.addedAt,
    ].map(csvEscape).join(",")
  );
  return [headers.join(","), ...rows].join("\n");
}

export function watchlistToJson(kind: WatchlistKind, entries: WatchlistEntry[]): string {
  return JSON.stringify(
    {
      list: kind,
      title: WATCHLIST_META[kind].title,
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries,
    },
    null,
    2
  );
}
