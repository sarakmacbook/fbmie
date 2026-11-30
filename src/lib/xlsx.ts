/**
 * FBMIE — Minimal dependency-free .xlsx (OOXML) reader.
 *
 * Reads modern Excel workbooks entirely in the browser/Node without SheetJS:
 *   - walks the ZIP container (local headers + central directory),
 *   - inflates `deflate` entries with the native DecompressionStream API,
 *   - parses sharedStrings.xml (shared strings + inline strings),
 *   - parses every worksheet and emits a dense cell grid.
 *
 * Legacy binary .xls files are NOT supported — re-save as .xlsx (or CSV).
 * Only the tiny XML subset Excel actually emits is parsed.
 */

export interface XlsxReadResult {
  /** All rows across all worksheets, in document order. */
  rows: string[][];
  sheetCount: number;
  cellCount: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

interface ZipEntry {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function findEndOfCentralDirectory(view: DataView): number {
  const min = Math.max(0, view.byteLength - 66_000); // EOCD is ≤ 64KB + 22 bytes
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) return i;
  }
  throw new Error("Not a valid .xlsx file (end-of-central-directory record not found). Re-save the workbook as .xlsx.");
}

function readZipEntries(buffer: ArrayBuffer): ZipEntry[] {
  const view = new DataView(buffer);
  const decoder = new TextDecoder();
  const eocd = findEndOfCentralDirectory(view);
  const entryCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  const entries: ZipEntry[] = [];
  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
      throw new Error("Corrupt .xlsx: unexpected central directory signature.");
    }
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength));
    entries.push({ name, compressionMethod, compressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  // Native decompression of raw DEFLATE (ZIP method 8) via streaming writer/reader.
  const ds = new DecompressionStream("deflate-raw");
  const writer = ds.writable.getWriter();
  const writePromise = (async () => {
    await writer.write(bytes as BufferSource);
    await writer.close();
  })();
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function readEntryBytes(buffer: ArrayBuffer, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(buffer);
  if (view.getUint32(entry.localHeaderOffset, true) !== LOCAL_SIGNATURE) {
    throw new Error(`Corrupt .xlsx: local header mismatch for ${entry.name}.`);
  }
  const nameLength = view.getUint16(entry.localHeaderOffset + 26, true);
  const extraLength = view.getUint16(entry.localHeaderOffset + 28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLength + extraLength;
  const raw = new Uint8Array(buffer, dataStart, entry.compressedSize);
  if (entry.compressionMethod === 0) return raw.slice(); // stored
  if (entry.compressionMethod === 8) return inflateRaw(raw);
  throw new Error(`Unsupported compression method ${entry.compressionMethod} in ${entry.name}. Re-save as .xlsx or CSV.`);
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function safeFromCodePoint(cp: number): string {
  try {
    return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  } catch {
    return "";
  }
}

/** Extract the concatenated text of every <t> inside an XML fragment. */
function collectTextNodes(fragment: string): string {
  let out = "";
  const re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(fragment)) !== null) {
    out += m[1];
  }
  return unescapeXml(out);
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    strings.push(collectTextNodes(m[1]));
  }
  return strings;
}

function columnIndexFromCellRef(ref: string): number {
  // "BC12" → 54  (letters only)
  const letters = /^[A-Za-z]+/.exec(ref)?.[0] ?? "A";
  let col = 0;
  for (const ch of letters.toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return col - 1;
}

function parseWorksheet(xml: string, sharedStrings: string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRe.exec(xml)) !== null) {
    const body = rowMatch[1];
    const cells: string[] = [];
    const cellRe = /<c(?:\s[^>]*)?>([\s\S]*?)<\/c>|<c(?:\s[^>]*)?\/>/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRe.exec(body)) !== null) {
      // Grab the raw <c ...> opening tag to read r= and t= attributes
      const rawCell = cellMatch[0];
      const openTag = /^<c([^>]*)>/i.exec(rawCell.replace(/\s+/g, " "))?.[1] ?? "";
      const ref = /\br="([^"]+)"/.exec(openTag)?.[1] ?? "";
      const type = (/\bt="([^"]+)"/.exec(openTag)?.[1] ?? "n").toLowerCase();
      const colIdx = ref ? columnIndexFromCellRef(ref) : cells.length;
      const inner = cellMatch[1] ?? "";

      let value = "";
      if (type === "inlinestr") {
        value = collectTextNodes(inner);
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
        if (type === "s") {
          const idx = parseInt(v, 10);
          value = Number.isFinite(idx) ? sharedStrings[idx] ?? "" : "";
        } else if (type === "b") {
          value = v === "1" ? "TRUE" : "FALSE";
        } else {
          value = unescapeXml(v);
        }
      }

      while (cells.length < colIdx) cells.push("");
      cells[colIdx] = value;
    }

    if (cells.some((c) => String(c ?? "").trim().length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

/**
 * Read an .xlsx workbook into a flat grid of rows (strings only).
 * Throws a descriptive Error for legacy .xls / corrupt files.
 */
export async function readXlsxRows(buffer: ArrayBuffer): Promise<XlsxReadResult> {
  if (buffer.byteLength < 64) {
    throw new Error("The file is too small to be a valid .xlsx workbook.");
  }
  const entries = readZipEntries(buffer);
  const textDecoder = new TextDecoder();

  // Shared strings (optional but virtually always present)
  const sharedEntry = entries.find((e) => e.name.toLowerCase() === "xl/sharedstrings.xml");
  const sharedStrings = sharedEntry
    ? parseSharedStrings(textDecoder.decode(await readEntryBytes(buffer, sharedEntry)))
    : [];

  // All worksheets in stable order
  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet[^/]*\.xml$/i.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  if (sheetEntries.length === 0) {
    throw new Error("No worksheets found. If this is a legacy .xls file, re-save it as .xlsx first.");
  }

  const rows: string[][] = [];
  let cellCount = 0;
  for (const sheet of sheetEntries) {
    const xml = textDecoder.decode(await readEntryBytes(buffer, sheet));
    const sheetRows = parseWorksheet(xml, sharedStrings);
    for (const row of sheetRows) {
      cellCount += row.filter((c) => String(c ?? "").trim().length > 0).length;
      rows.push(row);
    }
  }

  return { rows, sheetCount: sheetEntries.length, cellCount };
}
