"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Search,
  Server,
  X,
} from "lucide-react";
import type { HostnameResolution, IpLookupResponse } from "@/lib/ip-check";
import { osintPivots } from "@/lib/osint";
import { IpDetailBlocks } from "./IpDetailBlocks";

const HISTORY_KEY = "fbmie_ip_lookup_history_v1";
const MAX_HISTORY = 6;

export interface LookupQuickTarget {
  label: string;
  ip: string;
}

interface IpLookupPanelProps {
  /** Addresses already shown elsewhere in the tab, offered as one-click lookups. */
  quickTargets?: LookupQuickTarget[];
  /** Set by the parent to trigger a lookup (e.g. "Inspect" on another card). */
  seed?: { value: string; nonce: number } | null;
}

function RecordList({
  label,
  ips,
  selected,
  emptyText,
  onSelect,
}: {
  label: string;
  ips: string[];
  selected: string | null;
  emptyText: string;
  onSelect: (ip: string) => void;
}) {
  return (
    <div className="rounded-lg border border-[#1E2736] bg-[#0B0F16] p-3">
      <div className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        {label} <span className="text-slate-600">({ips.length})</span>
      </div>
      {ips.length === 0 ? (
        <p className="mt-1.5 text-[11px] text-slate-500">{emptyText}</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {ips.map((ip) => {
            const active = ip === selected;
            return (
              <li key={ip}>
                <button
                  type="button"
                  onClick={() => onSelect(ip)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-left font-mono text-xs transition-colors ${
                    active
                      ? "border-sky-500/50 bg-sky-500/10 text-sky-200"
                      : "border-[#253145] bg-[#121822] text-slate-200 hover:border-sky-500/40 hover:text-sky-200"
                  }`}
                  title={active ? "This address is being inspected" : "Inspect this address"}
                >
                  <span className="break-all">{ip}</span>
                  <span className="shrink-0 font-mono text-[9px] uppercase tracking-wide text-slate-500">
                    {active ? "inspecting" : "inspect →"}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ResolutionCard({
  resolution,
  selectedIp,
  fcRDns,
  onSelect,
}: {
  resolution: HostnameResolution;
  selectedIp: string | null;
  fcRDns?: boolean;
  onSelect: (ip: string) => void;
}) {
  return (
    <div className="rounded-xl border border-[#1E2736] bg-[#131924] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
          <Server className="h-3.5 w-3.5 text-sky-400" />
          Hostname → IP (DNS)
        </span>
        <span className="font-mono text-[10px] text-slate-500">
          via {resolution.resolver ?? "unavailable"} · {resolution.latencyMs}ms
        </span>
      </div>

      <div className="mt-2 font-mono text-sm font-semibold text-slate-100 break-all">
        {resolution.hostname}
      </div>

      {resolution.cnames.length > 0 && (
        <div className="mt-1 font-mono text-[10px] text-slate-500 break-all">
          CNAME → {resolution.cnames.join(" → ")}
        </div>
      )}

      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
        <RecordList
          label="A records (IPv4)"
          ips={resolution.ipv4}
          selected={selectedIp}
          emptyText="No IPv4 (A) records."
          onSelect={onSelect}
        />
        <RecordList
          label="AAAA records (IPv6)"
          ips={resolution.ipv6}
          selected={selectedIp}
          emptyText="No IPv6 (AAAA) records."
          onSelect={onSelect}
        />
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2 font-mono text-[10px]">
        {fcRDns === true ? (
          <span className="inline-flex items-center gap-1 text-emerald-400">
            <CheckCircle2 className="h-3 w-3" />
            FCrDNS verified — PTR record matches this hostname
          </span>
        ) : fcRDns === false ? (
          <span className="inline-flex items-center gap-1 text-amber-300">
            <AlertTriangle className="h-3 w-3" />
            PTR record does not match this hostname
          </span>
        ) : (
          <span className="text-slate-500">No PTR (reverse DNS) record published for the inspected address</span>
        )}
      </div>
    </div>
  );
}

export function IpLookupPanel({ quickTargets = [], seed }: IpLookupPanelProps) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<IpLookupResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          setHistory(parsed.filter((x): x is string => typeof x === "string").slice(0, MAX_HISTORY));
        }
      }
    } catch {
      // ignore storage issues
    }
  }, []);

  const pushHistory = useCallback((target: string) => {
    setHistory((prev) => {
      const next = [target, ...prev.filter((x) => x.toLowerCase() !== target.toLowerCase())].slice(
        0,
        MAX_HISTORY
      );
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const runLookup = useCallback(
    async (target: string, ip?: string) => {
      const trimmed = target.trim();
      if (!trimmed) return;

      const requestId = ++requestIdRef.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ mode: "lookup", target: trimmed });
        if (ip) params.set("ip", ip);

        const res = await fetch(`/api/ip-check?${params.toString()}`, { cache: "no-store" });
        const json = (await res.json().catch(() => null)) as
          | (IpLookupResponse & { error?: string })
          | null;

        // A newer lookup was started while this one was in flight — drop the stale answer
        if (requestId !== requestIdRef.current) return;

        if (!json) throw new Error(`Lookup failed (HTTP ${res.status})`);

        if (json.errorType === "invalid-input" || (!json.result && !json.resolution)) {
          setData(null);
          setError(json.error || `Lookup failed (HTTP ${res.status})`);
          return;
        }

        setData(json);
        // Soft errors (NXDOMAIN, no records, partial enrichment) stay visible next to the data
        setError(json.error ?? null);
        if (json.result && json.target) pushHistory(json.target);
      } catch (err) {
        if (requestId === requestIdRef.current) {
          setError(err instanceof Error ? err.message : "Lookup failed");
        }
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [pushHistory]
  );

  // Parent asked for a specific lookup ("Inspect" on another card)
  useEffect(() => {
    if (!seed?.value) return;
    setQuery(seed.value);
    void runLookup(seed.value);
    sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [seed, runLookup]);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLookup(query);
  };

  const result = data?.result ?? null;
  const inputBadge =
    data?.inputType === "hostname"
      ? "HOSTNAME → IP"
      : data?.inputType === "ipv6"
        ? "IPv6 ADDRESS"
        : "IPv4 ADDRESS";

  const pivotLinks: Array<{ label: string; href: string }> = [];
  if (data?.ip) {
    const ip = data.ip;
    const ipPivots = osintPivots(ip);
    pivotLinks.push(
      { label: "AbuseIPDB", href: `https://www.abuseipdb.com/check/${encodeURIComponent(ip)}` },
      { label: "VirusTotal", href: `https://www.virustotal.com/gui/ip-address/${encodeURIComponent(ip)}` },
      { label: "Shodan", href: `https://www.shodan.io/host/${encodeURIComponent(ip)}` },
      { label: "ipinfo.io", href: `https://ipinfo.io/${encodeURIComponent(ip)}` },
      { label: "Search on X", href: ipPivots.x },
      { label: "Search on Google", href: ipPivots.google }
    );
  }
  if (data?.inputType === "hostname" && data.target) {
    const hostPivots = osintPivots(data.target);
    pivotLinks.push(
      { label: "Host on X", href: hostPivots.x },
      { label: "Host on Google", href: hostPivots.google }
    );
  }

  return (
    <section
      ref={sectionRef}
      className="scroll-mt-24 rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5 sm:p-6"
    >
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 text-sky-400" />
        <h2 className="text-lg font-semibold text-slate-100">
          Check Any IP or Hostname
        </h2>
      </div>
      <p className="mt-0.5 text-xs text-slate-400">
        Look up any other IPv4 / IPv6 address — or a hostname, which is first converted to its DNS A / AAAA records. The selected address gets the same max-detail treatment: geography, ISP / ASN, VPN / proxy / Tor / hosting flags and reverse DNS.
      </p>

      <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="8.8.8.8 · 2606:4700:4700::1111 · example.com"
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            className="w-full rounded-xl border border-[#253145] bg-[#090C11] py-2.5 pl-10 pr-9 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setData(null);
                setError(null);
              }}
              title="Clear"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-slate-500 hover:text-slate-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <button
          type="submit"
          disabled={loading || !query.trim()}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
        >
          {loading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Looking up…</span>
            </>
          ) : (
            <>
              <Search className="h-4 w-4" />
              <span>Lookup</span>
            </>
          )}
        </button>
      </form>

      {(quickTargets.length > 0 || history.length > 0) && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {quickTargets.map((qt) => (
            <button
              key={`quick-${qt.label}-${qt.ip}`}
              type="button"
              disabled={loading}
              onClick={() => {
                setQuery(qt.ip);
                void runLookup(qt.ip);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-[#253145] bg-[#131924] px-2.5 py-1 font-mono text-[10px] text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-50"
            >
              <span className="text-slate-500">{qt.label}</span>
              <span>{qt.ip}</span>
            </button>
          ))}
          {history.map((item) => (
            <button
              key={`hist-${item}`}
              type="button"
              disabled={loading}
              onClick={() => {
                setQuery(item);
                void runLookup(item);
              }}
              className="inline-flex items-center gap-1 rounded-full border border-[#1E2736] bg-[#0B0F16] px-2.5 py-1 font-mono text-[10px] text-slate-400 transition-colors hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-50"
              title="Recent lookup"
            >
              <span>{item}</span>
            </button>
          ))}
        </div>
      )}

      {error && !data && (
        <div className="mt-4 flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {data && (
        <div className={`mt-5 space-y-4 transition-opacity ${loading ? "opacity-50" : ""}`}>
          {/* Summary strip */}
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
            <span className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-semibold text-sky-300">
              {inputBadge}
            </span>
            {result && (
              <span
                className={`rounded border px-2 py-0.5 font-semibold ${
                  result.scope.isPublic
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/35 bg-amber-500/10 text-amber-300"
                }`}
              >
                {result.scope.label}
              </span>
            )}
            <span className="text-slate-500">
              queried <span className="text-slate-300 break-all">{data.query}</span>
            </span>
            <span className="ml-auto text-slate-500">
              {new Date(data.checkedAt).toUTCString()}
            </span>
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {data.resolution && (
            <ResolutionCard
              resolution={data.resolution}
              selectedIp={data.ip}
              fcRDns={data.fcRDns}
              onSelect={(ip) => void runLookup(data.target, ip)}
            />
          )}

          {result && (
            <div className="rounded-xl border border-sky-500/30 bg-[#101925] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  IP Intelligence
                  {data.inputType === "hostname" && data.ip ? (
                    <span className="text-slate-500">· inspecting {data.ip}</span>
                  ) : null}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => copyText(result.ip ?? "", "ip")}
                    className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:text-sky-300"
                  >
                    {copiedKey === "ip" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedKey === "ip" ? "Copied" : "Copy IP"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => copyText(JSON.stringify(data, null, 2), "json")}
                    className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:text-sky-300"
                  >
                    {copiedKey === "json" ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedKey === "json" ? "Copied" : "Copy JSON"}</span>
                  </button>
                </div>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                <IpDetailBlocks
                  data={result}
                  note={result.scope.isPublic ? undefined : result.scope.label}
                />

                {/* Block 4: scope + one-click threat-intel / OSINT pivots */}
                <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
                  <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">
                    Threat Intel &amp; OSINT
                  </div>
                  <div className="flex justify-between gap-2"><dt className="text-slate-500">Address family</dt><dd className="text-right text-slate-200">IPv{result.version}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-slate-500">Scope</dt><dd className="max-w-[60%] text-right text-slate-200" title={result.scope.label}>{result.scope.label}</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-slate-500">Geo source</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={result.source}>{result.source} · {result.latencyMs}ms</dd></div>
                  <div className="flex justify-between gap-2"><dt className="text-slate-500">Inspected at</dt><dd className="text-right text-slate-200">{new Date(data.checkedAt).toUTCString()}</dd></div>
                  <div className="border-t border-white/5 pt-1.5">
                    <div className="mb-1 text-slate-500">Pivot links</div>
                    <div className="flex flex-wrap gap-1.5">
                      {pivotLinks.map((link) => (
                        <a
                          key={link.label}
                          href={link.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 transition-colors hover:border-sky-500/40 hover:text-sky-300"
                        >
                          <span>{link.label}</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ))}
                    </div>
                  </div>
                </dl>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
