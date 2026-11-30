import { NextRequest, NextResponse } from "next/server";
import { serverFetch } from "@/lib/http-client";
import { validatePublicScrapeUrl } from "@/lib/scraper";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * POST /api/news-alerts/send
 * Relays a Threat Wire alert to the caller's configured FREE channel.
 * Credentials are supplied by the caller (stored only in their browser
 * localStorage) and are never persisted server-side.
 *
 * Channels:
 *   "telegram"  — Telegram Bot API (https://core.telegram.org/bots) — free.
 *   "webhook"   — HTTPS webhook (Discord / Slack / RocketChat / generic /
 *                 IFTTT·Make·Zapier action bridging email/SMS/phone) — free.
 *   "whatsapp"  — CallMeBot WhatsApp relay (https://www.callmebot.com) — free,
 *                 requires the phone owner's own one-time apikey.
 *   "sms"       — TextBelt (https://textbelt.com) — free key = 1 SMS/day, US/CA.
 *   "web3forms" — Web3Forms email relay (https://web3forms.com) — free tier,
 *                 delivers to the email registered with the access key.
 *
 * No paid provider is required for any channel.
 */

const TELEGRAM_URL = "https://api.telegram.org";
const TELEGRAM_TOKEN_RE = /^\d{5,16}:[A-Za-z0-9_-]{20,80}$/;
const TELEGRAM_CHAT_ID_RE = /^(@[A-Za-z0-9_]{4,64}|-?\d{1,20})$/;

const MAX_ITEMS = 10;
const SEND_TIMEOUT_MS = 10000;
const PHONE_RE = /^\+?[0-9]{7,15}$/;
const E164_STRICT_RE = /^\+?[0-9]{7,15}$/;

interface WireItemPayload {
  title: string;
  link: string;
  source: string;
  pubDate?: string | null;
  keywords?: string[];
}

interface SendBody {
  channel?: string;
  test?: boolean;
  subject?: string;
  items?: WireItemPayload[];
  telegram?: { botToken?: string; chatId?: string };
  webhook?: { url?: string };
  whatsapp?: { phone?: string; apikey?: string };
  sms?: { phone?: string; key?: string };
  web3forms?: { accessKey?: string; email?: string };
}

// Crude per-instance rate limiter so the relay can't be used to spam.
const WINDOW_MS = 60_000;
const MAX_SENDS_PER_WINDOW = 30;
let sendLog: number[] = [];

function rateLimitOk(): boolean {
  const now = Date.now();
  sendLog = sendLog.filter((t) => now - t < WINDOW_MS);
  if (sendLog.length >= MAX_SENDS_PER_WINDOW) return false;
  sendLog.push(now);
  return true;
}

function sanitizeItem(item: WireItemPayload): WireItemPayload | null {
  const title = String(item?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 220);
  const link = String(item?.link ?? "").trim();
  const source = String(item?.source ?? "unknown").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!title || !/^https?:\/\//i.test(link)) return null;
  const pub = item?.pubDate ? new Date(item.pubDate) : null;
  return {
    title,
    link,
    source,
    pubDate: pub && Number.isFinite(pub.getTime()) ? pub.toISOString() : null,
    keywords: Array.isArray(item?.keywords)
      ? item.keywords.map((k) => String(k).slice(0, 30)).slice(0, 6)
      : [],
  };
}

function riskGuess(title: string): "critical" | "elevated" | "info" {
  if (/ransom|hack|exploit|breach|heist|drain|lazarus|0-day|malware|stolen/i.test(title)) return "critical";
  if (/sanction|ofac|phishing|scam|mixer|launder|fraud|ponzi/i.test(title)) return "elevated";
  return "info";
}

function buildPlainText(subject: string, items: WireItemPayload[], test: boolean, maxLen = 3800): string {
  const header = test
    ? "FBMIE Threat Wire — TEST ALERT"
    : subject || "FBMIE Threat Wire — Crypto & Hacking Alert";
  const lines = [header, ""];
  for (const item of items) {
    lines.push(`• ${item.title}`);
    const meta = [item.source, item.pubDate ? new Date(item.pubDate).toUTCString() : null]
      .filter(Boolean)
      .join(" · ");
    if (meta) lines.push(`  ${meta}`);
    lines.push(`  ${item.link}`);
    if (item.keywords && item.keywords.length > 0) lines.push(`  [${item.keywords.join(", ")}]`);
    lines.push("");
  }
  lines.push(`Sent ${new Date().toUTCString()} · FBMIE open-source crypto forensics`);
  const text = lines.join("\n").trim();
  return text.length > maxLen ? text.slice(0, maxLen - 1) + "…" : text;
}

function buildTelegramText(subject: string, items: WireItemPayload[], test: boolean): string {
  return buildPlainText(subject, items, test, 4000);
}

function buildWebhookPayload(url: string, subject: string, items: WireItemPayload[], test: boolean) {
  const lower = url.toLowerCase();
  const title = test
    ? "🔔 FBMIE Threat Wire — TEST ALERT"
    : subject || "🚨 FBMIE Threat Wire — Crypto & Hacking Alert";
  const summary = items.map((i) => `• ${i.title}\n  ${i.link}`).join("\n\n").slice(0, 1800);

  // Discord incoming webhooks
  if (lower.includes("discord.com/api/webhooks") || lower.includes("discordapp.com/api/webhooks")) {
    return {
      kind: "discord",
      body: {
        username: "FBMIE Threat Wire",
        content: title,
        embeds: items.slice(0, 10).map((item) => ({
          title: item.title.slice(0, 256),
          url: item.link,
          description: `**${item.source}**${item.pubDate ? ` · ${new Date(item.pubDate).toUTCString()}` : ""}${
            item.keywords && item.keywords.length > 0 ? `\n${item.keywords.map((k) => `\`${k}\``).join(" ")}` : ""
          }`,
          color: riskGuess(item.title) === "critical" ? 0xf43f5e : riskGuess(item.title) === "elevated" ? 0xf59e0b : 0x38bdf8,
          footer: { text: `FBMIE Threat Wire · ${item.source}` },
          ...(item.pubDate ? { timestamp: item.pubDate } : {}),
        })),
      },
    };
  }

  // Slack incoming webhooks (hooks.slack.com/services/…)
  if (lower.includes("hooks.slack.com")) {
    return {
      kind: "slack",
      body: {
        text: `${title}\n${summary}`,
        attachments: items.slice(0, 10).map((item) => ({
          color: riskGuess(item.title) === "critical" ? "#f43f5e" : "#f59e0b",
          title: item.title.slice(0, 150),
          title_link: item.link,
          text: `${item.source}${item.keywords?.length ? ` · ${item.keywords.join(", ")}` : ""}`,
          footer: "FBMIE Threat Wire",
          ts: item.pubDate ? Math.floor(new Date(item.pubDate).getTime() / 1000) : undefined,
        })),
      },
    };
  }

  // Generic JSON receiver (IFTTT / Make / Zapier / custom)
  return {
    kind: "generic",
    body: {
      app: "FBMIE",
      event: "crypto_hacking_news",
      test,
      title,
      generatedAt: new Date().toISOString(),
      count: items.length,
      text: summary,
      items: items.map((item) => ({
        title: item.title,
        link: item.link,
        source: item.source,
        pubDate: item.pubDate,
        keywords: item.keywords ?? [],
      })),
    },
  };
}

interface FetchOutcome {
  ok: boolean;
  status: number;
  latencyMs: number;
  bodySnippet: string;
  json?: unknown;
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<FetchOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await serverFetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "FBMIE-ThreatWire/1.0",
        ...headers,
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return finish(res, started);
  } catch (err) {
    return networkFail(err, started);
  } finally {
    clearTimeout(timer);
  }
}

async function postForm(url: string, form: Record<string, string>): Promise<FetchOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await serverFetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "FBMIE-ThreatWire/1.0",
      },
      body: new URLSearchParams(form).toString(),
      cache: "no-store",
    });
    return finish(res, started);
  } catch (err) {
    return networkFail(err, started);
  } finally {
    clearTimeout(timer);
  }
}

async function getText(url: string): Promise<FetchOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await serverFetch(url, {
      method: "GET",
      signal: controller.signal,
      headers: { "User-Agent": "FBMIE-ThreatWire/1.0" },
      cache: "no-store",
    });
    return finish(res, started);
  } catch (err) {
    return networkFail(err, started);
  } finally {
    clearTimeout(timer);
  }
}

async function finish(res: Response, started: number): Promise<FetchOutcome> {
  const latencyMs = Date.now() - started;
  const text = await res.text().catch(() => "");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { ok: res.ok, status: res.status, latencyMs, bodySnippet: text.slice(0, 300), json };
}

function networkFail(err: unknown, started: number): FetchOutcome {
  return {
    ok: false,
    status: 0,
    latencyMs: Date.now() - started,
    bodySnippet: err instanceof Error ? err.message.slice(0, 300) : "request failed",
  };
}

export async function POST(req: NextRequest) {
  if (!rateLimitOk()) {
    return NextResponse.json({ error: "Rate limit exceeded — max 30 alert sends per minute." }, { status: 429 });
  }

  let body: SendBody;
  try {
    body = (await req.json()) as SendBody;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const channel = String(body?.channel ?? "").toLowerCase();
  const test = Boolean(body?.test);
  const subject = String(body?.subject ?? "").trim().slice(0, 180);

  const rawItems =
    Array.isArray(body?.items) && body.items.length > 0
      ? body.items
      : test
        ? [
            {
              title: "FBMIE test alert — channels are wired correctly",
              link: "https://github.com/sarakmacbook/fbmie",
              source: "FBMIE",
              pubDate: new Date().toISOString(),
              keywords: ["test"],
            },
          ]
        : [];
  const items = rawItems.map(sanitizeItem).filter((x): x is WireItemPayload => x !== null).slice(0, MAX_ITEMS);
  if (items.length === 0) {
    return NextResponse.json({ error: "Provide at least one valid item (title + https link)." }, { status: 400 });
  }

  /* ------------------------------ Telegram ------------------------------ */
  if (channel === "telegram") {
    const botToken = String(body?.telegram?.botToken ?? "").trim();
    const chatId = String(body?.telegram?.chatId ?? "").trim();
    if (!TELEGRAM_TOKEN_RE.test(botToken)) {
      return NextResponse.json({ error: "Invalid Telegram bot token format (expected like 123456789:AA…)." }, { status: 400 });
    }
    if (!TELEGRAM_CHAT_ID_RE.test(chatId)) {
      return NextResponse.json({ error: "Invalid chat id (numeric id, -100… for channels, or @channelname)." }, { status: 400 });
    }
    const text = buildTelegramText(subject, items, test);
    const outcome = await postJson(`${TELEGRAM_URL}/bot${botToken}/sendMessage`, {
      chat_id: chatId,
      text,
      disable_web_page_preview: false,
    });
    if (!outcome.ok) {
      const telegramError = outcome.json && typeof outcome.json === "object" && "description" in outcome.json
        ? String(outcome.json.description)
        : "";
      const chatNotFound = outcome.status === 400 && /chat not found/i.test(telegramError);
      const error = chatNotFound
        ? "Telegram could not find this chat. For a private chat, open your bot in Telegram and press Start, then enter your numeric user ID (not your @username). For a group or channel, add the bot and use that chat's ID; for a channel, make the bot an admin. Check that the token belongs to that bot and try again."
        : outcome.status === 0
          ? "Could not reach Telegram. Please try again later."
          : `Telegram rejected the send (HTTP ${outcome.status}). ${outcome.bodySnippet}`;
      return NextResponse.json(
        { ok: false, channel, upstreamStatus: outcome.status, error },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, channel, upstreamStatus: outcome.status, latencyMs: outcome.latencyMs });
  }

  /* ------------------------------- Webhook ------------------------------ */
  if (channel === "webhook") {
    const url = String(body?.webhook?.url ?? "").trim();
    const validation = validatePublicScrapeUrl(url);
    if (!validation.valid) {
      return NextResponse.json({ error: `Webhook URL rejected: ${validation.error}` }, { status: 400 });
    }
    const { kind, body: payload } = buildWebhookPayload(url, subject, items, test);
    const outcome = await postJson(url, payload);
    if (!outcome.ok) {
      return NextResponse.json(
        { ok: false, channel, webhookKind: kind, upstreamStatus: outcome.status, error: `Webhook delivery failed (HTTP ${outcome.status}). ${outcome.bodySnippet}` },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, channel, webhookKind: kind, upstreamStatus: outcome.status, latencyMs: outcome.latencyMs });
  }

  /* --------------------- WhatsApp via CallMeBot (free) ------------------ */
  if (channel === "whatsapp") {
    const phone = String(body?.whatsapp?.phone ?? "").replace(/[\s()-]/g, "");
    const apikey = String(body?.whatsapp?.apikey ?? "").trim();
    if (!PHONE_RE.test(phone)) {
      return NextResponse.json({ error: "WhatsApp phone must be E.164-ish digits (e.g. +15551234567)." }, { status: 400 });
    }
    if (!/^[0-9]{4,12}$/.test(apikey)) {
      return NextResponse.json({ error: "CallMeBot apikey is required (get it once via the CallMeBot WhatsApp bot — it is free)." }, { status: 400 });
    }
    const text = buildPlainText(subject, items, test, 1500); // CallMeBot truncates long texts
    const qs = `phone=${encodeURIComponent(phone)}&text=${encodeURIComponent(text)}&apikey=${encodeURIComponent(apikey)}`;
    const outcome = await getText(`https://api.callmebot.com/whatsapp.php?${qs}`);
    const bodyText = outcome.bodySnippet.toLowerCase();
    const bodySaysError = /error|invalid|not authorized|unknown/i.test(outcome.bodySnippet) && !/queued|received/i.test(outcome.bodySnippet);
    if (!outcome.ok || bodySaysError) {
      return NextResponse.json(
        { ok: false, channel, upstreamStatus: outcome.status, error: `CallMeBot WhatsApp relay failed. ${outcome.bodySnippet}` },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, channel, upstreamStatus: outcome.status, latencyMs: outcome.latencyMs, note: "Message queued — check your WhatsApp." });
  }

  /* ------------------------- SMS via TextBelt (free) --------------------- */
  if (channel === "sms") {
    const phone = String(body?.sms?.phone ?? "").replace(/[\s()-]/g, "");
    if (!E164_STRICT_RE.test(phone)) {
      return NextResponse.json({ error: "SMS phone must be E.164-ish digits (e.g. +15551234567)." }, { status: 400 });
    }
    const key = String(body?.sms?.key ?? "free").trim() || "free"; // 'free' = 1 SMS/day, US/CA
    const text = buildPlainText(subject, items, test, 800);
    const outcome = await postForm("https://textbelt.com/text", { phone, message: text, key });
    const json = outcome.json as { success?: boolean; quotaRemaining?: number; error?: string } | undefined;
    if (!outcome.ok || !json?.success) {
      const detail = json?.error ?? outcome.bodySnippet;
      return NextResponse.json(
        { ok: false, channel, upstreamStatus: outcome.status, error: `TextBelt SMS failed: ${detail}` },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, channel, upstreamStatus: outcome.status, latencyMs: outcome.latencyMs, quotaRemaining: json.quotaRemaining ?? null });
  }

  /* ------------------------ Email via Web3Forms (free) ------------------- */
  if (channel === "web3forms") {
    const accessKey = String(body?.web3forms?.accessKey ?? "").trim();
    if (!/^[a-f0-9-]{20,64}$/i.test(accessKey)) {
      return NextResponse.json({ error: "Web3Forms access key looks invalid (get a free key at web3forms.com)." }, { status: 400 });
    }
    const message = buildPlainText(subject, items, test, 6000);
    const outcome = await postJson("https://api.web3forms.com/submit", {
      access_key: accessKey,
      subject: test ? "FBMIE Threat Wire — TEST ALERT" : subject || "FBMIE Threat Wire — Crypto & Hacking Alert",
      from_name: "FBMIE Threat Wire",
      message,
    });
    const json = outcome.json as { success?: boolean; message?: string } | undefined;
    if (!outcome.ok || json?.success === false) {
      const detail = json?.message ?? outcome.bodySnippet;
      return NextResponse.json(
        { ok: false, channel, upstreamStatus: outcome.status, error: `Web3Forms email delivery failed: ${detail}` },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, channel, upstreamStatus: outcome.status, latencyMs: outcome.latencyMs });
  }

  return NextResponse.json(
    { error: "Unknown channel. Use 'telegram', 'webhook', 'whatsapp', 'sms' or 'web3forms'." },
    { status: 400 }
  );
}
