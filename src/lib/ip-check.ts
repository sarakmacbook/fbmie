import { NextRequest } from "next/server";
import { serverFetch } from "./http-client";
import { DEFAULT_PROXY_CONFIG, ProxyConfig } from "./proxy-config";

export interface IpSecurityFindings {
  /** VPN exit node detected (ipapi.is / ip-api.com) */
  isVpn?: boolean;
  /** Open proxy detected */
  isProxy?: boolean;
  /** Tor exit node detected (ipapi.is only) */
  isTor?: boolean;
  /** Datacenter / hosting range detected */
  isDatacenter?: boolean;
  isHosting?: boolean;
  /** Mobile carrier / cellular network */
  isMobile?: boolean;
  /** Company type from IP registry: isp | hosting | business | education … */
  companyType?: string;
  /** ISP / company domain, e.g. acme.com */
  domain?: string;
  /** Reverse DNS (PTR) hostname */
  reverseDns?: string;
}

export interface IpGeoInfo extends IpSecurityFindings {
  ok: boolean;
  ip: string | null;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  postal?: string;
  latitude?: number;
  longitude?: number;
  flagEmoji?: string;
  isp?: string;
  org?: string;
  asn?: string;
  timezone?: string;
  utcOffset?: string;
  currentTime?: string;
  capital?: string;
  languages?: string[];
  callingCode?: string;
  isEu?: boolean;
  /** Which enrichment providers contributed data */
  enrichSources?: string[];
  source: string;
  latencyMs: number;
  error?: string;
}

export interface ClientIpInfo extends IpSecurityFindings {
  ip: string | null;
  isLocal: boolean;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  postal?: string;
  latitude?: number;
  longitude?: number;
  flagEmoji?: string;
  isp?: string;
  org?: string;
  asn?: string;
  timezone?: string;
  utcOffset?: string;
  currentTime?: string;
  capital?: string;
  languages?: string[];
  callingCode?: string;
  isEu?: boolean;
  enrichSources?: string[];
  headerSource: string;
  enriched: boolean;
}

function cleanIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const first = raw.split(",")[0]?.trim();
  if (!first) return null;
  // Strip IPv6-mapped IPv4 prefix
  return first.replace(/^::ffff:/i, "");
}

function isPrivateOrLocalIp(ip: string | null): boolean {
  if (!ip) return true;
  if (
    ip === "127.0.0.1" ||
    ip === "::1" ||
    ip === "0.0.0.0" ||
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    ip.startsWith("169.254.") ||
    ip.startsWith("fc") ||
    ip.startsWith("fd") ||
    ip.startsWith("fe80:")
  ) {
    return true;
  }
  const m = ip.match(/^172\.(\d+)\./);
  if (m) {
    const oct = Number(m[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

function safeDecode(val: string | null): string | undefined {
  if (!val) return undefined;
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

interface IpWhoResponse {
  success?: boolean;
  ip?: string;
  country?: string;
  country_code?: string;
  region?: string;
  city?: string;
  postal?: string;
  latitude?: number;
  longitude?: number;
  capital?: string;
  calling_code?: string;
  is_eu?: boolean | string;
  currency?: { code?: string } | string;
  languages?: Array<{ name?: string; code?: string } | string>;
  flag?: { emoji?: string; emoji_unicode?: string };
  connection?: {
    asn?: number;
    org?: string;
    isp?: string;
    domain?: string;
  };
  timezone?: {
    id?: string;
    abbr?: string;
    utc?: string; // e.g. "+0700"
    current_time?: string; // ISO-8601 local time
    is_dst?: boolean | string;
  };
  message?: string;
}

interface IpapiIsResponse {
  vpn?: boolean;
  proxy?: boolean;
  tor?: boolean;
  datacenter?: boolean;
  hosting?: boolean;
  mobile?: boolean;
  company?: { name?: string; domain?: string; type?: string };
  asn?: { org?: string; type?: string; domain?: string };
  privacy?: { vpn?: boolean; proxy?: boolean; tor?: boolean; datacenter?: boolean; hosting?: boolean };
  location?: { zip?: string; latitude?: number; longitude?: number };
}

interface IpApiDotComResponse {
  status?: string;
  query?: string;
  country?: string;
  countryCode?: string;
  regionName?: string;
  city?: string;
  zip?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
  currency?: string;
  isp?: string;
  org?: string;
  as?: string;
  reverse?: string;
  mobile?: boolean;
  proxy?: boolean;
  hosting?: boolean;
}

function flagEmojiFromCode(countryCode?: string | null): string | undefined {
  if (!countryCode) return undefined;
  const cc = countryCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return undefined;
  return String.fromCodePoint(...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function isTruthyFlag(value: boolean | string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function languagesToNames(langs: IpWhoResponse["languages"]): string[] | undefined {
  if (!Array.isArray(langs)) return undefined;
  const names = langs
    .map((l) => (typeof l === "string" ? l : l?.name))
    .filter((x): x is string => Boolean(x && x.trim()));
  return names.length > 0 ? names : undefined;
}

/** Map the ipwho.is payload into the shared geo fields. */
function geoFromIpwho(data: IpWhoResponse): Partial<IpGeoInfo> {
  return {
    country: data.country,
    countryCode: data.country_code,
    region: data.region,
    city: data.city,
    postal: data.postal || undefined,
    latitude: typeof data.latitude === "number" ? data.latitude : undefined,
    longitude: typeof data.longitude === "number" ? data.longitude : undefined,
    flagEmoji: data.flag?.emoji || flagEmojiFromCode(data.country_code),
    isp: data.connection?.isp,
    org: data.connection?.org,
    asn: data.connection?.asn ? `AS${data.connection.asn}` : undefined,
    domain: data.connection?.domain || undefined,
    timezone: data.timezone?.id,
    utcOffset: data.timezone?.utc,
    currentTime: data.timezone?.current_time,
    capital: data.capital || undefined,
    languages: languagesToNames(data.languages),
    callingCode: data.calling_code ? String(data.calling_code) : undefined,
    isEu: isTruthyFlag(data.is_eu),
  };
}

async function fetchJsonTimeout<T>(
  url: string,
  proxyCfg: ProxyConfig,
  timeoutMs = 5500
): Promise<{ ok: boolean; status: number; data: T | null; latencyMs: number; error?: string }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serverFetch(
      url,
      {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": "FBMIE-IP-Check/1.0",
        },
        cache: "no-store",
      },
      proxyCfg
    );
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, status: res.status, data: null, latencyMs, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Connection timed out"
          : err.message
        : "Connection failed";
    return { ok: false, status: 0, data: null, latencyMs, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextTimeout(
  url: string,
  proxyCfg: ProxyConfig,
  timeoutMs = 5000
): Promise<{ ok: boolean; text: string | null; latencyMs: number; error?: string }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serverFetch(
      url,
      {
        signal: controller.signal,
        headers: { "User-Agent": "curl/8.5.0" },
        cache: "no-store",
      },
      proxyCfg
    );
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { ok: false, text: null, latencyMs, error: `HTTP ${res.status}` };
    }
    const text = (await res.text()).trim();
    return { ok: true, text, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Connection timed out"
          : err.message
        : "Connection failed";
    return { ok: false, text: null, latencyMs, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Security-posture lookup: tries ipapi.is (HTTPS, zero key) first, then
 * ip-api.com (HTTP, zero key) as a fallback. Returns whatever it can get;
 * individual fields stay undefined when the provider is unreachable.
 */
async function fetchSecurityFindings(
  ip: string,
  proxyCfg: ProxyConfig
): Promise<Partial<IpSecurityFindings> & { ok: boolean; provider?: "ipapi.is" | "ip-api.com" }> {
  // Primary: ipapi.is (HTTPS)
  const apiIs = await fetchJsonTimeout<IpapiIsResponse>(
    `https://ipapi.is/?q=${encodeURIComponent(ip)}`,
    proxyCfg,
    4000
  );
  if (apiIs.ok && apiIs.data) {
    const d = apiIs.data;
    const privacy = d.privacy ?? {};
    return {
      ok: true,
      provider: "ipapi.is",
      isVpn: d.vpn ?? privacy.vpn ?? undefined,
      isProxy: d.proxy ?? privacy.proxy ?? undefined,
      isTor: d.tor ?? privacy.tor ?? undefined,
      isDatacenter: d.datacenter ?? privacy.datacenter ?? undefined,
      isHosting: d.hosting ?? privacy.hosting ?? undefined,
      isMobile: d.mobile ?? undefined,
      companyType: d.company?.type ?? d.asn?.type ?? undefined,
      domain: d.company?.domain ?? d.asn?.domain ?? undefined,
    };
  }

  // Fallback: ip-api.com (HTTP, free tier, no key)
  const apiCom = await fetchJsonTimeout<IpApiDotComResponse>(
    `http://ip-api.com/json/${encodeURIComponent(ip)}`,
    proxyCfg,
    4000
  );
  if (apiCom.ok && apiCom.data && apiCom.data.status === "success") {
    const d = apiCom.data;
    return {
      ok: true,
      provider: "ip-api.com",
      isProxy: d.proxy ?? undefined,
      isHosting: d.hosting ?? undefined,
      isDatacenter: d.hosting ?? undefined,
      isMobile: d.mobile ?? undefined,
      companyType: d.hosting ? "hosting" : "isp",
      reverseDns: d.reverse || undefined,
    };
  }

  return { ok: false };
}

function expandIpv6ToBytes(ip: string): string | null {
  const parts = ip.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":").filter(Boolean) : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":").filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (parts.length === 1 && missing !== 0)) return null;
  const full = [
    ...head,
    ...Array<string>(Math.max(missing, 0)).fill("0"),
    ...tail,
  ].map((h) => (h || "0").padStart(4, "0"));
  return full.join(":");
}

function ipToReverseArpa(ip: string): string | null {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) return `${v4[4]}.${v4[3]}.${v4[2]}.${v4[1]}.in-addr.arpa`;
  if (ip.includes(":")) {
    const expanded = expandIpv6ToBytes(ip);
    if (!expanded) return null;
    return expanded.replace(/:/g, "").split("").reverse().join(".") + ".ip6.arpa";
  }
  return null;
}

interface DnsGoogleResponse {
  Status?: number;
  Answer?: Array<{ name?: string; type?: number; data?: string }>;
}

/** Reverse-DNS PTR lookup via Google Public DNS-over-HTTPS (zero key). */
async function fetchReverseDns(ip: string, proxyCfg: ProxyConfig): Promise<string | undefined> {
  const arpa = ipToReverseArpa(ip);
  if (!arpa) return undefined;
  const res = await fetchJsonTimeout<DnsGoogleResponse>(
    `https://dns.google/resolve?name=${encodeURIComponent(arpa)}&type=PTR`,
    proxyCfg,
    3000
  );
  if (!res.ok || !res.data || res.data.Status !== 0) return undefined;
  const answer = res.data.Answer?.find((a) => a.type === 12 && a.data);
  return answer?.data?.replace(/\.$/, "") || undefined;
}

/**
 * Resolves the visitor's own client IP from incoming request headers (Vercel
 * Edge / Cloudflare / reverse-proxy headers) and optionally enriches with Geo/ISP.
 */
export async function resolveClientIp(req: NextRequest, enrich = true): Promise<ClientIpInfo> {
  const cfIp = cleanIp(req.headers.get("cf-connecting-ip"));
  const vercelFwd = cleanIp(req.headers.get("x-vercel-forwarded-for"));
  const xff = cleanIp(req.headers.get("x-forwarded-for"));
  const realIp = cleanIp(req.headers.get("x-real-ip"));

  const ip = cfIp || vercelFwd || xff || realIp || null;
  const headerSource = cfIp
    ? "cf-connecting-ip"
    : vercelFwd
      ? "x-vercel-forwarded-for"
      : xff
        ? "x-forwarded-for"
        : realIp
          ? "x-real-ip"
          : "local-loopback";

  const isLocal = isPrivateOrLocalIp(ip);

  const vercelTimezone = req.headers.get("x-vercel-ip-timezone") || undefined;
  const vercelLat = Number(req.headers.get("x-vercel-ip-latitude"));
  const vercelLon = Number(req.headers.get("x-vercel-ip-longitude"));
  const info: ClientIpInfo = {
    ip: ip || "127.0.0.1",
    isLocal,
    countryCode: req.headers.get("x-vercel-ip-country") || undefined,
    region: safeDecode(req.headers.get("x-vercel-ip-country-region")),
    city: safeDecode(req.headers.get("x-vercel-ip-city")),
    asn: req.headers.get("x-vercel-ip-as-number")
      ? `AS${req.headers.get("x-vercel-ip-as-number")}`
      : undefined,
    timezone: vercelTimezone,
    latitude: Number.isFinite(vercelLat) && req.headers.get("x-vercel-ip-latitude") ? vercelLat : undefined,
    longitude: Number.isFinite(vercelLon) && req.headers.get("x-vercel-ip-longitude") ? vercelLon : undefined,
    flagEmoji: flagEmojiFromCode(req.headers.get("x-vercel-ip-country")),
    headerSource,
    enriched: false,
  };

  if (enrich && ip && !isLocal) {
    const enrichSources: string[] = [];
    const res = await fetchJsonTimeout<IpWhoResponse>(
      `https://ipwho.is/${encodeURIComponent(ip)}`,
      DEFAULT_PROXY_CONFIG,
      3500
    );
    if (res.ok && res.data && res.data.success !== false) {
      Object.assign(info, geoFromIpwho(res.data));
      info.enriched = true;
      enrichSources.push("ipwho.is");
    }

    // Security posture + reverse DNS in parallel (both best-effort, zero key)
    const [sec, ptr] = await Promise.all([
      fetchSecurityFindings(ip, DEFAULT_PROXY_CONFIG),
      fetchReverseDns(ip, DEFAULT_PROXY_CONFIG),
    ]);
    if (sec.ok) {
      const { ok: _ok, provider, ...secFields } = sec;
      Object.assign(info, secFields);
      if (!info.domain && secFields.domain) info.domain = secFields.domain;
      enrichSources.push(provider ?? "ipapi.is");
    }
    if (ptr) {
      info.reverseDns = ptr;
      enrichSources.push("dns.google");
    }
    if (enrichSources.length > 0) info.enrichSources = enrichSources;
  }

  return info;
}

/**
 * Queries an IP-echo service directly or through a given ProxyConfig.
 * Uses ipwho.is first (returns IP + Geo + ISP/ASN in a single zero-key request),
 * with automatic fallback to api.ipify.org and icanhazip.com.
 */
export async function probeOutboundIp(proxyCfg: ProxyConfig): Promise<IpGeoInfo> {
  // Primary: ipwho.is (IP + country + city + ISP + ASN + coordinates + timezone)
  const who = await fetchJsonTimeout<IpWhoResponse>("https://ipwho.is/", proxyCfg, 6500);
  if (who.ok && who.data && who.data.success !== false && who.data.ip) {
    return {
      ok: true,
      ip: who.data.ip,
      ...geoFromIpwho(who.data),
      enrichSources: ["ipwho.is"],
      source: "ipwho.is",
      latencyMs: who.latencyMs,
    };
  }

  // Fallback 1: api.ipify.org
  const ipify = await fetchJsonTimeout<{ ip?: string }>(
    "https://api.ipify.org?format=json",
    proxyCfg,
    5500
  );
  if (ipify.ok && ipify.data?.ip) {
    return {
      ok: true,
      ip: ipify.data.ip,
      source: "api.ipify.org",
      latencyMs: ipify.latencyMs,
    };
  }

  // Fallback 2: icanhazip.com
  const haz = await fetchTextTimeout("https://icanhazip.com/", proxyCfg, 5000);
  if (haz.ok && haz.text && /^[0-9a-fA-F.:]{6,45}$/.test(haz.text)) {
    return {
      ok: true,
      ip: haz.text,
      source: "icanhazip.com",
      latencyMs: haz.latencyMs,
    };
  }

  return {
    ok: false,
    ip: null,
    source: "ipwho.is / api.ipify.org",
    latencyMs: who.latencyMs || ipify.latencyMs || haz.latencyMs,
    error: who.error || ipify.error || haz.error || "IP-echo probe failed",
  };
}
