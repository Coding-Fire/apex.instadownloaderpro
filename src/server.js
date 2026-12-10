import http from 'node:http';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parseInstagramInput } from './lib/urlParser.js';
import { FastMediaCache } from './lib/cache.js';
import { extractMedia, extractProfile, extractStory, hasServerSession, InstagramFetchError } from './lib/instagram.js';
import { streamCdnMedia, validateCdnUrl, buildSafeFilename } from './lib/proxy.js';
import { buildZipBuffer } from './lib/zip.js';

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const MODULE_DIR = import.meta.dirname;

const PUBLIC_DIR = path.resolve(MODULE_DIR, '../public');
const ROOT_DIR = path.resolve(MODULE_DIR, '..');

/**
 * Loads key=value pairs from `.env` at the project root without overriding existing env vars.
 */
function loadDotEnv() {
  try {
    const envPath = path.join(ROOT_DIR, '.env');
    if (!fsSync.existsSync(envPath)) return;
    const content = fsSync.readFileSync(envPath, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  } catch {}
}

loadDotEnv();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webmanifest': 'application/manifest+json'
};

/**
 * Reads JSON request body safely up to maxBytes.
 * @param {http.IncomingMessage} req
 * @param {number} [maxBytes]
 */
async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 });
  }
}

/**
 * Sends a compressed JSON response when client supports br/gzip.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {number} statusCode
 * @param {any} payload
 * @param {Record<string, string>} [extraHeaders]
 */
async function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders
  };

  if (raw.length > 512 && acceptEncoding.includes('br')) {
    const compressed = await brotliCompress(raw, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 }
    });
    res.writeHead(statusCode, { ...headers, 'Content-Encoding': 'br', 'Content-Length': String(compressed.length) });
    res.end(compressed);
    return;
  }

  if (raw.length > 512 && acceptEncoding.includes('gzip')) {
    const compressed = await gzipCompress(raw);
    res.writeHead(statusCode, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': String(compressed.length) });
    res.end(compressed);
    return;
  }

  res.writeHead(statusCode, { ...headers, 'Content-Length': String(raw.length) });
  res.end(raw);
}

/**
 * Loads static assets from `public/` into memory with pre-computed ETags and compressed variants.
 */
async function loadStaticAssets() {
  const files = [];
  async function collectFiles(directory, relativeDirectory = '') {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const relativePath = path.join(relativeDirectory, entry.name);
      if (entry.isDirectory()) {
        await collectFiles(path.join(directory, entry.name), relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      }
    }
  }
  await collectFiles(PUBLIC_DIR);
  const assets = new Map();

  for (const relativePath of files) {
    const name = relativePath.split(path.sep).join('/');
    const filePath = path.join(PUBLIC_DIR, relativePath);
    try {
      const raw = await fs.readFile(filePath);
      const ext = path.extname(name);
      const etag = `"${crypto.createHash('sha1').update(raw).digest('base64url')}"`;
      const [br, gz] = await Promise.all([
        brotliCompress(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }),
        gzipCompress(raw)
      ]);
      assets.set(`/${name}`, {
        raw,
        br,
        gz,
        etag,
        contentType: MIME_TYPES[ext] || 'application/octet-stream'
      });
    } catch {
      // Optional asset absent
    }
  }
  return assets;
}

/**
 * Creates the HTTP server instance.
 */
export async function createAppServer({ cacheTtlMs = 10 * 60 * 1000, isDev = false, serveStatic = true } = {}) {
  const cache = new FastMediaCache({ maxEntries: 500, ttlMs: cacheTtlMs });
  let staticAssets = serveStatic ? await loadStaticAssets() : new Map();

  const server = http.createServer(async (req, res) => {
    const reqStart = performance.now();
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    let pathname;
    try {
      pathname = decodeURIComponent(urlObj.pathname);
    } catch {
      await sendJson(req, res, 400, { error: 'Invalid URL path' });
      return;
    }

    try {
      // Health check
      if (pathname === '/api/health' && req.method === 'GET') {
        await sendJson(req, res, 200, {
          status: 'ok',
          uptimeSeconds: Math.round(process.uptime()),
          serverSessionActive: hasServerSession(),
          cache: cache.stats()
        });
        return;
      }

      // Vercel sends `/` to the Node server entrypoint; serve the static home page from its CDN.
      if (isVercel && pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(302, { Location: '/index.html', 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      // Fetch media/profile metadata
      if (pathname === '/api/fetch' && (req.method === 'POST' || req.method === 'GET')) {
        let rawInput = urlObj.searchParams.get('url') || urlObj.searchParams.get('q') || '';
        if (req.method === 'POST') {
          const body = await readJsonBody(req);
          rawInput = body.url || body.input || rawInput;
        }

        const parsed = parseInstagramInput(rawInput);
        if (!parsed) {
          await sendJson(req, res, 400, {
            error: 'Please enter a valid Instagram Reel, Video, Post, Story, Highlight, or @username URL.'
          });
          return;
        }

        const sessionHeader = typeof req.headers['x-ig-session'] === 'string'
          ? req.headers['x-ig-session'].trim()
          : '';
        const sessionHash = sessionHeader
          ? crypto.createHash('sha256').update(sessionHeader).digest('hex').slice(0, 12)
          : (hasServerSession() ? 'srv' : 'anon');
        const effectiveKey = `${parsed.cacheKey}:${sessionHash}`;

        const result = await cache.getOrCompute(effectiveKey, async () => {
          if (parsed.kind === 'profile') {
            return extractProfile(parsed, { sessionId: sessionHeader });
          }
          if (parsed.kind === 'story' || parsed.kind === 'highlight') {
            return extractStory(parsed, { sessionId: sessionHeader });
          }
          return extractMedia(parsed, { sessionId: sessionHeader });
        });

        const totalMs = Math.max(0.1, Number((performance.now() - reqStart).toFixed(1)));
        await sendJson(
          req,
          res,
          200,
          {
            ok: true,
            cache: result.cache,
            fetchMs: result.fetchMs,
            totalMs,
            data: result.data
          },
          {
            'X-Cache': result.cache,
            'X-Response-Time': `${totalMs}ms`,
            'Cache-Control': 'no-store'
          }
        );
        return;
      }

      // Streaming inline media proxy (handles CORS/CORP & byte-range video seeking)
      if (pathname === '/api/proxy' && req.method === 'GET') {
        const mediaUrl = urlObj.searchParams.get('url') || '';
        await streamCdnMedia(req, res, { url: mediaUrl, download: false });
        return;
      }

      // Direct streaming download endpoint
      if (pathname === '/api/download' && req.method === 'GET') {
        const mediaUrl = urlObj.searchParams.get('url') || '';
        const filename = urlObj.searchParams.get('filename') || 'apex-instagram';
        await streamCdnMedia(req, res, { url: mediaUrl, download: true, filename });
        return;
      }

      // Batch ZIP archive download for carousels, highlights, and stories
      if (pathname === '/api/zip' && req.method === 'POST') {
        const body = await readJsonBody(req, 512 * 1024);
        const items = Array.isArray(body.items) ? body.items.slice(0, 100) : [];
        if (items.length === 0) {
          await sendJson(req, res, 400, { error: 'No media items provided for archive.' });
          return;
        }

        const baseName = buildSafeFilename(body.baseName || 'apex-carousel', '', 'zip').replace(/\.zip$/i, '');

        const downloads = await Promise.all(
          items.map(async (item, idx) => {
            const safeUrl = validateCdnUrl(item?.url);
            if (!safeUrl) throw Object.assign(new Error('Invalid CDN URL in batch'), { statusCode: 400 });
            const r = await fetch(safeUrl.toString(), {
              headers: {
                'User-Agent': 'Mozilla/5.0',
                'Referer': 'https://www.instagram.com/'
              },
              signal: AbortSignal.timeout(20000)
            });
            if (!r.ok) throw new Error(`CDN error ${r.status} on item ${idx + 1}`);
            const buf = Buffer.from(await r.arrayBuffer());
            const ct = r.headers.get('content-type') || '';
            const ext = ct.includes('video') ? 'mp4' : (ct.includes('png') ? 'png' : 'jpg');
            const num = String(idx + 1).padStart(2, '0');
            return { name: `${baseName}-${num}.${ext}`, data: buf };
          })
        );

        const zipBuf = buildZipBuffer(downloads);
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${baseName}.zip"`,
          'Content-Length': String(zipBuf.length),
          'Cache-Control': 'no-store'
        });
        res.end(zipBuf);
        return;
      }

      // Static assets
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (isDev && serveStatic) {
          staticAssets = await loadStaticAssets();
        }
        const assetKey = pathname === '/' ? '/index.html' : pathname;
        const asset = staticAssets.get(assetKey);
        if (asset) {
          if (req.headers['if-none-match'] === asset.etag) {
            res.writeHead(304);
            res.end();
            return;
          }

          const acceptEncoding = String(req.headers['accept-encoding'] || '');
          const isHtml = assetKey === '/index.html';
          const cacheControl = isHtml ? 'no-cache' : 'public, max-age=3600';
          const baseHeaders = {
            'Content-Type': asset.contentType,
            'ETag': asset.etag,
            'Cache-Control': cacheControl,
            'X-Content-Type-Options': 'nosniff'
          };

          let body = asset.raw;
          if (acceptEncoding.includes('br')) {
            body = asset.br;
            baseHeaders['Content-Encoding'] = 'br';
          } else if (acceptEncoding.includes('gzip')) {
            body = asset.gz;
            baseHeaders['Content-Encoding'] = 'gzip';
          }

          baseHeaders['Content-Length'] = String(body.length);
          res.writeHead(200, baseHeaders);
          res.end(req.method === 'HEAD' ? undefined : body);
          return;
        }
      }

      await sendJson(req, res, 404, { error: 'Not found' });
    } catch (err) {
      if (res.headersSent) {
        if (!res.destroyed) res.destroy();
        return;
      }
      const status = err instanceof InstagramFetchError ? err.statusCode : (err.statusCode || 500);
      await sendJson(req, res, status, {
        error: err.message || 'Unexpected server error',
        code: err.code || 'SERVER_ERROR',
        requiresSession: Boolean(err.requiresSession),
        username: err.username || undefined
      });
    }
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  return { server, cache };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const isVercel = process.env.VERCEL === '1';
let appServer = null;

if (isVercel || isDirectRun) {
  const isDev = process.argv.includes('--watch') || process.env.NODE_ENV === 'development';
  // Vercel serves `public/` assets from its CDN; local hosting serves them here.
  const { server } = await createAppServer({ isDev, serveStatic: !isVercel });
  appServer = server;
}

// Vercel's Node server runtime requires the HTTP server as the default export.
export default appServer;

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  appServer.listen(port, host, () => {
    console.log(`Apex.InstaDownloader listening on http://${host}:${port}`);
  });
}
