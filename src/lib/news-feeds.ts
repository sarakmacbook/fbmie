/**
 * FBMIE — Threat Wire: crypto & hacking breaking-news aggregator.
 *
 * Pulls free, zero-key public RSS/Atom feeds covering hacks, exploits,
 * ransomware, sanctions and crypto markets, normalizes them into one
 * time-ordered wire, and tags every item with matched threat keywords.
 */

import { serverFetch } from "./http-client";

export type FeedTopic =
  | "hacks"
  | "ransomware"
  | "sanctions"
  | "crypto"
  | "general";

export interface NewsFeed {
  id: string;
  name: string;
  url: string;
  homepage: string;
  topic: FeedTopic;
  description: string;
}

export const THREAT_WIRE_FEEDS: NewsFeed[] = [
  {
    id: "rekt",
    name: "Rekt News",
    url: "https://rekt.news/rss.xml",
    homepage: "https://rekt.news",
    topic: "hacks",
    description: "DeFi & CeFi hack post-mortems, exploit leaderboards and ongoing investigations",
  },
  {
    id: "thehackernews",
    name: "The Hacker News",
    url: "https://feeds.feedburner.com/TheHackersNews",
    homepage: "https://thehackernews.com",
    topic: "hacks",
    description: "Breaking cyberattack, exploit and threat-actor coverage",
  },
  {
    id: "bleepingcomputer",
    name: "BleepingComputer",
    url: "https://www.bleepingcomputer.com/feed/",
    homepage: "https://www.bleepingcomputer.com",
    topic: "ransomware",
    description: "Ransomware, breaches, extortion and malware outbreaks",
  },
  {
    id: "krebs",
    name: "Krebs on Security",
    url: "https://krebsonsecurity.com/feed/",
    homepage: "https://krebsonsecurity.com",
    topic: "hacks",
    description: "In-depth investigations of cybercrime operations",
  },
  {
    id: "coindesk",
    name: "CoinDesk",
    url: "https://www.coindesk.com/arc/outboundfeeds/rss/",
    homepage: "https://www.coindesk.com",
    topic: "crypto",
    description: "Crypto markets, regulation, exchanges and security incidents",
  },
  {
    id: "cointelegraph",
    name: "Cointelegraph",
    url: "https://cointelegraph.com/rss",
    homepage: "https://cointelegraph.com",
    topic: "crypto",
    description: "Cryptocurrency, blockchain, hacks and security analysis",
  },
  {
    id: "decrypt",
    name: "Decrypt",
    url: "https://decrypt.co/feed",
    homepage: "https://decrypt.co",
    topic: "crypto",
    description: "Web3 security, exploits and ecosystem investigations",
  },
  {
    id: "theblock",
    name: "The Block",
    url: "https://www.theblock.co/rss.xml",
    homepage: "https://www.theblock.co",
    topic: "crypto",
    description: "Institutional crypto, hacks, regulation and market structure",
  },
  {
    id: "cryptoslate",
    name: "CryptoSlate",
    url: "https://cryptoslate.com/feed/",
    homepage: "https://cryptoslate.com",
    topic: "crypto",
    description: "Crypto security incidents, scams and chain analytics",
  },
];

export type ThreatWireRisk = "critical" | "elevated" | "info";

export interface ThreatWireItem {
  /** Stable id derived from link (djb2 hex) */
  id: string;
  title: string;
  link: string;
  source: string;
  sourceId: string;
  topic: FeedTopic;
  publishedAt: string | null;
  excerpt: string;
  keywords: string[];
  risk: ThreatWireRisk;
}

export interface FeedAuditEntry {
  id: string;
  name: string;
  status: "live" | "failed";
  latencyMs: number;
  itemCount: number;
  error?: string;
}

/** Critical = direct hacking/exploit/ransomware signal; elevated = fraud/sanctions-adjacent. */
const CRITICAL_KEYWORDS = [
  "hack", "hacked", "hacker", "exploit", "exploited", "breach", "breached",
  "ransomware", "heist", "stolen", "steal", "drained", "drainer", "rug pull",
  "lazarus", "north korea", "ddos", "0-day", "zero-day", "cve-", "malware",
  "attacker", "compromised", "leak", "leaked", "data leak",
];
const ELEVATED_KEYWORDS = [
  "phishing", "scam", "fraud", "sanction", "ofac", "mixer", "laundering",
  "tornado", "exploit", "vulnerability", "drain", "synthetic", "fake",
  "ponzi", "rugpull", "darknet", "ransom", "extortion", "backdoor",
  "private key", "seed phrase", "bridge", "oracle manipulation", "flash loan",
];
const CRYPTO_KEYWORDS = [
  "bitcoin", "btc", "ethereum", "eth", "crypto", "blockchain", "defi", "nft",
  "stablecoin", "usdt", "usdc", "exchange", "wallet", "solana", "tron",
  "smart contract", "token", "web3", "binance", "coinbase", "kraken",
  "metamask", "ledger", "coldcard", "exchange hack",
];

const KEYWORD_MAP: Array<{ pattern: RegExp; label: string; tier: "critical" | "elevated" }> = [
  ...CRITICAL_KEYWORDS.map((k) => ({
    pattern: new RegExp(`\\b${escapeRegExp(k)}`, "i"),
    label: k.toLowerCase(),
    tier: "critical" as const,
  })),
  ...ELEVATED_KEYWORDS.map((k) => ({
    pattern: new RegExp(`\\b${escapeRegExp(k)}`, "i"),
    label: k.toLowerCase(),
    tier: "elevated" as const,
  })),
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchThreatKeywords(text: string): { keywords: string[]; risk: ThreatWireRisk; isCrypto: boolean } {
  const lower = text.toLowerCase();
  const found = new Set<string>();
  let critical = false;
  for (const { pattern, label, tier } of KEYWORD_MAP) {
    if (pattern.test(lower)) {
      found.add(label);
      if (tier === "critical") critical = true;
    }
  }
  const isCrypto = CRYPTO_KEYWORDS.some((k) => lower.includes(k));
  const risk: ThreatWireRisk = critical ? "critical" : found.size > 0 ? "elevated" : "info";
  return { keywords: Array.from(found).slice(0, 6), risk, isCrypto };
}

/** True when the item is crypto-related OR carries a hacking/threat keyword. */
export function isCryptoHackingRelevant(text: string): boolean {
  const { keywords, isCrypto } = matchThreatKeywords(text);
  return isCrypto || keywords.length > 0;
}

function djb2Hex(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => {
      const n = Number(dec);
      try {
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
      } catch {
        return "";
      }
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const n = parseInt(hex, 16);
      try {
        return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
      } catch {
        return "";
      }
    })
    .replace(/&amp;/g, "&");
}

function stripCdata(xml: string): string {
  return xml.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

/** Rough HTML → plain text: tags removed, entities decoded, whitespace collapsed. */
export function htmlToText(html: string): string {
  return unescapeXml(
    stripCdata(html)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i");
  const match = re.exec(block);
  return match ? stripCdata(match[1]).trim() : "";
}

function parseDate(raw: string): string | null {
  if (!raw) return null;
  const ts = Date.parse(raw.trim());
  if (!Number.isFinite(ts)) return null;
  return new Date(ts).toISOString();
}

/**
 * Parse RSS 2.0 or Atom XML into normalized items. Tolerant of malformed or
 * missing fields (feeds in the wild are messy); never throws on item-level
 * failures — it just skips the bad entry.
 */
export function parseFeedXml(xml: string, feed: NewsFeed): ThreatWireItem[] {
  const items: ThreatWireItem[] = [];
  const cleaned = stripCdata(xml);

  // RSS 2.0 <item> blocks
  const rssBlocks = cleaned.match(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi) ?? [];
  // Atom <entry> blocks
  const atomBlocks = cleaned.match(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi) ?? [];

  const buildItem = (block: string): ThreatWireItem | null => {
    const title = htmlToText(extractTag(block, "title"));
    if (!title) return null;

    // Link: RSS <link>text</link> or Atom <link href="..."/>
    let link = extractTag(block, "link").replace(/^<!\[CDATA\[|\]\]>$/g, "").trim();
    if (!link || !/^https?:\/\//i.test(link)) {
      const hrefMatch = /<link[^>]*\bhref="([^"]+)"[^>]*\/?>/i.exec(block);
      if (hrefMatch) link = unescapeXml(hrefMatch[1]).trim();
    }
    if (!link || !/^https?:\/\//i.test(link)) return null;

    const excerptSource =
      extractTag(block, "description") ||
      extractTag(block, "summary") ||
      extractTag(block, "content") ||
      extractTag(block, "content:encoded") ||
      "";
    const excerpt = htmlToText(excerptSource).slice(0, 280);

    const dateRaw =
      extractTag(block, "pubDate") ||
      extractTag(block, "published") ||
      extractTag(block, "updated") ||
      extractTag(block, "dc:date") ||
      extractTag(block, "date");

    const blob = `${title}. ${excerpt}`;
    const { keywords, risk } = matchThreatKeywords(blob);

    return {
      id: djb2Hex(link),
      title: title.slice(0, 200),
      link,
      source: feed.name,
      sourceId: feed.id,
      topic: feed.topic,
      publishedAt: parseDate(dateRaw),
      excerpt,
      keywords,
      risk,
    };
  };

  for (const block of rssBlocks) {
    const item = buildItem(block);
    if (item) items.push(item);
  }
  for (const block of atomBlocks) {
    const item = buildItem(block);
    if (item) items.push(item);
  }
  return items;
}

export interface ThreatWireResult {
  generatedAt: string;
  items: ThreatWireItem[];
  audit: FeedAuditEntry[];
  cached: boolean;
}

const FEED_TIMEOUT_MS = 6500;
const MAX_ITEMS_PER_FEED = 25;

let wireCache: { key: string; at: number; result: ThreatWireResult } | null = null;
const WIRE_CACHE_TTL_MS = 60_000;

async function fetchOneFeed(feed: NewsFeed): Promise<{ items: ThreatWireItem[]; audit: FeedAuditEntry }> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);
  try {
    const res = await serverFetch(
      feed.url,
      {
        signal: controller.signal,
        headers: {
          Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.8",
          "User-Agent": "FBMIE-ThreatWire/1.0 (+https://github.com/sarakmacbook/fbmie)",
        },
        cache: "no-store",
      }
    );
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return { items: [], audit: { id: feed.id, name: feed.name, status: "failed", latencyMs, itemCount: 0, error: `HTTP ${res.status}` } };
    }
    const text = await res.text();
    const items = parseFeedXml(text, feed).slice(0, MAX_ITEMS_PER_FEED);
    return { items, audit: { id: feed.id, name: feed.name, status: "live", latencyMs, itemCount: items.length } };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg =
      err instanceof Error
        ? err.name === "AbortError"
          ? "timeout"
          : err.message.slice(0, 120)
        : "fetch failed";
    return { items: [], audit: { id: feed.id, name: feed.name, status: "failed", latencyMs, itemCount: 0, error: msg } };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Aggregate all feeds. `cryptoHackingOnly` (default true) keeps items that are
 * crypto-related OR carry a hacking/threat keyword.
 */
export async function getThreatWire(options: { cryptoHackingOnly?: boolean; limit?: number } = {}): Promise<ThreatWireResult> {
  const cryptoHackingOnly = options.cryptoHackingOnly ?? true;
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const cacheKey = `${cryptoHackingOnly}:${limit}`;

  if (wireCache && wireCache.key === cacheKey && Date.now() - wireCache.at < WIRE_CACHE_TTL_MS) {
    return { ...wireCache.result, cached: true };
  }

  const settled = await Promise.allSettled(THREAT_WIRE_FEEDS.map(fetchOneFeed));
  const audit: FeedAuditEntry[] = [];
  const all: ThreatWireItem[] = [];
  for (const outcome of settled) {
    if (outcome.status === "fulfilled") {
      audit.push(outcome.value.audit);
      all.push(...outcome.value.items);
    } else {
      audit.push({ id: "unknown", name: "unknown", status: "failed", latencyMs: 0, itemCount: 0, error: String(outcome.reason ?? "unknown error") });
    }
  }

  // Dedupe by id (link hash) and sort newest first
  const seen = new Set<string>();
  const deduped: ThreatWireItem[] = [];
  for (const item of all) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (cryptoHackingOnly && !isCryptoHackingRelevant(`${item.title}. ${item.excerpt}`)) continue;
    deduped.push(item);
  }
  deduped.sort((a, b) => {
    const ta = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const tb = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return tb - ta;
  });

  const result: ThreatWireResult = {
    generatedAt: new Date().toISOString(),
    items: deduped.slice(0, limit),
    audit,
    cached: false,
  };
  wireCache = { key: cacheKey, at: Date.now(), result };
  return result;
}
