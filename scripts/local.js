// Runs the whole site on your own computer with no installs: `npm start`.
// Needs Node 22.13 or newer. Data is kept in ./data/local.db using the same SQL as Cloudflare D1.
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, statSync, readFileSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../src/worker.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

/** The small part of the D1 interface that the worker uses, on top of Node's SQLite. */
export function localD1(path) {
  const db = new DatabaseSync(path);
  const statement = (sql, args = []) => {
    const exec = () => {
      const s = db.prepare(sql);
      // ?1 style parameters are bound once and reused, as D1 does.
      const reads = /^\s*select/i.test(sql) || /returning/i.test(sql);
      if (reads) return { results: s.all(...args).map((r) => ({ ...r })), meta: { changes: 0 } };
      return { results: [], meta: { changes: Number(s.run(...args).changes) } };
    };
    return { bind: (...a) => statement(sql, a), all: async () => exec(), run: async () => exec(), first: async () => exec().results[0] ?? null, exec };
  };
  return {
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec('BEGIN');
      try { const out = list.map((s) => s.exec()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    close: () => db.close(),
  };
}

function asset(pathname) {
  const base = join(root, 'public');
  let file = normalize(join(base, decodeURIComponent(pathname)));
  if (!file.startsWith(base)) return null;
  if (pathname === '/') file = join(base, 'index.html');
  if (!existsSync(file) && existsSync(`${file}.html`)) file += '.html';
  return existsSync(file) && statSync(file).isFile() ? file : null;
}

const serve = (pathname) => {
  const file = asset(pathname);
  return file ? new Response(readFileSync(file), { headers: { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' } })
    : new Response('Not found', { status: 404 });
};

export function start({ port = 8787, database }) {
  const DB = localD1(database);
  const env = { DB, ASSETS: { fetch: async (r) => serve(new URL(r.url).pathname) } };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      let response;
      if (req.method === 'GET' && asset(url.pathname)) response = serve(url.pathname);
      else {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        response = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
      }
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (e) { console.error(e); res.writeHead(500); res.end('Error'); }
  });
  return new Promise((ok) => server.listen(port, () => ok({ port: server.address().port, close: () => { server.close(); server.closeAllConnections(); DB.close(); } })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(join(root, 'data'), { recursive: true });
  const { port } = await start({ port: Number(process.env.PORT) || 8787, database: join(root, 'data', 'local.db') });
  console.log(`Bracket Builder is running at http://localhost:${port}`);
}
