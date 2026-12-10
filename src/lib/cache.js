/**
 * High-speed in-memory LRU cache with TTL and in-flight request coalescing.
 * Avoids redundant upstream calls for concurrent or repeat Instagram URLs.
 */

export class FastMediaCache {
  /**
   * @param {{ maxEntries?: number, ttlMs?: number }} [options]
   */
  constructor({ maxEntries = 500, ttlMs = 10 * 60 * 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    /** @type {Map<string, { value: any, expiresAt: number }>} */
    this.store = new Map();
    /** @type {Map<string, Promise<any>>} */
    this.inflight = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  /**
   * @param {string} key
   * @returns {any|undefined}
   */
  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh recency in Map
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  /**
   * @param {string} key
   * @param {any} value
   * @param {number} [ttlMs]
   */
  set(key, value, ttlMs = this.ttlMs) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlMs
    });
  }

  /**
   * Returns cached value if fresh, coalesces concurrent identical fetches, or computes via loader.
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} loader
   * @returns {Promise<{ data: T, cache: 'HIT'|'COALESCED'|'MISS', fetchMs: number }>}
   */
  async getOrCompute(key, loader) {
    const t0 = performance.now();
    const cached = this.get(key);
    if (cached !== undefined) {
      this.hits += 1;
      return {
        data: cached,
        cache: 'HIT',
        fetchMs: Math.max(0.1, Number((performance.now() - t0).toFixed(1)))
      };
    }

    const existingPromise = this.inflight.get(key);
    if (existingPromise) {
      const data = await existingPromise;
      return {
        data,
        cache: 'COALESCED',
        fetchMs: Math.max(0.1, Number((performance.now() - t0).toFixed(1)))
      };
    }

    this.misses += 1;
    const promise = (async () => {
      try {
        const result = await loader();
        this.set(key, result);
        return result;
      } finally {
        this.inflight.delete(key);
      }
    })();

    this.inflight.set(key, promise);
    const data = await promise;
    return {
      data,
      cache: 'MISS',
      fetchMs: Math.max(0.1, Number((performance.now() - t0).toFixed(1)))
    };
  }

  stats() {
    return {
      entries: this.store.size,
      inflight: this.inflight.size,
      hits: this.hits,
      misses: this.misses
    };
  }
}
