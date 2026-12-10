/**
 * High-speed parallel Instagram extractor for Reels, Videos, Photos, Carousels,
 * Profiles, HD Profile Pictures, and optional session-backed Stories.
 */

const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const WHATSAPP_UA = 'WhatsApp/2.23.20.0';
const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_APP_UA = 'Instagram 275.0.0.27.98 Android (33/13; 420dpi; 1080x2400; samsung; SM-G991B; o1s; exynos2100; en_US; 458229258)';
const IG_APP_ID = '936619743392459';

/**
 * Normalizes an Instagram `sessionid` cookie string (strips `sessionid=` prefix or quotes).
 * @param {string} raw
 * @returns {string}
 */
export function normalizeSingleSessionId(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const cookieMatch = trimmed.match(/(?:^|;\s*)sessionid=([^;]+)/i);
  const extracted = cookieMatch ? cookieMatch[1] : trimmed;
  return extracted.replace(/^["']|["']$/g, '').trim();
}

let serverSessionCursor = 0;

/**
 * Returns all configured server-side Instagram session IDs from `IG_SESSION_IDS` and `IG_SESSION_ID`.
 * Enables mobile & desktop users to fetch public Highlights and Stories without supplying browser cookies.
 * @returns {string[]}
 */
export function getServerSessionPool() {
  const pool = [];
  const seen = new Set();
  const multi = process.env.IG_SESSION_IDS || '';
  const single = process.env.IG_SESSION_ID || '';
  for (const part of [...multi.split(/[\r\n,]+/), single]) {
    const clean = normalizeSingleSessionId(part);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      pool.push(clean);
    }
  }
  return pool;
}

/**
 * Returns whether at least one server-side Instagram session is configured.
 * @returns {boolean}
 */
export function hasServerSession() {
  return getServerSessionPool().length > 0;
}

/**
 * Returns candidate session IDs to try (caller-supplied cookie first, then server pool rotated round-robin).
 * @param {{ sessionId?: string }} [options]
 * @returns {string[]}
 */
function resolveSessionCandidates(options = {}) {
  const custom = normalizeSingleSessionId(options.sessionId || '');
  const pool = getServerSessionPool();
  const candidates = [];
  if (custom) candidates.push(custom);
  if (pool.length > 0) {
    const start = serverSessionCursor % pool.length;
    serverSessionCursor = (serverSessionCursor + 1) % pool.length;
    for (let i = 0; i < pool.length; i++) {
      const item = pool[(start + i) % pool.length];
      if (!candidates.includes(item)) candidates.push(item);
    }
  }
  return candidates;
}

/**
 * Resolves the primary session ID from caller options or server pool.
 * @param {{ sessionId?: string }} [options]
 * @returns {string}
 */
function resolveSessionId(options = {}) {
  return resolveSessionCandidates(options)[0] || '';
}

export class InstagramFetchError extends Error {
  /**
   * @param {string} message
   * @param {{ statusCode?: number, code?: string, requiresSession?: boolean, username?: string }} [opts]
   */
  constructor(message, opts = {}) {
    super(message);
    this.name = 'InstagramFetchError';
    this.statusCode = opts.statusCode ?? 502;
    this.code = opts.code ?? 'FETCH_FAILED';
    this.requiresSession = Boolean(opts.requiresSession);
    this.username = opts.username;
  }
}

/**
 * Decodes common named and numeric HTML entities.
 * @param {string} str
 * @returns {string}
 */
export function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

/**
 * Parses an HTML srcset attribute and returns the URL with the largest width descriptor.
 * @param {string} srcset
 * @returns {string|null}
 */
export function pickLargestSrcset(srcset) {
  if (!srcset) return null;
  let bestUrl = null;
  let bestWidth = -1;
  for (const part of srcset.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const spaceIdx = trimmed.lastIndexOf(' ');
    if (spaceIdx === -1) {
      if (bestWidth < 0) bestUrl = decodeHtmlEntities(trimmed);
      continue;
    }
    const url = decodeHtmlEntities(trimmed.slice(0, spaceIdx).trim());
    const descriptor = trimmed.slice(spaceIdx + 1).trim();
    const width = descriptor.endsWith('w') ? parseInt(descriptor.slice(0, -1), 10) : 0;
    if (width > bestWidth) {
      bestWidth = width;
      bestUrl = url;
    }
  }
  return bestUrl;
}

/**
 * Extracts and parses Instagram's embedded `contextJSON` payload from embed HTML.
 * @param {string} html
 * @returns {any|null}
 */
export function extractContextJson(html) {
  const match = html.match(/"contextJSON":"((?:[^"\\]|\\.)*)"/);
  if (!match) return null;
  try {
    const unescaped = JSON.parse(`"${match[1]}"`);
    return JSON.parse(unescaped);
  } catch {
    return null;
  }
}

/**
 * Extracts meta tag key/value pairs from an HTML document.
 * @param {string} html
 * @returns {Record<string, string>}
 */
export function extractMetaTags(html) {
  /** @type {Record<string, string>} */
  const metas = {};
  const tagRegex = /<meta\s+([^>]+)>/gi;
  let tagMatch;
  while ((tagMatch = tagRegex.exec(html)) !== null) {
    const attrs = tagMatch[1];
    const keyMatch = attrs.match(/(?:property|name)=["']([^"']+)["']/i);
    const valMatch = attrs.match(/content=["']([^"']*)["']/i);
    if (keyMatch && valMatch) {
      const key = keyMatch[1].toLowerCase();
      if (!(key in metas)) {
        metas[key] = decodeHtmlEntities(valMatch[1]);
      }
    }
  }
  return metas;
}

/**
 * Selects the highest-resolution image URL from GraphQL display_resources or display_url.
 * @param {any} node
 * @returns {string|null}
 */
function pickBestImageFromNode(node) {
  if (!node) return null;
  if (Array.isArray(node.display_resources) && node.display_resources.length > 0) {
    const sorted = [...node.display_resources].sort((a, b) => (b.config_width || 0) - (a.config_width || 0));
    if (sorted[0]?.src) return sorted[0].src;
  }
  if (Array.isArray(node.image_versions2?.candidates) && node.image_versions2.candidates.length > 0) {
    const sorted = [...node.image_versions2.candidates].sort((a, b) => (b.width || 0) - (a.width || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  return node.display_url || node.thumbnail_src || null;
}

/**
 * Normalizes a GraphQL `shortcode_media` object into our unified response shape.
 * @param {any} media
 * @param {string} shortcode
 * @param {string} source
 */
function normalizeShortcodeMedia(media, shortcode, source) {
  const isSidecar = media.__typename === 'GraphSidecar' || Boolean(media.edge_sidecar_to_children?.edges?.length);
  const items = [];

  if (isSidecar && media.edge_sidecar_to_children?.edges?.length) {
    media.edge_sidecar_to_children.edges.forEach((edge, idx) => {
      const child = edge.node;
      if (!child) return;
      const isVideo = Boolean(child.is_video && child.video_url);
      const imageUrl = pickBestImageFromNode(child);
      items.push({
        index: idx + 1,
        type: isVideo ? 'video' : 'image',
        url: isVideo ? child.video_url : imageUrl,
        thumbnailUrl: imageUrl,
        width: child.dimensions?.width ?? null,
        height: child.dimensions?.height ?? null,
        duration: child.video_duration ?? null
      });
    });
  } else {
    const isVideo = Boolean(media.is_video && media.video_url);
    const imageUrl = pickBestImageFromNode(media);
    items.push({
      index: 1,
      type: isVideo ? 'video' : 'image',
      url: isVideo ? media.video_url : imageUrl,
      thumbnailUrl: imageUrl,
      width: media.dimensions?.width ?? null,
      height: media.dimensions?.height ?? null,
      duration: media.video_duration ?? null
    });
  }

  const captionText = media.edge_media_to_caption?.edges?.[0]?.node?.text || '';
  const music = media.clips_music_attribution_info
    ? {
        song: media.clips_music_attribution_info.song_name || null,
        artist: media.clips_music_attribution_info.artist_name || null,
        usesOriginalAudio: Boolean(media.clips_music_attribution_info.uses_original_audio)
      }
    : null;

  const owner = media.owner || {};
  const mediaKind = isSidecar
    ? 'carousel'
    : (media.product_type === 'clips' ? 'reel' : (items[0]?.type === 'video' ? 'video' : 'photo'));

  return {
    kind: mediaKind,
    shortcode: media.shortcode || shortcode,
    canonicalUrl: `https://www.instagram.com/${mediaKind === 'reel' ? 'reel' : 'p'}/${media.shortcode || shortcode}/`,
    caption: captionText,
    author: {
      id: owner.id || null,
      username: owner.username || null,
      fullName: owner.full_name || null,
      isVerified: Boolean(owner.is_verified),
      avatarUrl: owner.profile_pic_url || null,
      followersCount: owner.edge_followed_by?.count ?? null
    },
    stats: {
      likes: media.edge_liked_by?.count ?? media.edge_media_preview_like?.count ?? null,
      comments: media.edge_media_to_comment?.count ?? null,
      views: media.video_view_count ?? media.video_play_count ?? null
    },
    music,
    items,
    source
  };
}

/**
 * Parses embed HTML when `gql_data.shortcode_media` isn't present (e.g. single photo embed DOM).
 * @param {string} html
 * @param {string} shortcode
 * @returns {any|null}
 */
function parseEmbedHtmlFallback(html, shortcode) {
  const videoSrc = html.match(/<video[^>]+src="([^"]+)"/i)?.[1]
    || html.match(/<source[^>]+src="([^"]+\.mp4[^"]*)"/i)?.[1];
  const imgTag = html.match(/<img[^>]*class="EmbeddedMediaImage"[^>]*>/i)?.[0];
  const srcset = imgTag?.match(/srcset="([^"]+)"/i)?.[1];
  const rawSrc = imgTag?.match(/\ssrc="([^"]+)"/i)?.[1];
  const imageUrl = (srcset && pickLargestSrcset(srcset)) || (rawSrc && decodeHtmlEntities(rawSrc)) || null;

  if (!videoSrc && !imageUrl) return null;

  const username = decodeHtmlEntities(html.match(/class="UsernameText"[^>]*>([^<]+)</)?.[1]?.trim() || '');
  const avatarUrl = decodeHtmlEntities(
    html.match(/class="Avatar[^"]*"[\s\S]{0,400}?<img[^>]+src="([^"]+)"/i)?.[1] || ''
  ) || null;

  const socialText = decodeHtmlEntities(
    html.match(/class="SocialProof"[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || ''
  );
  const likesMatch = socialText.match(/([\d,]+)\s+likes?/i);
  const likes = likesMatch ? parseInt(likesMatch[1].replace(/,/g, ''), 10) : null;

  let caption = decodeHtmlEntities(
    html.match(/class="Caption"[^>]*>([\s\S]*?)<\/div>/i)?.[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || ''
  );
  if (username && caption.toLowerCase().startsWith(username.toLowerCase())) {
    caption = caption.slice(username.length).trim();
  }
  caption = caption.replace(/\s*view all [\d,]+ comments.*$/i, '').trim();

  const isVideo = Boolean(videoSrc);
  return {
    kind: isVideo ? 'video' : 'photo',
    shortcode,
    canonicalUrl: `https://www.instagram.com/p/${shortcode}/`,
    caption,
    author: {
      id: null,
      username: username || null,
      fullName: null,
      isVerified: html.includes('VerifiedSprite') || html.includes('VerifiedBadge'),
      avatarUrl,
      followersCount: null
    },
    stats: {
      likes,
      comments: null,
      views: null
    },
    music: null,
    items: [
      {
        index: 1,
        type: isVideo ? 'video' : 'image',
        url: isVideo ? decodeHtmlEntities(videoSrc) : imageUrl,
        thumbnailUrl: imageUrl,
        width: null,
        height: null,
        duration: null
      }
    ],
    source: 'embed-dom'
  };
}

/**
 * Fetches post/reel/video/carousel via Instagram Embed Captioned endpoint.
 * @param {string} shortcode
 * @param {string} ua
 */
async function fetchViaEmbed(shortcode, ua = GOOGLEBOT_UA) {
  const res = await fetch(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
    headers: {
      'User-Agent': ua,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    signal: AbortSignal.timeout(4800)
  });

  if (!res.ok) {
    throw new InstagramFetchError(`Embed HTTP ${res.status}`, { statusCode: res.status });
  }

  const html = await res.text();
  const ctx = extractContextJson(html);

  if (ctx?.context?.copyright_blocked) {
    throw new InstagramFetchError('This media is restricted due to copyright.', { statusCode: 451, code: 'COPYRIGHT_BLOCKED' });
  }

  const gqlMedia = ctx?.gql_data?.shortcode_media;
  if (gqlMedia && (gqlMedia.video_url || gqlMedia.display_url || gqlMedia.edge_sidecar_to_children)) {
    return normalizeShortcodeMedia(gqlMedia, shortcode, 'embed-gql');
  }

  const domParsed = parseEmbedHtmlFallback(html, shortcode);
  if (domParsed) return domParsed;

  throw new InstagramFetchError('Media not found or private in embed response', { statusCode: 404, code: 'NOT_FOUND' });
}

/**
 * Fetches post/reel metadata via WhatsApp crawler OpenGraph tags as a fast fallback/enrichment.
 * @param {string} shortcode
 * @param {string} kind
 */
async function fetchViaWhatsAppMeta(shortcode, kind) {
  const pathPrefix = kind === 'reel' ? 'reel' : 'p';
  const res = await fetch(`https://www.instagram.com/${pathPrefix}/${shortcode}/`, {
    headers: {
      'User-Agent': WHATSAPP_UA,
      'Accept': 'text/html'
    },
    signal: AbortSignal.timeout(4500)
  });

  if (!res.ok) {
    throw new InstagramFetchError(`Crawler HTTP ${res.status}`, { statusCode: res.status });
  }

  const html = await res.text();
  const metas = extractMetaTags(html);
  const videoUrl = metas['og:video:secure_url'] || metas['og:video'] || null;
  const imageUrl = metas['og:image'] || metas['twitter:image'] || null;
  if (!videoUrl && !imageUrl) {
    throw new InstagramFetchError('Post unavailable or private.', { statusCode: 404, code: 'NOT_FOUND' });
  }

  const ogUrl = metas['og:url'] || '';
  const usernameMatch = ogUrl.match(/instagram\.com\/([^/]+)\/(?:p|reel|tv)\//i);
  const username = usernameMatch ? usernameMatch[1] : null;
  const duration = metas['video:duration'] ? parseInt(metas['video:duration'], 10) : null;
  const postType = metas['wa:post_type'] === 'reel' ? 'reel' : (videoUrl ? 'video' : 'photo');
  const titleRaw = metas['og:title'] || '';
  const captionMatch = titleRaw.match(/on Instagram:\s*"([\s\S]*)"$/i);
  const caption = captionMatch ? captionMatch[1] : titleRaw;

  return {
    kind: postType,
    shortcode,
    canonicalUrl: ogUrl || `https://www.instagram.com/${pathPrefix}/${shortcode}/`,
    caption,
    author: {
      id: metas['instapp:owner_user_id'] || null,
      username,
      fullName: null,
      isVerified: false,
      avatarUrl: null,
      followersCount: null
    },
    stats: { likes: null, comments: null, views: null },
    music: null,
    items: [
      {
        index: 1,
        type: videoUrl ? 'video' : 'image',
        url: videoUrl || imageUrl,
        thumbnailUrl: imageUrl,
        width: null,
        height: null,
        duration
      }
    ],
    source: 'crawler-og',
    partialVideoThumbnailOnly: metas['wa:post_type'] === 'reel' && !videoUrl
  };
}

/**
 * Normalizes a Polaris / Mobile API media item (`XIGPolarisMedia` or `api/v1/media/info`) into our unified shape.
 * @param {any} item
 * @param {string} shortcode
 * @param {string} source
 */
function normalizeApiMediaItem(item, shortcode, source) {
  const carousel = Array.isArray(item.carousel_media) && item.carousel_media.length > 0
    ? item.carousel_media
    : [item];

  const items = carousel.map((entry, idx) => {
    const videos = Array.isArray(entry.video_versions)
      ? [...entry.video_versions].sort((a, b) => {
          const areaA = (a.width && a.height) ? a.width * a.height : 0;
          const areaB = (b.width && b.height) ? b.width * b.height : 0;
          if (areaA !== areaB) return areaB - areaA;
          return (a.type ?? 999) - (b.type ?? 999);
        })
      : [];
    const images = Array.isArray(entry.image_versions2?.candidates)
      ? [...entry.image_versions2.candidates].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))
      : [];
    const isVideo = videos.length > 0;
    return {
      index: idx + 1,
      type: isVideo ? 'video' : 'image',
      url: isVideo ? videos[0].url : images[0]?.url,
      thumbnailUrl: images[0]?.url || entry.display_uri || null,
      width: (isVideo ? videos[0]?.width : images[0]?.width) ?? entry.original_width ?? item.original_width ?? null,
      height: (isVideo ? videos[0]?.height : images[0]?.height) ?? entry.original_height ?? item.original_height ?? null,
      duration: entry.video_duration ?? item.video_duration ?? null
    };
  }).filter((entry) => Boolean(entry.url));

  const kind = carousel.length > 1
    ? 'carousel'
    : (item.product_type === 'clips' ? 'reel' : (items[0]?.type === 'video' ? 'video' : 'photo'));

  const musicAsset = item.clips_metadata?.music_info?.music_asset_info;
  const origSound = item.clips_metadata?.original_sound_info;
  const music = musicAsset
    ? {
        song: musicAsset.title || null,
        artist: musicAsset.display_artist || null,
        usesOriginalAudio: false
      }
    : (origSound
        ? {
            song: origSound.original_audio_title || 'Original Audio',
            artist: origSound.ig_artist?.username || item.user?.username || null,
            usesOriginalAudio: true
          }
        : null);

  return {
    kind,
    shortcode: item.code || shortcode,
    canonicalUrl: `https://www.instagram.com/${kind === 'reel' ? 'reel' : 'p'}/${item.code || shortcode}/`,
    caption: item.caption?.text || '',
    author: {
      id: item.user?.pk ? String(item.user.pk) : null,
      username: item.user?.username || null,
      fullName: item.user?.full_name || null,
      isVerified: Boolean(item.user?.is_verified),
      avatarUrl: item.user?.hd_profile_pic_url_info?.url || item.user?.profile_pic_url || null,
      followersCount: null
    },
    stats: {
      likes: item.like_count ?? null,
      comments: item.comment_count ?? null,
      views: item.play_count ?? item.view_count ?? null
    },
    music,
    items,
    source
  };
}

/**
 * Extracts `XIGPolarisMedia` SSR JSON embedded directly in Instagram's main `/reel/` or `/p/` HTML.
 * Works even when `/embed/captioned/` marks a Reel `copyright_blocked: true` due to licensed audio.
 * @param {string} shortcode
 * @param {string} kind
 */
async function fetchViaPageSsr(shortcode, kind) {
  const pathPrefix = kind === 'reel' ? 'reel' : 'p';
  const res = await fetch(`https://www.instagram.com/${pathPrefix}/${shortcode}/`, {
    headers: {
      'User-Agent': GOOGLEBOT_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9'
    },
    signal: AbortSignal.timeout(5000)
  });

  if (!res.ok) {
    throw new InstagramFetchError(`SSR page HTTP ${res.status}`, { statusCode: res.status });
  }

  const html = await res.text();
  const scriptRegex = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes('video_versions') && !raw.includes('image_versions2') && !raw.includes('carousel_media')) {
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }

    const stack = [parsed];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (!Array.isArray(cur)) {
        const hasMedia = Array.isArray(cur.video_versions)
          || Array.isArray(cur.image_versions2?.candidates)
          || Array.isArray(cur.carousel_media);
        if (hasMedia && (!cur.code || cur.code === shortcode)) {
          const normalized = normalizeApiMediaItem(cur, shortcode, 'ssr-polaris');
          if (normalized.items.length > 0) return normalized;
        }
        for (const val of Object.values(cur)) stack.push(val);
      } else {
        for (const val of cur) stack.push(val);
      }
    }
  }

  throw new InstagramFetchError('Media payload not present in SSR HTML', { statusCode: 404, code: 'NOT_FOUND' });
}

/**
 * Fetches post/reel/carousel using an optional user-supplied Instagram session cookie.
 * Supports private accounts that the authenticated user follows.
 * @param {string} mediaId
 * @param {string} shortcode
 * @param {string} sessionId
 */
async function fetchViaSessionApi(mediaId, shortcode, sessionId) {
  if (!mediaId || !sessionId) {
    throw new InstagramFetchError('Missing mediaId or sessionId', { statusCode: 400 });
  }

  const res = await fetch(`https://i.instagram.com/api/v1/media/${mediaId}/info/`, {
    headers: {
      'User-Agent': MOBILE_APP_UA,
      'x-ig-app-id': IG_APP_ID,
      'Cookie': `sessionid=${sessionId}`
    },
    signal: AbortSignal.timeout(5000)
  });

  if (!res.ok) {
    throw new InstagramFetchError(`Session API HTTP ${res.status}`, { statusCode: res.status });
  }

  const json = await res.json();
  const item = json?.items?.[0];
  if (!item) {
    throw new InstagramFetchError('Media item missing in session API response', { statusCode: 404 });
  }

  return normalizeApiMediaItem(item, shortcode, 'session-api');
}

/**
 * Races multiple extraction strategies to fetch post, reel, video, or carousel data as fast as possible.
 * Prioritizes rich full-video/carousel payloads over thumbnail-only fallback metadata.
 * @param {{ kind: string, shortcode: string, mediaId?: string|null }} target
 * @param {{ sessionId?: string }} [options]
 */
export async function extractMedia(target, options = {}) {
  const { shortcode, mediaId, kind } = target;
  const sessionId = resolveSessionId(options);

  const richPromises = [
    fetchViaEmbed(shortcode, GOOGLEBOT_UA),
    fetchViaPageSsr(shortcode, kind)
  ];

  if (sessionId && mediaId) {
    richPromises.push(fetchViaSessionApi(mediaId, shortcode, sessionId));
  }

  // Launch crawler OG fallback concurrently so it adds 0ms if primary extractors fail
  const fallbackPromise = fetchViaWhatsAppMeta(shortcode, kind).catch(() => null);

  try {
    const rich = await Promise.any(richPromises);
    // Opportunistically enrich missing duration or author id if fallback already settled
    const settledFallback = await Promise.race([
      fallbackPromise,
      new Promise((resolve) => setTimeout(() => resolve(null), 15))
    ]);
    if (settledFallback) {
      if (!rich.author.id && settledFallback.author?.id) {
        rich.author.id = settledFallback.author.id;
      }
      if (rich.items[0] && rich.items[0].duration == null && settledFallback.items?.[0]?.duration != null) {
        rich.items[0].duration = settledFallback.items[0].duration;
      }
    }
    return rich;
  } catch {
    const fallback = await fallbackPromise;
    if (fallback && !fallback.partialVideoThumbnailOnly) {
      return fallback;
    }
    if (fallback && fallback.partialVideoThumbnailOnly) {
      throw new InstagramFetchError(
        'Instagram returned only the Reel cover thumbnail (video stream may be age/region-restricted or from a private account). Supply your own session cookie in Settings if you have access.',
        { statusCode: 403, code: 'REEL_RESTRICTED', requiresSession: true }
      );
    }
    throw new InstagramFetchError(
      'Could not load this post. Private accounts require an authorized session cookie in Settings (from an account that follows them); public posts work automatically.',
      { statusCode: 404, code: 'MEDIA_UNAVAILABLE', requiresSession: true }
    );
  }
}

/**
 * Parses human-formatted follower/following/post counts from meta descriptions (e.g. "104M", "8,666").
 * @param {string} str
 * @returns {number|null}
 */
function parseCompactCount(str) {
  if (!str) return null;
  const clean = str.replace(/,/g, '').trim().toUpperCase();
  const num = parseFloat(clean);
  if (Number.isNaN(num)) return null;
  if (clean.endsWith('B')) return Math.round(num * 1e9);
  if (clean.endsWith('M')) return Math.round(num * 1e6);
  if (clean.endsWith('K')) return Math.round(num * 1e3);
  return Math.round(num);
}

/**
 * Infers pixel dimensions from an Instagram CDN avatar URL (`stp=...s640x640...` or `p1080x1080`).
 * @param {string|null} url
 * @returns {{ width: number|null, height: number|null }}
 */
function inferAvatarResolution(url) {
  if (!url) return { width: null, height: null };
  const match = url.match(/[_?][sp](\d{2,4})x(\d{2,4})/i);
  if (!match) return { width: null, height: null };
  return { width: parseInt(match[1], 10), height: parseInt(match[2], 10) };
}

/**
 * Parses image width and height from the first bytes of a JPEG, PNG, or WebP buffer.
 * @param {Buffer} buf
 * @returns {{ width: number|null, height: number|null }}
 */
export function parseImageDimensionsFromBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return { width: null, height: null };

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16..23
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString('ascii', 12, 16) === 'IHDR') {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }

  // WebP: RIFF....WEBP
  if (buf.length >= 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buf.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && buf.length >= 30) {
      const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
      const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }

  // JPEG: FF D8 ... SOF0 (C0), SOF1 (C1), SOF2 (C2)
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 4 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      while (i < buf.length && buf[i] === 0xff) i += 1;
      if (i >= buf.length) break;
      const marker = buf[i];
      i += 1;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        continue;
      }
      if (i + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(i);
      if (segLen < 2) break;
      if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && i + 7 <= buf.length) {
        const height = buf.readUInt16BE(i + 3);
        const width = buf.readUInt16BE(i + 5);
        if (width > 0 && height > 0) return { width, height };
      }
      i += segLen;
    }
  }

  return { width: null, height: null };
}

/**
 * Probes an Instagram/Meta CDN image's actual pixel dimensions via a tiny byte-range fetch.
 * @param {string|null} url
 * @returns {Promise<{ width: number|null, height: number|null }>}
 */
async function probeCdnImageDimensions(url) {
  if (!url) return { width: null, height: null };
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:'
      || (!host.endsWith('.cdninstagram.com') && !host.endsWith('.fbcdn.net') && !host.endsWith('.instagram.com'))
    ) {
      return { width: null, height: null };
    }
    const res = await fetch(url, {
      headers: {
        'User-Agent': CHROME_UA,
        'Range': 'bytes=0-32767',
        'Referer': 'https://www.instagram.com/'
      },
      signal: AbortSignal.timeout(2500)
    });
    if (!res.ok && res.status !== 206) return { width: null, height: null };
    const buf = Buffer.from(await res.arrayBuffer());
    return parseImageDimensionsFromBuffer(buf);
  } catch {
    return { width: null, height: null };
  }
}

/**
 * Queries Threads (`threads.com/@username`) in parallel to obtain up to 640x640 HD avatars without login.
 * @param {string} username
 * @returns {Promise<{ url: string, width: number|null, height: number|null } | null>}
 */
async function fetchThreadsHdAvatar(username) {
  try {
    const res = await fetch(`https://www.threads.com/@${encodeURIComponent(username)}`, {
      headers: {
        'User-Agent': GOOGLEBOT_UA,
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(4200)
    });
    if (!res.ok) return null;
    const html = await res.text();
    const candidates = [];

    const hdInfoMatch = html.match(/"hd_profile_pic_url_info":(\{[^}]+\})/);
    if (hdInfoMatch) {
      try {
        const info = JSON.parse(hdInfoMatch[1]);
        if (info?.url) {
          const inferred = inferAvatarResolution(info.url);
          candidates.push({
            url: info.url,
            width: info.width ?? inferred.width ?? 640,
            height: info.height ?? inferred.height ?? 640
          });
        }
      } catch {}
    }

    const hdVersMatch = html.match(/"hd_profile_pic_versions":(\[[^\]]+\])/);
    if (hdVersMatch) {
      try {
        const versions = JSON.parse(hdVersMatch[1]);
        for (const v of versions) {
          if (v?.url) {
            const inferred = inferAvatarResolution(v.url);
            candidates.push({
              url: v.url,
              width: v.width ?? inferred.width ?? 320,
              height: v.height ?? inferred.height ?? 320
            });
          }
        }
      } catch {}
    }

    const metas = extractMetaTags(html);
    const ogImg = metas['og:image'];
    if (ogImg && !ogImg.includes('static.cdninstagram.com/rsrc.php')) {
      const dims = inferAvatarResolution(ogImg);
      candidates.push({ url: ogImg, width: dims.width ?? 640, height: dims.height ?? 640 });
    }

    candidates.sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
    return candidates[0] || null;
  } catch {
    return null;
  }
}

/**
 * Extracts `xig_user_by_igid_v2` SSR profile fields (bio, privacy, following count) from Instagram HTML.
 * @param {string} username
 */
async function fetchSsrProfileDetails(username) {
  try {
    const res = await fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
      headers: {
        'User-Agent': GOOGLEBOT_UA,
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(4200)
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match = html.match(/"xig_user_by_igid_v2":(\{[^}]+\})/);
    if (!match) return null;
    const user = JSON.parse(match[1]);
    return {
      username: user.username || username,
      fullName: user.full_name || null,
      biography: user.biography || '',
      isVerified: Boolean(user.is_verified),
      isPrivate: Boolean(user.is_private),
      followersCount: user.follower_count ?? null,
      followingCount: user.following_count ?? null,
      ownerId: user.pk ? String(user.pk) : null,
      avatarUrl: user.profile_pic_url || null
    };
  } catch {
    return null;
  }
}

const DEFAULT_POLARIS_PROFILE_DOC_ID = '29367295022924226';
const DEFAULT_POLARIS_HIGHLIGHTS_TRAY_DOC_ID = '26970053832668570';
const DEFAULT_POLARIS_HIGHLIGHT_REEL_DOC_ID = '39989351314045574';
const ANON_CTX_TTL_MS = 10 * 60 * 1000;

let cachedAnonWebCtx = null;
let cachedPolarisProfileDocId = DEFAULT_POLARIS_PROFILE_DOC_ID;
let cachedPolarisHighlightsTrayDocId = DEFAULT_POLARIS_HIGHLIGHTS_TRAY_DOC_ID;
let cachedPolarisHighlightReelDocId = DEFAULT_POLARIS_HIGHLIGHT_REEL_DOC_ID;

/**
 * Builds an Instagram Cookie header containing `sessionid` and derived `ds_user_id`.
 * @param {string} sessionId
 * @param {string} [extraCookies]
 * @returns {string}
 */
export function buildSessionCookieHeader(sessionId, extraCookies = '') {
  let decoded = sessionId;
  try {
    decoded = decodeURIComponent(sessionId);
  } catch {}
  const uid = decoded.split(':')[0];
  const parts = [];
  if (/^\d+$/.test(uid)) parts.push(`ds_user_id=${uid}`);
  parts.push(`sessionid=${sessionId}`);
  if (extraCookies) {
    for (const pair of extraCookies.split(';')) {
      const trimmed = pair.trim();
      if (!trimmed) continue;
      const key = trimmed.split('=')[0]?.trim().toLowerCase();
      if (key && key !== 'sessionid' && key !== 'ds_user_id') {
        parts.push(trimmed);
      }
    }
  }
  return parts.join('; ');
}

/**
 * Extracts a numeric Instagram user ID from profile HTML when available.
 * @param {string} html
 * @returns {string|null}
 */
function extractUserIdFromHtml(html) {
  if (!html) return null;
  return (
    html.match(/"profile_id":"(\d+)"/)?.[1]
    || html.match(/"shared_entity_id":"(\d+)"/)?.[1]
    || html.match(/"target_id":"(\d+)"/)?.[1]
    || html.match(/"user_id":"(\d+)"/)?.[1]
    || html.match(/"id":"(\d+)","is_crawler"/)?.[1]
    || null
  );
}

/**
 * Fetches and caches anonymous Instagram web tokens (`csrftoken`, `lsd`, cookies)
 * plus optional target `userId` and JS bundle URLs from the profile page HTML.
 * @param {string} [usernameHint]
 * @param {{ forceRefresh?: boolean }} [opts]
 */
async function getAnonWebContext(usernameHint = 'instagram', { forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedAnonWebCtx && (now - cachedAnonWebCtx.fetchedAt) < ANON_CTX_TTL_MS && !usernameHint) {
    return { ...cachedAnonWebCtx, targetUserId: null, jsUrls: [] };
  }

  const res = await fetch(`https://www.instagram.com/${encodeURIComponent(usernameHint || 'instagram')}/`, {
    headers: {
      'User-Agent': CHROME_UA,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Dest': 'document'
    },
    signal: AbortSignal.timeout(4500)
  });
  if (!res.ok) {
    throw new Error(`Web context HTTP ${res.status}`);
  }
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const html = await res.text();
  const cookiePairs = setCookies.map((c) => c.split(';')[0].trim()).filter(Boolean);
  const cookieStr = cookiePairs.join('; ');
  const csrf = html.match(/"csrf_token":"([^"]+)"/)?.[1]
    || cookieStr.match(/(?:^|;\s*)csrftoken=([^;]+)/)?.[1]
    || '';
  const lsd = html.match(/"LSD",\[\],\{"token":"([^"]+)"/)?.[1]
    || html.match(/name="lsd"\s+value="([^"]+)"/)?.[1]
    || '';

  if (csrf && lsd) {
    cachedAnonWebCtx = { csrf, lsd, cookieStr, fetchedAt: Date.now() };
  }

  const jsUrls = [...new Set(
    [...html.matchAll(/https:\/\/static\.cdninstagram\.com\/rsrc\.php\/[^"'\s]+\.js[^"'\s]*/g)].map((m) => m[0])
  )];

  return {
    csrf,
    lsd,
    cookieStr,
    targetUserId: extractUserIdFromHtml(html),
    jsUrls
  };
}

/**
 * Dynamically discovers current Polaris Relay doc_ids from Instagram's JS bundles if cached IDs rotate.
 * @param {string[]} jsUrls
 * @returns {Promise<string|null>}
 */
async function refreshPolarisDocIdFromJsUrls(jsUrls) {
  if (!Array.isArray(jsUrls) || jsUrls.length === 0) return null;
  for (const url of jsUrls.slice(0, 8)) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': CHROME_UA },
        signal: AbortSignal.timeout(3500)
      });
      if (!res.ok) continue;
      const text = await res.text();
      const profileMatch = text.match(
        /PolarisProfilePageContentQuery_instagramRelayOperation[^0-9]{0,80}"(\d{10,25})"/
      );
      if (profileMatch?.[1]) {
        cachedPolarisProfileDocId = profileMatch[1];
      }
      const trayMatch = text.match(
        /PolarisProfileStoryHighlightsTrayContentQuery_instagramRelayOperation[^0-9]{0,80}"(\d{10,25})"/
      );
      if (trayMatch?.[1]) {
        cachedPolarisHighlightsTrayDocId = trayMatch[1];
      }
      const reelMatch = text.match(
        /PolarisStoriesV3ReelPageStandaloneQuery_instagramRelayOperation[^0-9]{0,80}"(\d{10,25})"/
      );
      if (reelMatch?.[1]) {
        cachedPolarisHighlightReelDocId = reelMatch[1];
      }
    } catch {}
  }
  return cachedPolarisProfileDocId;
}

/**
 * Builds authenticated Instagram web API headers with Sec-Fetch, Origin, Referer, and CSRF token.
 * @param {string} sessionId
 * @param {{ csrf?: string, cookieStr?: string }|null} webCtx
 * @param {string} [referer]
 */
function buildWebApiHeaders(sessionId, webCtx, referer = 'https://www.instagram.com/') {
  const cookieHeader = sessionId
    ? buildSessionCookieHeader(sessionId, webCtx?.cookieStr || '')
    : (webCtx?.cookieStr || '');
  return {
    'User-Agent': CHROME_UA,
    'Accept': '*/*',
    'x-ig-app-id': IG_APP_ID,
    'x-requested-with': 'XMLHttpRequest',
    'Origin': 'https://www.instagram.com',
    'Referer': referer,
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    ...(webCtx?.csrf ? { 'x-csrftoken': webCtx.csrf } : {}),
    ...(cookieHeader ? { 'Cookie': cookieHeader } : {})
  };
}

/**
 * Queries Instagram's `PolarisProfilePageContentQuery` GraphQL endpoint, which returns
 * `hd_profile_pic_url_info` (the true 1080x1080 original profile pic) even without login.
 * @param {string} userId
 * @param {string} username
 * @param {{ csrf: string, lsd: string, cookieStr: string }} webCtx
 * @param {string} [sessionId]
 */
async function queryPolarisProfile(userId, username, webCtx, sessionId = '') {
  if (!userId || !webCtx?.lsd) return null;

  const variables = {
    enable_integrity_filters: true,
    id: String(userId),
    render_surface: 'PROFILE',
    __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider: false,
    __relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider: false,
    __relay_internal__pv__PolarisProfileInformTreatmentBannerEnabledrelayprovider: false,
    __relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider: false,
    __relay_internal__pv__PolarisProfileRingsGradientEnabledrelayprovider: false,
    __relay_internal__pv__PolarisDSA16EntrypointEnabledrelayprovider: false,
    __relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider: false,
    __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false
  };

  const body = new URLSearchParams({
    lsd: webCtx.lsd,
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: 'PolarisProfilePageContentQuery',
    variables: JSON.stringify(variables),
    doc_id: cachedPolarisProfileDocId
  });

  const cookieHeader = sessionId
    ? buildSessionCookieHeader(sessionId, webCtx.cookieStr)
    : webCtx.cookieStr;

  const res = await fetch('https://www.instagram.com/graphql/query', {
    method: 'POST',
    headers: {
      'User-Agent': CHROME_UA,
      'Content-Type': 'application/x-www-form-urlencoded',
      'X-FB-LSD': webCtx.lsd,
      'X-FB-Friendly-Name': 'PolarisProfilePageContentQuery',
      'X-CSRFToken': webCtx.csrf || '',
      'X-IG-App-ID': IG_APP_ID,
      'Referer': `https://www.instagram.com/${encodeURIComponent(username)}/`,
      'Origin': 'https://www.instagram.com',
      'Sec-Fetch-Site': 'same-origin',
      'Sec-Fetch-Mode': 'cors',
      'Sec-Fetch-Dest': 'empty',
      ...(cookieHeader ? { 'Cookie': cookieHeader } : {})
    },
    body: body.toString(),
    signal: AbortSignal.timeout(4800)
  });

  if (!res.ok) return { error: `HTTP ${res.status}`, user: null };
  const json = await res.json();
  if (Array.isArray(json?.errors) && json.errors.length > 0 && !json?.data?.user) {
    return { error: json.errors[0]?.message || 'GraphQL error', user: null };
  }
  const user = json?.data?.user;
  if (!user || !matchesTargetUser(user, username, userId)) {
    return { error: 'Missing target user', user: null };
  }
  return { error: null, user };
}

/**
 * Fetches full-res profile data (including original 1080x1080 `hd_profile_pic_url_info`)
 * via `PolarisProfilePageContentQuery`, automatically refreshing web context / doc_id if needed.
 * @param {string} username
 * @param {Promise<string|null>} [userIdPromise]
 * @param {string} [sessionId]
 */
async function fetchPolarisProfile(username, userIdPromise = Promise.resolve(null), sessionId = '') {
  try {
    let webCtx = cachedAnonWebCtx && (Date.now() - cachedAnonWebCtx.fetchedAt) < ANON_CTX_TTL_MS
      ? { ...cachedAnonWebCtx, targetUserId: null, jsUrls: [] }
      : null;

    let userId = null;
    if (webCtx) {
      userId = await userIdPromise;
    }

    if (!webCtx || !userId) {
      const freshCtx = await getAnonWebContext(username, { forceRefresh: !webCtx });
      webCtx = freshCtx;
      userId = userId || freshCtx.targetUserId || await userIdPromise;
    }

    if (!userId || !webCtx?.lsd) return null;

    let result = await queryPolarisProfile(userId, username, webCtx, sessionId);
    if (!result?.user) {
      const freshCtx = await getAnonWebContext(username, { forceRefresh: true });
      if (freshCtx.jsUrls?.length) {
        await refreshPolarisDocIdFromJsUrls(freshCtx.jsUrls);
      }
      result = await queryPolarisProfile(
        userId || freshCtx.targetUserId,
        username,
        freshCtx,
        sessionId
      );
    }

    const user = result?.user;
    if (!user) return null;

    const hdUrl = user.hd_profile_pic_url_info?.url || null;
    const rawUrl = hdUrl || user.profile_pic_url || null;
    if (!rawUrl) return null;

    let dims = inferAvatarResolution(rawUrl);
    if ((!dims.width || !dims.height) && hdUrl) {
      dims = await probeCdnImageDimensions(hdUrl);
      if (!dims.width || !dims.height) {
        const hasResizeParam = /[?&]stp=[^&]*?[_-][sp]\d{2,4}x\d{2,4}/i.test(hdUrl);
        if (!hasResizeParam) dims = { width: 1080, height: 1080 };
      }
    }

    const avW = dims.width || 150;
    const avH = dims.height || 150;
    const isHd = Boolean(hdUrl) && avW >= 640;

    return {
      username: user.username || username,
      fullName: user.full_name || null,
      biography: user.biography || '',
      isVerified: Boolean(user.is_verified),
      isPrivate: Boolean(user.is_private),
      followersCount: user.follower_count ?? null,
      followingCount: user.following_count ?? null,
      postsCount: user.media_count ?? null,
      ownerId: user.pk ? String(user.pk) : String(userId),
      avatarUrl: rawUrl,
      avatarWidth: avW,
      avatarHeight: avH,
      avatarSource: isHd ? (sessionId ? 'session-original-hd' : 'original-hd') : 'polaris-web'
    };
  } catch {
    return null;
  }
}

/**
 * Checks whether a returned Instagram user object matches the requested target account
 * (prevents accidentally returning the logged-in viewer's own profile).
 * @param {any} user
 * @param {string} targetUsername
 * @param {string|null} targetUserId
 */
function matchesTargetUser(user, targetUsername, targetUserId) {
  if (!user || typeof user !== 'object') return false;
  const uName = typeof user.username === 'string' ? user.username.toLowerCase() : '';
  const uPk = user.pk != null ? String(user.pk) : (user.id != null ? String(user.id) : '');
  if (targetUsername && uName && uName === targetUsername.toLowerCase()) return true;
  if (targetUserId && uPk && uPk === String(targetUserId)) return true;
  return false;
}

/**
 * Parses `hd_profile_pic_url_info` / `hd_profile_pic_versions` from a verified target user object.
 * @param {any} user
 * @param {string} [targetUsername]
 * @param {string|null} [targetUserId]
 */
function pickHdAvatarFromUserObj(user, targetUsername = '', targetUserId = null) {
  if (!user) return null;
  if ((targetUsername || targetUserId) && !matchesTargetUser(user, targetUsername, targetUserId)) {
    return null;
  }
  const candidates = [];
  if (user.hd_profile_pic_url_info?.url) {
    candidates.push({
      url: user.hd_profile_pic_url_info.url,
      width: user.hd_profile_pic_url_info.width ?? 1080,
      height: user.hd_profile_pic_url_info.height ?? 1080
    });
  }
  if (Array.isArray(user.hd_profile_pic_versions)) {
    for (const v of user.hd_profile_pic_versions) {
      if (v?.url) candidates.push({ url: v.url, width: v.width ?? 640, height: v.height ?? 640 });
    }
  }
  if (user.profile_pic_url_hd) {
    const dims = inferAvatarResolution(user.profile_pic_url_hd);
    candidates.push({
      url: user.profile_pic_url_hd,
      width: dims.width ?? 320,
      height: dims.height ?? 320
    });
  }
  candidates.sort((a, b) => (b.width * b.height) - (a.width * a.height));
  return candidates[0] || null;
}

/**
 * Walks JSON `<script type="application/json">` trees in logged-in HTML to find the target user's HD avatar.
 * Strictly ignores the logged-in viewer's own profile object.
 * @param {string} html
 * @param {string} targetUsername
 * @param {string|null} targetUserId
 */
export function findTargetUserAvatarInHtml(html, targetUsername, targetUserId) {
  const scriptRegex = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
  let best = null;
  let match;
  while ((match = scriptRegex.exec(html)) !== null) {
    const raw = match[1];
    if (!raw.includes('hd_profile_pic') && !raw.includes('profile_pic_url_hd')) continue;
    if (targetUsername && !raw.toLowerCase().includes(targetUsername.toLowerCase())) continue;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const stack = [parsed];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (!cur || typeof cur !== 'object') continue;
      if (!Array.isArray(cur)) {
        if (matchesTargetUser(cur, targetUsername, targetUserId)) {
          const picked = pickHdAvatarFromUserObj(cur, targetUsername, targetUserId);
          if (picked && (!best || (picked.width * picked.height) > (best.width * best.height))) {
            best = picked;
          }
        }
        for (const val of Object.values(cur)) stack.push(val);
      } else {
        for (const val of cur) stack.push(val);
      }
    }
  }
  return best;
}

/**
 * Fetches the full-resolution (up to 1080x1080+) avatar via authenticated mobile, web API, and SSR endpoints.
 * Races all strategies and selects the highest-resolution result verified to belong to the target user.
 * @param {string|null} userId
 * @param {string} sessionId
 * @param {string} [username]
 * @returns {Promise<{ url: string, width: number, height: number } | null>}
 */
async function fetchMobileHdAvatar(userId, sessionId, username = '') {
  if (!sessionId) return null;
  let csrf = cachedAnonWebCtx?.csrf || '';
  let extraCookies = cachedAnonWebCtx?.cookieStr || '';
  if (!csrf) {
    try {
      const ctx = await getAnonWebContext(username || 'instagram');
      csrf = ctx.csrf || '';
      extraCookies = ctx.cookieStr || '';
    } catch {}
  }

  const cookieHeader = buildSessionCookieHeader(sessionId, extraCookies);
  const webApiHeaders = {
    'User-Agent': CHROME_UA,
    'Accept': '*/*',
    'x-ig-app-id': IG_APP_ID,
    'x-requested-with': 'XMLHttpRequest',
    'Origin': 'https://www.instagram.com',
    'Referer': username ? `https://www.instagram.com/${encodeURIComponent(username)}/` : 'https://www.instagram.com/',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    ...(csrf ? { 'x-csrftoken': csrf } : {}),
    'Cookie': cookieHeader
  };

  const probes = [];

  if (userId) {
    probes.push(
      fetch(`https://i.instagram.com/api/v1/users/${encodeURIComponent(userId)}/info/`, {
        headers: {
          'User-Agent': MOBILE_APP_UA,
          'x-ig-app-id': '567067343352427',
          'Cookie': cookieHeader
        },
        signal: AbortSignal.timeout(4200)
      }).then(async (r) => {
        if (!r.ok) return null;
        return pickHdAvatarFromUserObj((await r.json())?.user, username, userId);
      }).catch(() => null),
      fetch(`https://www.instagram.com/api/v1/users/${encodeURIComponent(userId)}/info/`, {
        headers: webApiHeaders,
        signal: AbortSignal.timeout(4200)
      }).then(async (r) => {
        if (!r.ok) return null;
        return pickHdAvatarFromUserObj((await r.json())?.user, username, userId);
      }).catch(() => null)
    );
  }

  if (username) {
    probes.push(
      fetch(`https://www.instagram.com/api/v1/users/${encodeURIComponent(username)}/usernameinfo/`, {
        headers: webApiHeaders,
        signal: AbortSignal.timeout(4200)
      }).then(async (r) => {
        if (!r.ok) return null;
        return pickHdAvatarFromUserObj((await r.json())?.user, username, userId);
      }).catch(() => null),
      fetch(`https://i.instagram.com/api/v1/users/${encodeURIComponent(username)}/usernameinfo/`, {
        headers: {
          'User-Agent': MOBILE_APP_UA,
          'x-ig-app-id': '567067343352427',
          'Cookie': cookieHeader
        },
        signal: AbortSignal.timeout(4200)
      }).then(async (r) => {
        if (!r.ok) return null;
        return pickHdAvatarFromUserObj((await r.json())?.user, username, userId);
      }).catch(() => null),
      fetch(`https://www.instagram.com/${encodeURIComponent(username)}/`, {
        headers: {
          'User-Agent': CHROME_UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Sec-Fetch-Site': 'none',
          'Sec-Fetch-Mode': 'navigate',
          'Sec-Fetch-Dest': 'document',
          'Cookie': cookieHeader
        },
        signal: AbortSignal.timeout(4500)
      }).then(async (r) => {
        if (!r.ok) return null;
        const html = await r.text();
        return findTargetUserAvatarInHtml(html, username, userId);
      }).catch(() => null)
    );
  }

  if (probes.length === 0) return null;
  const settled = await Promise.all(probes);
  const valid = settled.filter(Boolean).sort((a, b) => (b.width * b.height) - (a.width * a.height));
  const best = valid[0] || null;
  if (best?.url && (!best.width || !best.height)) {
    const probed = await probeCdnImageDimensions(best.url);
    if (probed.width && probed.height) {
      best.width = probed.width;
      best.height = probed.height;
    }
  }
  return best;
}

/**
 * Extracts profile info, HD avatar, stats, and recent public posts/reels.
 * @param {{ username: string }} target
 * @param {{ sessionId?: string }} [options]
 */
export async function extractProfile(target, options = {}) {
  const username = target.username.toLowerCase();
  const sessionId = resolveSessionId(options);

  const embedPromise = (async () => {
    const res = await fetch(`https://www.instagram.com/${username}/embed/`, {
      headers: {
        'User-Agent': GOOGLEBOT_UA,
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(4800)
    });
    if (!res.ok) throw new InstagramFetchError(`Profile embed HTTP ${res.status}`, { statusCode: res.status });
    const html = await res.text();
    const ctx = extractContextJson(html)?.context;
    if (!ctx?.username) {
      throw new InstagramFetchError('Profile not found in embed', { statusCode: 404 });
    }
    const recentMedia = Array.isArray(ctx.graphql_media)
      ? ctx.graphql_media
          .map((entry) => entry?.shortcode_media)
          .filter(Boolean)
          .map((m) => ({
            shortcode: m.shortcode,
            canonicalUrl: `https://www.instagram.com/${m.is_video ? 'reel' : 'p'}/${m.shortcode}/`,
            type: m.is_video ? 'video' : 'image',
            thumbnailUrl: pickBestImageFromNode(m),
            url: m.is_video ? (m.video_url || pickBestImageFromNode(m)) : pickBestImageFromNode(m),
            width: m.dimensions?.width ?? null,
            height: m.dimensions?.height ?? null
          }))
      : [];

    const dims = inferAvatarResolution(ctx.profile_pic_url);
    return {
      kind: 'profile',
      username: ctx.username,
      fullName: ctx.full_name || ctx.username,
      biography: '',
      isVerified: Boolean(ctx.is_verified || ctx.verified),
      isPrivate: false,
      avatarUrl: ctx.profile_pic_url || null,
      avatarWidth: dims.width,
      avatarHeight: dims.height,
      followersCount: ctx.followers_count ?? null,
      followingCount: null,
      postsCount: ctx.posts_count ?? null,
      hasPublicStory: Boolean(ctx.has_public_story),
      ownerId: ctx.owner_id ? String(ctx.owner_id) : null,
      canonicalUrl: `https://www.instagram.com/${ctx.username}/`,
      recentMedia,
      source: 'profile-embed'
    };
  })();

  const metaPromise = (async () => {
    const res = await fetch(`https://www.instagram.com/${username}/`, {
      headers: {
        'User-Agent': WHATSAPP_UA,
        'Accept': 'text/html'
      },
      signal: AbortSignal.timeout(4500)
    });
    if (!res.ok) throw new InstagramFetchError(`Profile meta HTTP ${res.status}`, { statusCode: res.status });
    const html = await res.text();
    const metas = extractMetaTags(html);
    if (!metas['og:image'] && !metas['og:title']) {
      throw new InstagramFetchError('Profile not found', { statusCode: 404 });
    }
    const titleMatch = (metas['og:title'] || '').match(/^(.+?)\s*\(@([^)]+)\)/);
    const desc = metas['og:description'] || '';
    const countsMatch = desc.match(/([\d.,KMB]+)\s+Followers,\s*([\d.,KMB]+)\s+Following,\s*([\d.,KMB]+)\s+Posts/i);
    const avatarUrl = metas['og:image'] || null;
    const dims = inferAvatarResolution(avatarUrl);

    return {
      kind: 'profile',
      username: titleMatch?.[2]?.toLowerCase() || username,
      fullName: titleMatch?.[1]?.trim() || username,
      biography: '',
      isVerified: false,
      isPrivate: false,
      avatarUrl,
      avatarWidth: dims.width,
      avatarHeight: dims.height,
      followersCount: countsMatch ? parseCompactCount(countsMatch[1]) : null,
      followingCount: countsMatch ? parseCompactCount(countsMatch[2]) : null,
      postsCount: countsMatch ? parseCompactCount(countsMatch[3]) : null,
      hasPublicStory: false,
      ownerId: null,
      canonicalUrl: `https://www.instagram.com/${username}/`,
      recentMedia: [],
      source: 'profile-meta'
    };
  })();

  const threadsHdPromise = fetchThreadsHdAvatar(username);
  const ssrDetailsPromise = fetchSsrProfileDetails(username);

  const firstOwnerIdPromise = Promise.any([
    embedPromise.then((p) => p.ownerId || Promise.reject(new Error('No ownerId'))),
    ssrDetailsPromise.then((p) => p?.ownerId || Promise.reject(new Error('No ownerId')))
  ]).catch(() => null);
  const polarisPromise = fetchPolarisProfile(username, firstOwnerIdPromise, sessionId);

  const sessionPromise = sessionId
    ? (async () => {
        const res = await fetch(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`, {
          headers: {
            'User-Agent': CHROME_UA,
            'x-ig-app-id': IG_APP_ID,
            'x-requested-with': 'XMLHttpRequest',
            'Origin': 'https://www.instagram.com',
            'Referer': `https://www.instagram.com/${encodeURIComponent(username)}/`,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
            'Cookie': buildSessionCookieHeader(sessionId, cachedAnonWebCtx?.cookieStr || '')
          },
          signal: AbortSignal.timeout(4800)
        });
        if (!res.ok) throw new InstagramFetchError(`Profile API HTTP ${res.status}`, { statusCode: res.status });
        const json = await res.json();
        const user = json?.data?.user;
        if (!user || !matchesTargetUser(user, username, null)) {
          throw new InstagramFetchError('User not found', { statusCode: 404 });
        }

        let avatarUrl = user.profile_pic_url_hd || user.profile_pic_url || null;
        let avatarDims = inferAvatarResolution(avatarUrl);
        let avatarSource = (avatarDims.width || 0) >= 640 ? 'session-web-hd' : 'session-web';

        // Upgrade to full 1080px+ original avatar via mobile/web user info APIs
        const mobileHd = await fetchMobileHdAvatar(user.id, sessionId, username);
        if (mobileHd?.url && (mobileHd.width * mobileHd.height) > ((avatarDims.width || 150) * (avatarDims.height || 150))) {
          avatarUrl = mobileHd.url;
          avatarDims = { width: mobileHd.width, height: mobileHd.height };
          avatarSource = mobileHd.width >= 640 ? 'session-original-hd' : 'session-web-hd';
        }

        const edges = user.edge_owner_to_timeline_media?.edges || [];
        return {
          kind: 'profile',
          username: user.username,
          fullName: user.full_name || user.username,
          biography: user.biography || '',
          isVerified: Boolean(user.is_verified),
          isPrivate: Boolean(user.is_private),
          avatarUrl,
          avatarWidth: avatarDims.width,
          avatarHeight: avatarDims.height,
          avatarSource,
          followersCount: user.edge_followed_by?.count ?? null,
          followingCount: user.edge_follow?.count ?? null,
          postsCount: user.edge_owner_to_timeline_media?.count ?? null,
          hasPublicStory: false,
          ownerId: user.id ? String(user.id) : null,
          canonicalUrl: `https://www.instagram.com/${user.username}/`,
          recentMedia: edges.slice(0, 12).map(({ node }) => ({
            shortcode: node.shortcode,
            canonicalUrl: `https://www.instagram.com/${node.is_video ? 'reel' : 'p'}/${node.shortcode}/`,
            type: node.is_video ? 'video' : 'image',
            thumbnailUrl: node.display_url || node.thumbnail_src,
            url: node.is_video ? (node.video_url || node.display_url) : node.display_url,
            width: node.dimensions?.width ?? null,
            height: node.dimensions?.height ?? null
          })),
          source: 'session-profile-api'
        };
      })()
    : Promise.reject(new Error('No session'));

  const [embedRes, metaRes, threadsRes, ssrRes, polarisRes, sessionRes] = await Promise.allSettled([
    embedPromise,
    metaPromise,
    threadsHdPromise,
    ssrDetailsPromise,
    polarisPromise,
    sessionPromise
  ]);

  const applyAvatarUpgrade = (profile, candidateUrl, w, h, sourceTag) => {
    if (!candidateUrl) return;
    const curArea = (profile.avatarWidth || 150) * (profile.avatarHeight || 150);
    const nextW = w || 150;
    const nextH = h || 150;
    if ((nextW * nextH) > curArea || !profile.avatarUrl) {
      profile.avatarUrl = candidateUrl;
      profile.avatarWidth = nextW;
      profile.avatarHeight = nextH;
      profile.avatarSource = sourceTag;
    }
  };

  if (sessionRes.status === 'fulfilled') {
    const profile = sessionRes.value;
    if (polarisRes.status === 'fulfilled' && polarisRes.value?.avatarUrl) {
      applyAvatarUpgrade(
        profile,
        polarisRes.value.avatarUrl,
        polarisRes.value.avatarWidth,
        polarisRes.value.avatarHeight,
        polarisRes.value.avatarSource
      );
    }
    const uid = profile.ownerId || await firstOwnerIdPromise;
    profile.highlights = uid ? await fetchProfileHighlightsTray(uid, username, sessionId) : [];
    profile.highlightsRequiresSession = false;
    return profile;
  }

  let profile = null;
  if (embedRes.status === 'fulfilled') {
    profile = embedRes.value;
  } else if (polarisRes.status === 'fulfilled' && polarisRes.value) {
    profile = {
      kind: 'profile',
      username: polarisRes.value.username,
      fullName: polarisRes.value.fullName || username,
      biography: polarisRes.value.biography || '',
      isVerified: polarisRes.value.isVerified,
      isPrivate: polarisRes.value.isPrivate,
      avatarUrl: polarisRes.value.avatarUrl,
      avatarWidth: polarisRes.value.avatarWidth,
      avatarHeight: polarisRes.value.avatarHeight,
      avatarSource: polarisRes.value.avatarSource,
      followersCount: polarisRes.value.followersCount,
      followingCount: polarisRes.value.followingCount,
      postsCount: polarisRes.value.postsCount,
      hasPublicStory: false,
      ownerId: polarisRes.value.ownerId,
      canonicalUrl: `https://www.instagram.com/${username}/`,
      recentMedia: [],
      source: 'profile-polaris'
    };
  } else if (metaRes.status === 'fulfilled') {
    profile = metaRes.value;
  } else if (ssrRes.status === 'fulfilled' && ssrRes.value) {
    profile = {
      kind: 'profile',
      username: ssrRes.value.username,
      fullName: ssrRes.value.fullName || username,
      biography: ssrRes.value.biography || '',
      isVerified: ssrRes.value.isVerified,
      isPrivate: ssrRes.value.isPrivate,
      avatarUrl: ssrRes.value.avatarUrl,
      ...(() => {
        const d = inferAvatarResolution(ssrRes.value.avatarUrl);
        return { avatarWidth: d.width, avatarHeight: d.height };
      })(),
      followersCount: ssrRes.value.followersCount,
      followingCount: ssrRes.value.followingCount,
      postsCount: null,
      hasPublicStory: false,
      ownerId: ssrRes.value.ownerId,
      canonicalUrl: `https://www.instagram.com/${username}/`,
      recentMedia: [],
      source: 'profile-ssr'
    };
  }

  if (!profile) {
    throw new InstagramFetchError(`Profile "@${username}" could not be found or is private. If this is a private account you follow, add your sessionid cookie in Settings.`, {
      statusCode: 404,
      code: 'PROFILE_NOT_FOUND',
      requiresSession: !sessionId
    });
  }

  // Enrich with structured SSR counts (`xig_user_by_igid_v2`)
  if (ssrRes.status === 'fulfilled' && ssrRes.value) {
    if (!profile.biography && ssrRes.value.biography) profile.biography = ssrRes.value.biography;
    if (ssrRes.value.followingCount != null) profile.followingCount = ssrRes.value.followingCount;
    if (ssrRes.value.followersCount != null) profile.followersCount = ssrRes.value.followersCount;
    if (!profile.ownerId && ssrRes.value.ownerId) profile.ownerId = ssrRes.value.ownerId;
    profile.isPrivate = Boolean(profile.isPrivate || ssrRes.value.isPrivate);
  }

  // Enrich with Polaris GraphQL data & 1080x1080 original `hd_profile_pic_url_info`
  if (polarisRes.status === 'fulfilled' && polarisRes.value) {
    const pv = polarisRes.value;
    if (!profile.fullName && pv.fullName) profile.fullName = pv.fullName;
    if (!profile.biography && pv.biography) profile.biography = pv.biography;
    if (profile.followingCount == null && pv.followingCount != null) profile.followingCount = pv.followingCount;
    if (profile.followersCount == null && pv.followersCount != null) profile.followersCount = pv.followersCount;
    if (profile.postsCount == null && pv.postsCount != null) profile.postsCount = pv.postsCount;
    if (!profile.ownerId && pv.ownerId) profile.ownerId = pv.ownerId;
    profile.isVerified = Boolean(profile.isVerified || pv.isVerified);
    profile.isPrivate = Boolean(profile.isPrivate || pv.isPrivate);
    applyAvatarUpgrade(profile, pv.avatarUrl, pv.avatarWidth, pv.avatarHeight, pv.avatarSource);
  }

  if (metaRes.status === 'fulfilled') {
    if (profile.followingCount == null) profile.followingCount = metaRes.value.followingCount;
    if (profile.followersCount == null) profile.followersCount = metaRes.value.followersCount;
    if (profile.postsCount == null) profile.postsCount = metaRes.value.postsCount;
    if (!profile.avatarUrl) {
      profile.avatarUrl = metaRes.value.avatarUrl;
      profile.avatarWidth = metaRes.value.avatarWidth;
      profile.avatarHeight = metaRes.value.avatarHeight;
    }
  }

  // If a sessionId was provided and we still don't have >= 1080px, try authenticated user info APIs
  if (sessionId && (profile.avatarWidth || 0) < 1080 && (profile.ownerId || username)) {
    const mobileHd = await fetchMobileHdAvatar(profile.ownerId, sessionId, username);
    if (mobileHd?.url) {
      applyAvatarUpgrade(
        profile,
        mobileHd.url,
        mobileHd.width,
        mobileHd.height,
        mobileHd.width >= 640 ? 'session-original-hd' : 'session-web-hd'
      );
    }
  }

  // Fallback upgrade from 150x150 to 640x640 HD via Threads if Polaris/session did not yield >= 640px
  if ((profile.avatarWidth || 0) < 640 && threadsRes.status === 'fulfilled' && threadsRes.value?.url) {
    applyAvatarUpgrade(
      profile,
      threadsRes.value.url,
      threadsRes.value.width || 640,
      threadsRes.value.height || 640,
      'threads-hd'
    );
  }

  profile.highlights = sessionId && profile.ownerId
    ? await fetchProfileHighlightsTray(profile.ownerId, username, sessionId)
    : [];
  profile.highlightsRequiresSession = !sessionId;

  return profile;
}

/**
 * Normalizes raw Instagram highlight tray nodes (GraphQL `edges[].node` or REST `tray[]`)
 * into a unified array for the profile Highlights strip.
 * @param {any[]} nodes
 * @returns {Array<{ id: string, reelId: string, title: string, coverUrl: string|null, mediaCount: number|null, canonicalUrl: string }>}
 */
export function normalizeHighlightsTrayItems(nodes) {
  if (!Array.isArray(nodes)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of nodes) {
    const node = raw?.node || raw;
    if (!node || !node.id) continue;
    const rawId = String(node.id);
    const cleanId = rawId.replace(/^highlight:/i, '');
    if (!/^\d+$/.test(cleanId) || seen.has(cleanId)) continue;
    seen.add(cleanId);
    const coverUrl = node.cover_media?.cropped_image_version?.url
      || node.cover_media?.full_image_version?.url
      || null;
    out.push({
      id: cleanId,
      reelId: `highlight:${cleanId}`,
      title: (typeof node.title === 'string' && node.title.trim()) ? node.title.trim() : 'Highlight',
      coverUrl,
      mediaCount: typeof node.media_count === 'number' ? node.media_count : null,
      canonicalUrl: `https://www.instagram.com/stories/highlights/${cleanId}/`
    });
  }
  return out;
}

/**
 * Ensures cached anonymous web tokens (`csrf`, `lsd`, cookies) exist for authenticated Polaris calls.
 * @param {string} [usernameHint]
 */
async function ensureWebContext(usernameHint = 'instagram') {
  if (cachedAnonWebCtx && (Date.now() - cachedAnonWebCtx.fetchedAt) < ANON_CTX_TTL_MS) {
    return cachedAnonWebCtx;
  }
  try {
    return await getAnonWebContext(usernameHint);
  } catch {
    return null;
  }
}

/**
 * Fetches a user's Story Highlights tray using an authenticated session cookie.
 * Races Polaris GraphQL, Web REST, and Mobile REST endpoints for maximum reliability.
 * @param {string} userId
 * @param {string} username
 * @param {string} sessionId
 */
async function fetchProfileHighlightsTray(userId, username, sessionId) {
  if (!sessionId || !userId) return [];
  const webCtx = await ensureWebContext(username || 'instagram');
  const referer = `https://www.instagram.com/${encodeURIComponent(username || 'instagram')}/`;
  const webHeaders = buildWebApiHeaders(sessionId, webCtx, referer);
  const mobileHeaders = {
    'User-Agent': MOBILE_APP_UA,
    'x-ig-app-id': '567067343352427',
    'Cookie': buildSessionCookieHeader(sessionId, webCtx?.cookieStr || '')
  };

  const graphqlPromise = (async () => {
    if (!webCtx?.lsd) return [];
    const runTrayQuery = async (ctx) => {
      const body = new URLSearchParams({
        lsd: ctx.lsd,
        fb_api_caller_class: 'RelayModern',
        fb_api_req_friendly_name: 'PolarisProfileStoryHighlightsTrayContentQuery',
        variables: JSON.stringify({
          user_id: String(userId),
          first: 50,
          max_highlights_to_fetch_on_pagination: 50
        }),
        doc_id: cachedPolarisHighlightsTrayDocId
      });
      const r = await fetch('https://www.instagram.com/graphql/query', {
        method: 'POST',
        headers: {
          ...buildWebApiHeaders(sessionId, ctx, referer),
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-FB-LSD': ctx.lsd,
          'X-FB-Friendly-Name': 'PolarisProfileStoryHighlightsTrayContentQuery'
        },
        body: body.toString(),
        signal: AbortSignal.timeout(4800)
      });
      if (!r.ok) return null;
      return r.json();
    };

    let json = await runTrayQuery(webCtx);
    let edges = json?.data?.highlights?.edges;
    if (!Array.isArray(edges)) {
      const freshCtx = await getAnonWebContext(username || 'instagram', { forceRefresh: true }).catch(() => null);
      if (freshCtx?.jsUrls?.length) await refreshPolarisDocIdFromJsUrls(freshCtx.jsUrls);
      if (freshCtx?.lsd) {
        json = await runTrayQuery(freshCtx);
        edges = json?.data?.highlights?.edges;
      }
    }
    return normalizeHighlightsTrayItems(edges);
  })().catch(() => []);

  const webTrayPromise = fetch(
    `https://www.instagram.com/api/v1/highlights/${encodeURIComponent(userId)}/highlights_tray/`,
    { headers: webHeaders, signal: AbortSignal.timeout(4500) }
  ).then(async (r) => {
    if (!r.ok) return [];
    const json = await r.json();
    return normalizeHighlightsTrayItems(json?.tray);
  }).catch(() => []);

  const mobileTrayPromise = fetch(
    `https://i.instagram.com/api/v1/highlights/${encodeURIComponent(userId)}/highlights_tray/`,
    { headers: mobileHeaders, signal: AbortSignal.timeout(4500) }
  ).then(async (r) => {
    if (!r.ok) return [];
    const json = await r.json();
    return normalizeHighlightsTrayItems(json?.tray);
  }).catch(() => []);

  const results = await Promise.all([graphqlPromise, webTrayPromise, mobileTrayPromise]);
  results.sort((a, b) => b.length - a.length);
  return results[0] || [];
}

/**
 * Extracts Story or Highlight items when an Instagram session cookie is supplied.
 * Races Polaris GraphQL, Web REST, and Mobile REST endpoints.
 * @param {{ kind: 'story'|'highlight', username?: string, storyId?: string, highlightId?: string, canonicalUrl?: string }} target
 * @param {{ sessionId?: string }} [options]
 */
export async function extractStory(target, options = {}) {
  const candidates = resolveSessionCandidates(options);
  if (candidates.length === 0) {
    throw new InstagramFetchError(
      'Instagram Stories & Highlights require a server IG_SESSION_ID (for all mobile & desktop visitors) or an optional browser sessionid in Settings.',
      {
        statusCode: 401,
        code: 'STORY_REQUIRES_SESSION',
        requiresSession: true,
        username: target.username
      }
    );
  }

  let lastError = null;
  for (const sessionId of candidates) {
    try {
      return await extractStoryWithSession(target, sessionId);
    } catch (err) {
      lastError = err;
      if (err?.code === 'INVALID_INPUT') throw err;
    }
  }
  throw lastError || new InstagramFetchError('Failed to load Story or Highlight.', { statusCode: 404 });
}

async function extractStoryWithSession(target, sessionId) {

  let reelId;
  let profileInfo = null;

  if (target.kind === 'highlight' && target.highlightId) {
    reelId = `highlight:${target.highlightId.replace(/^highlight:/i, '')}`;
  } else if (target.username) {
    profileInfo = await extractProfile({ username: target.username }, { sessionId });
    if (!profileInfo.ownerId) {
      throw new InstagramFetchError('Unable to resolve user ID for story.', { statusCode: 404 });
    }
    reelId = profileInfo.ownerId;
  } else {
    throw new InstagramFetchError('Invalid story or highlight URL.', { statusCode: 400 });
  }

  const webCtx = await ensureWebContext(target.username || 'instagram');
  const referer = target.canonicalUrl || 'https://www.instagram.com/';
  const webHeaders = buildWebApiHeaders(sessionId, webCtx, referer);
  const mobileHeaders = {
    'User-Agent': MOBILE_APP_UA,
    'x-ig-app-id': '567067343352427',
    'Cookie': buildSessionCookieHeader(sessionId, webCtx?.cookieStr || '')
  };

  const graphqlReelPromise = (async () => {
    if (!webCtx?.lsd) throw new Error('No web context');
    const runQuery = async (ctx) => {
      const body = new URLSearchParams({
        lsd: ctx.lsd,
        fb_api_caller_class: 'RelayModern',
        fb_api_req_friendly_name: 'PolarisStoriesV3ReelPageStandaloneQuery',
        variables: JSON.stringify({
          reel_ids_arr: [reelId],
          is_highlight: target.kind === 'highlight',
          media_id: null,
          __relay_internal__pv__PolarisCommunityNoteStoriesLabelEnabledrelayprovider: false
        }),
        doc_id: cachedPolarisHighlightReelDocId
      });
      const r = await fetch('https://www.instagram.com/graphql/query', {
        method: 'POST',
        headers: {
          ...buildWebApiHeaders(sessionId, ctx, referer),
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-FB-LSD': ctx.lsd,
          'X-FB-Friendly-Name': 'PolarisStoriesV3ReelPageStandaloneQuery'
        },
        body: body.toString(),
        signal: AbortSignal.timeout(5000)
      });
      if (!r.ok) throw new InstagramFetchError(`Highlight GraphQL HTTP ${r.status}`, { statusCode: r.status });
      return r.json();
    };

    let json = await runQuery(webCtx);
    let reel = json?.data?.xdt_api__v1__feed__reels_media?.reels_media?.[0];
    if (!reel && Array.isArray(json?.errors)) {
      const freshCtx = await getAnonWebContext(target.username || 'instagram', { forceRefresh: true }).catch(() => null);
      if (freshCtx?.jsUrls?.length) await refreshPolarisDocIdFromJsUrls(freshCtx.jsUrls);
      if (freshCtx?.lsd) {
        json = await runQuery(freshCtx);
        reel = json?.data?.xdt_api__v1__feed__reels_media?.reels_media?.[0];
      }
    }
    if (!reel || !Array.isArray(reel.items) || reel.items.length === 0) {
      throw new InstagramFetchError('No items in GraphQL reel response', { statusCode: 404 });
    }
    return reel;
  })();

  const webRestPromise = (async () => {
    const r = await fetch(
      `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`,
      { headers: webHeaders, signal: AbortSignal.timeout(5000) }
    );
    if (!r.ok) throw new InstagramFetchError(`Web Story API HTTP ${r.status}`, { statusCode: r.status });
    const json = await r.json();
    const reel = json?.reels?.[reelId] || json?.reels_media?.[0];
    if (!reel || !Array.isArray(reel.items) || reel.items.length === 0) {
      throw new InstagramFetchError('No items in Web REST reel response', { statusCode: 404 });
    }
    return reel;
  })();

  const mobileRestPromise = (async () => {
    const r = await fetch(
      `https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(reelId)}`,
      { headers: mobileHeaders, signal: AbortSignal.timeout(5000) }
    );
    if (!r.ok) throw new InstagramFetchError(`Story API HTTP ${r.status}`, { statusCode: r.status });
    const json = await r.json();
    const reel = json?.reels?.[reelId] || json?.reels_media?.[0];
    if (!reel || !Array.isArray(reel.items) || reel.items.length === 0) {
      throw new InstagramFetchError('No items in Mobile REST reel response', { statusCode: 404 });
    }
    return reel;
  })();

  let reel;
  try {
    reel = await Promise.any([graphqlReelPromise, webRestPromise, mobileRestPromise]);
  } catch {
    const isHighlight = target.kind === 'highlight';
    throw new InstagramFetchError(
      isHighlight
        ? 'Could not load this Highlight. Check that the highlight link is valid and your sessionid cookie in Settings is active.'
        : 'No active stories found for this account, or your sessionid cookie in Settings has expired.',
      {
        statusCode: 404,
        code: isHighlight ? 'HIGHLIGHT_UNAVAILABLE' : 'NO_STORIES',
        requiresSession: true
      }
    );
  }

  let storyItems = Array.isArray(reel?.items) ? reel.items : [];
  if (target.kind === 'story' && target.storyId) {
    const exact = storyItems.filter((it) => String(it.pk) === target.storyId || String(it.id).startsWith(target.storyId));
    if (exact.length > 0) storyItems = exact;
  }

  if (storyItems.length === 0) {
    throw new InstagramFetchError(
      target.kind === 'highlight' ? 'No media items found in this highlight.' : 'No active stories found for this account.',
      { statusCode: 404, code: 'NO_STORIES' }
    );
  }

  const items = storyItems.map((entry, idx) => {
    const videos = Array.isArray(entry.video_versions)
      ? [...entry.video_versions].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))
      : [];
    const images = Array.isArray(entry.image_versions2?.candidates)
      ? [...entry.image_versions2.candidates].sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))
      : [];
    const isVideo = videos.length > 0;
    return {
      index: idx + 1,
      type: isVideo ? 'video' : 'image',
      url: isVideo ? videos[0].url : images[0]?.url,
      thumbnailUrl: images[0]?.url || null,
      width: (isVideo ? videos[0]?.width : images[0]?.width) ?? entry.original_width ?? null,
      height: (isVideo ? videos[0]?.height : images[0]?.height) ?? entry.original_height ?? null,
      duration: entry.video_duration ?? null
    };
  }).filter((entry) => Boolean(entry.url));

  const authorUser = reel?.user || {};
  const fallbackLabel = target.kind === 'highlight'
    ? (reel?.title || 'Story Highlight')
    : `${authorUser.username || target.username || 'User'} Story`;

  return {
    kind: target.kind,
    title: reel?.title || null,
    coverUrl: reel?.cover_media?.cropped_image_version?.url || reel?.cover_media?.full_image_version?.url || null,
    shortcode: target.storyId || target.highlightId || target.username,
    canonicalUrl: target.canonicalUrl,
    caption: fallbackLabel,
    author: {
      id: authorUser.pk ? String(authorUser.pk) : profileInfo?.ownerId || null,
      username: authorUser.username || target.username || null,
      fullName: authorUser.full_name || profileInfo?.fullName || null,
      isVerified: Boolean(authorUser.is_verified || profileInfo?.isVerified),
      avatarUrl: authorUser.profile_pic_url || profileInfo?.avatarUrl || null,
      followersCount: profileInfo?.followersCount ?? null
    },
    stats: { likes: null, comments: null, views: null },
    music: null,
    items,
    source: target.kind === 'highlight' ? 'session-highlight-api' : 'session-story-api'
  };
}
