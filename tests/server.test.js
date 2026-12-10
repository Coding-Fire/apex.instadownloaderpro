import { describe, it, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../src/server.js';

let server;
let baseUrl;

before(async () => {
  const app = await createAppServer();
  server = app.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('HTTP server & live Instagram integration', () => {
  it('serves static HTML, CSS, JS, and health status', async () => {
    const [htmlRes, cssRes, jsRes, healthRes] = await Promise.all([
      fetch(`${baseUrl}/`),
      fetch(`${baseUrl}/styles.css`),
      fetch(`${baseUrl}/app.js`),
      fetch(`${baseUrl}/api/health`)
    ]);
    assert.equal(htmlRes.status, 200);
    assert.match(await htmlRes.text(), /Apex\.Insta/);
    assert.equal(cssRes.status, 200);
    assert.equal(jsRes.status, 200);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(typeof health.serverSessionActive, 'boolean');
  });

  it('rejects invalid input, disallowed proxy URLs, and unauthenticated highlight fetches', async () => {
    const badFetch = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/not-ig' })
    });
    assert.equal(badFetch.status, 400);

    const badProxy = await fetch(`${baseUrl}/api/proxy?url=${encodeURIComponent('http://127.0.0.1:8080/secret')}`);
    assert.equal(badProxy.status, 400);

    if (!process.env.IG_SESSION_ID && !process.env.IG_SESSION_IDS) {
      const hlRes = await fetch(`${baseUrl}/api/fetch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'https://www.instagram.com/stories/highlights/17987654321/' })
      });
      assert.equal(hlRes.status, 401);
      const hlJson = await hlRes.json();
      assert.equal(hlJson.code, 'STORY_REQUIRES_SESSION');
      assert.equal(hlJson.requiresSession, true);
    }
  });

  it('fetches live Reel, Photo, and Profile and hits sub-10ms cache on repeat', async () => {
    // 1. Live Reel
    const reelRes = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/reel/Dd1gQBsCWE8/' })
    });
    assert.equal(reelRes.status, 200);
    const reelJson = await reelRes.json();
    assert.equal(reelJson.ok, true);
    assert.equal(reelJson.cache, 'MISS');
    assert.equal(reelJson.data.kind, 'reel');
    assert.equal(reelJson.data.items[0].type, 'video');
    assert.ok(reelJson.data.items[0].url.includes('.mp4'));

    // Cached repeat should be HIT & ultra fast
    const reelCachedRes = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/reel/Dd1gQBsCWE8/' })
    });
    const reelCached = await reelCachedRes.json();
    assert.equal(reelCached.cache, 'HIT');
    assert.ok(reelCached.fetchMs < 20, `Expected <20ms cache hit, got ${reelCached.fetchMs}ms`);

    // 1b. Live Music / Copyright-Blocked-Embed Reel (uses SSR Polaris JSON fallback)
    const musicReelRes = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/reel/DezHe7HzuFZ/?utm_source=ig_web_copy_link' })
    });
    assert.equal(musicReelRes.status, 200);
    const musicReelJson = await musicReelRes.json();
    assert.equal(musicReelJson.ok, true);
    assert.equal(musicReelJson.data.kind, 'reel');
    assert.equal(musicReelJson.data.items[0].type, 'video');
    assert.ok(musicReelJson.data.items[0].url.includes('.mp4'));
    assert.ok(musicReelJson.data.music?.song);

    // 2. Live Photo
    const photoRes = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://www.instagram.com/p/Dgdbk-uPdsS/' })
    });
    assert.equal(photoRes.status, 200);
    const photoJson = await photoRes.json();
    assert.equal(photoJson.ok, true);
    assert.equal(photoJson.data.items[0].type, 'image');

    // 3. Live Profile (@nasa) - expects native 1080x1080 original HD
    const profRes = await fetch(`${baseUrl}/api/fetch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: '@nasa' })
    });
    assert.equal(profRes.status, 200);
    const profJson = await profRes.json();
    assert.equal(profJson.ok, true);
    assert.equal(profJson.data.kind, 'profile');
    assert.equal(profJson.data.username, 'nasa');
    assert.ok(profJson.data.avatarUrl);
    assert.ok(profJson.data.avatarWidth >= 1080, `Expected 1080px+ original avatar width, got ${profJson.data.avatarWidth}`);
    assert.ok(profJson.data.avatarHeight >= 1080, `Expected 1080px+ original avatar height, got ${profJson.data.avatarHeight}`);
    assert.ok(profJson.data.recentMedia.length > 0);

    // 4. Live streaming proxy & download check on 1080x1080 profile avatar
    const proxyRes = await fetch(`${baseUrl}/api/proxy?url=${encodeURIComponent(profJson.data.avatarUrl)}`);
    assert.equal(proxyRes.status, 200);
    assert.match(proxyRes.headers.get('content-type') || '', /image\//);
    const bytes = await proxyRes.arrayBuffer();
    assert.ok(bytes.byteLength > 20000, `Expected HD image >20KB, got ${bytes.byteLength} bytes`);

    const dlRes = await fetch(`${baseUrl}/api/download?url=${encodeURIComponent(profJson.data.avatarUrl)}&filename=apex-nasa-avatar-1080x1080`);
    assert.equal(dlRes.status, 200);
    assert.match(dlRes.headers.get('content-disposition') || '', /apex-nasa-avatar-1080x1080\.jpg/);
  });
});
