// Reads .xlsx and .csv files in the browser. The file itself never leaves the person's device.

const utf8 = new TextDecoder();

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** An .xlsx file is a zip of XML files. Returns a reader for the entries inside. */
function unzip(buffer) {
  const v = new DataView(buffer), all = new Uint8Array(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('This is not a readable .xlsx file. If it is an older .xls file or has a password, save it as a normal .xlsx first.');
  const files = new Map();
  let p = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    const nameLength = v.getUint16(p + 28, true);
    const name = utf8.decode(all.subarray(p + 46, p + 46 + nameLength));
    files.set(name, { method: v.getUint16(p + 10, true), size: v.getUint32(p + 20, true), at: v.getUint32(p + 42, true) });
    p += 46 + nameLength + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return async (name) => {
    const f = files.get(name);
    if (!f) return null;
    const start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
    const data = all.subarray(start, start + f.size);
    const xml = utf8.decode(f.method === 0 ? data : await inflate(data));
    return new DOMParser().parseFromString(xml, 'application/xml');
  };
}

const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];
const joined = (node) => tags(node, 't').filter((t) => t.parentNode.localName !== 'rPh').map((t) => t.textContent).join('');
const columnIndex = (ref) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(buffer) {
  const open = unzip(buffer);
  const book = await open('xl/workbook.xml');
  const rels = await open('xl/_rels/workbook.xml.rels');
  if (!book || !rels) throw new Error('This file has no worksheets in it.');
  const target = Object.fromEntries(tags(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const strings = await open('xl/sharedStrings.xml');
  const shared = strings ? tags(strings, 'si').map(joined) : [];
  const sheets = [];
  for (const s of tags(book, 'sheet')) {
    const id = s.getAttribute('r:id') || [...s.attributes].find((a) => a.localName === 'id')?.value;
    const path = target[id] || '';
    const doc = await open(path.startsWith('/') ? path.slice(1) : `xl/${path}`);
    if (!doc) continue;
    const rows = tags(doc, 'row').map((row) => {
      const cells = [];
      tags(row, 'c').forEach((c, i) => {
        const ref = c.getAttribute('r'), type = c.getAttribute('t');
        const raw = tags(c, 'v')[0]?.textContent ?? '';
        const value = type === 's' ? shared[+raw] : type === 'inlineStr' ? joined(c) : type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE') : type === 'e' ? '' : raw;
        cells[ref ? columnIndex(ref) : i] = String(value ?? '').trim();
      });
      return Array.from(cells, (x) => x ?? '');
    });
    sheets.push({ name: s.getAttribute('name'), rows: rows.filter((r) => r.some(Boolean)) });
  }
  return sheets;
}

export function readCsv(text) {
  const first = text.split(/\r?\n/, 1)[0];
  const sep = ['\t', ';', ','].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a), ',');
  const rows = [[]];
  let cell = '', quoted = false;
  const push = () => { rows.at(-1).push(cell.trim()); cell = ''; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; } else if (c === sep) push();
    else if (c === '\n') { push(); rows.push([]); } else if (c !== '\r') cell += c;
  }
  push();
  return rows.filter((r) => r.some(Boolean));
}

/** Returns [{ name, rows }] with every cell as text. */
export async function readSheets(file) {
  if (file.size > 15_000_000) throw new Error('That file is over 15 MB. Remove any pictures and try again.');
  const sheets = /\.(csv|tsv|txt)$/i.test(file.name)
    ? [{ name: file.name, rows: readCsv((await file.text()).replace(/^\uFEFF/, '')) }]
    : await readXlsx(await file.arrayBuffer());
  const filled = sheets.filter((s) => s.rows.length);
  if (!filled.length) throw new Error('That file is empty. Put one item on each row and try again.');
  return filled;
}

/** Best guess at which column is which. -1 means "not in this sheet". */
export function guessColumns(rows) {
  const head = rows[0].map((h) => h.toLowerCase());
  const find = (re) => head.findIndex((h) => re.test(h));
  const name = find(/^(name|item|title|product|competitor|entry)s?\b/);
  const columns = { name, category: find(/categor|type|genre|group/), note: find(/descr|note|detail/), image: find(/image|photo|picture/) };
  const headings = Object.values(columns).some((c) => c >= 0);
  if (name < 0) columns.name = [...head.keys()].find((i) => !Object.values(columns).includes(i)) ?? 0;
  return { headings, columns };
}
