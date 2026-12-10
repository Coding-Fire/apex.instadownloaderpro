const form = document.getElementById('fetch-form');
const input = document.getElementById('ig-url-input');
const fetchBtn = document.getElementById('fetch-btn');
const pasteBtn = document.getElementById('paste-btn');
const clearBtn = document.getElementById('clear-btn');
const resultRegion = document.getElementById('result-region');
const historySection = document.getElementById('history-section');
const historyGrid = document.getElementById('history-grid');
const clearHistoryBtn = document.getElementById('clear-history-btn');
const themeToggleBtn = document.getElementById('theme-toggle');
const settingsBtn = document.getElementById('settings-btn');
const settingsDialog = document.getElementById('settings-dialog');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const autofetchToggle = document.getElementById('autofetch-toggle');
const sessionInput = document.getElementById('session-input');
const saveSessionBtn = document.getElementById('save-session-btn');
const clearSessionBtn = document.getElementById('clear-session-btn');
const serverSessionBanner = document.getElementById('server-session-banner');
const modeTabs = document.querySelectorAll('.mode-tab');
const urlHint = document.getElementById('url-hint');
const engineStatus = document.getElementById('engine-status');
const imageLightbox = document.getElementById('image-lightbox');
const lightboxTitle = document.getElementById('lightbox-title');
const lightboxImg = document.getElementById('lightbox-img');
const lightboxStage = document.getElementById('lightbox-stage');
const zoomInBtn = document.getElementById('zoom-in-btn');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomLevelLabel = document.getElementById('zoom-level-label');
const lightboxTabBtn = document.getElementById('lightbox-tab-btn');
const lightboxDlBtn = document.getElementById('lightbox-dl-btn');
const closeLightboxBtn = document.getElementById('close-lightbox-btn');

const HISTORY_KEY = 'apex_ig_history_v1';
const AUTOFETCH_KEY = 'apex_ig_autofetch_v1';
const SESSION_KEY = 'apex_ig_session_v1';

const MODE_CONFIG = {
  auto: {
    placeholder: 'Paste link e.g. https://www.instagram.com/reel/... or @nasa',
    hint: 'Supports <code>/reel/</code>, <code>/p/</code>, <code>/tv/</code>, or <code>@username</code>'
  },
  reel: {
    placeholder: 'Paste Reel or Video URL e.g. https://www.instagram.com/reel/...',
    hint: 'Extracts HD MP4 stream + cover artwork + audio info'
  },
  photo: {
    placeholder: 'Paste Photo or Carousel URL e.g. https://www.instagram.com/p/...',
    hint: 'Extracts full-res images &amp; multi-slide carousels (.zip supported)'
  },
  highlight: {
    placeholder: 'Paste Highlight URL (/stories/highlights/... or /s/...) or @username',
    hint: 'Supports <code>/stories/highlights/</code>, <code>/s/...</code> share links, or <code>@username</code> to browse Highlights'
  },
  profile: {
    placeholder: 'Enter @username or profile URL e.g. @nasa or instagram.com/nasa',
    hint: 'Loads 1080×1080 HD profile picture, Story Highlights, stats &amp; recent posts'
  }
};

let activeController = null;
let serverSessionActive = false;

// --- Dark mode two-state toggle (follows Modern Web Guidance) ---
const metaColorScheme = document.querySelector('meta[name="color-scheme"]');
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function getResolvedScheme() {
  const content = metaColorScheme.content;
  if (content === 'dark' || content === 'light') return content;
  return darkQuery.matches ? 'dark' : 'light';
}

themeToggleBtn?.addEventListener('click', () => {
  const current = getResolvedScheme();
  const target = current === 'dark' ? 'light' : 'dark';
  const system = darkQuery.matches ? 'dark' : 'light';
  try {
    if (target === system) {
      localStorage.removeItem('color-scheme');
      metaColorScheme.content = 'light dark';
    } else {
      localStorage.setItem('color-scheme', target);
      metaColorScheme.content = target;
    }
  } catch {
    metaColorScheme.content = target;
  }
});

window.addEventListener('storage', (e) => {
  if (e.key === 'color-scheme') {
    metaColorScheme.content = e.newValue === 'light' || e.newValue === 'dark' ? e.newValue : 'light dark';
  }
});

// --- Accessible live announcer & :user-invalid ARIA sync ---
const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.classList.add('visually-hidden');
document.body.append(announcer);
let announceTimer;

function linkError(el, shown) {
  const errorId = el.dataset.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
}

const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
const dirtyState = new WeakMap();
const announced = new WeakSet();

function syncValidationAria(el, announce = false, forceShow = false) {
  const invalid = supportsUserInvalid
    ? (forceShow ? !el.validity.valid : el.matches(':user-invalid'))
    : (el.classList.contains('user-invalid-fallback') || (forceShow && !el.validity.valid));

  if (!supportsUserInvalid && forceShow) {
    el.classList.toggle('user-invalid-fallback', !el.validity.valid);
    el.classList.toggle('user-valid-fallback', el.validity.valid);
  }

  if (invalid) {
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    if (announce && !announced.has(el)) {
      announced.add(el);
      clearTimeout(announceTimer);
      announceTimer = setTimeout(() => {
        announcer.textContent = document.getElementById(el.dataset.error)?.textContent?.trim() || 'Invalid input.';
      }, 300);
    }
  } else {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    announced.delete(el);
  }
}

input.addEventListener('blur', () => {
  if (!supportsUserInvalid) {
    const st = dirtyState.get(input) || { interacted: false, blurred: false };
    st.blurred = true;
    dirtyState.set(input, st);
    if (st.interacted) {
      input.classList.toggle('user-invalid-fallback', !input.validity.valid);
      input.classList.toggle('user-valid-fallback', input.validity.valid);
    }
  }
  syncValidationAria(input, true);
});

input.addEventListener('input', () => {
  clearBtn.hidden = input.value.length === 0;
  if (!supportsUserInvalid) {
    const st = dirtyState.get(input) || { interacted: false, blurred: false };
    st.interacted = true;
    dirtyState.set(input, st);
    if (st.blurred) {
      input.classList.toggle('user-invalid-fallback', !input.validity.valid);
      input.classList.toggle('user-valid-fallback', input.validity.valid);
    }
  }
  syncValidationAria(input, false);
});

// --- Helpers ---
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCompact(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(Number(n));
}

function formatDuration(sec) {
  if (sec == null || Number.isNaN(Number(sec))) return null;
  const s = Math.round(Number(sec));
  const mins = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `${mins}:${rem}`;
}

function proxyUrl(url) {
  return `/api/proxy?url=${encodeURIComponent(url)}`;
}

function downloadUrl(url, filename) {
  return `/api/download?url=${encodeURIComponent(url)}&filename=${encodeURIComponent(filename)}`;
}

function getAutoFetchEnabled() {
  try {
    const v = localStorage.getItem(AUTOFETCH_KEY);
    return v === null ? true : v === '1';
  } catch {
    return true;
  }
}

function getSessionId() {
  try {
    return localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function updateSessionStatusBadge() {
  if (!engineStatus) return;
  const userSession = Boolean(getSessionId());
  if (userSession) {
    engineStatus.innerHTML = '<span class="pulse-dot" aria-hidden="true"></span><span>Session HD</span>';
  } else if (serverSessionActive) {
    engineStatus.innerHTML = '<span class="pulse-dot" aria-hidden="true"></span><span>Server Ready</span>';
  } else {
    engineStatus.innerHTML = '<span class="pulse-dot" aria-hidden="true"></span><span>Live Edge</span>';
  }
  if (serverSessionBanner) {
    if (serverSessionActive) {
      serverSessionBanner.hidden = false;
      serverSessionBanner.innerHTML = '<strong>Server Session Active:</strong> Public Highlights, Stories, and 1080×1080 HD Profiles work automatically on Mobile &amp; Desktop with zero cookies needed.';
    } else {
      serverSessionBanner.hidden = true;
    }
  }
}

// --- Settings dialog ---
autofetchToggle.checked = getAutoFetchEnabled();
sessionInput.value = getSessionId();
updateSessionStatusBadge();

fetch('/api/health')
  .then((r) => (r.ok ? r.json() : null))
  .then((h) => {
    if (h && typeof h.serverSessionActive === 'boolean') {
      serverSessionActive = h.serverSessionActive;
      updateSessionStatusBadge();
    }
  })
  .catch(() => {});

settingsBtn.addEventListener('click', () => {
  sessionInput.value = getSessionId();
  settingsDialog.showModal();
});

closeSettingsBtn.addEventListener('click', () => settingsDialog.close());

settingsDialog.addEventListener('click', (e) => {
  if (e.target === settingsDialog) settingsDialog.close();
});

autofetchToggle.addEventListener('change', () => {
  try {
    localStorage.setItem(AUTOFETCH_KEY, autofetchToggle.checked ? '1' : '0');
  } catch {}
});

saveSessionBtn.addEventListener('click', () => {
  try {
    const val = sessionInput.value.trim();
    if (val) {
      localStorage.setItem(SESSION_KEY, val);
      sessionStorage.setItem(SESSION_KEY, val);
    } else {
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    }
  } catch {}
  updateSessionStatusBadge();
  settingsDialog.close();
  if (input.value.trim()) {
    runFetch(input.value.trim());
  }
});

clearSessionBtn.addEventListener('click', () => {
  sessionInput.value = '';
  try {
    localStorage.removeItem(SESSION_KEY);
    sessionStorage.removeItem(SESSION_KEY);
  } catch {}
  updateSessionStatusBadge();
});

// --- Mode tabs & quick samples ---
modeTabs.forEach((tab) => {
  tab.addEventListener('click', () => {
    modeTabs.forEach((t) => {
      t.classList.remove('is-active');
      t.setAttribute('aria-selected', 'false');
    });
    tab.classList.add('is-active');
    tab.setAttribute('aria-selected', 'true');
    const cfg = MODE_CONFIG[tab.dataset.mode] || MODE_CONFIG.auto;
    input.placeholder = cfg.placeholder;
    urlHint.innerHTML = cfg.hint;
    input.focus();
  });
});

document.querySelectorAll('.chip-btn').forEach((chip) => {
  chip.addEventListener('click', () => {
    input.value = chip.dataset.sample || '';
    clearBtn.hidden = false;
    syncValidationAria(input);
    runFetch(input.value);
  });
});

clearBtn.addEventListener('click', () => {
  input.value = '';
  clearBtn.hidden = true;
  input.classList.remove('user-invalid-fallback', 'user-valid-fallback');
  syncValidationAria(input);
  input.focus();
});

pasteBtn.addEventListener('click', async () => {
  try {
    const clip = (await navigator.clipboard.readText()).trim();
    if (!clip) return;
    input.value = clip;
    clearBtn.hidden = false;
    syncValidationAria(input);
    if (input.validity.valid) {
      runFetch(clip);
    }
  } catch {
    input.focus();
  }
});

input.addEventListener('paste', () => {
  setTimeout(() => {
    clearBtn.hidden = input.value.length === 0;
    syncValidationAria(input);
    if (getAutoFetchEnabled() && input.validity.valid) {
      runFetch(input.value.trim());
    }
  }, 15);
});

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== input && !settingsDialog.open && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) {
    e.preventDefault();
    input.focus();
    input.select();
  } else if (e.key === 'Escape' && document.activeElement === input && input.value) {
    input.value = '';
    clearBtn.hidden = true;
  }
});

// --- History persistence ---
function loadHistory() {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveToHistory(entry) {
  try {
    const list = loadHistory().filter((x) => x.query !== entry.query);
    list.unshift(entry);
    localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
    renderHistory();
  } catch {}
}

function renderHistory() {
  const list = loadHistory();
  if (list.length === 0) {
    historySection.hidden = true;
    historyGrid.innerHTML = '';
    return;
  }
  historySection.hidden = false;
  historyGrid.innerHTML = list.map((item) => `
    <button type="button" class="history-item" data-query="${escapeHtml(item.query)}">
      ${item.thumb
        ? `<img class="history-thumb" src="${escapeHtml(proxyUrl(item.thumb))}" alt="" loading="lazy" width="42" height="42">`
        : `<span class="history-thumb" aria-hidden="true"></span>`}
      <span class="history-meta">
        <strong>${escapeHtml(item.title)}</strong>
        <span>${escapeHtml(item.kind.toUpperCase())}</span>
      </span>
    </button>
  `).join('');

  historyGrid.querySelectorAll('.history-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      input.value = btn.dataset.query || '';
      clearBtn.hidden = false;
      runFetch(input.value);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

clearHistoryBtn.addEventListener('click', () => {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {}
  renderHistory();
});

// --- Renderers ---
function showSkeleton() {
  resultRegion.setAttribute('aria-busy', 'true');
  resultRegion.innerHTML = `
    <div class="skeleton-card" aria-label="Loading Instagram media">
      <div class="skel skel-media"></div>
      <div class="skel-lines">
        <div class="skel skel-line short"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-line"></div>
        <div class="skel skel-btn"></div>
      </div>
    </div>
  `;
}

function renderError(errPayload) {
  resultRegion.setAttribute('aria-busy', 'false');
  const fallbackBtn = errPayload.username
    ? `<button type="button" class="secondary-btn" id="fallback-profile-btn">Load @${escapeHtml(errPayload.username)} Profile</button>`
    : '';
  const settingsOpenBtn = errPayload.requiresSession
    ? `<button type="button" class="secondary-btn" id="err-settings-btn">${serverSessionActive ? 'Optional Session Override' : 'Session Settings'}</button>`
    : '';

  resultRegion.innerHTML = `
    <div class="error-card" role="alert">
      <div>
        <strong>Unable to Load Media</strong>
        <p>${escapeHtml(errPayload.error || 'Request failed.')}</p>
      </div>
      <div style="display:flex;gap:0.5rem;flex-wrap:wrap;">
        ${fallbackBtn}
        ${settingsOpenBtn}
      </div>
    </div>
  `;

  document.getElementById('fallback-profile-btn')?.addEventListener('click', () => {
    input.value = `@${errPayload.username}`;
    runFetch(input.value);
  });
  document.getElementById('err-settings-btn')?.addEventListener('click', () => settingsDialog.showModal());
}

/**
 * Applies a subtle 3x3 unsharp-mask convolution to sharpen upscaled avatars without artifacts.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} width
 * @param {number} height
 * @param {number} [amount]
 */
function applyUnsharpPass(ctx, width, height, amount = 0.25) {
  const src = ctx.getImageData(0, 0, width, height);
  const dst = ctx.createImageData(width, height);
  const s = src.data;
  const d = dst.data;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        d[idx] = s[idx];
        d[idx + 1] = s[idx + 1];
        d[idx + 2] = s[idx + 2];
        d[idx + 3] = s[idx + 3];
        continue;
      }
      const up = ((y - 1) * width + x) * 4;
      const dn = ((y + 1) * width + x) * 4;
      const lt = (y * width + (x - 1)) * 4;
      const rt = (y * width + (x + 1)) * 4;
      for (let c = 0; c < 3; c++) {
        const center = s[idx + c];
        const avgNeighbors = (s[up + c] + s[dn + c] + s[lt + c] + s[rt + c]) * 0.25;
        const val = center + (center - avgNeighbors) * amount;
        d[idx + c] = val < 0 ? 0 : (val > 255 ? 255 : val);
      }
      d[idx + 3] = s[idx + 3];
    }
  }
  ctx.putImageData(dst, 0, 0);
}

/**
 * Renders a high-quality resized/sharpened avatar Blob or returns `{ direct: true }` when native CDN image already meets targetSize.
 * @param {string} rawUrl
 * @param {string} preset - '1080-jpg' | '1080-png' | '640-jpg' | 'raw'
 */
async function buildEnhancedAvatarResult(rawUrl, preset) {
  if (preset === 'raw') {
    return { direct: true, ext: 'jpg', targetSize: null };
  }

  const [sizeStr, fmt] = preset.split('-');
  const targetSize = parseInt(sizeStr, 10) || 1080;
  const mime = fmt === 'png' ? 'image/png' : 'image/jpeg';
  const ext = fmt === 'png' ? 'png' : 'jpg';

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to load image for resizing'));
    el.src = proxyUrl(rawUrl);
  });

  if (img.naturalWidth >= targetSize && img.naturalHeight >= targetSize && fmt === 'jpg') {
    return { direct: true, ext: 'jpg', targetSize: img.naturalWidth };
  }

  let curW = img.naturalWidth || 150;
  let curH = img.naturalHeight || 150;
  let canvas = document.createElement('canvas');
  canvas.width = curW;
  canvas.height = curH;
  let ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);

  while (curW * 2 < targetSize && curH * 2 < targetSize) {
    const nextW = curW * 2;
    const nextH = curH * 2;
    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(canvas, 0, 0, nextW, nextH);
    canvas = stepCanvas;
    ctx = stepCtx;
    curW = nextW;
    curH = nextH;
  }

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = targetSize;
  finalCanvas.height = targetSize;
  const finalCtx = finalCanvas.getContext('2d');
  finalCtx.imageSmoothingEnabled = true;
  finalCtx.imageSmoothingQuality = 'high';
  finalCtx.drawImage(canvas, 0, 0, targetSize, targetSize);

  if (curW < targetSize) {
    applyUnsharpPass(finalCtx, targetSize, targetSize, 0.28);
  }

  const blob = await new Promise((resolve) => finalCanvas.toBlob(resolve, mime, 0.96));
  return { direct: false, blob, ext, targetSize };
}

/**
 * Triggers a download of the enhanced (or native HD) profile picture.
 */
async function downloadAvatarWithQuality(rawUrl, baseName, preset, knownSize = null) {
  const result = await buildEnhancedAvatarResult(rawUrl, preset);
  if (result.direct) {
    const size = result.targetSize || knownSize;
    const finalName = size ? `${baseName}-${size}x${size}` : baseName;
    window.location.href = downloadUrl(rawUrl, finalName);
    return;
  }
  const blobUrl = URL.createObjectURL(result.blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = `${baseName}-${result.targetSize}x${result.targetSize}.${result.ext}`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
}

/**
 * Opens the avatar in a Chrome-style dark image-only tab at full HD resolution.
 */
async function openAvatarInImageTab(rawUrl, preset) {
  const result = await buildEnhancedAvatarResult(rawUrl, preset);
  if (result.direct) {
    window.open(proxyUrl(rawUrl), '_blank', 'noopener,noreferrer');
    return;
  }
  const blobUrl = URL.createObjectURL(result.blob);
  window.open(blobUrl, '_blank', 'noopener,noreferrer');
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}

// --- Zoomable Fullscreen Image Lightbox ---
let lightboxZoom = 1;
let lightboxState = { rawUrl: '', baseName: '', getPreset: () => '1080-jpg' };
let lightboxBlobUrl = null;

function setLightboxZoom(nextZoom) {
  lightboxZoom = Math.min(3.5, Math.max(0.5, Number(nextZoom.toFixed(2))));
  lightboxImg.style.transform = `scale(${lightboxZoom})`;
  lightboxImg.classList.toggle('is-zoomed', lightboxZoom > 1.05);
  zoomLevelLabel.textContent = `${Math.round(lightboxZoom * 100)}%`;
}

async function openAvatarLightbox({ title, rawUrl, baseName, getPreset }) {
  lightboxState = { rawUrl, baseName, getPreset };
  lightboxTitle.textContent = title;
  setLightboxZoom(1);
  if (lightboxBlobUrl) {
    URL.revokeObjectURL(lightboxBlobUrl);
    lightboxBlobUrl = null;
  }
  // Immediately show proxied image, then upgrade in-place to enhanced 1080x1080 if needed
  lightboxImg.src = proxyUrl(rawUrl);
  imageLightbox.showModal();
  try {
    const res = await buildEnhancedAvatarResult(rawUrl, getPreset());
    if (!res.direct && res.blob && imageLightbox.open) {
      lightboxBlobUrl = URL.createObjectURL(res.blob);
      lightboxImg.src = lightboxBlobUrl;
    }
  } catch {}
}

zoomInBtn?.addEventListener('click', () => setLightboxZoom(lightboxZoom + 0.5));
zoomOutBtn?.addEventListener('click', () => setLightboxZoom(lightboxZoom - 0.5));
lightboxImg?.addEventListener('click', () => setLightboxZoom(lightboxZoom > 1.1 ? 1 : 2));
lightboxStage?.addEventListener('wheel', (e) => {
  e.preventDefault();
  setLightboxZoom(lightboxZoom + (e.deltaY < 0 ? 0.25 : -0.25));
}, { passive: false });

lightboxTabBtn?.addEventListener('click', () => {
  if (lightboxState.rawUrl) openAvatarInImageTab(lightboxState.rawUrl, lightboxState.getPreset());
});
lightboxDlBtn?.addEventListener('click', () => {
  if (lightboxState.rawUrl) {
    downloadAvatarWithQuality(lightboxState.rawUrl, lightboxState.baseName, lightboxState.getPreset(), lightboxState.knownSize || null);
  }
});
closeLightboxBtn?.addEventListener('click', () => imageLightbox.close());
imageLightbox?.addEventListener('click', (e) => {
  if (e.target === imageLightbox || e.target === lightboxStage) imageLightbox.close();
});
imageLightbox?.addEventListener('close', () => {
  if (lightboxBlobUrl) {
    URL.revokeObjectURL(lightboxBlobUrl);
    lightboxBlobUrl = null;
  }
});

function renderProfile(data, meta) {
  resultRegion.setAttribute('aria-busy', 'false');
  const avatarProxied = data.avatarUrl ? proxyUrl(data.avatarUrl) : '';
  const dlName = `apex-${data.username}-avatar`;
  const verifiedHtml = data.isVerified ? '<span class="verified-badge" title="Verified Account">&#10003;</span>' : '';
  const avW = data.avatarWidth || 150;
  const avH = data.avatarHeight || 150;
  const isNativeHd = avW >= 640;
  const isOriginalHd = data.avatarSource === 'original-hd' || data.avatarSource === 'session-original-hd';
  const resBadge = isOriginalHd
    ? `${avW}×${avH} Original HD`
    : (data.avatarSource === 'threads-hd' ? `${avW}×${avH} HD` : `${avW}×${avH} Source`);

  const stats = [
    data.followersCount != null ? `<div class="stat-chip"><span>Followers</span><strong>${escapeHtml(formatCompact(data.followersCount))}</strong></div>` : '',
    data.followingCount != null ? `<div class="stat-chip"><span>Following</span><strong>${escapeHtml(formatCompact(data.followingCount))}</strong></div>` : '',
    data.postsCount != null ? `<div class="stat-chip"><span>Posts</span><strong>${escapeHtml(formatCompact(data.postsCount))}</strong></div>` : ''
  ].filter(Boolean).join('');

  const highlightsHtml = Array.isArray(data.highlights) && data.highlights.length > 0
    ? `
      <div class="highlights-strip">
        <div class="carousel-head">
          <h3>Story Highlights (${data.highlights.length})</h3>
          <span class="pill">Click any highlight to view &amp; download</span>
        </div>
        <div class="highlights-row" role="list">
          ${data.highlights.map((hl) => `
            <button type="button" class="highlight-item" role="listitem" data-open-highlight="${escapeHtml(hl.canonicalUrl)}" title="${escapeHtml(hl.title)}">
              <span class="highlight-ring">
                ${hl.coverUrl
                  ? `<img src="${escapeHtml(proxyUrl(hl.coverUrl))}" alt="${escapeHtml(hl.title)}" loading="lazy">`
                  : `<span class="highlight-fallback" aria-hidden="true">&#9733;</span>`}
              </span>
              <span class="highlight-title">${escapeHtml(hl.title)}</span>
            </button>
          `).join('')}
        </div>
      </div>
    `
    : (data.highlightsRequiresSession && !serverSessionActive && !getSessionId()
        ? `
          <div class="highlights-strip">
            <div class="hd-tip" style="margin-top:0;">
              <span><strong>Story Highlights:</strong> Instagram requires an account session to list Highlights. Configure <code>IG_SESSION_ID</code> in <code>.env</code> once for zero-cookie mobile &amp; desktop access, or add one in Settings.</span>
              <button type="button" id="unlock-highlights-btn" class="secondary-btn" style="flex:0 0 auto;min-height:34px;padding:0.35rem 0.8rem;">Session Settings</button>
            </div>
          </div>
        `
        : '');

  const recentHtml = Array.isArray(data.recentMedia) && data.recentMedia.length > 0
    ? `
      <div class="carousel-strip">
        <div class="carousel-head">
          <h3>Latest Public Posts &amp; Reels (${data.recentMedia.length})</h3>
          <span class="pill">Click any post to load full media</span>
        </div>
        <div class="carousel-grid">
          ${data.recentMedia.map((post, idx) => `
            <div class="slide-card">
              <div class="slide-thumb-wrap" data-open-post="${escapeHtml(post.canonicalUrl)}">
                <img src="${escapeHtml(proxyUrl(post.thumbnailUrl))}" alt="Post ${idx + 1} by @${escapeHtml(data.username)}" loading="lazy">
                <span class="slide-badge">${post.type === 'video' ? 'VIDEO / REEL' : 'PHOTO'}</span>
              </div>
              <div class="slide-actions">
                <span>${post.width && post.height ? `${post.width}×${post.height}` : `#${idx + 1}`}</span>
                <div style="display:flex;gap:0.3rem;">
                  <button type="button" class="mini-dl-btn" data-open-post="${escapeHtml(post.canonicalUrl)}">Open</button>
                  <a class="mini-dl-btn" href="${escapeHtml(downloadUrl(post.url, `apex-${data.username}-${post.shortcode}`))}">Save</a>
                </div>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `
    : '';

  resultRegion.innerHTML = `
    <article class="result-card">
      <div class="result-topbar">
        <div class="author-meta">
          ${avatarProxied ? `<img class="author-avatar" src="${escapeHtml(avatarProxied)}" alt="" width="40" height="40">` : ''}
          <div>
            <div class="author-name-row">@${escapeHtml(data.username)} ${verifiedHtml}</div>
            <div class="author-sub">${escapeHtml(data.fullName || '')}</div>
          </div>
        </div>
        <div class="telemetry-badges">
          <span class="pill">${escapeHtml(resBadge)}</span>
          <span class="pill pill-kind">PROFILE</span>
          <span class="pill pill-speed">${meta.fetchMs} ms · ${escapeHtml(meta.cache)}</span>
        </div>
      </div>

      <div class="profile-body">
        <div class="avatar-preview-box">
          ${avatarProxied ? `<img id="profile-avatar-img" class="avatar-large" src="${escapeHtml(avatarProxied)}" alt="@${escapeHtml(data.username)} profile picture (click to zoom)" title="Click to zoom full view" fetchpriority="high" width="168" height="168">` : ''}
          <div class="avatar-preview-actions">
            <button type="button" id="zoom-avatar-btn" class="chip-btn">Zoom Full View</button>
            <button type="button" id="toggle-avatar-shape" class="chip-btn">Square / Circle</button>
          </div>
        </div>
        <div class="profile-info">
          <h2>${escapeHtml(data.fullName || data.username)} ${verifiedHtml}</h2>
          <div class="profile-handle">@${escapeHtml(data.username)} · <a href="${escapeHtml(data.canonicalUrl)}" target="_blank" rel="noopener noreferrer" style="color:inherit;">Open on Instagram</a></div>
          ${stats ? `<div class="stats-row">${stats}</div>` : ''}
          ${data.biography ? `<p class="profile-bio">${escapeHtml(data.biography)}</p>` : ''}
          ${data.avatarUrl ? `
            <div class="action-stack" style="margin-top:1rem;">
              <select id="avatar-quality-select" class="avatar-select" aria-label="Download resolution and format">
                ${isNativeHd ? `<option value="raw" selected>Native HD (${avW}×${avH} Original)</option>` : ''}
                <option value="1080-jpg" ${!isNativeHd ? 'selected' : ''}>${isNativeHd ? '1080×1080 HD (JPG)' : `Upscale 1080×1080 (from ${avW}×${avH})`}</option>
                <option value="1080-png">${isNativeHd ? '1080×1080 HD (PNG)' : `Upscale 1080×1080 PNG (from ${avW}×${avH})`}</option>
                <option value="640-jpg">${isNativeHd ? '640×640 HD (JPG)' : `Upscale 640×640 (from ${avW}×${avH})`}</option>
                ${!isNativeHd ? `<option value="raw">Raw Source (${avW}×${avH})</option>` : ''}
              </select>
              <button type="button" id="avatar-hd-download-btn" class="download-btn">
                ${isNativeHd ? `Download HD (${avW}×${avH})` : 'Download Resized (1080×1080)'}
              </button>
              <button type="button" id="avatar-open-tab-btn" class="secondary-btn">Open Image Tab</button>
            </div>
            ${!isNativeHd ? `
              <div class="hd-tip">
                <span><strong>Why this looks blurry:</strong> Instagram only sends a ${avW}×${avH} thumbnail to logged-out requests for accounts without Threads (upscaling cannot restore missing pixels). Paste your Chrome <code>sessionid</code> once to download the true crystal-clear 1080×1080 original.</span>
                <button type="button" id="unlock-native-hd-btn" class="download-btn" style="flex:0 0 auto;min-height:36px;padding:0.4rem 0.9rem;">Unlock Native 1080px</button>
              </div>
            ` : ''}
          ` : ''}
        </div>
      </div>

      ${highlightsHtml}
      ${recentHtml}
    </article>
  `;

  document.getElementById('toggle-avatar-shape')?.addEventListener('click', () => {
    document.getElementById('profile-avatar-img')?.classList.toggle('is-square');
  });

  document.getElementById('unlock-native-hd-btn')?.addEventListener('click', () => settingsDialog.showModal());
  document.getElementById('unlock-highlights-btn')?.addEventListener('click', () => settingsDialog.showModal());

  const qualitySelect = document.getElementById('avatar-quality-select');
  const dlBtn = document.getElementById('avatar-hd-download-btn');
  const getSelectedPreset = () => qualitySelect?.value || (isNativeHd ? 'raw' : '1080-jpg');

  const openLightbox = () => {
    if (!data.avatarUrl) return;
    openAvatarLightbox({
      title: `@${data.username} · ${resBadge}`,
      rawUrl: data.avatarUrl,
      baseName: dlName,
      getPreset: getSelectedPreset
    });
    lightboxState.knownSize = isNativeHd ? avW : null;
  };

  document.getElementById('profile-avatar-img')?.addEventListener('click', openLightbox);
  document.getElementById('zoom-avatar-btn')?.addEventListener('click', openLightbox);
  document.getElementById('avatar-open-tab-btn')?.addEventListener('click', () => {
    if (data.avatarUrl) openAvatarInImageTab(data.avatarUrl, getSelectedPreset());
  });
  qualitySelect?.addEventListener('change', () => {
    if (!dlBtn) return;
    const labelMap = {
      '1080-jpg': 'Download HD (1080×1080 JPG)',
      '1080-png': 'Download HD (1080×1080 PNG)',
      '640-jpg': 'Download HD (640×640 JPG)',
      'raw': isNativeHd ? `Download HD (${avW}×${avH})` : `Download Raw (${avW}×${avH})`
    };
    dlBtn.textContent = labelMap[qualitySelect.value] || 'Download Profile Pic';
  });

  dlBtn?.addEventListener('click', async () => {
    if (!data.avatarUrl) return;
    const origText = dlBtn.textContent;
    dlBtn.disabled = true;
    dlBtn.textContent = 'Preparing HD...';
    try {
      await downloadAvatarWithQuality(data.avatarUrl, dlName, getSelectedPreset(), isNativeHd ? avW : null);
    } catch {
      window.location.href = downloadUrl(data.avatarUrl, isNativeHd ? `${dlName}-${avW}x${avH}` : dlName);
    } finally {
      dlBtn.disabled = false;
      dlBtn.textContent = origText;
    }
  });

  resultRegion.querySelectorAll('[data-open-post], [data-open-highlight]').forEach((el) => {
    el.addEventListener('click', () => {
      const targetUrl = el.dataset.openPost || el.dataset.openHighlight;
      if (!targetUrl) return;
      input.value = targetUrl;
      clearBtn.hidden = false;
      runFetch(targetUrl);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function renderMedia(data, meta) {
  resultRegion.setAttribute('aria-busy', 'false');
  const primary = data.items[0];
  const username = data.author?.username || 'instagram';
  const baseFilename = data.kind === 'highlight'
    ? `apex-${username}-highlight-${data.shortcode}`
    : (data.kind === 'story' ? `apex-${username}-story-${data.shortcode}` : `apex-${username}-${data.shortcode}`);
  const verifiedHtml = data.author?.isVerified ? '<span class="verified-badge" title="Verified">&#10003;</span>' : '';
  const slidesHeading = data.kind === 'highlight'
    ? `Highlight Slides (${data.items.length} items)`
    : (data.kind === 'story' ? `Story Slides (${data.items.length} items)` : `Carousel Slides (${data.items.length} items)`);
  const subLabel = data.kind === 'highlight'
    ? `${data.title ? `Highlight: <strong>${escapeHtml(data.title)}</strong> · ` : ''}ID: <code>${escapeHtml(data.shortcode)}</code>`
    : `Shortcode: <code>${escapeHtml(data.shortcode)}</code>`;

  const renderStageHtml = (item) => {
    if (item.type === 'video') {
      const posterAttr = item.thumbnailUrl ? `poster="${escapeHtml(proxyUrl(item.thumbnailUrl))}"` : '';
      return `<video controls playsinline preload="metadata" ${posterAttr} src="${escapeHtml(proxyUrl(item.url))}"></video>`;
    }
    return `<img src="${escapeHtml(proxyUrl(item.url))}" alt="Instagram media by ${escapeHtml(username)}" fetchpriority="high">`;
  };

  const statsHtml = [
    data.stats?.views != null ? `<div class="stat-chip"><span>Views</span><strong>${escapeHtml(formatCompact(data.stats.views))}</strong></div>` : '',
    data.stats?.likes != null ? `<div class="stat-chip"><span>Likes</span><strong>${escapeHtml(formatCompact(data.stats.likes))}</strong></div>` : '',
    data.stats?.comments != null ? `<div class="stat-chip"><span>Comments</span><strong>${escapeHtml(formatCompact(data.stats.comments))}</strong></div>` : '',
    primary.duration != null ? `<div class="stat-chip"><span>Duration</span><strong>${escapeHtml(formatDuration(primary.duration))}</strong></div>` : '',
    primary.width && primary.height ? `<div class="stat-chip"><span>Resolution</span><strong>${primary.width}×${primary.height}</strong></div>` : ''
  ].filter(Boolean).join('');

  const musicHtml = data.music?.song
    ? `<div class="music-banner">&#9835; <strong>${escapeHtml(data.music.song)}</strong>${data.music.artist ? ` · ${escapeHtml(data.music.artist)}` : ''}</div>`
    : '';

  const slidesHtml = data.items.length > 1
    ? `
      <div class="carousel-strip">
        <div class="carousel-head">
          <h3>${slidesHeading}</h3>
          <button type="button" id="download-zip-btn" class="secondary-btn">Download All (.zip)</button>
        </div>
        <div class="carousel-grid">
          ${data.items.map((item) => `
            <div class="slide-card">
              <div class="slide-thumb-wrap" data-slide-index="${item.index - 1}" title="Preview slide ${item.index}">
                <img src="${escapeHtml(proxyUrl(item.thumbnailUrl || item.url))}" alt="Slide ${item.index}" loading="lazy">
                <span class="slide-badge">${item.type === 'video' ? 'VIDEO' : 'PHOTO'} #${item.index}</span>
              </div>
              <div class="slide-actions">
                <span>${item.width && item.height ? `${item.width}×${item.height}` : `Slide ${item.index}`}</span>
                <a class="mini-dl-btn" href="${escapeHtml(downloadUrl(item.url, `${baseFilename}-${item.index}`))}">Save</a>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `
    : '';

  resultRegion.innerHTML = `
    <article class="result-card">
      <div class="result-topbar">
        <div class="author-meta">
          ${data.author?.avatarUrl ? `<img class="author-avatar" src="${escapeHtml(proxyUrl(data.author.avatarUrl))}" alt="" width="40" height="40">` : ''}
          <div>
            <div class="author-name-row">${data.author?.username ? `@${escapeHtml(data.author.username)}` : 'Instagram Post'} ${verifiedHtml}</div>
            <div class="author-sub">${subLabel}</div>
          </div>
        </div>
        <div class="telemetry-badges">
          <span class="pill pill-kind">${escapeHtml(data.kind)}</span>
          <span class="pill pill-speed">${meta.fetchMs} ms · ${escapeHtml(meta.cache)}</span>
        </div>
      </div>

      <div class="result-body">
        <div class="media-stage" id="media-stage">
          ${renderStageHtml(primary)}
        </div>
        <div class="result-details">
          ${statsHtml ? `<div class="stats-row">${statsHtml}</div>` : ''}
          ${musicHtml}
          ${data.caption ? `<div class="caption-box" id="caption-box">${escapeHtml(data.caption)}</div>` : ''}
          <div class="action-stack">
            <a id="primary-dl-btn" class="download-btn" href="${escapeHtml(downloadUrl(primary.url, baseFilename))}">
              Download ${primary.type === 'video' ? 'Video (MP4)' : 'Photo (HD)'}
            </a>
            ${primary.type === 'video' && primary.thumbnailUrl
              ? `<a class="secondary-btn" href="${escapeHtml(downloadUrl(primary.thumbnailUrl, `${baseFilename}-cover`))}">Cover JPG</a>`
              : ''}
            ${data.caption
              ? `<button type="button" id="copy-caption-btn" class="secondary-btn">Copy Caption</button>`
              : ''}
            <a class="secondary-btn" href="${escapeHtml(data.canonicalUrl)}" target="_blank" rel="noopener noreferrer">Source</a>
          </div>
        </div>
      </div>

      ${slidesHtml}
    </article>
  `;

  document.getElementById('copy-caption-btn')?.addEventListener('click', async (e) => {
    try {
      await navigator.clipboard.writeText(data.caption);
      e.currentTarget.textContent = 'Copied!';
      setTimeout(() => { e.currentTarget.textContent = 'Copy Caption'; }, 1400);
    } catch {}
  });

  // Switch preview stage when clicking any carousel slide
  resultRegion.querySelectorAll('[data-slide-index]').forEach((thumb) => {
    thumb.addEventListener('click', () => {
      const idx = Number(thumb.dataset.slideIndex);
      const item = data.items[idx];
      if (!item) return;
      const stage = document.getElementById('media-stage');
      if (stage) stage.innerHTML = renderStageHtml(item);
      const primaryDl = document.getElementById('primary-dl-btn');
      if (primaryDl) {
        primaryDl.href = downloadUrl(item.url, `${baseFilename}-${item.index}`);
        primaryDl.textContent = `Download Slide #${item.index} (${item.type === 'video' ? 'MP4' : 'JPG'})`;
      }
    });
  });

  // Batch ZIP download
  const zipBtn = document.getElementById('download-zip-btn');
  zipBtn?.addEventListener('click', async () => {
    const origText = zipBtn.textContent;
    zipBtn.disabled = true;
    zipBtn.textContent = 'Packing .zip...';
    try {
      const res = await fetch('/api/zip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: data.items, baseName: baseFilename })
      });
      if (!res.ok) throw new Error('ZIP failed');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `${baseFilename}.zip`;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
    } catch {
      zipBtn.textContent = 'Retry .zip';
    } finally {
      zipBtn.disabled = false;
      if (zipBtn.textContent === 'Packing .zip...') zipBtn.textContent = origText;
    }
  });
}

// --- Core Fetch Flow ---
async function runFetch(rawQuery) {
  const query = rawQuery.trim();
  if (!query) return;

  if (activeController) activeController.abort();
  activeController = new AbortController();

  fetchBtn.disabled = true;
  fetchBtn.classList.add('is-loading');
  showSkeleton();

  try {
    const headers = { 'Content-Type': 'application/json' };
    const sessionId = getSessionId();
    if (sessionId) headers['X-IG-Session'] = sessionId;

    const res = await fetch('/api/fetch', {
      method: 'POST',
      headers,
      body: JSON.stringify({ url: query }),
      signal: activeController.signal
    });

    const payload = await res.json();
    if (!res.ok || !payload.ok) {
      renderError(payload);
      return;
    }

    const meta = {
      fetchMs: payload.fetchMs ?? payload.totalMs,
      cache: payload.cache || 'MISS'
    };

    if (payload.data.kind === 'profile') {
      renderProfile(payload.data, meta);
      saveToHistory({
        query: `@${payload.data.username}`,
        title: `@${payload.data.username}`,
        kind: 'profile',
        thumb: payload.data.avatarUrl
      });
    } else {
      renderMedia(payload.data, meta);
      saveToHistory({
        query: payload.data.canonicalUrl,
        title: payload.data.author?.username ? `@${payload.data.author.username} · ${payload.data.shortcode}` : payload.data.shortcode,
        kind: payload.data.kind,
        thumb: payload.data.items?.[0]?.thumbnailUrl || payload.data.items?.[0]?.url
      });
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    renderError({ error: err.message || 'Network error while fetching media.' });
  } finally {
    fetchBtn.disabled = false;
    fetchBtn.classList.remove('is-loading');
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!input.checkValidity()) {
    syncValidationAria(input, true, true);
    input.focus();
    return;
  }
  runFetch(input.value);
});

renderHistory();
