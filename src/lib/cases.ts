/**
 * FBMIE — Case records & cross-case Hub Detection.
 *
 * Cases are screening targets imported from Excel/CSV/TXT or pasted directly.
 * Hubs are single addresses linked to ≥ N investigated cases (via 1-hop
 * counterparty graphs or related addresses in findings) — i.e. the small
 * set of "collector" / "hub" wallets that many flagged cases all connect to.
 */

import { normalizeForLookup } from "./chains";
import { BatchItemSummary, RiskSeverity } from "./types";

export type CaseStatus = "pending" | "screened" | "error";

export interface CaseRecord {
  id: string;
  address: string;
  chain: string;
  label?: string;
  source?: string;
  importedAt: string;
  status: CaseStatus;
  riskScore?: number;
  riskTier?: string;
  flags: string[]; // OFAC, UN/EU/UK, RANSOM, MIXER, DARKNET, LAUNDERING
  topFinding?: string;
  findingsCount?: number;
  primaryChain?: string;
  screenedAt?: string;
  error?: string;
}

export interface HubAggregate {
  /** Display form of the hub address */
  address: string;
  /** Normalized lookup key */
  key: string;
  /** Distinct screened case addresses linked to this hub */
  linkedCases: number;
  linkedCaseAddresses: string[]; // up to 12 for display
  chains: string[];
  /** Highest risk tag observed on this hub from 1-hop intel/findings */
  risk: RiskSeverity | "clean";
  label?: string;
  categories: string[];
  totalTx: number;
  totalValueNative: number;
  symbol: string;
  inbound: number;
  outbound: number;
  /** True when the hub address is itself another case in the set */
  isCase: boolean;
}

const SEVERITY_RANK: Record<string, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
  clean: -1,
};

export const CASES_STORAGE_KEY = "fbmie_cases_v1";
export const MAX_CASES = 500;

export function flagSummaryOf(item: BatchItemSummary): string[] {
  const flags: string[] = [];
  if (item.ofacHit) flags.push("OFAC");
  if (item.unEuHit) flags.push("UN/EU/UK");
  if (item.ransomwareHit) flags.push("RANSOM");
  if (item.mixerHit) flags.push("MIXER");
  if (item.darknetHit) flags.push("DARKNET");
  if (item.launderingDetected) flags.push("LAUNDERING");
  return flags;
}

interface HubAccumulator {
  address: string;
  key: string;
  cases: Set<string>;
  chains: Set<string>;
  risk: RiskSeverity | "clean";
  label?: string;
  categories: Set<string>;
  totalTx: number;
  totalValueNative: number;
  symbol: string;
  inbound: number;
  outbound: number;
  isCase: boolean;
}

/**
 * Build the hub table from a batch screening run. Requires reports to be
 * embedded in the batch items (the /api/batch route includes them) — call
 * with deepScan enabled to populate 1-hop counterparty graphs.
 *
 * @param caseAddresses addresses of all cases in the current set — used to
 *        flag hubs that are themselves investigated cases ("inter-case link").
 */
export function computeHubs(
  results: BatchItemSummary[],
  caseAddresses: string[]
): HubAggregate[] {
  const caseKeys = new Set(caseAddresses.map((a) => normalizeForLookup(a)));
  const hubs = new Map<string, HubAccumulator>();

  const getOrCreate = (addr: string): HubAccumulator | null => {
    const key = normalizeForLookup(addr);
    if (!key || !addr || addr.includes(" ")) return null;
    let hub = hubs.get(key);
    if (!hub) {
      hub = {
        address: addr.trim(),
        key,
        cases: new Set<string>(),
        chains: new Set<string>(),
        risk: "clean",
        categories: new Set<string>(),
        totalTx: 0,
        totalValueNative: 0,
        symbol: "",
        inbound: 0,
        outbound: 0,
        isCase: caseKeys.has(key),
      };
      hubs.set(key, hub);
    }
    return hub;
  };

  const bumpRisk = (hub: HubAccumulator, risk: RiskSeverity | "clean") => {
    if ((SEVERITY_RANK[risk] ?? -1) > (SEVERITY_RANK[hub.risk] ?? -1)) {
      hub.risk = risk;
    }
  };

  for (const item of results) {
    const report = item.report;
    if (!report) continue;
    const sourceCase = normalizeForLookup(item.address);

    // 1. 1-hop counterparty graph (richest signal)
    for (const cp of report.counterparties ?? []) {
      const hub = getOrCreate(cp.address);
      if (!hub || hub.key === sourceCase) continue; // skip self
      hub.cases.add(sourceCase);
      hub.totalTx += cp.txCount || 0;
      hub.totalValueNative += cp.totalValueNative || 0;
      if (!hub.symbol && cp.symbol) hub.symbol = cp.symbol;
      hub.chains.add(cp.chain);
      if (cp.direction === "inbound") hub.inbound += 1;
      else if (cp.direction === "outbound") hub.outbound += 1;
      else {
        hub.inbound += 1;
        hub.outbound += 1;
      }
      if (cp.category) hub.categories.add(cp.category);
      if (cp.risk && cp.risk !== "clean") bumpRisk(hub, cp.risk as RiskSeverity);
      if (!hub.label && cp.label) hub.label = cp.label;
    }

    // 2. Related addresses cited by findings (sanctions hits, oracle, taint)
    for (const f of report.findings ?? []) {
      if (!f.relatedAddress) continue;
      const hub = getOrCreate(f.relatedAddress);
      if (!hub || hub.key === sourceCase) continue;
      hub.cases.add(sourceCase);
      hub.categories.add(f.category);
      if (f.chain) hub.chains.add(f.chain);
      bumpRisk(hub, f.severity);
      if (!hub.label) hub.label = f.title?.slice(0, 140);
    }
  }

  return Array.from(hubs.values())
    .map((h) => ({
      address: h.address,
      key: h.key,
      linkedCases: h.cases.size,
      linkedCaseAddresses: Array.from(h.cases).slice(0, 12),
      chains: Array.from(h.chains),
      risk: h.risk,
      label: h.label,
      categories: Array.from(h.categories),
      totalTx: h.totalTx,
      totalValueNative: h.totalValueNative,
      symbol: h.symbol,
      inbound: h.inbound,
      outbound: h.outbound,
      isCase: h.isCase,
    }))
    .sort((a, b) => {
      if (b.linkedCases !== a.linkedCases) return b.linkedCases - a.linkedCases;
      const rankDiff = (SEVERITY_RANK[b.risk] ?? -1) - (SEVERITY_RANK[a.risk] ?? -1);
      if (rankDiff !== 0) return rankDiff;
      return b.totalValueNative - a.totalValueNative;
    });
}

export function maskEmbeddedAddress(address: string, keep = 10): string {
  if (!address) return "";
  if (address.length <= keep * 2) return address;
  return `${address.slice(0, keep)}…${address.slice(-6)}`;
}
