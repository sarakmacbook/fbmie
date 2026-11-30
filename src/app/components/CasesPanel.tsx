"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bug,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileJson,
  FileSpreadsheet,
  FolderKanban,
  ListFilter,
  Loader2,
  Network,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { normalizeForLookup, shortenAddress } from "@/lib/chains";
import { parseAddressImport, parseAddressRows, ImportedAddress } from "@/lib/address-import";
import { readXlsxRows } from "@/lib/xlsx";
import {
  CASES_STORAGE_KEY,
  MAX_CASES,
  CaseRecord,
  computeHubs,
  flagSummaryOf,
  HubAggregate,
} from "@/lib/cases";
import {
  WatchlistEntry,
  WatchlistKind,
  WATCHLIST_CHANGED_EVENT,
  WATCHLIST_META,
  addToWatchlist,
  clearWatchlist,
  loadWatchlist,
  removeFromWatchlist,
  watchlistToCsv,
  watchlistToJson,
} from "@/lib/watchlist";
import { BatchItemSummary } from "@/lib/types";
import { AddressActions } from "./AddressActions";

type SubView = "cases" | "hubs" | "hacker" | "suspicious";
type StatusFilter = "all" | "pending" | "flagged" | "clear" | "error";

interface CasesPanelProps {
  onScreenAddress: (address: string) => void;
}

const FLAG_STYLES: Record<string, string> = {
  OFAC: "border-rose-500/40 bg-rose-500/15 text-rose-300",
  "UN/EU/UK": "border-rose-500/40 bg-rose-500/15 text-rose-300",
  RANSOM: "border-orange-500/40 bg-orange-500/15 text-orange-300",
  MIXER: "border-amber-500/40 bg-amber-500/15 text-amber-300",
  DARKNET: "border-rose-500/35 bg-rose-500/10 text-rose-200",
  LAUNDERING: "border-amber-500/40 bg-amber-500/15 text-amber-300",
};

function tierBadge(tier?: string) {
  switch (tier) {
    case "SEVERE":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "HIGH":
      return "border-orange-500/40 bg-orange-500/15 text-orange-300";
    case "ELEVATED":
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
    case "MODERATE":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    default:
      return "border-emerald-500/35 bg-emerald-500/10 text-emerald-300";
  }
}

function isFlaggedCase(c: CaseRecord): boolean {
  if (c.status !== "screened") return false;
  if (c.flags.length > 0) return true;
  return ["SEVERE", "HIGH", "ELEVATED"].includes(c.riskTier ?? "");
}

function hubRiskStyle(risk: HubAggregate["risk"]) {
  switch (risk) {
    case "critical":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "high":
      return "border-orange-500/40 bg-orange-500/15 text-orange-300";
    case "medium":
      return "border-amber-500/40 bg-amber-500/15 text-amber-300";
    case "low":
      return "border-sky-500/40 bg-sky-500/15 text-sky-300";
    default:
      return "border-slate-600/50 bg-slate-700/20 text-slate-400";
  }
}

function newCaseId(): string {
  return `case-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function CasesPanel({ onScreenAddress }: CasesPanelProps) {
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [subView, setSubView] = useState<SubView>("cases");
  const [caseQuery, setCaseQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [pasteText, setPasteText] = useState("");
  const [fileBusy, setFileBusy] = useState(false);
  const [note, setNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [deepScan, setDeepScan] = useState(true);
  const [screening, setScreening] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [hubs, setHubs] = useState<HubAggregate[] | null>(null);
  const [hubRunAt, setHubRunAt] = useState<string | null>(null);
  const [hubDeepScan, setHubDeepScan] = useState<boolean | null>(null);
  const [minLinks, setMinLinks] = useState(2);
  const [watchlistTick, setWatchlistTick] = useState(0);
  const [copiedHub, setCopiedHub] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const casesRef = useRef<CaseRecord[]>([]);

  // ---- Persistence ---------------------------------------------------------
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CASES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setCases(parsed.slice(0, MAX_CASES));
          casesRef.current = parsed.slice(0, MAX_CASES);
        }
      }
    } catch {
      // corrupt storage — start fresh
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(CASES_STORAGE_KEY, JSON.stringify(cases.slice(0, MAX_CASES)));
    } catch {
      console.warn("[FBMIE] Case list exceeds localStorage quota — oldest entries were not persisted.");
    }
  }, [cases, loaded]);

  useEffect(() => {
    casesRef.current = cases;
  }, [cases]);

  // Refresh watchlists whenever any component adds/removes an entry
  useEffect(() => {
    const handler = () => setWatchlistTick((t) => t + 1);
    window.addEventListener(WATCHLIST_CHANGED_EVENT, handler);
    return () => window.removeEventListener(WATCHLIST_CHANGED_EVENT, handler);
  }, []);

  const hackerEntries = useMemo(
    () => loadWatchlist("hacker"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [watchlistTick]
  );
  const suspiciousEntries = useMemo(
    () => loadWatchlist("suspicious"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [watchlistTick]
  );

  // ---- Import --------------------------------------------------------------
  const ingestEntries = useCallback((entries: ImportedAddress[], source: string) => {
    const base = [...casesRef.current];
    const seen = new Set(base.map((c) => normalizeForLookup(c.address)));
    let added = 0;
    let dupes = 0;
    for (const e of entries) {
      const key = normalizeForLookup(e.address);
      if (seen.has(key) || base.length >= MAX_CASES) {
        dupes++;
        continue;
      }
      seen.add(key);
      base.unshift({
        id: newCaseId(),
        address: e.address,
        chain: String(e.chain),
        label: e.label,
        source: e.source || source,
        importedAt: new Date().toISOString(),
        status: "pending",
        flags: [],
      });
      added++;
    }
    casesRef.current = base;
    setCases(base);
    return { added, dupes };
  }, []);

  const handleFiles = useCallback(
    async (list: FileList | null) => {
      if (!list || list.length === 0) return;
      setFileBusy(true);
      setNote(null);
      let added = 0;
      let dupes = 0;
      let parsedFiles = 0;
      const failures: string[] = [];

      for (const file of Array.from(list)) {
        const name = file.name;
        const lower = name.toLowerCase();
        try {
          if (lower.endsWith(".xlsx")) {
            const buffer = await file.arrayBuffer();
            const { rows } = await readXlsxRows(buffer);
            const entries = parseAddressRows(rows, { sourceFile: name });
            const res = ingestEntries(entries, name);
            added += res.added;
            dupes += res.dupes;
            parsedFiles++;
          } else if (/\.(csv|tsv|txt|log)$/i.test(lower)) {
            const text = await file.text();
            const entries = parseAddressImport(text, { sourceFile: name });
            const res = ingestEntries(entries, name);
            added += res.added;
            dupes += res.dupes;
            parsedFiles++;
          } else if (lower.endsWith(".xls")) {
            failures.push(`${name} — legacy .xls not supported; re-save as .xlsx`);
          } else {
            failures.push(`${name} — unsupported type (use .xlsx, .csv, .tsv or .txt)`);
          }
        } catch (err) {
          failures.push(`${name} — ${err instanceof Error ? err.message : "could not parse"}`);
        }
      }

      const parts: string[] = [];
      if (parsedFiles > 0) {
        parts.push(
          `Imported ${added} unique address${added === 1 ? "" : "es"} from ${parsedFiles} file${parsedFiles === 1 ? "" : "s"}` +
            (dupes > 0 ? ` (${dupes} duplicate${dupes === 1 ? "" : "s"} skipped)` : "")
        );
      }
      if (failures.length > 0) parts.push(failures.join(" · "));
      setNote(parts.length > 0 ? { kind: failures.length && parsedFiles === 0 ? "err" : "ok", text: parts.join(". ") } : null);
      setFileBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    },
    [ingestEntries]
  );

  const handlePasteImport = useCallback(() => {
    const text = pasteText.trim();
    if (!text) return;
    const entries = parseAddressImport(text, { sourceFile: "pasted list" });
    if (entries.length === 0) {
      setNote({ kind: "err", text: "No valid multi-chain addresses found in the pasted text." });
      return;
    }
    const res = ingestEntries(entries, "pasted list");
    setNote({
      kind: "ok",
      text: `Imported ${res.added} unique address${res.added === 1 ? "" : "es"}${
        res.dupes > 0 ? ` (${res.dupes} duplicate${res.dupes === 1 ? "" : "s"} skipped)` : ""
      }.`,
    });
    setPasteText("");
  }, [pasteText, ingestEntries]);

  // ---- Screening -------------------------------------------------------------
  const runScreening = useCallback(async () => {
    const targets = casesRef.current.filter((c) => c.status !== "screened");
    if (targets.length === 0) {
      setNote({
        kind: "err",
        text: "Nothing pending — every case is already screened. Clear cases or import more.",
      });
      return;
    }
    setScreening(true);
    setNote(null);
    setHubs(null);
    const aggregated: BatchItemSummary[] = [];
    let done = 0;

    for (let i = 0; i < targets.length; i += 25) {
      const chunk = targets.slice(i, i + 25);
      setProgress(`Screening ${Math.min(i + chunk.length, targets.length)} / ${targets.length} wallets…`);
      try {
        const res = await fetch("/api/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ addresses: chunk.map((c) => c.address), deepScan }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || "Batch screening failed");
        const items: BatchItemSummary[] = json.results ?? [];
        aggregated.push(...items);
        setCases((prev) => {
          const next = [...prev];
          for (const item of items) {
            const key = normalizeForLookup(item.address);
            const idx = next.findIndex((c) => normalizeForLookup(c.address) === key);
            if (idx === -1) continue;
            next[idx] = {
              ...next[idx],
              status: item.valid ? "screened" : "error",
              riskScore: item.riskScore,
              riskTier: item.riskTier,
              flags: flagSummaryOf(item),
              topFinding: item.topFinding,
              findingsCount: item.findingsCount,
              primaryChain: item.primaryChain,
              screenedAt: new Date().toISOString(),
              error: item.error,
            };
          }
          return next;
        });
      } catch (err) {
        setNote({
          kind: "err",
          text: `Screening stopped at wallet ${done + 1}/${targets.length}: ${
            err instanceof Error ? err.message : "request failed"
          }`,
        });
        break;
      }
      done += chunk.length;
    }

    try {
      setHubs(computeHubs(aggregated, casesRef.current.map((c) => c.address)));
    } catch {
      setHubs([]);
    }
    setHubRunAt(new Date().toISOString());
    setHubDeepScan(deepScan);
    setScreening(false);
    setProgress(null);
  }, [deepScan]);

  const removeCase = useCallback((id: string) => {
    setCases((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const clearAllCases = useCallback(() => {
    if (!window.confirm("Remove ALL imported cases? Watchlists are kept.")) return;
    setCases([]);
    setHubs(null);
    setHubRunAt(null);
    setHubDeepScan(null);
  }, []);

  // ---- Bulk watchlist routing ------------------------------------------------
  const bulkRoute = useCallback(
    (kind: WatchlistKind, predicate: (c: CaseRecord) => boolean, label: (c: CaseRecord) => string, category: string) => {
      const targets = casesRef.current.filter(predicate);
      let added = 0;
      for (const c of targets) {
        const res = addToWatchlist(kind, {
          address: c.address,
          chain: c.primaryChain ?? c.chain,
          label: label(c) || c.label || c.topFinding || "Flagged wallet",
          category,
          source: "Bulk case routing",
          riskScore: c.riskScore,
          riskTier: c.riskTier,
        });
        if (res.added) added++;
      }
      setNote({
        kind: "ok",
        text:
          added > 0
            ? `Routed ${added} address${added === 1 ? "" : "es"} to the ${WATCHLIST_META[kind].short} watchlist (${targets.length - added} already listed).`
            : `Nothing new to route — all ${targets.length} matching address${targets.length === 1 ? "" : "es"} already on the ${WATCHLIST_META[kind].short} watchlist.`,
      });
    },
    []
  );

  const bulkHacker = useCallback(
    () =>
      bulkRoute(
        "hacker",
        (c) => c.status === "screened" && c.flags.some((f) => ["RANSOM", "DARKNET"].includes(f)),
        (c) => c.label || c.topFinding || "Ransomware / darknet-flagged wallet",
        "ransomware_darknet"
      ),
    [bulkRoute]
  );

  const bulkSuspicious = useCallback(
    () =>
      bulkRoute(
        "suspicious",
        (c) => c.status === "screened" && ["SEVERE", "HIGH", "ELEVATED"].includes(c.riskTier ?? ""),
        (c) => c.label || c.topFinding || "Elevated-risk wallet",
        "elevated_risk"
      ),
    [bulkRoute]
  );

  const visibleHubs = useMemo(
    () => (hubs ? hubs.filter((h) => h.linkedCases >= minLinks) : null),
    [hubs, minLinks]
  );

  const bulkHubsToSuspicious = useCallback(() => {
    if (!visibleHubs || visibleHubs.length === 0) return;
    let added = 0;
    for (const h of visibleHubs) {
      const res = addToWatchlist("suspicious", {
        address: h.address,
        chain: h.chains[0] ?? "unknown",
        label: h.label || `Hub linked to ${h.linkedCases} screened cases`,
        category: "hub",
        source: "Hub detector (bulk)",
        riskTier: h.risk !== "clean" ? h.risk.toUpperCase() : undefined,
        linkedCases: h.linkedCases,
        note: `Linked to ${h.linkedCases} cases · ${h.totalTx} tx · ${h.chains.join(", ") || "unknown chains"}`,
      });
      if (res.added) added++;
    }
    setNote({
      kind: "ok",
      text:
        added > 0
          ? `Added ${added} hub address${added === 1 ? "" : "es"} to the Suspicious watchlist.`
          : "All shown hubs are already on the Suspicious watchlist.",
    });
  }, [visibleHubs]);

  // ---- Case list view-model ---------------------------------------------------
  const filteredCases = useMemo(() => {
    const q = caseQuery.trim().toLowerCase();
    return cases.filter((c) => {
      if (statusFilter === "pending" && c.status !== "pending") return false;
      if (statusFilter === "error" && c.status !== "error") return false;
      if (statusFilter === "flagged" && !isFlaggedCase(c)) return false;
      if (statusFilter === "clear" && !(c.status === "screened" && !isFlaggedCase(c))) return false;
      if (!q) return true;
      return (
        c.address.toLowerCase().includes(q) ||
        (c.label ?? "").toLowerCase().includes(q) ||
        (c.topFinding ?? "").toLowerCase().includes(q) ||
        (c.chain ?? "").toLowerCase().includes(q)
      );
    });
  }, [cases, caseQuery, statusFilter]);

  const stats = useMemo(() => {
    const screened = cases.filter((c) => c.status === "screened").length;
    const flagged = cases.filter(isFlaggedCase).length;
    const severeHigh = cases.filter((c) => ["SEVERE", "HIGH"].includes(c.riskTier ?? "")).length;
    return { total: cases.length, screened, flagged, severeHigh, pending: cases.length - screened - cases.filter((c) => c.status === "error").length };
  }, [cases]);

  const pendingCount = cases.filter((c) => c.status !== "screened").length;

  // ---- Export helpers ----------------------------------------------------------
  const exportCasesCsv = useCallback(() => {
    const headers = [
      "address",
      "chain",
      "label",
      "source",
      "status",
      "risk_score",
      "risk_tier",
      "flags",
      "top_finding",
      "findings_count",
      "screened_at",
      "imported_at",
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = cases.map((c) =>
      [
        c.address,
        c.primaryChain ?? c.chain,
        c.label ?? "",
        c.source ?? "",
        c.status,
        c.riskScore ?? "",
        c.riskTier ?? "",
        c.flags.join("|"),
        c.topFinding ?? "",
        c.findingsCount ?? "",
        c.screenedAt ?? "",
        c.importedAt,
      ].map(esc).join(",")
    );
    downloadBlob(`fbmie-cases-${Date.now()}.csv`, [headers.join(","), ...rows].join("\n"), "text/csv;charset=utf-8;");
  }, [cases]);

  const exportCasesJson = useCallback(() => {
    downloadBlob(
      `fbmie-cases-${Date.now()}.json`,
      JSON.stringify({ exportedAt: new Date().toISOString(), count: cases.length, cases }, null, 2),
      "application/json"
    );
  }, [cases]);

  const copyText = useCallback(async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedHub(key);
      window.setTimeout(() => setCopiedHub(null), 1600);
    } catch {
      // clipboard unavailable
    }
  }, []);

  // ---- Watchlist renderer ------------------------------------------------------
  const renderWatchlist = (kind: WatchlistKind) => {
    const entries = kind === "hacker" ? hackerEntries : suspiciousEntries;
    const meta = WATCHLIST_META[kind];
    const isHacker = kind === "hacker";
    const accent = isHacker ? "text-rose-300 border-rose-500/35 bg-rose-500/10" : "text-amber-300 border-amber-500/35 bg-amber-500/10";
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#1E2736] bg-[#131924] p-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {isHacker ? (
                <Bug className="h-4 w-4 text-rose-400" />
              ) : (
                <Eye className="h-4 w-4 text-amber-300" />
              )}
              <h3 className="text-sm font-semibold text-slate-100">{meta.title}</h3>
              <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold ${accent}`}>
                {entries.length} address{entries.length === 1 ? "" : "es"}
              </span>
            </div>
            <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-slate-400">{meta.description}</p>
            <p className="mt-1 font-mono text-[10px] text-slate-500">
              Stored locally in your browser (localStorage) — nothing is uploaded. Export anytime as CSV/JSON.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => downloadBlob(`fbmie-${kind}-watchlist-${stamp}.csv`, watchlistToCsv(entries), "text/csv;charset=utf-8;")}
              disabled={entries.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#0F141D] px-3 py-1.5 text-[11px] text-slate-200 transition-colors hover:border-sky-500/40 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={() => downloadBlob(`fbmie-${kind}-watchlist-${stamp}.json`, watchlistToJson(kind, entries), "application/json")}
              disabled={entries.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#0F141D] px-3 py-1.5 text-[11px] text-slate-200 transition-colors hover:border-sky-500/40 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <FileJson className="h-3.5 w-3.5" />
              <span>Export JSON</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (entries.length === 0) return;
                if (!window.confirm(`Clear the entire ${meta.short} watchlist (${entries.length} entries)?`)) return;
                clearWatchlist(kind);
              }}
              disabled={entries.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 px-3 py-1.5 text-[11px] text-rose-300 transition-colors hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Clear List</span>
            </button>
          </div>
        </div>

        {entries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#253145] bg-[#0F141D] px-6 py-10 text-center">
            {isHacker ? (
              <Bug className="mx-auto h-6 w-6 text-slate-600" />
            ) : (
              <Eye className="mx-auto h-6 w-6 text-slate-600" />
            )}
            <p className="mt-2 text-xs font-medium text-slate-300">No addresses on this list yet</p>
            <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
              Use the one-click <span className="text-rose-300">bug</span> (Hacker) and{" "}
              <span className="text-amber-300">eye</span> (Suspicious) buttons on screening findings, batch rows, intel
              registry records, cases and hubs — or the bulk routing buttons in the Cases tab — to populate this list.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[#1E2736]">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#131924] font-mono text-[10px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">Address</th>
                  <th className="px-3 py-2.5">Chain</th>
                  <th className="px-3 py-2.5">Label / Category</th>
                  <th className="px-3 py-2.5">Source</th>
                  <th className="px-3 py-2.5">Added (UTC)</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172030]">
                {entries.map((e: WatchlistEntry) => (
                  <tr key={e.id} className="hover:bg-[#131924]">
                    <td className="px-3 py-2.5">
                      <div className="font-mono text-[11px] text-slate-100">{shortenAddress(e.address, 12, 8)}</div>
                      <button
                        type="button"
                        onClick={() => copyText(e.address, e.id)}
                        title="Copy full address"
                        className="mt-0.5 inline-flex items-center gap-1 font-mono text-[9px] text-slate-500 hover:text-sky-300"
                      >
                        {copiedHub === e.id ? (
                          <>
                            <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
                            <span className="text-emerald-400">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-2.5 w-2.5" />
                            <span>{e.address.slice(0, 18)}…</span>
                          </>
                        )}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[10px] uppercase text-slate-400">
                      {e.chain}
                      {typeof e.linkedCases === "number" && (
                        <span className="ml-1 rounded bg-violet-500/15 px-1 py-0.5 text-[9px] text-violet-300">
                          HUB ×{e.linkedCases}
                        </span>
                      )}
                    </td>
                    <td className="max-w-[240px] px-3 py-2.5">
                      <div className="truncate text-[11px] text-slate-200" title={e.label}>
                        {e.label}
                      </div>
                      {e.category && (
                        <div className="font-mono text-[9px] uppercase text-slate-500">{e.category}</div>
                      )}
                    </td>
                    <td className="max-w-[180px] truncate px-3 py-2.5 font-mono text-[10px] text-slate-400" title={e.source}>
                      {e.source}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-mono text-[10px] text-slate-400">
                      {e.addedAt ? new Date(e.addedAt).toISOString().slice(0, 16).replace("T", " ") : "—"}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center justify-end gap-1">
                        <AddressActions
                          address={e.address}
                          chain={e.chain}
                          label={e.label}
                          source={`Watchlist (${WATCHLIST_META[kind].short})`}
                        />
                        <button
                          type="button"
                          onClick={() => onScreenAddress(e.address)}
                          title="Screen this address"
                          className="inline-flex items-center gap-0.5 rounded p-1.5 font-mono text-[10px] text-sky-400 hover:bg-sky-500/10"
                        >
                          <span className="hidden xl:inline">Screen</span>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFromWatchlist(kind, e.id)}
                          title="Remove from this list"
                          className="rounded p-1.5 text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  // ==========================================================================
  // Render
  // ==========================================================================
  const subTabs: Array<{ id: SubView; label: string; icon: React.ReactNode; count?: number }> = [
    { id: "cases", label: "Cases", icon: <FolderKanban className="h-3.5 w-3.5" />, count: cases.length },
    { id: "hubs", label: "Hubs · Linked to Many", icon: <Network className="h-3.5 w-3.5" />, count: visibleHubs?.length },
    { id: "hacker", label: "Hacker List", icon: <Bug className="h-3.5 w-3.5" />, count: hackerEntries.length },
    { id: "suspicious", label: "Suspicious List", icon: <Eye className="h-3.5 w-3.5" />, count: suspiciousEntries.length },
  ];

  return (
    <div className="space-y-5">
      {/* Panel Header */}
      <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-violet-500/30 bg-violet-500/10">
                <FolderKanban className="h-4 w-4 text-violet-300" />
              </div>
              <h2 className="text-lg font-semibold text-slate-100">Case Intake &amp; Watchlists</h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Import wallet addresses from <span className="text-slate-200">Excel (.xlsx), CSV, TSV or TXT</span> —
              headers like <code className="rounded bg-[#090C11] px-1 font-mono text-[10px]">address · chain · label</code> are
              auto-detected, everything else is regex-scanned across all cells and sheets. Screen the whole set, then let the{" "}
              <span className="text-violet-300">Hub Detector</span> surface the small number of addresses linked to many flagged
              cases. One-click <span className="text-rose-300">Send to Hacker</span> /{" "}
              <span className="text-amber-300">Send to Suspicious</span> everywhere — every case carries{" "}
              <span className="text-slate-200">X</span> &amp; <span className="text-slate-200">Google</span> OSINT pivot links.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5 font-mono text-[10px] text-slate-500">
            <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 uppercase text-emerald-400">
              Local-First · Zero Server Storage
            </span>
            <span>{cases.length.toLocaleString()} / {MAX_CASES} case slots</span>
          </div>
        </div>

        {/* Sub-view segmented control */}
        <div className="mt-4 flex flex-wrap items-center gap-1 rounded-xl border border-[#1E2736] bg-[#090C11] p-1">
          {subTabs.map((tab) => {
            const active = subView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubView(tab.id)}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-[#1A2434] text-violet-200 ring-1 ring-violet-500/40"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
                {typeof tab.count === "number" && (
                  <span className="rounded bg-[#131924] px-1.5 py-0.5 font-mono text-[9px] tabular-nums text-slate-300">
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </section>

      {/* Feedback note */}
      {note && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-4 py-2.5 text-xs ${
            note.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200"
              : "border-rose-500/35 bg-rose-500/10 text-rose-200"
          }`}
        >
          <span className="min-w-0 break-words">{note.text}</span>
          <button type="button" onClick={() => setNote(null)} className="ml-auto shrink-0 text-slate-500 hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* ============================== CASES VIEW ============================== */}
      {subView === "cases" && (
        <>
          {/* Stats strip */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              { label: "Total Cases", value: stats.total, tone: "text-slate-100" },
              { label: "Pending", value: stats.pending, tone: "text-slate-300" },
              { label: "Screened", value: stats.screened, tone: "text-sky-300" },
              { label: "Flagged", value: stats.flagged, tone: "text-amber-300" },
              { label: "SEVERE / HIGH", value: stats.severeHigh, tone: "text-rose-300" },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-[#1E2736] bg-[#0F141D] p-3">
                <div className="text-[10px] uppercase tracking-wide text-slate-500">{s.label}</div>
                <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${s.tone}`}>{s.value}</div>
              </div>
            ))}
          </div>

          {/* Import card */}
          <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5">
            <div className="grid gap-4 lg:grid-cols-2">
              {/* Drop / browse zone */}
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                  <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                  Import Excel / CSV Files
                </h3>
                <p className="mt-1 text-[11px] text-slate-500">
                  Every sheet &amp; cell is scanned. Columns named{" "}
                  <code className="font-mono text-slate-400">address · wallet · chain · network · label · case · note</code>{" "}
                  are auto-mapped — other cells are regex-swept for wallets (BTC, EVM, TRON, SOL, XRP, LTC, BCH, DASH, ZEC, XMR, DOGE, TON).
                </p>
                <button
                  type="button"
                  disabled={fileBusy}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleFiles(e.dataTransfer.files);
                  }}
                  className="mt-3 flex w-full flex-col items-center justify-center rounded-xl border border-dashed border-[#2B394F] bg-[#090C11] px-4 py-6 text-center transition-colors hover:border-emerald-500/40 hover:bg-[#0C1310]"
                >
                  {fileBusy ? (
                    <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
                  ) : (
                    <Upload className="h-6 w-6 text-emerald-400/80" />
                  )}
                  <span className="mt-2 text-xs font-medium text-slate-200">
                    {fileBusy ? "Parsing workbook…" : "Click to browse or drop files here"}
                  </span>
                  <span className="mt-0.5 font-mono text-[10px] text-slate-500">.xlsx · .csv · .tsv · .txt (multi-file supported)</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv,.tsv,.txt,.log"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFiles(e.target.files)}
                />
              </div>

              {/* Paste zone */}
              <div className="flex flex-col">
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-300">
                  <ListFilter className="h-4 w-4 text-sky-400" />
                  Or Paste Addresses / Report Text
                </h3>
                <p className="mt-1 text-[11px] text-slate-500">
                  One per line, comma-separated, or raw prose — anything that contains a wallet gets extracted &amp; validated.
                </p>
                <textarea
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  rows={5}
                  spellCheck={false}
                  placeholder={"0x098B716B8Aaf21512996dC57EB0615e2383E2f96\nbc1qwtz3zv95x2flu4w26kgfepf529z50r2sqc5zml\nFunds moved from TA1hsikRfsgGiW9nEBpT4tEXEySTNYLr2d to …"}
                  className="mt-3 w-full flex-1 rounded-xl border border-[#253145] bg-[#090C11] p-3 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handlePasteImport}
                  disabled={!pasteText.trim()}
                  className="mt-2 inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronRight className="h-4 w-4" />
                  Extract &amp; Add Cases
                </button>
              </div>
            </div>

            {/* Screening controls */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#1A2333] pt-4">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-300 select-none">
                  <input
                    type="checkbox"
                    checked={deepScan}
                    onChange={(e) => setDeepScan(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-600 bg-[#090C11] accent-violet-500"
                  />
                  <span>
                    Deep scan (live tx telemetry — enables Hub Detection)
                    {pendingCount > 50 && deepScan && (
                      <span className="ml-1 font-mono text-[10px] text-amber-400">· large set, may be slow</span>
                    )}
                  </span>
                </label>
                <span className="font-mono text-[11px] text-slate-400">
                  Pending: <strong className="text-slate-100">{pendingCount}</strong>
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={bulkHacker}
                  title="Send all screened cases flagged for ransomware / darknet activity to the Hacker watchlist"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11px] font-medium text-rose-300 transition-colors hover:bg-rose-500/20"
                >
                  <Bug className="h-3.5 w-3.5" />
                  Ransomware/Darknet → Hacker
                </button>
                <button
                  type="button"
                  onClick={bulkSuspicious}
                  title="Send all screened SEVERE / HIGH / ELEVATED cases to the Suspicious watchlist"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-300 transition-colors hover:bg-amber-500/20"
                >
                  <Eye className="h-3.5 w-3.5" />
                  Elevated+ → Suspicious
                </button>
                <button
                  type="button"
                  disabled={screening || pendingCount === 0}
                  onClick={runScreening}
                  className="inline-flex items-center gap-2 rounded-xl bg-violet-500 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {screening ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>{progress ?? "Screening…"}</span>
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="h-4 w-4" />
                      <span>Screen {pendingCount > 25 ? `${pendingCount} Wallets (25/batch)` : `${pendingCount} Wallet${pendingCount === 1 ? "" : "s"}`}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </section>

          {/* Case list */}
          {cases.length > 0 && (
            <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <div className="relative max-w-xs flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={caseQuery}
                      onChange={(e) => setCaseQuery(e.target.value)}
                      placeholder="Filter by address, label, chain, finding…"
                      className="w-full rounded-lg border border-[#253145] bg-[#090C11] py-1.5 pl-8 pr-2 text-[11px] text-slate-100 placeholder:text-slate-500 focus:border-sky-500/70 focus:outline-none"
                    />
                  </div>
                  <div className="flex items-center gap-1 rounded-lg border border-[#1E2736] bg-[#090C11] p-0.5">
                    {(
                      [
                        { id: "all", label: "All" },
                        { id: "pending", label: "Pending" },
                        { id: "flagged", label: "Flagged" },
                        { id: "clear", label: "Clear" },
                        { id: "error", label: "Errors" },
                      ] as Array<{ id: StatusFilter; label: string }>
                    ).map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setStatusFilter(f.id)}
                        className={`rounded-md px-2 py-1 text-[10px] font-medium transition-colors ${
                          statusFilter === f.id ? "bg-[#1A2434] text-sky-300" : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={exportCasesCsv}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#131924] px-2.5 py-1.5 text-[10px] text-slate-200 hover:border-sky-500/40"
                  >
                    <Download className="h-3 w-3" />
                    <span>Cases CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={exportCasesJson}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#131924] px-2.5 py-1.5 text-[10px] text-slate-200 hover:border-sky-500/40"
                  >
                    <FileJson className="h-3 w-3" />
                    <span>Cases JSON</span>
                  </button>
                  <button
                    type="button"
                    onClick={clearAllCases}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/5 px-2.5 py-1.5 text-[10px] text-rose-300 hover:bg-rose-500/15"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Clear All</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-[#1E2736]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#131924] font-mono text-[10px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-3 py-2.5">#</th>
                      <th className="px-3 py-2.5">Address / Case</th>
                      <th className="px-3 py-2.5">Chain</th>
                      <th className="px-3 py-2.5">Risk</th>
                      <th className="px-3 py-2.5">Flags</th>
                      <th className="px-3 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#172030]">
                    {filteredCases.map((c, idx) => {
                      const flagged = isFlaggedCase(c);
                      return (
                        <tr key={c.id} className={`hover:bg-[#131924] ${flagged && ["SEVERE", "HIGH"].includes(c.riskTier ?? "") ? "bg-rose-500/[0.03]" : ""}`}>
                          <td className="px-3 py-2.5 font-mono text-[10px] text-slate-500 tabular-nums">{idx + 1}</td>
                          <td className="max-w-[300px] px-3 py-2.5">
                            <div className="font-mono text-[11px] text-slate-100">{shortenAddress(c.address, 12, 8)}</div>
                            {c.label && (
                              <div className="truncate text-[10px] font-medium text-violet-300/90" title={c.label}>
                                {c.label}
                              </div>
                            )}
                            {c.topFinding && c.status === "screened" && (
                              <div className="truncate font-mono text-[9px] text-slate-500" title={c.topFinding}>
                                {c.topFinding}
                              </div>
                            )}
                            {c.status === "error" && c.error && (
                              <div className="truncate font-mono text-[9px] text-rose-400/80" title={c.error}>
                                {c.error}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[10px] uppercase text-slate-400">
                            {c.primaryChain ?? c.chain}
                          </td>
                          <td className="px-3 py-2.5">
                            {c.status === "screened" ? (
                              <span className={`inline-flex rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${tierBadge(c.riskTier)}`}>
                                {c.riskScore ?? 0} · {c.riskTier}
                              </span>
                            ) : c.status === "error" ? (
                              <span className="font-mono text-[10px] uppercase text-rose-400">Error</span>
                            ) : (
                              <span className="font-mono text-[10px] uppercase text-slate-500">Pending</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap gap-1 font-mono text-[8px]">
                              {c.flags.length > 0 ? (
                                c.flags.map((f) => (
                                  <span key={f} className={`rounded border px-1 py-0.5 ${FLAG_STYLES[f] ?? "border-slate-600 bg-slate-700/20 text-slate-300"}`}>
                                    {f}
                                  </span>
                                ))
                              ) : c.status === "screened" ? (
                                <span className="text-emerald-400">CLEAR</span>
                              ) : (
                                <span className="text-slate-600">—</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center justify-end gap-1">
                              <AddressActions
                                address={c.address}
                                chain={c.primaryChain ?? c.chain}
                                label={c.label || c.topFinding || "FBMIE case"}
                                source={c.source ? `Case import · ${c.source}` : "Case import"}
                                riskScore={c.riskScore}
                                riskTier={c.riskTier}
                                category={c.flags[0]?.toLowerCase()}
                              />
                              <button
                                type="button"
                                onClick={() => onScreenAddress(c.address)}
                                title="Open full screening dossier"
                                className="rounded p-1.5 text-sky-400 transition-colors hover:bg-sky-500/10"
                              >
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeCase(c.id)}
                                title="Remove from cases"
                                className="rounded p-1.5 text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredCases.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-[11px] text-slate-500">
                          No cases match this filter.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}

      {/* ============================== HUBS VIEW ============================= */}
      {subView === "hubs" && (
        <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="max-w-2xl">
              <div className="flex flex-wrap items-center gap-2">
                <Network className="h-4 w-4 text-violet-300" />
                <h3 className="text-sm font-semibold text-slate-100">
                  Hub Detector — Addresses Linked to Many Cases
                </h3>
                {hubRunAt && (
                  <span className="font-mono text-[10px] text-slate-500">
                    last run {new Date(hubRunAt).toISOString().slice(0, 16).replace("T", " ")} UTC
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                Cross-case aggregation of every 1-hop counterparty graph and finding-related address. A wallet that appears
                across <span className="text-slate-200">many independently-flagged cases</span> is statistically improbable to be
                incidental — it is almost always a collector, mixer relay or shared infrastructure. Ranked by linked-case count,
                then risk severity, then native value moved.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                <span>Min linked cases:</span>
                <select
                  value={minLinks}
                  onChange={(e) => setMinLinks(Number(e.target.value))}
                  className="rounded-lg border border-[#253145] bg-[#090C11] px-2 py-1.5 font-mono text-[11px] text-slate-100 focus:border-sky-500/70 focus:outline-none"
                >
                  <option value={2}>≥ 2</option>
                  <option value={3}>≥ 3</option>
                  <option value={5}>≥ 5</option>
                  <option value={10}>≥ 10</option>
                </select>
              </label>
              <button
                type="button"
                onClick={bulkHubsToSuspicious}
                disabled={!visibleHubs || visibleHubs.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-300 transition-colors hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Eye className="h-3.5 w-3.5" />
                Add shown hubs → Suspicious
              </button>
            </div>
          </div>

          {!visibleHubs ? (
            <div className="rounded-xl border border-dashed border-violet-500/25 bg-violet-500/5 px-6 py-10 text-center">
              <Network className="mx-auto h-6 w-6 text-violet-400/70" />
              <p className="mt-2 text-xs font-medium text-slate-200">No hub analysis yet</p>
              <p className="mx-auto mt-1 max-w-md text-[11px] leading-relaxed text-slate-500">
                Switch to <span className="text-slate-300">Cases</span>, import your address set and press{" "}
                <span className="text-violet-300">Screen</span> with{" "}
                <span className="text-slate-300">Deep scan enabled</span>. Hub detection aggregates the 1-hop transaction graphs
                fetched for each case and lists the wallets linking them together.
              </p>
            </div>
          ) : visibleHubs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#253145] bg-[#090C11] px-6 py-10 text-center">
              <CheckCircle2 className="mx-auto h-6 w-6 text-emerald-500/70" />
              <p className="mt-2 text-xs font-medium text-slate-200">No hubs at ≥ {minLinks} linked cases</p>
              <p className="mt-1 text-[11px] text-slate-500">
                {hubDeepScan === false ? (
                  <>
                    The last run used <span className="text-amber-300">quick scan</span> — no transaction graphs were fetched, so
                    there is nothing to aggregate. Re-run with <span className="text-violet-300">Deep scan</span> enabled on the Cases tab.
                  </>
                ) : hubs && hubs.length > 0 ? (
                  `${hubs.length} candidate${hubs.length === 1 ? "" : "s"} found below the threshold — lower "Min linked cases" to see them.`
                ) : (
                  "No shared counterparties across the screened set. Every 1-hop neighbor appears in at most one case."
                )}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-[#1E2736]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#131924] font-mono text-[10px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5">Hub Address</th>
                    <th className="px-3 py-2.5">Linked Cases</th>
                    <th className="px-3 py-2.5">Risk / Categories</th>
                    <th className="px-3 py-2.5">Flow</th>
                    <th className="px-3 py-2.5">Value Moved</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172030]">
                  {visibleHubs.map((h) => (
                    <tr key={h.key} className="align-top hover:bg-[#131924]">
                      <td className="max-w-[280px] px-3 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px] text-slate-100">{shortenAddress(h.address, 12, 8)}</span>
                          <button
                            type="button"
                            onClick={() => copyText(h.address, `hub-${h.key}`)}
                            title="Copy full hub address"
                            className="rounded p-0.5 text-slate-500 hover:text-sky-300"
                          >
                            {copiedHub === `hub-${h.key}` ? (
                              <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                          {h.isCase && (
                            <span className="rounded border border-violet-500/40 bg-violet-500/15 px-1 py-0.5 font-mono text-[8px] font-bold uppercase text-violet-300">
                              Within set
                            </span>
                          )}
                        </div>
                        {h.label && (
                          <div className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-slate-400" title={h.label}>
                            {h.label}
                          </div>
                        )}
                        <div className="mt-1 flex flex-wrap gap-1">
                          {h.chains.slice(0, 4).map((c) => (
                            <span key={c} className="rounded bg-slate-700/30 px-1 py-0.5 font-mono text-[8px] uppercase text-slate-400">
                              {c}
                            </span>
                          ))}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {h.linkedCaseAddresses.slice(0, 4).map((addr) => (
                            <button
                              key={addr}
                              type="button"
                              onClick={() => onScreenAddress(addr)}
                              title={`Screen linked case ${addr}`}
                              className="rounded border border-[#253145] bg-[#090C11] px-1 py-0.5 font-mono text-[8px] text-sky-400/80 hover:border-sky-500/40 hover:text-sky-300"
                            >
                              {shortenAddress(addr, 6, 4)}
                            </button>
                          ))}
                          {h.linkedCases > 4 && (
                            <span className="px-1 py-0.5 font-mono text-[8px] text-slate-500">+{h.linkedCases - 4} more</span>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-mono text-lg font-bold tabular-nums text-violet-300">{h.linkedCases}</div>
                        <div className="font-mono text-[9px] uppercase text-slate-500">cases linked</div>
                      </td>
                      <td className="px-3 py-3">
                        <span className={`inline-flex rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${hubRiskStyle(h.risk)}`}>
                          {h.risk === "clean" ? "unlabeled" : h.risk}
                        </span>
                        <div className="mt-1 flex max-w-[160px] flex-wrap gap-1">
                          {h.categories.slice(0, 3).map((c) => (
                            <span key={c} className="font-mono text-[8px] uppercase text-slate-500">
                              {c}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-3 font-mono text-[10px] text-slate-300">
                        <div>{h.totalTx} tx</div>
                        <div className="text-slate-500">
                          ↓{h.inbound} ↑{h.outbound}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 font-mono text-[10px] tabular-nums text-slate-200">
                        {h.totalValueNative > 0
                          ? `≈ ${h.totalValueNative.toLocaleString(undefined, { maximumFractionDigits: 4 })} ${h.symbol || ""}`
                          : "—"}
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-1">
                          <AddressActions
                            address={h.address}
                            chain={h.chains[0]}
                            label={h.label || `Hub linked to ${h.linkedCases} screened cases`}
                            source="Hub detector"
                            category="hub"
                            linkedCases={h.linkedCases}
                            riskTier={h.risk !== "clean" ? h.risk.toUpperCase() : undefined}
                            note={`Linked to ${h.linkedCases} cases · ${h.totalTx} tx · ${h.chains.join(", ")}`}
                          />
                          <button
                            type="button"
                            onClick={() => onScreenAddress(h.address)}
                            title="Open full screening dossier for this hub"
                            className="rounded p-1.5 text-sky-400 transition-colors hover:bg-sky-500/10"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* ============================ WATCHLIST VIEWS ============================ */}
      {subView === "hacker" && renderWatchlist("hacker")}
      {subView === "suspicious" && renderWatchlist("suspicious")}
    </div>
  );
}
