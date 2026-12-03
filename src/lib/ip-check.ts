import { promises as dnsPromises } from "node:dns";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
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
  timeoutMs = 5500,
  accept = "application/json"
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
          Accept: accept,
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

function ipv4ToBytes(ip: string): Uint8Array | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    const part = parts[i];
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    out[i] = value;
  }
  return out;
}

/** Parses a validated IPv4 / IPv6 literal into its raw network bytes. */
function ipToBytes(ip: string): Uint8Array | null {
  const version = isIP(ip);
  if (version === 4) return ipv4ToBytes(ip);
  if (version !== 6) return null;

  let s = ip.toLowerCase();

  // Trailing embedded IPv4, e.g. ::ffff:192.0.2.1 or 64:ff9b::192.0.2.1
  let embeddedV4: Uint8Array | null = null;
  const lastColon = s.lastIndexOf(":");
  const tailPart = s.slice(lastColon + 1);
  if (tailPart.includes(".")) {
    embeddedV4 = ipv4ToBytes(tailPart);
    if (!embeddedV4) return null;
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }

  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const hextets = [
    ...head,
    ...Array<string>(Math.max(missing, 0)).fill("0"),
    ...tail,
  ];
  if (hextets.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const value = Number.parseInt(hextets[i], 16);
    if (!Number.isFinite(value) || value < 0 || value > 0xffff) return null;
    bytes[i * 2] = (value >> 8) & 0xff;
    bytes[i * 2 + 1] = value & 0xff;
  }
  if (embeddedV4) bytes.set(embeddedV4, 12);
  return bytes;
}

function ipToReverseArpa(ip: string): string | null {
  const bytes = ipToBytes(ip);
  if (!bytes) return null;
  const reversed = Array.from(bytes).reverse();
  if (bytes.length === 4) return `${reversed.join(".")}.in-addr.arpa`;
  const nibbles = reversed.map((b) => b.toString(16).padStart(2, "0").split("").join("."));
  return `${nibbles.join(".")}.ip6.arpa`;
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

// ---------------------------------------------------------------------------
// Arbitrary IP / hostname lookup ("Check Any IP or Hostname")
//
// Hostnames are converted to their DNS A / AAAA records (DNS-over-HTTPS first,
// system resolver as a last resort) and the selected address is then enriched
// with the same zero-key geo / network / security / reverse-DNS providers used
// for the visitor's own IP.
//
// The target address is never contacted directly — it is only passed as an
// encoded query parameter to fixed public providers — so there is no SSRF
// surface. Local / internal hostnames are rejected so the endpoint cannot be
// used to enumerate the deployment's internal DNS.
// ---------------------------------------------------------------------------

export type LookupInputType = "ipv4" | "ipv6" | "hostname";

export interface ParsedLookupTarget {
  valid: boolean;
  /** Original user input, trimmed. */
  raw: string;
  /** Normalized IP literal or ASCII (punycode) hostname. */
  target: string;
  type: LookupInputType;
  error?: string;
}

export interface IpScopeInfo {
  isPublic: boolean;
  isPrivate: boolean;
  isLoopback: boolean;
  isLinkLocal: boolean;
  isMulticast: boolean;
  isReserved: boolean;
  /** Human-readable classification, e.g. "Private network (RFC1918)". */
  label: string;
}

export interface HostnameResolution {
  hostname: string;
  ipv4: string[];
  ipv6: string[];
  /** CNAME aliases seen while resolving (informational). */
  cnames: string[];
  resolver: "dns.google" | "cloudflare-dns.com" | "node:dns" | null;
  latencyMs: number;
  status: "ok" | "nxdomain" | "no-records" | "failed";
  error?: string;
}

export interface IpLookupResult extends IpGeoInfo {
  version: 4 | 6;
  scope: IpScopeInfo;
}

export type LookupErrorType = "invalid-input" | "no-records" | "upstream";

export interface IpLookupResponse {
  /** Raw user input. */
  query: string;
  /** Normalized IP literal or hostname that was checked. */
  target: string;
  inputType: LookupInputType | null;
  /** Present when the input was a hostname. */
  resolution: HostnameResolution | null;
  /** The address that was enriched. */
  ip: string | null;
  result: IpLookupResult | null;
  /** Forward-confirmed reverse DNS: the IP's PTR record matches the queried hostname. */
  fcRDns?: boolean;
  checkedAt: string;
  error?: string;
  errorType?: LookupErrorType;
}

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".intranet",
  ".corp",
];

const HOSTNAME_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const MAX_RECORDS_PER_FAMILY = 8;

/**
 * Accepts what people actually paste — bare IPs, hostnames, URLs, host:port —
 * and returns just the host portion.
 */
function extractHost(input: string): string {
  let s = input.trim();

  const scheme = s.match(/^[a-z][a-z0-9+.-]*:\/\//i);
  if (scheme) {
    s = s.slice(scheme[0].length);
    const at = s.lastIndexOf("@");
    if (at !== -1) s = s.slice(at + 1);
    s = s.split(/[/?#]/)[0] ?? "";
    if (!s.startsWith("[")) {
      const colon = s.indexOf(":");
      if (colon !== -1 && s.indexOf(":", colon + 1) === -1) s = s.slice(0, colon);
    }
  } else {
    const at = s.lastIndexOf("@");
    if (at !== -1) s = s.slice(at + 1);
    s = s.split(/[/?#]/)[0] ?? "";
  }

  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end !== -1) s = s.slice(1, end);
  } else {
    // Strip a trailing :port on host:port / IPv4:port (never on IPv6 literals)
    const hostPort = s.match(/^([^:]+):(\d{1,5})$/);
    if (hostPort) s = hostPort[1];
  }

  return s.trim();
}

/** Validates and normalizes an arbitrary IP address or public hostname. */
export function parseLookupTarget(rawInput: string): ParsedLookupTarget {
  const raw = String(rawInput ?? "").trim();
  const fail = (
    error: string,
    type: LookupInputType = "hostname"
  ): ParsedLookupTarget => ({ valid: false, raw, target: "", type, error });

  if (!raw) {
    return fail(
      "Enter an IP address or a hostname (e.g. 8.8.8.8, 2606:4700:4700::1111, example.com)."
    );
  }
  if (raw.length > 512) {
    return fail("Input is too long. Enter a single IP address or hostname.");
  }

  let s = extractHost(raw).toLowerCase();
  if (s.endsWith(".")) s = s.slice(0, -1);
  if (!s) return fail("Could not find an IP address or hostname in that input.");

  // IP literal (IPv6 zone index, e.g. fe80::1%eth0, is tolerated and stripped)
  const version = isIP(s) || (s.includes("%") && s.includes(":") ? isIP(s.split("%")[0]) : 0);
  if (version) {
    let ip = s.split("%")[0];
    const mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mapped && isIP(mapped[1]) === 4) ip = mapped[1];
    return { valid: true, raw, target: ip, type: isIP(ip) === 6 ? "ipv6" : "ipv4" };
  }

  // Numeric-looking input that is not a valid IP: say so instead of treating it as a hostname
  if (/^[0-9.]+$/.test(s) || /^0x[0-9a-f.]+$/.test(s)) {
    return fail(
      "That looks like an IP address but is not valid. Use dotted-decimal IPv4 (e.g. 203.0.113.5) or a complete IPv6 address.",
      "ipv4"
    );
  }

  const ascii = domainToASCII(s);
  if (!ascii) return fail("Invalid hostname. Enter a public domain name such as example.com.");
  if (ascii.length > 253) return fail("Hostname is too long (maximum 253 characters).");

  const labels = ascii.split(".");
  if (labels.length < 2) {
    return fail(
      "Single-label hostnames cannot be resolved. Enter a public domain name (e.g. example.com) or an IP address."
    );
  }
  for (const label of labels) {
    if (!HOSTNAME_LABEL_RE.test(label)) {
      return fail(
        "Invalid hostname. Each label may only contain letters, digits and hyphens (max 63 characters)."
      );
    }
  }
  if (/^\d+$/.test(labels[labels.length - 1])) {
    return fail("Invalid hostname: the top-level domain cannot be all digits. Check the IP address format.");
  }
  if (ascii === "localhost" || BLOCKED_HOST_SUFFIXES.some((suffix) => ascii.endsWith(suffix))) {
    return fail("Local and internal hostnames are blocked. Enter a public domain name or an IP address.");
  }

  return { valid: true, raw, target: ascii, type: "hostname" };
}

function inCidr(bytes: Uint8Array, base: Uint8Array, bits: number): boolean {
  if (bytes.length !== base.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    const remaining = bits - i * 8;
    if (remaining <= 0) break;
    const mask = remaining >= 8 ? 0xff : (0xff << (8 - remaining)) & 0xff;
    if ((bytes[i] & mask) !== (base[i] & mask)) return false;
  }
  return true;
}

/** Classifies an address as public or special-purpose (private, loopback, …). */
export function classifyIp(ip: string): IpScopeInfo {
  const scope = (partial: Partial<IpScopeInfo> & { label: string }): IpScopeInfo => ({
    isPublic: false,
    isPrivate: false,
    isLoopback: false,
    isLinkLocal: false,
    isMulticast: false,
    isReserved: false,
    ...partial,
  });

  const bytes = ipToBytes(ip);
  if (!bytes) return scope({ isReserved: true, label: "Unrecognized address" });

  if (bytes.length === 4) {
    const v4In = (base: string, bits: number) => {
      const baseBytes = ipv4ToBytes(base);
      return baseBytes ? inCidr(bytes, baseBytes, bits) : false;
    };
    if (v4In("0.0.0.0", 8)) return scope({ isReserved: true, label: "Unspecified / this-network (0.0.0.0/8)" });
    if (v4In("127.0.0.0", 8)) return scope({ isLoopback: true, label: "Loopback (127.0.0.0/8)" });
    if (v4In("10.0.0.0", 8) || v4In("172.16.0.0", 12) || v4In("192.168.0.0", 16)) {
      return scope({ isPrivate: true, label: "Private network (RFC1918)" });
    }
    if (v4In("169.254.0.0", 16)) return scope({ isLinkLocal: true, label: "Link-local (169.254.0.0/16)" });
    if (v4In("100.64.0.0", 10)) return scope({ isReserved: true, label: "Carrier-grade NAT (100.64.0.0/10)" });
    if (v4In("192.0.0.0", 24)) return scope({ isReserved: true, label: "IETF protocol assignments (192.0.0.0/24)" });
    if (v4In("192.0.2.0", 24) || v4In("198.51.100.0", 24) || v4In("203.0.113.0", 24)) {
      return scope({ isReserved: true, label: "Documentation range (TEST-NET)" });
    }
    if (v4In("198.18.0.0", 15)) return scope({ isReserved: true, label: "Benchmarking (198.18.0.0/15)" });
    if (v4In("224.0.0.0", 4)) return scope({ isMulticast: true, label: "Multicast (224.0.0.0/4)" });
    if (v4In("240.0.0.0", 4)) return scope({ isReserved: true, label: "Reserved (240.0.0.0/4)" });
    return scope({ isPublic: true, label: "Public" });
  }

  const v6In = (prefix: number[], bits: number) =>
    inCidr(bytes, new Uint8Array([...prefix, ...new Array<number>(16 - prefix.length).fill(0)]), bits);

  if (bytes.every((b) => b === 0)) return scope({ isReserved: true, label: "Unspecified (::/128)" });
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) {
    return scope({ isLoopback: true, label: "Loopback (::1/128)" });
  }
  if (v6In([0xfc], 7)) return scope({ isPrivate: true, label: "Unique local address (fc00::/7)" });
  if (v6In([0xfe, 0x80], 10)) return scope({ isLinkLocal: true, label: "Link-local (fe80::/10)" });
  if (v6In([0xff], 8)) return scope({ isMulticast: true, label: "Multicast (ff00::/8)" });
  if (v6In([0x20, 0x01, 0x0d, 0xb8], 32)) return scope({ isReserved: true, label: "Documentation range (2001:db8::/32)" });
  if (v6In([0x01, 0x00], 64)) return scope({ isReserved: true, label: "Discard-only (100::/64)" });
  if (v6In([0x20, 0x01, 0x00, 0x10], 28) || v6In([0x20, 0x01, 0x00, 0x20], 28)) {
    return scope({ isReserved: true, label: "ORCHID (2001:10::/28 · 2001:20::/28)" });
  }
  if (v6In([0x20, 0x01, 0x00, 0x02], 48)) return scope({ isReserved: true, label: "Benchmarking (2001:2::/48)" });
  if (v6In([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff], 96)) {
    // IPv4-mapped: classify by the embedded IPv4 address
    const inner = classifyIp(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
    return { ...inner, label: `IPv4-mapped · ${inner.label}` };
  }
  return scope({ isPublic: true, label: "Public" });
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("DNS lookup timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface DohAnswer {
  name?: string;
  type?: number;
  data?: string;
}

interface DohResponse {
  Status?: number;
  Answer?: DohAnswer[];
  Comment?: string;
}

interface DohQueryResult {
  ok: boolean;
  rcode: number;
  ips: string[];
  cnames: string[];
  latencyMs: number;
  error?: string;
}

const DNS_RCODES: Record<number, string> = {
  0: "NOERROR",
  1: "FORMERR",
  2: "SERVFAIL",
  3: "NXDOMAIN",
  4: "NOTIMP",
  5: "REFUSED",
};

function dedupeIps(values: string[], version: 4 | 6): string[] {
  const out: string[] = [];
  for (const value of values) {
    const ip = value.trim().toLowerCase();
    if (isIP(ip) !== version || out.includes(ip)) continue;
    out.push(ip);
    if (out.length >= MAX_RECORDS_PER_FAMILY) break;
  }
  return out;
}

/** Single DNS-over-HTTPS question (A or AAAA) against a zero-key provider. */
async function dohQuery(
  provider: "google" | "cloudflare",
  hostname: string,
  type: "A" | "AAAA",
  proxyCfg: ProxyConfig
): Promise<DohQueryResult> {
  const url =
    provider === "google"
      ? `https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=${type}`
      : `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`;

  const res = await fetchJsonTimeout<DohResponse>(
    url,
    proxyCfg,
    3500,
    provider === "cloudflare" ? "application/dns-json" : "application/json"
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      rcode: -1,
      ips: [],
      cnames: [],
      latencyMs: res.latencyMs,
      error: res.error || `HTTP ${res.status}`,
    };
  }

  const rcode = typeof res.data.Status === "number" ? res.data.Status : -1;
  if (rcode !== 0) {
    return {
      ok: false,
      rcode,
      ips: [],
      cnames: [],
      latencyMs: res.latencyMs,
      error: `DNS ${DNS_RCODES[rcode] ?? `RCODE ${rcode}`}`,
    };
  }

  const wanted = type === "A" ? 1 : 28;
  const ips: string[] = [];
  const cnames: string[] = [];
  for (const answer of res.data.Answer ?? []) {
    const data = String(answer.data ?? "").replace(/^"|"$/g, "").trim();
    if (!data) continue;
    if (answer.type === wanted) {
      const ip = data.toLowerCase();
      if (isIP(ip) === (type === "A" ? 4 : 6) && !ips.includes(ip) && ips.length < MAX_RECORDS_PER_FAMILY) {
        ips.push(ip);
      }
    } else if (answer.type === 5) {
      const cname = data.replace(/\.$/, "").toLowerCase();
      if (cname && !cnames.includes(cname)) cnames.push(cname);
    }
  }

  return { ok: true, rcode: 0, ips, cnames, latencyMs: res.latencyMs };
}

/**
 * Converts a hostname into its A / AAAA records.
 * Google DoH → Cloudflare DoH → system resolver (only public answers are kept
 * from the system resolver so internal split-horizon records are never exposed).
 */
export async function resolveHostname(
  hostname: string,
  proxyCfg: ProxyConfig = DEFAULT_PROXY_CONFIG
): Promise<HostnameResolution> {
  const started = Date.now();
  const base = {
    hostname,
    ipv4: [] as string[],
    ipv6: [] as string[],
    cnames: [] as string[],
    resolver: null as HostnameResolution["resolver"],
    latencyMs: 0,
  };
  let lastError = "all DNS resolvers failed";

  for (const provider of ["google", "cloudflare"] as const) {
    const [a, aaaa] = await Promise.all([
      dohQuery(provider, hostname, "A", proxyCfg),
      dohQuery(provider, hostname, "AAAA", proxyCfg),
    ]);

    if (a.rcode === 3 || aaaa.rcode === 3) {
      return {
        ...base,
        latencyMs: Date.now() - started,
        status: "nxdomain",
        error: `NXDOMAIN — no DNS records exist for ${hostname}.`,
      };
    }

    if (a.ok || aaaa.ok) {
      const ipv4 = a.ips;
      const ipv6 = aaaa.ips;
      const hasRecords = ipv4.length + ipv6.length > 0;
      return {
        ...base,
        ipv4,
        ipv6,
        cnames: [...new Set([...a.cnames, ...aaaa.cnames])].slice(0, 6),
        resolver: provider === "google" ? "dns.google" : "cloudflare-dns.com",
        latencyMs: Date.now() - started,
        status: hasRecords ? "ok" : "no-records",
        error: hasRecords
          ? undefined
          : `${hostname} exists but publishes no A or AAAA address records.`,
      };
    }

    lastError = a.error || aaaa.error || lastError;
  }

  // Last resort: the host's own resolver (does not traverse the HTTP proxy)
  try {
    const settled = await withTimeout(
      Promise.allSettled([dnsPromises.resolve4(hostname), dnsPromises.resolve6(hostname)]),
      4000
    );
    const rawV4 = settled[0].status === "fulfilled" ? settled[0].value : [];
    const rawV6 = settled[1].status === "fulfilled" ? settled[1].value : [];
    const ipv4 = dedupeIps(rawV4, 4).filter((ip) => classifyIp(ip).isPublic);
    const ipv6 = dedupeIps(rawV6, 6).filter((ip) => classifyIp(ip).isPublic);
    const latencyMs = Date.now() - started;

    if (ipv4.length + ipv6.length > 0) {
      return { ...base, ipv4, ipv6, resolver: "node:dns", latencyMs, status: "ok" };
    }

    const codes = settled.map((s) =>
      s.status === "rejected" ? (s.reason as NodeJS.ErrnoException)?.code : undefined
    );
    if (codes.every((code) => code === "ENOTFOUND")) {
      return {
        ...base,
        latencyMs,
        status: "nxdomain",
        error: `NXDOMAIN — no DNS records exist for ${hostname}.`,
      };
    }
    if (codes.includes("ENODATA") || rawV4.length + rawV6.length > 0) {
      return {
        ...base,
        latencyMs,
        status: "no-records",
        error: `${hostname} publishes no public A or AAAA address records.`,
      };
    }
    const reason = settled
      .map((s) => (s.status === "rejected" ? (s.reason as Error)?.message : undefined))
      .find(Boolean);
    return {
      ...base,
      latencyMs,
      status: "failed",
      error: `DNS resolution failed (${lastError}${reason ? `; system resolver: ${reason}` : ""}).`,
    };
  } catch (err) {
    return {
      ...base,
      latencyMs: Date.now() - started,
      status: "failed",
      error: `DNS resolution failed (${lastError}; system resolver: ${
        err instanceof Error ? err.message : "unavailable"
      }).`,
    };
  }
}

interface IpGeoLookup {
  ok: boolean;
  fields: Partial<IpGeoInfo>;
  source: string;
  latencyMs: number;
  error?: string;
}

/** Geo / ISP lookup for a specific address: ipwho.is first, ip-api.com as fallback. */
async function fetchGeoForIp(ip: string, proxyCfg: ProxyConfig): Promise<IpGeoLookup> {
  const who = await fetchJsonTimeout<IpWhoResponse>(
    `https://ipwho.is/${encodeURIComponent(ip)}`,
    proxyCfg,
    5000
  );
  if (who.ok && who.data && who.data.success !== false && who.data.ip) {
    return { ok: true, fields: geoFromIpwho(who.data), source: "ipwho.is", latencyMs: who.latencyMs };
  }
  if (who.ok && who.data && who.data.success === false) {
    // Provider answered but rejected the address (e.g. a reserved range)
    return {
      ok: false,
      fields: {},
      source: "ipwho.is",
      latencyMs: who.latencyMs,
      error: who.data.message || "Provider rejected this address",
    };
  }

  const apiCom = await fetchJsonTimeout<IpApiDotComResponse>(
    `http://ip-api.com/json/${encodeURIComponent(ip)}`,
    proxyCfg,
    4000
  );
  if (apiCom.ok && apiCom.data && apiCom.data.status === "success") {
    const d = apiCom.data;
    return {
      ok: true,
      fields: {
        country: d.country,
        countryCode: d.countryCode,
        region: d.regionName,
        city: d.city,
        postal: d.zip || undefined,
        latitude: typeof d.lat === "number" ? d.lat : undefined,
        longitude: typeof d.lon === "number" ? d.lon : undefined,
        flagEmoji: flagEmojiFromCode(d.countryCode),
        isp: d.isp,
        org: d.org,
        asn: d.as || undefined,
        timezone: d.timezone,
        reverseDns: d.reverse || undefined,
      },
      source: "ip-api.com",
      latencyMs: apiCom.latencyMs,
    };
  }

  return {
    ok: false,
    fields: {},
    source: "ipwho.is / ip-api.com",
    latencyMs: who.latencyMs || apiCom.latencyMs,
    error: `Geo lookup unavailable — ${who.error || who.data?.message || apiCom.error || "providers unreachable"}`,
  };
}

/** Full enrichment (geo + security posture + reverse DNS) for one address. */
async function enrichIp(ip: string, proxyCfg: ProxyConfig): Promise<IpLookupResult> {
  const scope = classifyIp(ip);
  const version: 4 | 6 = isIP(ip) === 6 ? 6 : 4;

  if (!scope.isPublic) {
    // No public geo / threat data exists for special-purpose ranges — skip the providers.
    return {
      ok: false,
      ip,
      version,
      scope,
      source: "local classification",
      latencyMs: 0,
      enrichSources: [],
      error: `${scope.label} — public geo, ISP and threat data are not available for this address.`,
    };
  }

  const [geo, sec, ptr] = await Promise.all([
    fetchGeoForIp(ip, proxyCfg),
    fetchSecurityFindings(ip, proxyCfg),
    fetchReverseDns(ip, proxyCfg),
  ]);

  const enrichSources: string[] = [];
  if (geo.ok) enrichSources.push(geo.source);

  const result: IpLookupResult = {
    ok: geo.ok,
    ip,
    version,
    scope,
    ...geo.fields,
    source: geo.source,
    latencyMs: geo.latencyMs,
    error: geo.error,
  };

  if (sec.ok) {
    const { ok: _ok, provider, ...secFields } = sec;
    Object.assign(result, secFields);
    if (provider) enrichSources.push(provider);
  }
  if (ptr) {
    result.reverseDns = ptr;
    enrichSources.push("dns.google");
  }
  if (enrichSources.length > 0) result.enrichSources = enrichSources;

  return result;
}

/**
 * Resolves an arbitrary IP address or hostname and enriches the resulting
 * address. When the input is a hostname, `selectedIp` may pick which of the
 * resolved addresses to inspect.
 */
export async function lookupIpTarget(
  rawInput: string,
  proxyCfg: ProxyConfig = DEFAULT_PROXY_CONFIG,
  selectedIp?: string
): Promise<IpLookupResponse> {
  const checkedAt = new Date().toISOString();
  const parsed = parseLookupTarget(rawInput);
  if (!parsed.valid) {
    return {
      query: parsed.raw,
      target: "",
      inputType: null,
      resolution: null,
      ip: null,
      result: null,
      checkedAt,
      error: parsed.error,
      errorType: "invalid-input",
    };
  }

  let ip: string;
  let resolution: HostnameResolution | null = null;

  if (parsed.type === "hostname") {
    resolution = await resolveHostname(parsed.target, proxyCfg);
    const candidates = [...resolution.ipv4, ...resolution.ipv6];
    const chosen = selectedIp?.trim().toLowerCase();
    if (chosen && isIP(chosen)) {
      ip = chosen;
    } else if (candidates.length > 0) {
      ip = candidates[0];
    } else {
      return {
        query: parsed.raw,
        target: parsed.target,
        inputType: parsed.type,
        resolution,
        ip: null,
        result: null,
        checkedAt,
        error: resolution.error || `No A or AAAA records found for ${parsed.target}.`,
        errorType: resolution.status === "failed" ? "upstream" : "no-records",
      };
    }
  } else {
    ip = parsed.target;
  }

  const result = await enrichIp(ip, proxyCfg);
  const ptr = result.reverseDns?.toLowerCase().replace(/\.$/, "");

  return {
    query: parsed.raw,
    target: parsed.target,
    inputType: parsed.type,
    resolution,
    ip,
    result,
    fcRDns: parsed.type === "hostname" && ptr ? ptr === parsed.target : undefined,
    checkedAt,
  };
}
