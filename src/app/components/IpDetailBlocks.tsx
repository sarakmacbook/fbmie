"use client";

import { MapPin } from "lucide-react";

export interface IpSecurityFields {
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

export interface GeoDetailFields extends IpSecurityFields {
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

export interface IpDetailData extends GeoDetailFields {
  ip: string | null;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  isp?: string;
  org?: string;
  asn?: string;
}

export function formatLocation(parts: Array<string | undefined>): string {
  const valid = parts.filter(Boolean);
  return valid.length > 0 ? valid.join(", ") : "Location unavailable";
}

export function formatOffset(utc?: string): string | undefined {
  if (!utc) return undefined;
  const m = /^([+-])(\d{2})(\d{2})$/.exec(utc.trim());
  return m ? `UTC${m[1]}${m[2]}:${m[3]}` : utc;
}

export function formatCurrentTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? d.toUTCString().replace("GMT", "UTC") : iso;
}

export function SecFlag({ label, active }: { label: string; active?: boolean }) {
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

interface IpDetailBlocksProps {
  data: IpDetailData | null | undefined;
  /** Replaces the location line (e.g. for loopback / private-range addresses). */
  note?: React.ReactNode;
}

/**
 * Shared max-detail IP view: address + location, geography, and network &
 * security posture. Rendered as a fragment so callers can add their own blocks
 * to the surrounding grid.
 */
export function IpDetailBlocks({ data, note }: IpDetailBlocksProps) {
  const lat = data?.latitude;
  const lon = data?.longitude;
  const hasCoords = typeof lat === "number" && typeof lon === "number";
  const mapsUrl = hasCoords ? `https://www.google.com/maps?q=${lat},${lon}` : null;
  const utcOffset = formatOffset(data?.utcOffset);
  const currentTime = formatCurrentTime(data?.currentTime);
  const flag = data?.flagEmoji ?? "";
  const secKnown =
    data?.isVpn !== undefined ||
    data?.isProxy !== undefined ||
    data?.isTor !== undefined ||
    data?.isHosting !== undefined ||
    data?.isMobile !== undefined ||
    data?.isDatacenter !== undefined;
  const clean = data
    ? !data.isVpn && !data.isProxy && !data.isTor && !data.isHosting && !data.isDatacenter
    : false;

  return (
    <>
      {/* Block 1: IP + location + coords */}
      <div className="space-y-2">
        <div className="font-mono text-2xl font-bold tracking-tight text-slate-50 tabular-nums break-all">
          {flag ? <span className="mr-1.5 align-middle text-xl">{flag}</span> : null}
          {data?.ip || "Unavailable"}
        </div>
        <div className="flex items-start gap-1.5 text-xs text-slate-300">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span>
            {note ??
              formatLocation([data?.city, data?.region, data?.country || data?.countryCode])}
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
        {data?.enrichSources && data.enrichSources.length > 0 && (
          <div className="font-mono text-[9px] uppercase tracking-wide text-slate-500">
            enriched via {data.enrichSources.join(" · ")}
          </div>
        )}
      </div>

      {/* Block 2: Geo details */}
      <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
        <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">Geography</div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Country</dt><dd className="text-right text-slate-200">{data?.country ?? "—"}{data?.countryCode ? ` (${data.countryCode})` : ""}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Region</dt><dd className="text-right text-slate-200">{data?.region ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">City</dt><dd className="text-right text-slate-200">{data?.city ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Postal</dt><dd className="text-right text-slate-200">{data?.postal ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Capital</dt><dd className="text-right text-slate-200">{data?.capital ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Timezone</dt><dd className="text-right text-slate-200">{data?.timezone ?? "—"}{utcOffset ? ` · ${utcOffset}` : ""}</dd></div>
        {currentTime && <div className="flex justify-between gap-2"><dt className="text-slate-500">Local time</dt><dd className="text-right text-slate-200">{currentTime}</dd></div>}
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Calling code</dt><dd className="text-right text-slate-200">{data?.callingCode ? `+${data.callingCode}` : "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Languages</dt><dd className="text-right text-slate-200">{data?.languages?.join(", ") ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">EU member</dt><dd className="text-right text-slate-200">{data?.isEu === undefined ? "—" : data.isEu ? "Yes" : "No"}</dd></div>
      </dl>

      {/* Block 3: Network + security posture */}
      <dl className="space-y-1 rounded-lg border border-white/5 bg-[#0B1017] p-2.5 text-[11px]">
        <div className="mb-1 font-mono text-[9px] font-semibold uppercase tracking-wider text-slate-500">Network &amp; Security</div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">ISP</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={data?.isp ?? ""}>{data?.isp ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Organization</dt><dd className="max-w-[60%] truncate text-right text-slate-200" title={data?.org ?? ""}>{data?.org ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">ASN</dt><dd className="text-right font-mono text-sky-300">{data?.asn ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">IP type</dt><dd className="text-right text-slate-200">{data?.companyType ?? (data?.ip?.includes(":") ? "IPv6" : data?.ip ? "IPv4" : "—")}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Domain</dt><dd className="max-w-[60%] truncate text-right font-mono text-slate-200" title={data?.domain ?? ""}>{data?.domain ?? "—"}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-slate-500">Reverse DNS</dt><dd className="max-w-[60%] truncate text-right font-mono text-slate-200" title={data?.reverseDns ?? ""}>{data?.reverseDns ?? "—"}</dd></div>
        {secKnown ? (
          <div className="flex flex-wrap gap-1 border-t border-white/5 pt-1.5">
            <SecFlag label="VPN" active={data?.isVpn} />
            <SecFlag label="Proxy" active={data?.isProxy} />
            <SecFlag label="Tor" active={data?.isTor} />
            <SecFlag label="Datacenter" active={data?.isDatacenter} />
            <SecFlag label="Hosting" active={data?.isHosting} />
            <SecFlag label="Mobile" active={data?.isMobile} />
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
    </>
  );
}
