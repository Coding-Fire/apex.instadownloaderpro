import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const ALLOWED_CDN_SUFFIXES = [
  '.cdninstagram.com',
  '.fbcdn.net',
  '.instagram.com'
];

/**
 * Validates that a media URL belongs to an official Instagram/Meta CDN domain.
 * Prevents SSRF against internal or arbitrary external hosts.
 * @param {string} rawUrl
 * @returns {URL|null}
 */
export function validateCdnUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') return null;
  const host = parsed.hostname.toLowerCase();
  const isAllowed = ALLOWED_CDN_SUFFIXES.some(
    (suffix) => host.endsWith(suffix) || host === suffix.slice(1)
  );
  return isAllowed ? parsed : null;
}

/**
 * Generates a safe download filename with proper extension.
 * @param {string} base
 * @param {string} contentType
 * @param {string} [fallbackExt]
 * @returns {string}
 */
export function buildSafeFilename(base, contentType = '', fallbackExt = 'jpg') {
  const cleanBase = (base || 'apex-instagram-media')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72) || 'apex-instagram-media';

  let ext = fallbackExt;
  const ct = contentType.toLowerCase();
  if (ct.includes('video/mp4')) ext = 'mp4';
  else if (ct.includes('video/webm')) ext = 'webm';
  else if (ct.includes('image/png')) ext = 'png';
  else if (ct.includes('image/webp')) ext = 'webp';
  else if (ct.includes('image/jpeg') || ct.includes('image/jpg')) ext = 'jpg';

  return cleanBase.toLowerCase().endsWith(`.${ext}`) ? cleanBase : `${cleanBase}.${ext}`;
}

/**
 * Streams a remote Instagram CDN image/video directly to the HTTP response with zero disk buffering.
 * Supports Range requests for instant video seeking and attachment downloads.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ url: string, download?: boolean, filename?: string }} opts
 */
export async function streamCdnMedia(req, res, opts) {
  const targetUrl = validateCdnUrl(opts.url);
  if (!targetUrl) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid or disallowed media CDN URL.' }));
    return;
  }

  /** @type {Record<string, string>} */
  const upstreamHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': '*/*',
    'Referer': 'https://www.instagram.com/'
  };

  if (req.headers.range) {
    upstreamHeaders.Range = req.headers.range;
  }

  let upstream;
  try {
    upstream = await fetch(targetUrl.toString(), {
      headers: upstreamHeaders,
      signal: AbortSignal.timeout(20000)
    });
  } catch (err) {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Upstream CDN connection failed: ${err.message}` }));
    }
    return;
  }

  if (!upstream.ok && upstream.status !== 206) {
    res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: `CDN returned HTTP ${upstream.status}` }));
    return;
  }

  const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
  const contentLength = upstream.headers.get('content-length');
  const contentRange = upstream.headers.get('content-range');
  const acceptRanges = upstream.headers.get('accept-ranges') || 'bytes';

  /** @type {Record<string, string>} */
  const responseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': acceptRanges,
    'Cache-Control': 'public, max-age=1800',
    'X-Content-Type-Options': 'nosniff'
  };

  if (contentLength) responseHeaders['Content-Length'] = contentLength;
  if (contentRange) responseHeaders['Content-Range'] = contentRange;

  if (opts.download) {
    const safeName = buildSafeFilename(
      opts.filename || 'apex-instagram',
      contentType,
      contentType.includes('video') ? 'mp4' : 'jpg'
    );
    responseHeaders['Content-Disposition'] = `attachment; filename="${safeName}"`;
  }

  res.writeHead(upstream.status, responseHeaders);

  if (!upstream.body) {
    res.end();
    return;
  }

  try {
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    // Client abort during video seek or cancel is expected
    if (err?.code !== 'ERR_STREAM_PREMATURE_CLOSE' && !res.destroyed) {
      res.destroy();
    }
  }
}
