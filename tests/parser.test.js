import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseInstagramInput, shortcodeToMediaId, decodeShareHighlightToken } from '../src/lib/urlParser.js';
import { FastMediaCache } from '../src/lib/cache.js';
import { validateCdnUrl, buildSafeFilename } from '../src/lib/proxy.js';
import { buildZipBuffer } from '../src/lib/zip.js';
import {
  pickLargestSrcset,
  decodeHtmlEntities,
  extractContextJson,
  findTargetUserAvatarInHtml,
  buildSessionCookieHeader,
  parseImageDimensionsFromBuffer,
  normalizeHighlightsTrayItems,
  getServerSessionPool,
  normalizeSingleSessionId
} from '../src/lib/instagram.js';

describe('urlParser', () => {
  it('parses reel, post, tv, and user-scoped reel URLs', () => {
    const reel = parseInstagramInput('https://www.instagram.com/reel/Dd1gQBsCWE8/?igsh=abc');
    assert.equal(reel?.kind, 'reel');
    assert.equal(reel?.shortcode, 'Dd1gQBsCWE8');
    assert.equal(reel?.cacheKey, 'media:Dd1gQBsCWE8');

    const userReel = parseInstagramInput('https://instagram.com/nasa/reel/Dd1gQBsCWE8/');
    assert.equal(userReel?.kind, 'reel');
    assert.equal(userReel?.shortcode, 'Dd1gQBsCWE8');
    assert.equal(userReel?.username, 'nasa');

    const post = parseInstagramInput('m.instagram.com/p/Dgdbk-uPdsS');
    assert.equal(post?.kind, 'post');
    assert.equal(post?.shortcode, 'Dgdbk-uPdsS');

    const tv = parseInstagramInput('https://www.instagram.com/tv/B8xY2zAbCdE/');
    assert.equal(tv?.kind, 'tv');
    assert.equal(tv?.shortcode, 'B8xY2zAbCdE');
  });

  it('parses @username, profile URLs, stories, and highlights', () => {
    assert.deepEqual(parseInstagramInput('@NASA')?.username, 'nasa');
    assert.equal(parseInstagramInput('https://www.instagram.com/instagram/')?.kind, 'profile');

    const story = parseInstagramInput('https://www.instagram.com/stories/nasa/3344556677/');
    assert.equal(story?.kind, 'story');
    assert.equal(story?.username, 'nasa');
    assert.equal(story?.storyId, '3344556677');

    const highlight = parseInstagramInput('https://www.instagram.com/stories/highlights/179123456789/');
    assert.equal(highlight?.kind, 'highlight');
    assert.equal(highlight?.highlightId, '179123456789');

    const shareToken = Buffer.from('highlight:17987654321').toString('base64url');
    const shareHighlight = parseInstagramInput(`https://www.instagram.com/s/${shareToken}?story_media_id=334455_123`);
    assert.equal(shareHighlight?.kind, 'highlight');
    assert.equal(shareHighlight?.highlightId, '17987654321');
    assert.equal(decodeShareHighlightToken(shareToken), '17987654321');
  });

  it('rejects non-Instagram or reserved inputs', () => {
    assert.equal(parseInstagramInput('https://evil.com/reel/Dd1gQBsCWE8/'), null);
    assert.equal(parseInstagramInput('https://instagram.com/explore/'), null);
    assert.equal(parseInstagramInput(''), null);
  });

  it('converts shortcodes to 64-bit media IDs accurately', () => {
    assert.equal(shortcodeToMediaId('Dd1gQBsCWE8'), '3996242083173720380');
  });
});

describe('FastMediaCache', () => {
  it('coalesces concurrent requests and caches hits', async () => {
    const cache = new FastMediaCache({ maxEntries: 3, ttlMs: 5000 });
    let calls = 0;
    const loader = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return { ok: true };
    };

    const [a, b] = await Promise.all([
      cache.getOrCompute('k1', loader),
      cache.getOrCompute('k1', loader)
    ]);

    assert.equal(calls, 1);
    assert.equal(a.cache, 'MISS');
    assert.equal(b.cache, 'COALESCED');

    const c = await cache.getOrCompute('k1', loader);
    assert.equal(c.cache, 'HIT');
    assert.equal(calls, 1);
  });
});

describe('proxy & zip utilities', () => {
  it('validates Instagram/Meta CDN URLs and blocks SSRF', () => {
    assert.ok(validateCdnUrl('https://scontent.cdninstagram.com/v/test.jpg'));
    assert.ok(validateCdnUrl('https://instagram.fbir1-1.fna.fbcdn.net/o1/video.mp4'));
    assert.equal(validateCdnUrl('http://scontent.cdninstagram.com/v/test.jpg'), null);
    assert.equal(validateCdnUrl('https://127.0.0.1/secret'), null);
    assert.equal(validateCdnUrl('https://localhost:3000/api/health'), null);
    assert.equal(validateCdnUrl('https://cdninstagram.com.evil.org/a.jpg'), null);
  });

  it('builds safe filenames with proper extensions', () => {
    assert.equal(buildSafeFilename('apex nasa', 'video/mp4', 'jpg'), 'apex-nasa.mp4');
    assert.equal(buildSafeFilename('avatar', 'image/jpeg', 'jpg'), 'avatar.jpg');
  });

  it('builds a valid PKZIP buffer', () => {
    const buf = buildZipBuffer([
      { name: 'slide-01.txt', data: Buffer.from('hello') },
      { name: 'slide-02.txt', data: Buffer.from('world') }
    ]);
    assert.equal(buf.readUInt32LE(0), 0x04034b50);
    assert.equal(buf.readUInt32LE(buf.length - 22), 0x06054b50);
  });
});

describe('instagram HTML helpers', () => {
  it('decodes HTML entities and picks largest srcset width', () => {
    assert.equal(decodeHtmlEntities('NASA &#064;nasa &amp; &quot;Space&quot;'), 'NASA @nasa & "Space"');
    const url = pickLargestSrcset('https://cdn.example/s320.jpg 320w, https://cdn.example/s1152.jpg?a=1&amp;b=2 1152w, https://cdn.example/s640.jpg 640w');
    assert.equal(url, 'https://cdn.example/s1152.jpg?a=1&b=2');
  });

  it('parses escaped contextJSON blocks', () => {
    const fake = '<script>"contextJSON":"{\\"context\\":{\\"username\\":\\"nasa\\"}}"</script>';
    assert.deepEqual(extractContextJson(fake), { context: { username: 'nasa' } });
  });

  it('ignores logged-in viewer avatar and picks only matching target user HD avatar', () => {
    const fakeHtml = `
      <script type="application/json">${JSON.stringify({
        viewer: { username: 'my_logged_in_user', pk: '111', profile_pic_url_hd: 'https://cdn.example/viewer-320.jpg' },
        target: { username: '_renu_rai__', pk: '59902721690', hd_profile_pic_url_info: { url: 'https://cdn.example/target-1080.jpg', width: 1080, height: 1080 } }
      })}</script>
    `;
    const picked = findTargetUserAvatarInHtml(fakeHtml, '_renu_rai__', '59902721690');
    assert.deepEqual(picked, { url: 'https://cdn.example/target-1080.jpg', width: 1080, height: 1080 });
    assert.equal(findTargetUserAvatarInHtml(fakeHtml, 'someone_missing', '999'), null);
  });

  it('derives ds_user_id cleanly from sessionid cookie string', () => {
    assert.equal(buildSessionCookieHeader('123456789%3Aabc%3A2'), 'ds_user_id=123456789; sessionid=123456789%3Aabc%3A2');
  });

  it('parses JPEG and PNG image dimensions from header buffers', () => {
    // Minimal PNG header with IHDR 1080x1080
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x89504e47, 0);
    png.writeUInt32BE(0x0d0a1a0a, 4);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(1080, 16);
    png.writeUInt32BE(1080, 20);
    assert.deepEqual(parseImageDimensionsFromBuffer(png), { width: 1080, height: 1080 });

    // Minimal JPEG with SOF0 1080x1080
    const jpg = Buffer.from([
      0xff, 0xd8, // SOI
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0
      0xff, 0xc0, 0x00, 0x0b, 0x08, 0x04, 0x38, 0x04, 0x38, 0x03, 0x01, 0x11, 0x00 // SOF0 1080x1080
    ]);
    assert.deepEqual(parseImageDimensionsFromBuffer(jpg), { width: 1080, height: 1080 });
  });

  it('normalizes highlights tray items and server session pool', () => {
    const tray = normalizeHighlightsTrayItems([
      { node: { id: 'highlight:179001', title: '  Travel  ', cover_media: { cropped_image_version: { url: 'https://cdn.example/c1.jpg' } } } },
      { id: '179001', title: 'Duplicate' },
      { id: 'highlight:179002', title: '', cover_media: { full_image_version: { url: 'https://cdn.example/c2.jpg' } } }
    ]);
    assert.equal(tray.length, 2);
    assert.deepEqual(tray[0], {
      id: '179001',
      reelId: 'highlight:179001',
      title: 'Travel',
      coverUrl: 'https://cdn.example/c1.jpg',
      mediaCount: null,
      canonicalUrl: 'https://www.instagram.com/stories/highlights/179001/'
    });
    assert.equal(tray[1].title, 'Highlight');
    assert.equal(tray[1].coverUrl, 'https://cdn.example/c2.jpg');

    assert.equal(normalizeSingleSessionId('sessionid="123%3Aabc"; csrftoken=xyz'), '123%3Aabc');

    const prevSingle = process.env.IG_SESSION_ID;
    const prevPool = process.env.IG_SESSION_IDS;
    try {
      process.env.IG_SESSION_ID = 's1';
      process.env.IG_SESSION_IDS = 's2, sessionid=s1, s3';
      assert.deepEqual(getServerSessionPool(), ['s2', 's1', 's3']);
    } finally {
      if (prevSingle === undefined) delete process.env.IG_SESSION_ID;
      else process.env.IG_SESSION_ID = prevSingle;
      if (prevPool === undefined) delete process.env.IG_SESSION_IDS;
      else process.env.IG_SESSION_IDS = prevPool;
    }
  });
});
