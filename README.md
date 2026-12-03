# FBMIE — Forensic Blockchain Multi-Chain Intelligence Engine

Zero-account, zero-API-key cross-chain cryptocurrency wallet sanctions, ransomware, mixer, darknet, and laundering pattern screener built with **Next.js (App Router)**, **TypeScript**, and **Tailwind CSS**, designed for one-click deployment on **Vercel**.

## Capabilities

- **Cross-Chain Auto-Detection**: Screens EVM (`Ethereum`, `Base`, `Arbitrum`, `OP Mainnet`, `Polygon`, `BNB Smart Chain`, `Avalanche`), `Bitcoin`, `TRON (TRX / USDT-TRC20)`, `Solana`, `Litecoin`, `XRP Ledger`, `Bitcoin Cash`, `Dash`, `Zcash`, `Monero`, `Dogecoin`, and `TON`.
- **Multi-Regime Sanctions Screening**:
  - **US OFAC SDN** (18 digital currency assets synced from `0xB10C/ofac-sanctioned-digital-currency-addresses` + live daily GitHub raw refresh)
  - **Chainalysis On-Chain Sanctions Oracle** (`isSanctioned(address)` live `eth_call` across Ethereum, Arbitrum, Optimism, Polygon, BSC, and Avalanche — aggregates US OFAC, EU, and UN lists with zero API key)
  - **EU Consolidated Financial Sanctions (FSF)**, **UNSCR 1718 / DPRK Lazarus**, **UK FCDO Sanctions List**, **Israel NBCTF**, and **US FBI Lazarus Group** via bundled verified records + live OpenSanctions public bulk datasets
- **Ransomware, Mixers, Darknet & Exploit Intelligence**:
  - OpenSanctions **Ransomwhere** (11,000+ wallets), **Conti** (`cablej/conti-payments`), **LockBit** (`elliott-diy/LockBit-Wallet-Tracker`), WannaCry, DarkSide, SamSam, Locky
  - Mixers & privacy pools: Tornado Cash, Railgun, Sinbad.io, Blender.io
  - Darknet & sanctioned illicit services: Hydra Market, Garantex, Suex OTC, Chatex, Silk Road, Xinbi
  - Community drainers & phishing: **MyEtherWallet Darklist**, **ScamSniffer Blacklist**, **Etherscan Labels**, and live **GoPlus Address Security API** (16 real-time threat flags)
- **Live On-Chain Telemetry & 8 Laundering Pattern Heuristics**:
  - Queries zero-key public explorers (`Mempool.space`, `Blockstream`, `Litecoinspace`, `Blockscout v2`, `PublicNode RPCs`, `TronScan`, `Solana Mainnet RPC`, `XRPScan`)
  - Detects 1-hop tainted counterparties, rapid pass-through layering sweeps, UTXO peel chains, smurfing/fan-out structuring, fixed-denomination/CoinJoin mixer fingerprints, fresh burner wallet velocity, cross-chain bridge hopping, and dust poisoning
  - Interactive 1-Hop SVG Counterparty Flow Graph with click-to-pivot investigation
- **Batch Screening (up to 25 wallets)** with CSV & JSON export — now with direct **Excel (.xlsx) / CSV import**
- **Case Intake & Watchlists (Cases & Watchlists tab)**: import hundreds of wallets from Excel workbooks (auto-detects `address · chain · label` columns, scans every sheet/cell), batch-screen the whole set, and run **Hub Detection** to surface the small number of collector/infrastructure addresses linked to many flagged cases
- **One-click OSINT pivots & local watchlists everywhere**: every finding, batch row, intel record, case and hub carries exact-phrase **Search on X** / **Search on Google** links plus **Send to Hacker** / **Send to Suspicious** buttons — stored locally in the browser and exportable as CSV/JSON dossiers
- **Threat Wire (Threat Wire tab)**: breaking crypto & hacking news — hacks, exploits, ransomware, sanctions, drainers, exchange breaches — aggregated server-side from free, zero-key public RSS/Atom feeds (Rekt, The Hacker News, BleepingComputer, Krebs, CoinDesk, Cointelegraph, Decrypt, The Block, CryptoSlate), normalized, keyword-tagged and risk-scored (critical / elevated), with per-item risk filters and **free push alerts** to **Telegram** (your own Bot API bot), **Discord/Slack/generic HTTPS webhooks**, **email** (mailto: or free Web3Forms relay), or **WhatsApp/phone** (CallMeBot free key, wa.me deep link, or TextBelt free 1-SMS/day US/CA). Alert credentials are stored only in your browser; delivery is relayed server-side via `POST /api/news-alerts/send`; auto-notify pushes only NEW critical items (5-minute client poll while the tab is open).
- **Max-Detail Client IP Card**: the Proxy & IP tab now shows your IP's geography (flag, postal code, coordinates + Google Maps link, capital, calling code, languages, EU membership, local time & UTC offset), network & security posture (ISP, org, ASN, IP type, hosting domain, reverse DNS, VPN/proxy/Tor/datacenter/hosting/mobile flags via zero-key providers), plus a zero-network browser fingerprint block (browser/OS, platform, languages, screen, CPU cores, connection effective type, online status).
- **Check Any IP or Hostname** (Proxy & IP tab): look up any *other* IPv4/IPv6 address — or paste a hostname / URL, which is first converted to its DNS **A / AAAA** records (Google & Cloudflare DNS-over-HTTPS, system resolver fallback) with click-to-inspect for every resolved address. The selected address gets the same max-detail treatment (geography, ISP/ASN, VPN/proxy/Tor/hosting flags, reverse DNS + FCrDNS check), a private/reserved-range classifier, one-click AbuseIPDB / VirusTotal / Shodan / ipinfo / X / Google pivots, and JSON copy. Local and internal hostnames are blocked and the target address is never contacted directly.
- **Universal Free API / Public Site Wallet Scraper** (`/api/scrape`) with strict SSRF guards — paste any public HTTPS JSON, CSV, TXT, or HTML endpoint to extract multi-chain wallet addresses and cross-screen them immediately
- **Zero-Auth Public REST API**: `GET/POST /api/screen`, `POST /api/batch`, `POST /api/scrape`, `GET /api/feeds`, `GET /api/index`, `GET /api/ip-check` (+ `?mode=lookup&target=<IP_OR_HOSTNAME>`), `GET /api/news-alerts`, `POST /api/news-alerts/send`

## Local Development

```bash
npm install
npm run sync-intel   # Refreshes src/data/synced-intel.json from live GitHub threat feeds
npm run dev          # Starts on http://localhost:3000
```

## Deploy on Vercel

Zero environment variables or database setup required — works immediately out of the box on Vercel Hobby or Pro plans:

```bash
npm run build
```

Connect the repository in Vercel (framework preset `Next.js`). `vercel.json` automatically configures `maxDuration: 30` for `/api/**` routes.
