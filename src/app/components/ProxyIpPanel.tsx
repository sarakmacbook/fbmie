"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  Loader2,
  MapPin,
  Network,
  RefreshCw,
  Server,
  Shield,
  ShieldCheck,
  Wifi,
} from "lucide-react";
import { ProxyMode, PublicProxyConfig } from "@/lib/proxy-config";

interface IpSecurityFields {
  isVpn?: boolean;
  isProxy?: boolean;
  isTor?: boolean;
  isDatacenter?: boolean;
  isHosting?: boolean;
  isMobile?: boolean;
  companyType?: string;
  domain?: string;
  reverseDns?: string;
}

interface GeoDetailFields extends IpSecurityFields {
  postal?: string;
  latitude?: number;
  longitude?: number;
  flagEmoji?: string;
  timezone?: string;
  utcOffset?: string;
  currentTime?: string;
  capital?: string;
  languages?: string[];
  callingCode?: string;
  isEu?: boolean;
  enrichSources?: string[];
}

interface ClientIpData extends GeoDetailFields {
  ip: string | null;
  isLocal: boolean;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  isp?: string;
  org?: string;
  asn?: string;
  headerSource: string;
  enriched: boolean;
}

interface OutboundIpData extends GeoDetailFields {
  ok: boolean;
  ip: string | null;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  isp?: string;
  org?: string;
  asn?: string;
  source: string;
  latencyMs: number;
  error?: string;
}

interface IpCheckResponse {
  client: ClientIpData;
  direct: OutboundIpData;
  proxied: OutboundIpData | null;
  proxyConfig: PublicProxyConfig;
  masked: boolean;
  isVercel: boolean;
  checkedAt: string;
}

interface ProxyIpPanelProps {
  onStatusUpdated?: (status: { clientIp: string | null; proxyActive: boolean; proxyHost?: string }) => void;
}

function formatLocation(parts: Array<string | undefined>): string {
  const valid = parts.filter(Boolean);
  return valid.length > 0 ? valid.join(", ") : "Location unavailable";
}

interface BrowserEnvInfo {
  platform: string;
  browser: string;
  os: string;
  language: string;
  languages: string;
  timezone: string;
  screenRes: string;
  pixelRatio: number;
  connection: string;
  online: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  userAgent: string;
}

function guessBrowser(ua: string): string {
  if (/Edg(e|A|iOS)?\//i.test(ua)) return "Microsoft Edge";
  if (/OPR\/|Opera/i.test(ua)) return "Opera";
  if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) return "Chrome";
  if (/Chromium\//i.test(ua)) return "Chromium";
  if (/Firefox\//i.test(ua)) return "Firefox";
  if (/Safari\//i.test(ua)) return "Safari";
  return "Unknown browser";
}

function guessOs(ua: string): string {
  if (/Windows NT 10/i.test(ua)) return "Windows 10/11";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Mac OS X/i.test(ua) && /Mobile/i.test(ua)) return "iOS";
  if (/Mac OS X/i.test(ua)) return "macOS";
  if (/Android/i.test(ua)) return "Android";
  if (/Linux/i.test(ua)) return "Linux";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  return "Unknown OS";
}

function formatOffset(utc?: string): string | undefined {
  if (!utc) return undefined;
  const m = /^([+-])(\d{2})(\d{2})$/.exec(utc.trim());
  return m ? `UTC${m[1]}${m[2]}:${m[3]}` : utc;
}

function formatCurrentTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toUTCString().replace("GMT", "UTC") : iso;
}

function SecFlag({ label, active }: { label: string; active?: boolean }) {
  const known = active !== undefined;
  const on = active === true;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide ${
        !known
          ? "border-slate-600/40 bg-slate-800/30 text-slate-500"
          : on
            ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
            : "border-emerald-500/25 bg-emerald-500/5 text-emerald-400/70"
      }`}
      title={!known ? `${label}: provider returned no data` : on ? `${label} detected for this IP` : `No ${label} detected for this IP`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${!known ? "bg-slate-600" : on ? "bg-rose-400" : "bg-emerald-500/70"}`} />
      {label}: {!known ? "?" : on ? "YES" : "no"}
    </span>
  );
}

export function ProxyIpPanel({ onStatusUpdated }: ProxyIpPanelProps) {
  const [ipData, setIpData] = useState<IpCheckResponse | null>(null);
  const [loadingCheck, setLoadingCheck] = useState(true);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<IpCheckResponse | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  // Proxy form state
  const [mode, setMode] = useState<ProxyMode>("direct");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("8080");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [browserEnv, setBrowserEnv] = useState<BrowserEnvInfo | null>(null);

  // Collect zero-network browser/device details (never leaves the device)
  useEffect(() => {
    try {
      const nav = navigator as Navigator & {
        connection?: { effectiveType?: string };
        deviceMemory?: number;
      };
      const ua = nav.userAgent || "";
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      setBrowserEnv({
        platform: nav.platform || "unknown",
        browser: guessBrowser(ua),
        os: guessOs(ua),
        language: nav.language || "unknown",
        languages: Array.isArray(nav.languages) ? nav.languages.join(", ") : nav.language || "",
        timezone: tz || "unknown",
        screenRes: `${window.screen?.width ?? 0}×${window.screen?.height ?? 0}`,
        pixelRatio: window.devicePixelRatio || 1,
        connection: nav.connection?.effectiveType ? `${nav.connection.effectiveType.toUpperCase()} effective type` : "n/a (API not exposed)",
        online: navigator.onLine,
        hardwareConcurrency: nav.hardwareConcurrency,
        deviceMemory: nav.deviceMemory,
        userAgent: ua,
      });
    } catch {
      // Non-fatal — card just omits browser rows
    }
  }, []);

  const syncFormFromConfig = (cfg: PublicProxyConfig) => {
    setMode(cfg.mode);
    setHost(cfg.host || "");
    setPort(String(cfg.port || 8080));
    setUsername(cfg.username || "");
    setPassword("");
    setHasSavedPassword(Boolean(cfg.hasPassword));
  };

  const fetchFullIpCheck = useCallback(async () => {
    setLoadingCheck(true);
    setTestError(null);
    try {
      const res = await fetch("/api/ip-check", { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as IpCheckResponse;
        setIpData(json);
        syncFormFromConfig(json.proxyConfig);
        onStatusUpdated?.({
          clientIp: json.client?.ip ?? null,
          proxyActive: json.proxyConfig.mode !== "direct" && Boolean(json.proxyConfig.host),
          proxyHost: json.proxyConfig.host
            ? `${json.proxyConfig.host}:${json.proxyConfig.port}`
            : undefined,
        });
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Failed to run IP check");
    } finally {
      setLoadingCheck(false);
    }
  }, [onStatusUpdated]);

  useEffect(() => {
    fetchFullIpCheck();
  }, [fetchFullIpCheck]);

  const copyIp = async (ip: string | null, key: string) => {
    if (!ip) return;
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // ignore
    }
  };

  const handleSaveProxy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch("/api/proxy/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          host: host.trim(),
          port: Number(port) || 8080,
          username: username.trim(),
          password,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed to save proxy settings");
      }
      syncFormFromConfig(json.config as PublicProxyConfig);
      setSaveMessage({
        type: "ok",
        text:
          json.config.mode === "direct"
            ? "Saved: using direct server connection (no proxy)."
            : `Saved: routing outbound requests via ${json.config.mode.toUpperCase()} proxy ${json.config.host}:${json.config.port}.`,
      });
      onStatusUpdated?.({
        clientIp: ipData?.client?.ip ?? null,
        proxyActive: json.config.mode !== "direct" && Boolean(json.config.host),
        proxyHost: json.config.host ? `${json.config.host}:${json.config.port}` : undefined,
      });
      // Immediately refresh full IP check so cards reflect updated proxy
      await fetchFullIpCheck();
    } catch (err) {
      setSaveMessage({
        type: "err",
        text: err instanceof Error ? err.message : "Unable to save proxy",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConn(true);
    setTestError(null);
    try {
      const hasDraftProxy = mode !== "direct" && host.trim().length > 0;
      const res = await fetch("/api/ip-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          hasDraftProxy
            ? {
                useDraft: true,
                config: {
                  mode,
                  host: host.trim(),
                  port: Number(port) || 8080,
                  username: username.trim(),
                  password,
                },
              }
            : { useDraft: false }
        ),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Connection test failed");
      }
      setTestResult(json as IpCheckResponse);
      setIpData(json as IpCheckResponse);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Connection test failed");
    } finally {
      setTestingConn(false);
    }
  };

  const isProxySaved =
    ipData?.proxyConfig &&
    ipData.proxyConfig.mode !== "direct" &&
    Boolean(ipData.proxyConfig.host);

  const activeResult = testResult ?? ipData;

  return (
    <div className="space-y-6">
      {/* =================================================================== */}
      {/* 1. CURRENT IP CHECK (CLIENT + DIRECT SERVER + PROXIED EGRESS)       */}
      {/* =================================================================== */}
      <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Wifi className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">
                Current IP Check
              </h2>
              {activeResult?.masked && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  SERVER EGRESS MASKED
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Live check showing your current browser IP, this deployment&apos;s direct egress IP, and the outbound IP seen by upstream APIs through your proxy.
            </p>
          </div>

          <button
            type="button"
            disabled={loadingCheck}
            onClick={fetchFullIpCheck}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#253145] bg-[#131924] px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingCheck ? "animate-spin" : ""}`} />
            <span>{loadingCheck ? "Checking IP…" : "Refresh IP Check"}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {/* Card A: Visitor / Browser Current IP — expanded detail view */}
          <div className="rounded-xl border border-sky-500/30 bg-[#101925] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                <Globe className="h-3.5 w-3.5" />
                Your Current IP (Client)
              </span>
              {activeResult?.client?.ip && (
                <button
                  type="button"
                  onClick={() => copyIp(activeResult.client.ip, "client")}
                  className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:text-sky-300"
                >
                  {copiedKey === "client" ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedKey === "client" ? "Copied" : "Copy"}</span>
                </button>
              )}
            </div>

            {(() => {
              const client = activeResult?.client;
              const lat = client?.latitude;
              const lon = client?.longitude;
              const hasCoords = typeof lat === "number" && typeof lon === "number";
              const mapsUrl = hasCoords
                ? `https://www.google.com/maps?q=${lat},${lon}`
                : null;
              const utcOffset = formatOffset(client?.utcOffset);
              const currentTime = formatCurrentTime(client?.currentTime);
              const flag = client?.flagEmoji ?? "";
              const secKnown =
                client?.isVpn !== undefined ||
                client?.isProxy !== undefined ||
                client?.isTor !== undefined ||
                client?.isHosting !== undefined ||
                client?.isMobile !== undefined ||
                client?.isDatacenter !== undefined;
              const clean = client ? !client.isVpn && !client.isProxy && !client.isTor && !client.isHosting && !client.isDatacenter : false;
              return loadingCheck && !activeResult ? (
                <div className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                  <span>Resolving your IP…</span>
                </div>
              ) : (
                <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
                  {/* Block 1: IP + location + coords */}
                  <div className="space-y-2">
                    <div className="font-mono text-2xl font-bold tracking-tight text-slate-50 tabular-nums break-all">
                      {flag ? <span className="mr-1.5 align-middle text-xl">{flag}</span> : null}
                      {client?.ip || "Unavailable"}
                    </div>
                    <div className="flex items-start gap-1.5 text-xs text-slate-300">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span>
                        {client?.isLocal
                          ? "Localhost / Loopback (deploy on Vercel for public client IP)"
                          : formatLocation([client?.city, client?.region, client?.country || client?.countryCode])}
                        {hasCoords && mapsUrl && (
                          <a
                            href={mapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-0.5 block font-mono text-[10px] text-sky-400 hover:text-sky-300"
                          >
                            {lat!.toFixed(4)}, {lon!.toFixed(4)} → Google Maps ↗
                          </a>
                        )}
                      </span>
                    </div>
                    {client?.enrichSources && client.enrichSources.length > 0 && (
                      <div className="font-mono text-[9px] uppercase tracking-wide text-slate-500">
                        enriched via {client.enrichSources.join(" · ")}
                      </div>
                    )}
                  </div>

                  {/* Block 2: Geo details */}
                  <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
                    <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">Geography</div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Country</dt><dd className="text-right text-slate-200">{client?.country ?? "—"}{client?.countryCode ? ` (${client.countryCode})` : ""}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Region</dt><dd className="text-right text-slate-200">{client?.region ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">City</dt><dd className="text-right text-slate-200">{client?.city ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Postal</dt><dd className="text-right text-slate-200">{client?.postal ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Capital</dt><dd className="text-right text-slate-200">{client?.capital ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Timezone</dt><dd className="text-right text-slate-200">{client?.timezone ?? "—"}{utcOffset ? ` · ${utcOffset}` : ""}</dd></div>
                    {currentTime && <div className="flex justify-between gap-2"><dt className="text-slate-500">Local time</dt><dd className="text-right text-slate-200">{currentTime}</dd></div>}
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Calling code</dt><dd className="text-right text-slate-200">{client?.callingCode ? `+${client.callingCode}` : "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Languages</dt><dd className="text-right text-slate-200">{client?.languages?.join(", ") ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">EU member</dt><dd className="text-right text-slate-200">{client?.isEu === undefined ? "—" : client.isEu ? "Yes" : "No"}</dd></div>
                  </dl>

                  {/* Block 3: Network + security posture */}
                  <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
                    <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">Network &amp; Security</div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">ISP</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={client?.isp ?? ""}>{client?.isp ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Organization</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={client?.org ?? ""}>{client?.org ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">ASN</dt><dd className="text-right font-mono text-sky-300">{client?.asn ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">IP type</dt><dd className="text-right text-slate-200">{client?.companyType ?? (client?.ip?.includes(":") ? "IPv6" : client?.ip ? "IPv4" : "—")}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Domain</dt><dd className="max-w-[60%] truncate text-right font-mono text-slate-200" title={client?.domain ?? ""}>{client?.domain ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Reverse DNS</dt><dd className="max-w-[60%] truncate text-right font-mono text-slate-200" title={client?.reverseDns ?? ""}>{client?.reverseDns ?? "—"}</dd></div>
                    {secKnown ? (
                      <div className="flex flex-wrap gap-1 border-t border-white/5 pt-1.5">
                        <SecFlag label="VPN" active={client?.isVpn} />
                        <SecFlag label="Proxy" active={client?.isProxy} />
                        <SecFlag label="Tor" active={client?.isTor} />
                        <SecFlag label="Datacenter" active={client?.isDatacenter} />
                        <SecFlag label="Hosting" active={client?.isHosting} />
                        <SecFlag label="Mobile" active={client?.isMobile} />
                      </div>
                    ) : (
                      <div className="border-t border-white/5 pt-1.5 text-[10px] text-slate-500">
                        Security posture unavailable (providers unreachable)
                      </div>
                    )}
                    {clean && secKnown && (
                      <div className="font-mono text-[9px] font-semibold uppercase tracking-wide text-emerald-400">
                        No VPN / Proxy / Tor signals — looks like a residential connection
                      </div>
                    )}
                  </dl>

                  {/* Block 4: This browser (zero-network fingerprint of the client) */}
                  <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">This Browser</span>
                      <span className={`inline-flex items-center gap-1 font-mono text-[9px] ${browserEnv?.online ? "text-emerald-400" : "text-rose-400"}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${browserEnv?.online ? "bg-emerald-400" : "bg-rose-400"}`} />
                        {browserEnv?.online ? "online" : "offline"}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Browser / OS</dt><dd className="text-right text-slate-200">{browserEnv ? `${browserEnv.browser} · ${browserEnv.os}` : "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Platform</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={browserEnv?.platform ?? ""}>{browserEnv?.platform ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Language</dt><dd className="text-right text-slate-200">{browserEnv?.language ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Languages</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={browserEnv?.languages ?? ""}>{browserEnv?.languages || "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">TZ (browser)</dt><dd className="text-right text-slate-200">{browserEnv?.timezone ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Screen</dt><dd className="text-right text-slate-200">{browserEnv ? `${browserEnv.screenRes}${browserEnv.pixelRatio !== 1 ? ` @${browserEnv.pixelRatio}x` : ""}` : "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">CPU cores</dt><dd className="text-right text-slate-200">{browserEnv?.hardwareConcurrency ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Connection</dt><dd className="text-right text-slate-200">{browserEnv?.connection ?? "—"}</dd></div>
                    <div className="flex justify-between gap-2"><dt className="text-slate-500">Memory</dt><dd className="text-right text-slate-200">{browserEnv?.deviceMemory ? `~${browserEnv.deviceMemory} GB` : "—"}</dd></div>
                  </dl>
                </div>
              );
            })()}
            {browserEnv?.userAgent && (
              <div className="mt-2 border-t border-white/5 pt-2 font-mono text-[9px] leading-snug text-slate-600 break-all">
                UA: {browserEnv.userAgent}
              </div>
            )}
          </div>

          {/* Server cards side-by-side below the expanded client card */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Card B: Server Direct Egress IP */}
          <div className="rounded-xl border border-[#1E2736] bg-[#131924] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                <Server className="h-3.5 w-3.5 text-slate-400" />
                Server Direct Egress IP
              </span>
              {activeResult?.direct?.ip && (
                <button
                  type="button"
                  onClick={() => copyIp(activeResult.direct.ip, "direct")}
                  className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:text-sky-300"
                >
                  {copiedKey === "direct" ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedKey === "direct" ? "Copied" : "Copy"}</span>
                </button>
              )}
            </div>

            {loadingCheck && !activeResult ? (
              <div className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
                <span>Echoing direct server IP…</span>
              </div>
            ) : activeResult?.direct?.ok ? (
              <div className="mt-2.5 space-y-2">
                <div className="font-mono text-xl font-bold tracking-tight text-slate-100 tabular-nums">
                  {activeResult.direct.ip}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-300">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">
                    {formatLocation([
                      activeResult.direct.city,
                      activeResult.direct.region,
                      activeResult.direct.country || activeResult.direct.countryCode,
                    ])}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 border-t border-white/10 pt-2 font-mono text-[10px] text-slate-400">
                  <span className="truncate">
                    {activeResult.direct.isp || activeResult.direct.org || activeResult.direct.source}
                  </span>
                  <span className="text-slate-500">{activeResult.direct.latencyMs}ms</span>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 space-y-1.5">
                <div className="font-mono text-sm font-semibold text-amber-300">
                  Echo unreachable
                </div>
                <p className="text-[11px] text-slate-400">
                  {activeResult?.direct?.error || "Outbound IP-echo blocked in current sandbox environment."}
                </p>
              </div>
            )}
          </div>

          {/* Card C: Proxied Egress IP */}
          <div
            className={`rounded-xl border p-4 ${
              activeResult?.proxied?.ok
                ? "border-emerald-500/35 bg-[#0D1B16]"
                : activeResult?.proxied && !activeResult.proxied.ok
                  ? "border-rose-500/35 bg-[#1C1016]"
                  : "border-[#1E2736] bg-[#131924]"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                <Shield className="h-3.5 w-3.5 text-emerald-400" />
                Proxied Outbound IP
              </span>
              {activeResult?.proxied?.ip && (
                <button
                  type="button"
                  onClick={() => copyIp(activeResult.proxied?.ip ?? null, "proxied")}
                  className="inline-flex items-center gap-1 rounded border border-[#253145] bg-[#0B0F16] px-2 py-0.5 font-mono text-[10px] text-slate-300 hover:text-sky-300"
                >
                  {copiedKey === "proxied" ? (
                    <Check className="h-3 w-3 text-emerald-400" />
                  ) : (
                    <Copy className="h-3 w-3" />
                  )}
                  <span>{copiedKey === "proxied" ? "Copied" : "Copy"}</span>
                </button>
              )}
            </div>

            {!activeResult?.proxied ? (
              <div className="mt-2.5 space-y-1.5">
                <div className="font-mono text-sm font-semibold text-slate-300">
                  Direct connection
                </div>
                <p className="text-[11px] text-slate-500">
                  No HTTP/HTTPS proxy saved. Configure a proxy below to mask this deployment&apos;s server egress IP.
                </p>
              </div>
            ) : activeResult.proxied.ok ? (
              <div className="mt-2.5 space-y-2">
                <div className="font-mono text-xl font-bold tracking-tight text-emerald-300 tabular-nums">
                  {activeResult.proxied.ip}
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-200">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  <span className="truncate">
                    {formatLocation([
                      activeResult.proxied.city,
                      activeResult.proxied.region,
                      activeResult.proxied.country || activeResult.proxied.countryCode,
                    ])}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 border-t border-white/10 pt-2 font-mono text-[10px] text-slate-400">
                  <span className="truncate">
                    {activeResult.proxied.isp || activeResult.proxied.source}
                  </span>
                  <span className="text-emerald-400">{activeResult.proxied.latencyMs}ms</span>
                </div>
              </div>
            ) : (
              <div className="mt-2.5 space-y-1.5">
                <div className="font-mono text-sm font-semibold text-rose-300">
                  Proxy failed
                </div>
                <p className="text-[11px] text-rose-200/80">
                  {activeResult.proxied.error || "Could not connect through configured proxy."}
                </p>
              </div>
            )}
          </div>
          </div>
        </div>

        {activeResult?.checkedAt && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-500">
            <span>Last checked: {new Date(activeResult.checkedAt).toUTCString()}</span>
            <span>Client header source: {activeResult.client.headerSource}</span>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* 2. PROXY & VPN SETTINGS + TEST CONNECTION                           */}
      {/* =================================================================== */}
      <section className="rounded-2xl border border-[#1E2736] bg-[#0F141D] p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2">
              <Network className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">Proxy &amp; VPN</h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400 sm:text-sm">
              Send the app&apos;s own outbound requests through an HTTP/HTTPS proxy — sanctions feeds, GoPlus threat APIs, blockchain explorers, RPCs, and custom scrapers — so providers see the proxy&apos;s address instead of this deployment&apos;s. Your browser traffic is not affected; this is the server side only.
            </p>
          </div>

          <span
            className={`shrink-0 rounded-full border px-3 py-1 font-mono text-xs font-medium ${
              isProxySaved
                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300"
                : "border-[#253145] bg-[#131924] text-slate-300"
            }`}
          >
            {isProxySaved
              ? `Proxy active · ${ipData.proxyConfig.host}:${ipData.proxyConfig.port}`
              : "Direct connection"}
          </span>
        </div>

        <form onSubmit={handleSaveProxy} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Connection Mode */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Connection
              </label>
              <select
                value={mode}
                onChange={(e) => setMode(e.target.value as ProxyMode)}
                className="w-full rounded-xl border border-[#253145] bg-[#090C11] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20"
              >
                <option value="direct">Direct — no proxy</option>
                <option value="http">HTTP Proxy (http://)</option>
                <option value="https">HTTPS Proxy (https://)</option>
              </select>
            </div>

            {/* Host */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Host</label>
              <input
                type="text"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                disabled={mode === "direct"}
                placeholder="127.0.0.1"
                spellCheck={false}
                className="w-full rounded-xl border border-[#253145] bg-[#090C11] px-3.5 py-2.5 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20 disabled:opacity-50"
              />
            </div>

            {/* Port */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Port</label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                disabled={mode === "direct"}
                placeholder="8080"
                className="w-full rounded-xl border border-[#253145] bg-[#090C11] px-3.5 py-2.5 font-mono text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20 disabled:opacity-50"
              />
            </div>

            {/* Username */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Username <span className="text-slate-500">(optional)</span>
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={mode === "direct"}
                placeholder="Proxy username"
                autoComplete="off"
                className="w-full rounded-xl border border-[#253145] bg-[#090C11] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20 disabled:opacity-50"
              />
            </div>

            {/* Password */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">
                Password <span className="text-slate-500">(optional)</span>
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={mode === "direct"}
                placeholder={
                  hasSavedPassword
                    ? "Saved in HttpOnly cookie (leave blank to keep)"
                    : "Proxy password"
                }
                autoComplete="new-password"
                className="w-full rounded-xl border border-[#253145] bg-[#090C11] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-500/70 focus:outline-none focus:ring-2 focus:ring-sky-500/20 disabled:opacity-50"
              />
            </div>
          </div>

          <p className="text-xs leading-relaxed text-slate-400">
            Something must be listening at that host and port from{" "}
            <strong className="text-slate-200">this app&apos;s server</strong>. On Vercel that means a public proxy address, not{" "}
            <code className="rounded bg-[#182130] px-1.5 py-0.5 font-mono text-[11px] text-slate-200">
              127.0.0.1
            </code>
            . For a VMess/VLESS server, run v2ray/Xray with an HTTP inbound and put its address here — the app cannot speak the VMess tunnel itself. Settings are saved in an HttpOnly browser cookie (no account or database required).
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Saving…</span>
                </>
              ) : (
                <span>Save proxy</span>
              )}
            </button>

            {saveMessage && (
              <span
                className={`inline-flex items-center gap-1.5 text-xs ${
                  saveMessage.type === "ok" ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {saveMessage.type === "ok" ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                <span>{saveMessage.text}</span>
              </span>
            )}
          </div>
        </form>

        {/* ================================================================= */}
        {/* TEST THE CONNECTION                                               */}
        {/* ================================================================= */}
        <div className="mt-6 border-t border-[#1E2736] pt-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Test the connection
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Asks an IP-echo service twice — directly and through the saved proxy — and shows both addresses.
              </p>
            </div>
            <button
              type="button"
              disabled={testingConn}
              onClick={handleTestConnection}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl border border-[#2B394F] bg-[#141C29] px-4 py-2.5 text-xs font-semibold text-slate-100 transition-colors hover:border-sky-500/50 hover:bg-[#192436] disabled:opacity-50"
            >
              {testingConn ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                  <span>Testing IP Echo…</span>
                </>
              ) : (
                <>
                  <Wifi className="h-3.5 w-3.5 text-sky-400" />
                  <span>Test connection</span>
                </>
              )}
            </button>
          </div>

          {testError && (
            <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {testError}
            </div>
          )}

          {testResult && (
            <div className="mt-4 space-y-3 rounded-xl border border-[#1E2736] bg-[#0B0F16] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  Dual IP-Echo Verification Result
                </span>
                {testResult.proxied ? (
                  testResult.masked ? (
                    <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      PASS — Proxy masked egress IP
                    </span>
                  ) : testResult.proxied.ok ? (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                      <AlertTriangle className="h-3 w-3" />
                      Connected — Same IP returned as direct
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded bg-rose-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-300">
                      <AlertTriangle className="h-3 w-3" />
                      FAIL — Proxy unreachable
                    </span>
                  )
                ) : (
                  <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                    Direct mode verified (no proxy set)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-[#1E2736] bg-[#121822] p-3">
                  <div className="font-mono text-[10px] uppercase text-slate-400">
                    1. Direct Server Request
                  </div>
                  <div className="mt-1 font-mono text-base font-bold text-slate-100">
                    {testResult.direct.ok ? testResult.direct.ip : `Error: ${testResult.direct.error}`}
                  </div>
                  {testResult.direct.ok && (
                    <div className="mt-1 text-[11px] text-slate-400">
                      {formatLocation([
                        testResult.direct.city,
                        testResult.direct.country,
                      ])}{" "}
                      · {testResult.direct.isp || testResult.direct.source} ·{" "}
                      <span className="font-mono">{testResult.direct.latencyMs}ms</span>
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-[#1E2736] bg-[#121822] p-3">
                  <div className="font-mono text-[10px] uppercase text-slate-400">
                    2. Through Proxy{" "}
                    {testResult.proxyConfig.mode !== "direct"
                      ? `(${testResult.proxyConfig.mode}://${testResult.proxyConfig.host}:${testResult.proxyConfig.port})`
                      : "(not enabled)"}
                  </div>
                  {testResult.proxied ? (
                    <>
                      <div
                        className={`mt-1 font-mono text-base font-bold ${
                          testResult.proxied.ok ? "text-emerald-300" : "text-rose-300"
                        }`}
                      >
                        {testResult.proxied.ok
                          ? testResult.proxied.ip
                          : `Error: ${testResult.proxied.error}`}
                      </div>
                      {testResult.proxied.ok && (
                        <div className="mt-1 text-[11px] text-slate-400">
                          {formatLocation([
                            testResult.proxied.city,
                            testResult.proxied.country,
                          ])}{" "}
                          · {testResult.proxied.isp || testResult.proxied.source} ·{" "}
                          <span className="font-mono">{testResult.proxied.latencyMs}ms</span>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="mt-1 text-xs text-slate-500">
                      Select HTTP or HTTPS Proxy above and enter Host &amp; Port to compare both addresses.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
