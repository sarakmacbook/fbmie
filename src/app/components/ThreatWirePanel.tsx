"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BellRing,
  Bug,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MessageCircle,
  Newspaper,
  Phone,
  Radio,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  Webhook,
  X,
  Zap,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/* Types & storage                                                     */
/* ------------------------------------------------------------------ */

type WireRisk = "critical" | "elevated" | "info";

interface ThreatWireItem {
  id: string;
  title: string;
  link: string;
  source: string;
  sourceId: string;
  topic: string;
  publishedAt: string | null;
  excerpt: string;
  keywords: string[];
  risk: WireRisk;
}

interface FeedAudit {
  id: string;
  name: string;
  status: "live" | "failed";
  latencyMs: number;
  itemCount: number;
  error?: string;
}

interface ThreatWireResponse {
  generatedAt: string;
  items: ThreatWireItem[];
  audit: FeedAudit[];
  cached: boolean;
  liveFeeds: number;
  feedCount: number;
}

interface ChannelSettings {
  telegram: { botToken: string; chatId: string; enabled: boolean };
  webhook: { url: string; enabled: boolean };
  email: { to: string; web3formsKey: string; enabled: boolean };
  phone: { number: string; callmebotKey: string; smsKey: string; smsEnabled: boolean; enabled: boolean };
}

const CHANNELS_KEY = "fbmie_threatwire_channels_v1";
const SEEN_KEY = "fbmie_threatwire_seen_v1";
const AUTO_KEY = "fbmie_threatwire_auto_v1";

const DEFAULT_CHANNELS: ChannelSettings = {
  telegram: { botToken: "", chatId: "", enabled: true },
  webhook: { url: "", enabled: false },
  email: { to: "", web3formsKey: "", enabled: false },
  phone: { number: "", callmebotKey: "", smsKey: "free", smsEnabled: false, enabled: false },
};

function loadChannels(): ChannelSettings {
  try {
    const raw = localStorage.getItem(CHANNELS_KEY);
    if (!raw) return DEFAULT_CHANNELS;
    const parsed = JSON.parse(raw) as Partial<ChannelSettings>;
    return {
      telegram: { ...DEFAULT_CHANNELS.telegram, ...(parsed.telegram ?? {}) },
      webhook: { ...DEFAULT_CHANNELS.webhook, ...(parsed.webhook ?? {}) },
      email: { ...DEFAULT_CHANNELS.email, ...(parsed.email ?? {}) },
      phone: { ...DEFAULT_CHANNELS.phone, ...(parsed.phone ?? {}) },
    };
  } catch {
    return DEFAULT_CHANNELS;
  }
}

function loadSeen(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as string[];
    return new Set(Array.isArray(arr) ? arr.slice(0, 500) : []);
  } catch {
    return new Set();
  }
}

function persistSeen(seen: Set<string>) {
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(Array.from(seen).slice(-500)));
  } catch {
    // ignore quota issues
  }
}

function timeAgo(iso: string | null): string {
  if (!iso) return "unknown time";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "unknown time";
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const RISK_STYLES: Record<WireRisk, { label: string; chip: string; dot: string; border: string }> = {
  critical: {
    label: "CRITICAL",
    chip: "border-rose-500/40 bg-rose-500/15 text-rose-300",
    dot: "bg-rose-500",
    border: "border-l-rose-500/60",
  },
  elevated: {
    label: "ELEVATED",
    chip: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    dot: "bg-amber-400",
    border: "border-l-amber-400/60",
  },
  info: {
    label: "INFO",
    chip: "border-sky-500/35 bg-sky-500/10 text-sky-300",
    dot: "bg-sky-400",
    border: "border-l-sky-400/50",
  },
};

type ChannelState = { state: "idle" | "sending" | "ok" | "err"; msg?: string };

const INPUT_CLS =
  "w-full rounded-lg border border-[#253145] bg-[#090C11] px-2.5 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none focus:ring-1 focus:ring-sky-500/20";
const LABEL_CLS = "block font-mono text-[9px] uppercase tracking-wider text-slate-500";

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

export function ThreatWirePanel() {
  const [items, setItems] = useState<ThreatWireItem[]>([]);
  const [audit, setAudit] = useState<FeedAudit[]>([]);
  const [meta, setMeta] = useState<{ generatedAt: string; liveFeeds: number; feedCount: number; cached: boolean } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [filter, setFilter] = useState<"all" | "elevated" | "critical">("all");
  const [search, setSearch] = useState("");

  const [channels, setChannels] = useState<ChannelSettings>(DEFAULT_CHANNELS);
  const [channelStates, setChannelStates] = useState<Record<string, ChannelState>>({});
  const [channelsOpen, setChannelsOpen] = useState(true);
  const [autoNotify, setAutoNotify] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err" | "info"; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const autoNotifyRef = useRef(false);
  const channelsRef = useRef(channels);
  const filterRef = useRef(filter);

  const persistChannels = useCallback((next: ChannelSettings) => {
    setChannels(next);
    channelsRef.current = next;
    try {
      localStorage.setItem(CHANNELS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    channelsRef.current = channels;
  }, [channels]);
  useEffect(() => {
    autoNotifyRef.current = autoNotify;
  }, [autoNotify]);
  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  /* ------------------------- Wire fetching ------------------------- */

  const fetchWire = useCallback(async (): Promise<ThreatWireResponse | null> => {
    const res = await fetch("/api/news-alerts?topic=crypto-hacking&limit=60", { cache: "no-store" });
    if (!res.ok) {
      throw new Error(`Threat Wire API returned HTTP ${res.status}`);
    }
    return (await res.json()) as ThreatWireResponse;
  }, []);

  /** Deliver items to every configured & enabled relay channel. Manual mode also opens mailto/wa.me. */
  const deliver = useCallback(async (toSend: ThreatWireItem[], opts: { subject: string; manual: boolean; onlyChannel?: string } ) => {
    const ch = channelsRef.current;
    const results: Array<{ channel: string; ok: boolean; msg: string }> = [];
    const items = toSend.slice(0, 10).map((i) => ({
      title: i.title,
      link: i.link,
      source: i.source,
      pubDate: i.publishedAt,
      keywords: i.keywords,
    }));
    const relay = async (channel: string, payload: unknown) => {
      try {
        const res = await fetch("/api/news-alerts/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel, subject: opts.subject, items, ...((payload as object) ?? {}) }),
        });
        const json = (await res.json()) as { ok?: boolean; error?: string; latencyMs?: number; quotaRemaining?: number | null; webhookKind?: string };
        if (res.ok && json.ok) {
          const extra = json.webhookKind ? ` (${json.webhookKind})` : json.quotaRemaining != null ? ` · quota ${json.quotaRemaining}` : typeof json.latencyMs === "number" ? ` (${json.latencyMs}ms)` : "";
          results.push({ channel, ok: true, msg: `sent${extra}` });
        } else {
          results.push({ channel, ok: false, msg: json.error ?? `HTTP ${res.status}` });
        }
      } catch (err) {
        results.push({ channel, ok: false, msg: err instanceof Error ? err.message : "network error" });
      }
    };

    const wants = (name: string) => !opts.onlyChannel || opts.onlyChannel === name;

    if (wants("telegram") && ch.telegram.enabled && ch.telegram.botToken.trim() && ch.telegram.chatId.trim()) {
      await relay("telegram", { telegram: { botToken: ch.telegram.botToken.trim(), chatId: ch.telegram.chatId.trim() } });
    }
    if (wants("webhook") && ch.webhook.enabled && ch.webhook.url.trim()) {
      await relay("webhook", { webhook: { url: ch.webhook.url.trim() } });
    }
    if (wants("web3forms") && ch.email.enabled && ch.email.web3formsKey.trim()) {
      await relay("web3forms", { web3forms: { accessKey: ch.email.web3formsKey.trim() } });
    }
    if (wants("whatsapp") && ch.phone.enabled && ch.phone.callmebotKey.trim() && ch.phone.number.trim()) {
      await relay("whatsapp", { whatsapp: { phone: ch.phone.number.trim(), apikey: ch.phone.callmebotKey.trim() } });
    }
    if (wants("sms") && ch.phone.smsEnabled && ch.phone.number.trim()) {
      await relay("sms", { sms: { phone: ch.phone.number.trim(), key: ch.phone.smsKey.trim() || "free" } });
    }
    // Manual conveniences: open local mail/WhatsApp clients (not possible in auto mode)
    if (opts.manual && wants("email") && ch.email.enabled) {
      const subject = encodeURIComponent(`FBMIE Threat Wire — ${items.length} item(s)`);
      const body = encodeURIComponent(items.map((i) => `• ${i.title}\n  ${i.link}`).join("\n\n"));
      try {
        window.location.href = `mailto:${encodeURIComponent(ch.email.to.trim())}?subject=${subject}&body=${body}`;
        results.push({ channel: "email", ok: true, msg: "opened in your mail app" });
      } catch {
        results.push({ channel: "email", ok: false, msg: "mailto blocked" });
      }
    }
    if (opts.manual && wants("whatsapp") && ch.phone.enabled && !ch.phone.callmebotKey.trim() && ch.phone.number.trim()) {
      const digits = ch.phone.number.replace(/\D/g, "");
      const text = encodeURIComponent(`FBMIE Threat Wire\n${items.map((i) => `• ${i.title} ${i.link}`).join("\n")}`);
      window.open(`https://wa.me/${digits}?text=${text}`, "_blank", "noopener,noreferrer");
      results.push({ channel: "whatsapp", ok: true, msg: "opened wa.me deep link" });
    }
    return results;
  }, []);

  const loadWire = useCallback(
    async (opts: { isAuto?: boolean; isRefresh?: boolean } = {}) => {
      if (opts.isRefresh) setRefreshing(true);
      else if (!opts.isAuto) setLoading(true);
      setError(null);
      try {
        const data = await fetchWire();
        if (!data) return;
        setItems(data.items);
        setAudit(data.audit);
        setMeta({ generatedAt: data.generatedAt, liveFeeds: data.liveFeeds, feedCount: data.feedCount, cached: data.cached });
        if (data.liveFeeds === 0 && data.items.length === 0 && !opts.isAuto) {
          setNotice({
            kind: "info",
            text: "Every source was unreachable from this network (sandboxed/no outbound HTTPS). The wire populates automatically where outbound HTTPS is allowed — e.g. production or your own network.",
          });
        }

        const seen = seenRef.current;
        const critical = data.items.filter((i) => i.risk === "critical");
        const freshCritical = critical.filter((i) => !seen.has(i.id));

        if (opts.isAuto && autoNotifyRef.current && primedRef.current && freshCritical.length > 0) {
          const results = await deliver(freshCritical.slice(0, 5), {
            subject: `🚨 FBMIE: ${freshCritical.length} NEW critical crypto/hacking stor${freshCritical.length > 1 ? "ies" : "y"}`,
            manual: false,
          });
          const sent = results.filter((r) => r.ok).length;
          if (results.length > 0) {
            setNotice(
              sent > 0
                ? { kind: "ok", text: `Auto-alert: pushed ${freshCritical.length} new critical item(s) to ${sent} channel(s).` }
                : { kind: "err", text: `Auto-alert failed on all channels: ${results.map((r) => r.msg).join("; ")}` }
            );
          }
        }

        for (const i of critical) seen.add(i.id);
        persistSeen(seen);
        primedRef.current = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load the wire";
        if (!opts.isAuto) setError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [deliver, fetchWire]
  );

  // Initial load + restore persisted settings
  useEffect(() => {
    setChannels(loadChannels());
    seenRef.current = loadSeen();
    try {
      setAutoNotify(localStorage.getItem(AUTO_KEY) === "1");
    } catch {
      // ignore
    }
    void loadWire();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll every 5 minutes while the tab is open (only sends on NEW critical items)
  useEffect(() => {
    if (!autoNotify) return;
    const timer = window.setInterval(() => void loadWire({ isAuto: true }), 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [autoNotify, loadWire]);

  /* ------------------------- Channel actions ------------------------ */

  const setChannelState = (name: string, state: ChannelState) =>
    setChannelStates((prev) => ({ ...prev, [name]: state }));

  const patchChannel = <K extends keyof ChannelSettings>(key: K, patch: Partial<ChannelSettings[K]>) => {
    persistChannels({ ...channels, [key]: { ...channels[key], ...patch } });
  };

  const sendTest = async (name: "telegram" | "webhook" | "web3forms" | "whatsapp" | "sms") => {
    setChannelState(name, { state: "sending" });
    const base = { title: "FBMIE test alert — channel wired correctly", link: "https://github.com/sarakmacbook/fbmie", source: "FBMIE", pubDate: new Date().toISOString(), keywords: ["test"] };
    const payload: Record<string, unknown> = { channel: name, test: true, subject: "🔔 FBMIE Threat Wire — TEST ALERT", items: [base] };
    if (name === "telegram") payload.telegram = { botToken: channels.telegram.botToken.trim(), chatId: channels.telegram.chatId.trim() };
    if (name === "webhook") payload.webhook = { url: channels.webhook.url.trim() };
    if (name === "web3forms") payload.web3forms = { accessKey: channels.email.web3formsKey.trim() };
    if (name === "whatsapp") payload.whatsapp = { phone: channels.phone.number.trim(), apikey: channels.phone.callmebotKey.trim() };
    if (name === "sms") payload.sms = { phone: channels.phone.number.trim(), key: channels.phone.smsKey.trim() || "free" };
    try {
      const res = await fetch("/api/news-alerts/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; latencyMs?: number; webhookKind?: string; quotaRemaining?: number | null; note?: string };
      if (res.ok && json.ok) {
        const extra = [
          json.webhookKind ? `via ${json.webhookKind}` : null,
          typeof json.latencyMs === "number" ? `${json.latencyMs}ms` : null,
          json.quotaRemaining != null ? `quota left: ${json.quotaRemaining}` : null,
          json.note ?? null,
        ].filter(Boolean).join(" · ");
        setChannelState(name, { state: "ok", msg: `Test delivered${extra ? ` — ${extra}` : ""}` });
      } else {
        setChannelState(name, { state: "err", msg: json.error ?? `HTTP ${res.status}` });
      }
    } catch (err) {
      setChannelState(name, { state: "err", msg: err instanceof Error ? err.message : "network error" });
    }
  };

  const sendItemNow = async (item: ThreatWireItem) => {
    setNotice(null);
    const results = await deliver([item], { subject: `FBMIE Threat Wire — ${item.source}`, manual: true });
    if (results.length === 0) {
      setNotice({ kind: "info", text: "No channel is configured & enabled yet — configure one below (Telegram is the fastest free option)." });
      return;
    }
    const ok = results.filter((r) => r.ok);
    const failed = results.filter((r) => !r.ok);
    if (failed.length === 0) {
      setNotice({ kind: "ok", text: `Sent via ${ok.map((r) => r.channel).join(", ")}.` });
    } else {
      setNotice({ kind: "err", text: `Failed: ${failed.map((r) => `${r.channel} (${r.msg})`).join(" · ")}` });
    }
  };

  const sendCriticalNow = async () => {
    const critical = filtered.filter((i) => i.risk === "critical").slice(0, 10);
    if (critical.length === 0) {
      setNotice({ kind: "info", text: "No critical items in the current view." });
      return;
    }
    setNotice(null);
    const results = await deliver(critical, {
      subject: `🚨 FBMIE Wire: ${critical.length} critical crypto/hacking item(s)`,
      manual: true,
    });
    const ok = results.filter((r) => r.ok);
    setNotice(
      ok.length > 0
        ? { kind: "ok", text: `Pushed ${critical.length} critical item(s) via ${ok.map((r) => r.channel).join(", ")}.` }
        : { kind: "err", text: `Delivery failed: ${results.map((r) => `${r.channel} (${r.msg})`).join(" · ") || "no channel configured"}` }
    );
  };

  const clearChannels = () => {
    persistChannels(DEFAULT_CHANNELS);
    setChannelStates({});
    try {
      localStorage.removeItem(CHANNELS_KEY);
    } catch {
      // ignore
    }
    setNotice({ kind: "info", text: "Alert channel settings cleared from this browser." });
  };

  const copyLink = async (item: ThreatWireItem) => {
    try {
      await navigator.clipboard.writeText(item.link);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  /* ------------------------------ View ------------------------------ */

  const filtered = useMemo(() => {
    let list = items;
    if (filter === "critical") list = list.filter((i) => i.risk === "critical");
    else if (filter === "elevated") list = list.filter((i) => i.risk !== "info");
    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((i) =>
        [i.title, i.excerpt, i.source, i.topic, ...i.keywords].join(" ").toLowerCase().includes(q)
      );
    }
    return list;
  }, [items, filter, search]);

  const criticalCount = items.filter((i) => i.risk === "critical").length;
  const elevatedCount = items.filter((i) => i.risk === "elevated").length;
  const enabledCount =
    Number(channels.telegram.enabled && channels.telegram.botToken && channels.telegram.chatId) +
    Number(channels.webhook.enabled && channels.webhook.url) +
    Number(channels.email.enabled) +
    Number(channels.phone.enabled) +
    Number(channels.phone.smsEnabled);

  const deliverySummary = (name: string) => {
    const st = channelStates[name];
    if (!st || st.state === "idle") return null;
    const cls =
      st.state === "ok" ? "text-emerald-400" : st.state === "err" ? "text-rose-400" : "text-sky-300";
    return (
      <div className={`mt-1.5 flex items-start gap-1.5 font-mono text-[10px] ${cls}`}>
        {st.state === "sending" ? <Loader2 className="mt-0.5 h-3 w-3 animate-spin" /> : st.state === "ok" ? <CheckCircle2 className="mt-0.5 h-3 w-3" /> : <X className="mt-0.5 h-3 w-3" />}
        <span className="break-words">{st.state === "sending" ? "Sending…" : st.msg}</span>
      </div>
    );
  };

  return (
    <section className="space-y-4">
      {/* ============ Header / controls ============ */}
      <div className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10">
                <Radio className="h-4 w-4 text-rose-400" />
              </div>
              <h2 className="text-lg font-semibold text-slate-100">Threat Wire</h2>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-emerald-400">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                Live · Zero Key
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Breaking crypto &amp; hacking news aggregated server-side from <span className="text-slate-200">{meta?.feedCount ?? 9} free public RSS/Atom sources</span> —
              hacks, exploits, ransomware, sanctions, drainers &amp; exchange breaches — normalized, keyword-tagged and risk-scored (critical / elevated).
              Push the wire to your phone via <span className="text-sky-300">Telegram (free bot)</span>, <span className="text-sky-300">Discord/Slack/webhook</span>,{" "}
              <span className="text-sky-300">email</span> or <span className="text-sky-300">WhatsApp</span> — all with free, user-supplied credentials stored only in this browser.
            </p>
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadWire({ isRefresh: true })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#131924] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              {refreshing ? "Refreshing…" : "Refresh wire"}
            </button>
            <span className="font-mono text-[9px] uppercase tracking-wide text-slate-500">
              {meta ? `Updated ${timeAgo(meta.generatedAt)}${meta.cached ? " · cached" : ""}` : "—"}
            </span>
          </div>
        </div>

        {/* Stats strip */}
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            { label: "Critical items", value: criticalCount, tone: "text-rose-300" },
            { label: "Elevated items", value: elevatedCount, tone: "text-amber-300" },
            { label: "Sources live", value: meta ? `${meta.liveFeeds}/${meta.feedCount}` : "—", tone: "text-sky-300" },
            { label: "Channels enabled", value: enabledCount, tone: "text-emerald-300" },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-[#1E2736] bg-[#0B0F16] p-3">
              <div className="text-[10px] uppercase tracking-wide text-slate-500">{s.label}</div>
              <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${s.tone}`}>{s.value}</div>
            </div>
          ))}
        </div>

        {/* Controls row */}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {([
            { id: "all", label: "All relevant" },
            { id: "elevated", label: "Elevated+" },
            { id: "critical", label: "Critical only" },
          ] as const).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-medium transition-colors ${
                filter === f.id
                  ? "border-rose-500/45 bg-rose-500/15 text-rose-200"
                  : "border-[#253145] bg-[#131924] text-slate-400 hover:text-slate-200"
              }`}
            >
              {f.label}
            </button>
          ))}
          <div className="relative min-w-[180px] flex-1">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter by asset, protocol, keyword…"
              className="w-full rounded-lg border border-[#253145] bg-[#090C11] py-1.5 pl-3 pr-8 text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-sky-500/60 focus:outline-none"
            />
            {search && (
              <button type="button" onClick={() => setSearch("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => void sendCriticalNow()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-[11px] font-semibold text-rose-200 transition-colors hover:border-rose-400/60 hover:text-rose-100"
          >
            <Zap className="h-3.5 w-3.5" />
            Push critical now
          </button>
          <button
            type="button"
            onClick={() => setChannelsOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#131924] px-3 py-1.5 text-[11px] font-medium text-slate-300 transition-colors hover:text-sky-200"
          >
            <BellRing className="h-3.5 w-3.5" />
            {channelsOpen ? "Hide" : "Show"} channels
          </button>
        </div>

        {/* Auto-notify toggle */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#1E2736] bg-[#0B0F16] px-3 py-2">
          <div className="flex items-start gap-2">
            <BellRing className={`mt-0.5 h-4 w-4 ${autoNotify ? "text-emerald-400" : "text-slate-500"}`} />
            <div>
              <div className="text-[11px] font-medium text-slate-200">Auto-notify on NEW critical items</div>
              <p className="text-[10px] leading-snug text-slate-500">
                Polls the wire every 5 min while this tab is open; pushes only items never seen before to your enabled channels. Requires ≥1 configured channel.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={autoNotify}
            onClick={() => {
              const next = !autoNotify;
              setAutoNotify(next);
              try {
                localStorage.setItem(AUTO_KEY, next ? "1" : "0");
              } catch {
                // ignore
              }
            }}
            className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${autoNotify ? "bg-emerald-500" : "bg-[#253145]"}`}
          >
            <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${autoNotify ? "left-[22px]" : "left-0.5"}`} />
          </button>
        </div>

        {notice && (
          <div className={`mt-3 flex items-start gap-2 rounded-xl border px-4 py-2 text-xs ${
            notice.kind === "ok"
              ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200"
              : notice.kind === "err"
                ? "border-rose-500/35 bg-rose-500/10 text-rose-200"
                : "border-sky-500/30 bg-sky-500/5 text-sky-200"
          }`}>
            <span className="min-w-0 break-words">{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="ml-auto shrink-0 text-slate-500 hover:text-slate-200">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* ============ Alert channels configuration ============ */}
      {channelsOpen && (
        <div className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-2">
              <Send className="h-4 w-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-slate-100">Alert Channels — free, your credentials, this browser only</h3>
            </div>
            <button
              type="button"
              onClick={clearChannels}
              className="inline-flex items-center gap-1 rounded-lg border border-[#253145] bg-[#131924] px-2 py-1 font-mono text-[10px] text-slate-400 transition-colors hover:border-rose-500/40 hover:text-rose-300"
              title="Remove all saved channel settings from localStorage"
            >
              <Trash2 className="h-3 w-3" />
              Clear saved
            </button>
          </div>
          <p className="mt-1.5 text-[10px] leading-snug text-slate-500">
            Every channel below works at <span className="text-emerald-400">zero cost</span>. Tokens/keys are stored in{" "}
            <code className="font-mono">localStorage</code> on this device and sent only to the respective provider — never to our logs.
            Revoke/rotate any token you paste. Email via <code className="font-mono">mailto:</code> needs no key at all.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {/* Telegram card */}
            <div className="flex flex-col rounded-xl border border-sky-500/25 bg-[#0C141D] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-sky-300">
                  <MessageCircle className="h-3.5 w-3.5" /> Telegram
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-400">
                  <input type="checkbox" checked={channels.telegram.enabled} onChange={(e) => patchChannel("telegram", { enabled: e.target.checked })} className="accent-sky-500" />
                  on
                </label>
              </div>
              <ol className="mt-1.5 list-decimal space-y-0.5 pl-4 text-[9px] leading-snug text-slate-500">
                <li>Message <code className="font-mono text-slate-400">@BotFather</code> → <code className="font-mono text-slate-400">/newbot</code> → copy token</li>
                <li>Open your bot in Telegram and press <code className="font-mono text-slate-400">Start</code> (or send /start).</li>
                <li>For a private chat, get your numeric user ID from <code className="font-mono text-slate-400">@userinfobot</code> or <code className="font-mono text-slate-400">@getidsbot</code>; a personal @username will not work.</li>
                <li>For a group or channel, add the bot and use that chat’s ID (or a public channel’s @username). Make the bot an admin to post to a channel.</li>
              </ol>
              <label className={`${LABEL_CLS} mt-2`}>Bot token</label>
              <input type="password" autoComplete="off" spellCheck={false} value={channels.telegram.botToken} onChange={(e) => patchChannel("telegram", { botToken: e.target.value })} placeholder="123456789:AA-…" className={INPUT_CLS} />
              <label className={`${LABEL_CLS} mt-1.5`}>Chat id</label>
              <input type="text" autoComplete="off" spellCheck={false} value={channels.telegram.chatId} onChange={(e) => patchChannel("telegram", { chatId: e.target.value })} placeholder="123456789 or @channel" className={INPUT_CLS} />
              <button type="button" onClick={() => void sendTest("telegram")} disabled={channelStates.telegram?.state === "sending"} className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50">
                {channelStates.telegram?.state === "sending" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Send test to Telegram
              </button>
              {deliverySummary("telegram")}
              <p className="mt-auto pt-1.5 font-mono text-[8px] text-slate-600">100% free · unofficial but stable Bot API</p>
            </div>

            {/* Webhook card */}
            <div className="flex flex-col rounded-xl border border-emerald-500/25 bg-[#0B1712] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                  <Webhook className="h-3.5 w-3.5" /> Webhook
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-400">
                  <input type="checkbox" checked={channels.webhook.enabled} onChange={(e) => patchChannel("webhook", { enabled: e.target.checked })} className="accent-emerald-500" />
                  on
                </label>
              </div>
              <p className="mt-1.5 text-[9px] leading-snug text-slate-500">
                Paste a <span className="text-emerald-300">Discord</span>, <span className="text-emerald-300">Slack</span> or generic HTTPS webhook URL.
                Auto-detected format. For email/SMS/phone pushes, bridge free via <span className="text-slate-300">IFTTT</span>, <span className="text-slate-300">Make</span> or <span className="text-slate-300">Zapier</span> (free tiers).
              </p>
              <label className={`${LABEL_CLS} mt-2`}>Webhook URL (https://)</label>
              <input type="password" autoComplete="off" spellCheck={false} value={channels.webhook.url} onChange={(e) => patchChannel("webhook", { url: e.target.value })} placeholder="https://discord.com/api/webhooks/…" className={INPUT_CLS} />
              <button type="button" onClick={() => void sendTest("webhook")} disabled={channelStates.webhook?.state === "sending"} className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1.5 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50">
                {channelStates.webhook?.state === "sending" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Send test to webhook
              </button>
              {deliverySummary("webhook")}
              <p className="mt-auto pt-1.5 font-mono text-[8px] text-slate-600">100% free · Discord &amp; Slack payloads auto-detected</p>
            </div>

            {/* Email card */}
            <div className="flex flex-col rounded-xl border border-amber-500/25 bg-[#171208] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  <Mail className="h-3.5 w-3.5" /> Email
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-400">
                  <input type="checkbox" checked={channels.email.enabled} onChange={(e) => patchChannel("email", { enabled: e.target.checked })} className="accent-amber-500" />
                  on
                </label>
              </div>
              <p className="mt-1.5 text-[9px] leading-snug text-slate-500">
                Zero-config: alerts open in your mail app via <code className="font-mono text-slate-400">mailto:</code>.
                For unattended delivery, add a free <a href="https://web3forms.com/" target="_blank" rel="noopener noreferrer" className="text-amber-300 underline underline-offset-2">Web3Forms</a> access key — free tier emails the address you register (250/mo).
              </p>
              <label className={`${LABEL_CLS} mt-2`}>Recipient (mailto:)</label>
              <input type="email" autoComplete="off" spellCheck={false} value={channels.email.to} onChange={(e) => patchChannel("email", { to: e.target.value })} placeholder="you@example.com" className={INPUT_CLS} />
              <label className={`${LABEL_CLS} mt-1.5`}>Web3Forms access key (optional)</label>
              <input type="password" autoComplete="off" spellCheck={false} value={channels.email.web3formsKey} onChange={(e) => patchChannel("email", { web3formsKey: e.target.value })} placeholder="a1b2c3… (free, web3forms.com)" className={INPUT_CLS} />
              <button type="button" onClick={() => void sendTest("web3forms")} disabled={channelStates.web3forms?.state === "sending" || !channels.email.web3formsKey.trim()} className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2 py-1.5 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50">
                {channelStates.web3forms?.state === "sending" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Send test via Web3Forms
              </button>
              {deliverySummary("web3forms")}
              <p className="mt-auto pt-1.5 font-mono text-[8px] text-slate-600">Free · without key, manual alerts still open mailto:</p>
            </div>

            {/* Phone card */}
            <div className="flex flex-col rounded-xl border border-violet-500/25 bg-[#131021] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider text-violet-300">
                  <Phone className="h-3.5 w-3.5" /> Phone / WhatsApp
                </span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[10px] text-slate-400">
                  <input type="checkbox" checked={channels.phone.enabled} onChange={(e) => patchChannel("phone", { enabled: e.target.checked })} className="accent-violet-500" />
                  on
                </label>
              </div>
              <p className="mt-1.5 text-[9px] leading-snug text-slate-500">
                No free carrier-grade SMS exists. Free paths: (1) <span className="text-violet-300">WhatsApp via CallMeBot</span> — message{" "}
                <code className="font-mono text-slate-400">+34 644 71 81 99</code> the text <code className="font-mono text-slate-400">I allow callmebot to send me messages</code> once, get apikey; (2) {" "}
                <code className="font-mono text-slate-400">wa.me</code> deep link needs no key; (3) TextBelt free key = 1 SMS/day, US/CA only.
              </p>
              <label className={`${LABEL_CLS} mt-2`}>Phone (E.164, incl. country code)</label>
              <input type="tel" autoComplete="off" spellCheck={false} value={channels.phone.number} onChange={(e) => patchChannel("phone", { number: e.target.value })} placeholder="+15551234567" className={INPUT_CLS} />
              <label className={`${LABEL_CLS} mt-1.5`}>CallMeBot apikey (for auto WhatsApp)</label>
              <input type="password" autoComplete="off" spellCheck={false} value={channels.phone.callmebotKey} onChange={(e) => patchChannel("phone", { callmebotKey: e.target.value })} placeholder="123456 (from CallMeBot activation)" className={INPUT_CLS} />
              <div className="mt-2 flex items-center gap-1.5">
                <button type="button" onClick={() => void sendTest("whatsapp")} disabled={channelStates.whatsapp?.state === "sending" || !channels.phone.callmebotKey.trim()} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2 py-1.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/25 disabled:opacity-50">
                  {channelStates.whatsapp?.state === "sending" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                  Test WhatsApp
                </button>
                <button type="button" onClick={() => {
                  const digits = channels.phone.number.replace(/\D/g, "");
                  if (!digits) { setChannelState("whatsapp", { state: "err", msg: "Enter your phone number first" }); return; }
                  window.open(`https://wa.me/${digits}?text=${encodeURIComponent("FBMIE test alert from Threat Wire")}`, "_blank", "noopener,noreferrer");
                }} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-[#253145] bg-[#131924] px-2 py-1.5 text-[10px] font-medium text-slate-300 hover:text-violet-200">
                  <ExternalLink className="h-3 w-3" /> wa.me link
                </button>
              </div>
              <label className="mt-1.5 flex items-center justify-between gap-2 rounded-lg border border-white/5 bg-[#0B0F16] px-2 py-1 text-[9px] text-slate-500">
                <span>TextBelt SMS (free key, US/CA, 1/day) with key <input value={channels.phone.smsKey} onChange={(e) => patchChannel("phone", { smsKey: e.target.value })} className="ml-1 w-14 rounded border border-[#253145] bg-[#090C11] px-1 font-mono text-[9px] text-slate-200" /></span>
                <input type="checkbox" checked={channels.phone.smsEnabled} onChange={(e) => patchChannel("phone", { smsEnabled: e.target.checked })} className="accent-violet-500" title="Enable TextBelt SMS alerts" />
              </label>
              <button type="button" onClick={() => void sendTest("sms")} disabled={channelStates.sms?.state === "sending" || !channels.phone.smsEnabled} className="mt-1.5 inline-flex items-center justify-center gap-1.5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-2 py-1 text-[9px] font-semibold text-violet-300 hover:bg-violet-500/20 disabled:opacity-50">
                {channelStates.sms?.state === "sending" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
                Send test SMS (uses free quota)
              </button>
              {deliverySummary("whatsapp")}
              {deliverySummary("sms")}
              <p className="mt-auto pt-1.5 font-mono text-[8px] text-slate-600">Free · WhatsApp path needs the CallMeBot key</p>
            </div>
          </div>
        </div>
      )}

      {/* ============ Feed status audit ============ */}
      {audit.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#1E2736] bg-[#0B0F16] px-3 py-2">
          <span className="mr-1 font-mono text-[9px] uppercase tracking-wider text-slate-500">Feed status</span>
          {audit.map((a) => (
            <span
              key={a.id}
              title={a.status === "live" ? `${a.itemCount} items · ${a.latencyMs}ms` : `failed: ${a.error ?? "unknown"} (${a.latencyMs}ms)`}
              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9px] ${
                a.status === "live"
                  ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-400/80"
                  : "border-rose-500/25 bg-rose-500/5 text-rose-400/80"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${a.status === "live" ? "bg-emerald-400" : "bg-rose-400"}`} />
              {a.name}
            </span>
          ))}
        </div>
      )}

      {/* ============ Wire list ============ */}
      {loading && items.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-[#1E2736] bg-[#0F141D] px-6 py-16 text-center">
          <Loader2 className="h-7 w-7 animate-spin text-rose-400" />
          <p className="text-xs text-slate-400">Pulling the wire from {meta?.feedCount ?? 9} sources…</p>
        </div>
      ) : error && items.length === 0 ? (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/5 px-6 py-10 text-center">
          <ShieldAlert className="mx-auto h-7 w-7 text-rose-400" />
          <p className="mt-2 text-sm font-medium text-rose-200">{error}</p>
          <p className="mx-auto mt-1 max-w-md text-[11px] leading-snug text-slate-400">
            Feeds are fetched server-side; if this network blocks outbound HTTPS the wire will look empty. Retry, or open the app from a network with internet access.
          </p>
          <button type="button" onClick={() => void loadWire({ isRefresh: true })} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200">
            <RefreshCw className="h-3.5 w-3.5" /> Retry
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-[#1E2736] bg-[#0F141D] px-6 py-10 text-center">
          <Newspaper className="mx-auto h-7 w-7 text-slate-600" />
          <p className="mt-2 text-sm text-slate-400">
            {meta && meta.liveFeeds === 0 ? "All feeds are unreachable from this network." : "No items match the current filter."}
          </p>
          <button type="button" onClick={() => { setFilter("all"); setSearch(""); }} className="mt-2 text-xs text-sky-400 hover:text-sky-300">
            Clear filters
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          {filtered.map((item) => {
            const styles = RISK_STYLES[item.risk];
            return (
              <article key={item.id} className={`rounded-xl border border-[#1E2736] border-l-2 ${styles.border} bg-[#0F141D] p-3 transition-colors hover:border-[#2A3648]`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-wider ${styles.chip}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${styles.dot}`} />
                    {styles.label}
                  </span>
                  <span className="font-mono text-[9px] uppercase tracking-wide text-slate-500">{item.source} · {timeAgo(item.publishedAt)}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <button type="button" onClick={() => void copyLink(item)} title="Copy link" className="rounded p-1 text-slate-500 transition-colors hover:bg-sky-500/10 hover:text-sky-300">
                      {copiedId === item.id ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    </button>
                    <a href={item.link} target="_blank" rel="noopener noreferrer" title="Open article" className="rounded p-1 text-slate-500 transition-colors hover:bg-sky-500/10 hover:text-sky-300">
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button type="button" onClick={() => void sendItemNow(item)} title="Send this item to your enabled channels" className="rounded p-1 text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300">
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  </span>
                </div>
                <a href={item.link} target="_blank" rel="noopener noreferrer" className="mt-1.5 block text-[13px] font-semibold leading-snug text-slate-100 hover:text-sky-200">
                  {item.title}
                </a>
                {item.excerpt && <p className="mt-0.5 text-[11px] leading-snug text-slate-400 line-clamp-2">{item.excerpt}</p>}
                <div className="mt-1.5 flex flex-wrap items-center gap-1">
                  {item.keywords.map((k) => (
                    <span key={k} className="rounded bg-[#131924] px-1.5 py-0.5 font-mono text-[9px] text-slate-400">{k}</span>
                  ))}
                  {item.topic === "crypto" && <span className="rounded border border-amber-500/20 bg-amber-500/5 px-1.5 py-0.5 font-mono text-[8px] uppercase text-amber-500/80">crypto</span>}
                  {(item.topic === "hacks" || item.topic === "ransomware") && <span className="rounded border border-rose-500/20 bg-rose-500/5 px-1.5 py-0.5 font-mono text-[8px] uppercase text-rose-500/80"><Bug className="mr-0.5 inline h-2.5 w-2.5" />{item.topic}</span>}
                </div>
              </article>
            );
          })}
          <p className="px-1 pt-1 text-center font-mono text-[9px] text-slate-600">
            Showing {filtered.length} of {items.length} relevant items · free public feeds · not investment or security advice
          </p>
        </div>
      )}
    </section>
  );
}
