/**
 * FBMIE — Address import engine for Excel / CSV / TXT case ingestion.
 *
 * Pipeline:
 *   1. Parse the raw text into rows/cells (CSV/TSV) or accept pre-parsed
 *      rows (from the .xlsx reader in ./xlsx).
 *   2. Detect a header row (address / wallet / chain / label columns).
 *      - Header found  → strict column mode: extract validated addresses from
 *        the address column only, carry chain/label metadata along.
 *      - No header     → free-text mode: scan every cell/token with
 *        multi-chain regexes, then validate each candidate.
 *   3. Validate every candidate with the same `detectAddress` validator the
 *      screening engine uses, and de-duplicate case-insensitively.
 */

import { detectAddress, normalizeForLookup } from "./chains";
import { ChainId } from "./types";

export interface ImportedAddress {
  address: string; // normalized display form
  chain: ChainId | "evm" | "multi" | "unknown";
  format: string;
  label?: string;
  chainHint?: string;
  source?: string;
}

/** Broad multi-chain extraction patterns (candidates are re-validated later). */
const ADDRESS_REGEXES: RegExp[] = [
  /(?<![0-9a-fA-F])0x[a-fA-F0-9]{40}(?![0-9a-fA-F])/g, // EVM (exactly 40 hex)
  /\bbc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{25,87}\b/gi, // Bitcoin Bech32/Taproot
  /\bltc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{25,87}\b/gi, // Litecoin Bech32
  /(?<![A-Za-z0-9])T[1-9A-HJ-NP-Za-km-z]{33}(?![A-Za-z0-9])/g, // TRON
  /(?<![A-Za-z0-9])[13][1-9A-HJ-NP-Za-km-z]{25,34}(?![A-Za-z0-9])/g, // Bitcoin legacy/P2SH
  /(?<![A-Za-z0-9])[LM][1-9A-HJ-NP-Za-km-z]{26,33}(?![A-Za-z0-9])/g, // Litecoin legacy
  /(?<![A-Za-z0-9])r[1-9A-HJ-NP-Za-km-z]{24,34}(?![A-Za-z0-9])/g, // XRP
  /(?<![A-Za-z0-9])X[1-9A-HJ-NP-Za-km-z]{33}(?![A-Za-z0-9])/g, // Dash
  /(?<![A-Za-z0-9])[48][0-9AB][1-9A-HJ-NP-Za-km-z]{93}(?![A-Za-z0-9])/g, // Monero
  /(?<![A-Za-z0-9])(?:t1|t3)[1-9A-HJ-NP-Za-km-z]{33}(?![A-Za-z0-9])/g, // Zcash
  /(?<![A-Za-z0-9])D[5-9A-HJ-NP-Za-km-z]{32,33}(?![A-Za-z0-9])/g, // Dogecoin
  /(?<![A-Za-z0-9])bitcoincash:[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{30,60}(?![A-Za-z0-9])/gi, // BCH CashAddr
  /(?<![A-Za-z0-9_-])(?:EQ|UQ)[A-Za-z0-9_-]{46}(?![A-Za-z0-9_-])/g, // TON
  /(?<![A-Za-z0-9])[1-9A-HJ-NP-Za-km-z]{33,44}(?![A-Za-z0-9])/g, // Solana (validated)
];

const ADDRESS_HEADER_ALIASES = [
  "address", "wallet", "walletaddress", "wallet_address", "addr", "account",
  "recipient", "receiver", "destination", "destinationaddress", "to", "from",
  "depositaddress", "payoutaddress", "attacker", "attackeraddress", "suspect",
];

const CHAIN_HEADER_ALIASES = [
  "chain", "network", "blockchain", "coin", "currency", "asset", "chainid", "ledger",
];

const LABEL_HEADER_ALIASES = [
  "label", "entity", "name", "case", "casename", "case_name", "caseid", "case_id",
  "note", "notes", "comment", "comments", "tag", "actor", "owner", "attribution",
  "group", "campaign", "threat", "description", "id", "ref", "reference",
];

const SOURCE_HEADER_ALIASES = ["source", "sourceurl", "source_url", "url", "link", "evidence", "report"];

function normalizeHeaderCell(cell: string): string {
  return cell.toLowerCase().replace(/[^a-z0-9_]/g, "");
}

function findColumn(header: string[], aliases: string[]): number {
  for (let i = 0; i < header.length; i++) {
    if (aliases.includes(normalizeHeaderCell(header[i] ?? ""))) return i;
  }
  return -1;
}

/** Minimal CSV/TSV parser supporting quoted fields and "" escapes. */
export function parseDelimitedText(text: string): string[][] {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  let delimiter: string | null = null;

  // Decide delimiter from the first non-empty line
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const candidates: Array<[string, number]> = [
      ["\t", (line.match(/\t/g) || []).length],
      [";", (line.match(/;/g) || []).length],
      [",", (line.match(/,/g) || []).length],
    ];
    candidates.sort((a, b) => b[1] - a[1]);
    delimiter = candidates[0][1] > 0 ? candidates[0][0] : null;
    break;
  }

  if (!delimiter) {
    // No delimiters: one cell per line (free-text mode)
    return text
      .split(/\r?\n/)
      .map((l) => [l.trim()])
      .filter((r) => r[0].length > 0);
  }

  const pushRow = () => {
    row.push(field);
    rows.push(row);
    field = "";
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === delimiter) {
      row.push(field);
      field = "";
      continue;
    }
    if (ch === "\n") {
      pushRow();
      continue;
    }
    if (ch === "\r") continue;
    field += ch;
  }
  // Flush trailing field/row
  if (field.length > 0 || row.length > 0) pushRow();

  return rows.filter((r) => r.some((c) => c.trim().length > 0));
}

function looksLikeRealBase58Address(candidate: string): boolean {
  const hasDigit = /\d/.test(candidate);
  const hasUpper = /[A-Z]/.test(candidate);
  const hasLower = /[a-z]/.test(candidate);
  return hasDigit && hasUpper && hasLower;
}

/** Extract & validate every wallet candidate inside a free-text blob. */
export function extractAddressesFromText(text: string): string[] {
  const found = new Set<string>();
  for (const regex of ADDRESS_REGEXES) {
    regex.lastIndex = 0;
    const matches = text.match(regex);
    if (!matches) continue;
    for (const raw of matches) {
      const candidate = raw.trim();
      const det = detectAddress(candidate);
      if (!det.valid) continue;
      // Extra hygiene for loose long base58 (Solana) captures to avoid
      // swallowing lowercase dictionary runs in prose.
      if (det.primaryChain === "solana" && !looksLikeRealBase58Address(candidate)) continue;
      found.add(det.normalized || candidate);
    }
  }
  return Array.from(found);
}

function candidateToEntry(candidate: string, label?: string, chainHint?: string, source?: string): ImportedAddress | null {
  const det = detectAddress(candidate.trim());
  if (!det.valid) return null;
  if (det.primaryChain === "solana" && !looksLikeRealBase58Address(candidate.trim())) return null;
  return {
    address: det.normalized || candidate.trim(),
    chain: det.primaryChain,
    format: det.format,
    label: label?.trim() || undefined,
    chainHint: chainHint?.trim() || undefined,
    source: source?.trim() || undefined,
  };
}

export interface ParseImportOptions {
  sourceFile?: string;
  /** Hard cap on returned entries (default 500). */
  maxEntries?: number;
}

/**
 * Parse arbitrary raw text (CSV/TSV/TXT dump) into validated address entries.
 */
export function parseAddressImport(text: string, options: ParseImportOptions = {}): ImportedAddress[] {
  const rows = parseDelimitedText(text);
  return parseAddressRows(rows, options);
}

/**
 * Parse pre-gridded rows (from CSV or the .xlsx reader) into validated
 * address entries. Shared by the text and Excel import paths.
 */
export function parseAddressRows(rows: string[][], options: ParseImportOptions = {}): ImportedAddress[] {
  const maxEntries = options.maxEntries ?? 500;
  const sourceFile = options.sourceFile;
  const out: ImportedAddress[] = [];
  const seen = new Set<string>();

  const push = (candidate: string, label?: string, chainHint?: string, src?: string) => {
    if (out.length >= maxEntries) return;
    const entry = candidateToEntry(candidate, label, chainHint, src ?? sourceFile);
    if (!entry) return;
    const key = normalizeForLookup(entry.address);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };

  if (rows.length === 0) return out;

  // Look for a header row within the first 5 lines/rows
  for (let headerIdx = 0; headerIdx < Math.min(rows.length, 5); headerIdx++) {
    const header = rows[headerIdx].map((c) => String(c ?? ""));
    const addrCol = findColumn(header, ADDRESS_HEADER_ALIASES);
    if (addrCol === -1) continue;

    const chainCol = findColumn(header, CHAIN_HEADER_ALIASES);
    const labelCol = findColumn(header, LABEL_HEADER_ALIASES);
    const srcCol = findColumn(header, SOURCE_HEADER_ALIASES);

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const cells = rows[r].map((c) => String(c ?? "").trim());
      const addrCell = cells[addrCol] ?? "";
      const label = labelCol !== -1 ? cells[labelCol] : undefined;
      const chainHint = chainCol !== -1 ? cells[chainCol] : undefined;
      const src = srcCol !== -1 ? cells[srcCol] : undefined;

      // The address cell might hold a raw address or a blob containing one
      const direct = candidateToEntry(addrCell, label, chainHint, src);
      if (direct) {
        push(direct.address, label, chainHint, src);
      } else {
        for (const found of extractAddressesFromText(addrCell)) {
          push(found, label, chainHint, src);
        }
      }
      // Also sweep every other cell in the row: an investigator's spreadsheet
      // often references additional wallets in evidence/notes columns.
      for (let j = 0; j < cells.length; j++) {
        if (j === addrCol) continue;
        const extra = cells[j];
        if (!extra || extra.length < 20) continue;
        for (const found of extractAddressesFromText(extra)) {
          push(found, label, chainHint, src);
        }
      }
    }
    return out; // header mode handled — done
  }

  // Free-text mode: scan every cell
  for (const row of rows) {
    for (const cell of row) {
      const value = String(cell ?? "").trim();
      if (!value) continue;
      // Fast path: the whole cell is an address
      if (candidateToEntry(value)) {
        push(value);
        continue;
      }
      for (const found of extractAddressesFromText(value)) {
        push(found);
      }
      if (out.length >= maxEntries) return out;
    }
  }

  return out;
}
