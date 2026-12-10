/**
 * Utilities for parsing Instagram URLs, @handles, and converting shortcodes to numeric media IDs.
 */

const SHORTCODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const RESERVED_PATHS = new Set([
  'p', 'reel', 'reels', 'tv', 'stories', 'explore', 'accounts', 'direct',
  'about', 'developer', 'legal', 'privacy', 'terms', 'api', 'oauth', 'challenge'
]);

/**
 * Converts an Instagram shortcode to its 64-bit numeric media ID string.
 * @param {string} shortcode
 * @returns {string|null}
 */
export function shortcodeToMediaId(shortcode) {
  if (!shortcode || !/^[A-Za-z0-9_-]+$/.test(shortcode)) return null;
  let id = 0n;
  for (const ch of shortcode) {
    const idx = SHORTCODE_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    id = id * 64n + BigInt(idx);
  }
  return id.toString();
}

/**
 * Decodes an Instagram `/s/<base64>` share token into a highlight ID when present.
 * @param {string} token
 * @returns {string|null}
 */
export function decodeShareHighlightToken(token) {
  if (!token || !/^[A-Za-z0-9_-]+=*$/.test(token)) return null;
  try {
    const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const decoded = Buffer.from(padded, 'base64').toString('utf8');
    const match = decoded.match(/^highlight:(\d+)$/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

/**
 * Parses a raw user input (Instagram post/reel/tv/story/profile URL or @username) into a normalized descriptor.
 * @param {string} rawInput
 * @returns {{
 *   kind: 'post'|'reel'|'tv'|'profile'|'story'|'highlight',
 *   shortcode?: string,
 *   mediaId?: string|null,
 *   username?: string,
 *   storyId?: string,
 *   highlightId?: string,
 *   canonicalUrl: string,
 *   cacheKey: string
 * } | null}
 */
export function parseInstagramInput(rawInput) {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Handle @username or bare username (e.g. "@nasa" or "nasa")
  if (/^@?[A-Za-z0-9._]{1,30}$/.test(trimmed) && !trimmed.includes('..')) {
    const username = trimmed.replace(/^@/, '').toLowerCase();
    if (RESERVED_PATHS.has(username)) return null;
    return {
      kind: 'profile',
      username,
      canonicalUrl: `https://www.instagram.com/${username}/`,
      cacheKey: `profile:${username}`
    };
  }

  let url;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    url = new URL(withScheme);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'instagram.com' && host !== 'instagr.am') {
    return null;
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  // Handle /{username}/reel/{shortcode} or /{username}/p/{shortcode}
  if (segments.length >= 3 && (segments[1] === 'p' || segments[1] === 'reel' || segments[1] === 'reels' || segments[1] === 'tv')) {
    const typeSeg = segments[1];
    const shortcode = segments[2];
    if (!/^[A-Za-z0-9_-]{5,40}$/.test(shortcode)) return null;
    const kind = typeSeg === 'tv' ? 'tv' : (typeSeg === 'p' ? 'post' : 'reel');
    return {
      kind,
      shortcode,
      mediaId: shortcodeToMediaId(shortcode),
      username: segments[0].toLowerCase(),
      canonicalUrl: `https://www.instagram.com/${kind === 'post' ? 'p' : kind}/${shortcode}/`,
      cacheKey: `media:${shortcode}`
    };
  }

  const first = segments[0].toLowerCase();

  // Handle /p/{shortcode}, /reel/{shortcode}, /reels/{shortcode}, /tv/{shortcode}
  if ((first === 'p' || first === 'reel' || first === 'reels' || first === 'tv') && segments[1]) {
    const shortcode = segments[1];
    if (!/^[A-Za-z0-9_-]{5,40}$/.test(shortcode)) return null;
    const kind = first === 'tv' ? 'tv' : (first === 'p' ? 'post' : 'reel');
    return {
      kind,
      shortcode,
      mediaId: shortcodeToMediaId(shortcode),
      canonicalUrl: `https://www.instagram.com/${kind === 'post' ? 'p' : kind}/${shortcode}/`,
      cacheKey: `media:${shortcode}`
    };
  }

  // Handle /s/{base64HighlightToken} share URLs (e.g. /s/aGlnaGxpZ2h0OjE3OT...?story_media_id=...)
  if (first === 's' && segments[1]) {
    const highlightId = decodeShareHighlightToken(segments[1]);
    if (highlightId) {
      return {
        kind: 'highlight',
        highlightId,
        canonicalUrl: `https://www.instagram.com/stories/highlights/${highlightId}/`,
        cacheKey: `highlight:${highlightId}`
      };
    }
  }

  // Handle /stories/highlights/{id} or /stories/{username}/{storyId}
  if (first === 'stories' && segments[1]) {
    if (segments[1].toLowerCase() === 'highlights' && segments[2]) {
      const cleanId = segments[2].replace(/^highlight:/i, '');
      if (!/^\d+$/.test(cleanId)) return null;
      return {
        kind: 'highlight',
        highlightId: cleanId,
        canonicalUrl: `https://www.instagram.com/stories/highlights/${cleanId}/`,
        cacheKey: `highlight:${cleanId}`
      };
    }
    const username = segments[1].toLowerCase();
    const storyId = segments[2] && /^\d+$/.test(segments[2]) ? segments[2] : undefined;
    return {
      kind: 'story',
      username,
      storyId,
      canonicalUrl: storyId
        ? `https://www.instagram.com/stories/${username}/${storyId}/`
        : `https://www.instagram.com/stories/${username}/`,
      cacheKey: `story:${username}:${storyId || 'latest'}`
    };
  }

  // Handle /{username} profile URL
  if (!RESERVED_PATHS.has(first) && /^[A-Za-z0-9._]{1,30}$/.test(segments[0])) {
    return {
      kind: 'profile',
      username: first,
      canonicalUrl: `https://www.instagram.com/${first}/`,
      cacheKey: `profile:${first}`
    };
  }

  return null;
}
