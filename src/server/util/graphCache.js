/**
 * Simple In-Memory TTL Cache
 * Used to cache heavy graph/reading queries.
 */
class GraphCache {
    constructor(ttlSeconds = 300) { // Default 5 minutes
        this.cache = new Map();
        this.ttl = ttlSeconds * 1000;
    }

    get(key) {
        const item = this.cache.get(key);
        if (!item) return null;

        if (Date.now() > item.expiry) {
            this.cache.delete(key);
            return null;
        }

        return item.value;
    }

    set(key, value) {
        // Never cache empty results — they likely represent a transient state
        // (e.g., data just deleted or not yet arrived) and would poison the cache.
        if (value && typeof value === 'object') {
            const hasData = Object.values(value).some(arr => Array.isArray(arr) && arr.length > 0);
            if (!hasData) return;
        }
        const expiry = Date.now() + this.ttl;
        this.cache.set(key, { value, expiry });
    }

    generateKey(type, params) {
        return `${type}:${JSON.stringify(params)}`;
    }

    clear() {
        this.cache.clear();
    }
}

// Singleton instances for different data types
const lineCache = new GraphCache(60);   // 60 seconds — keeps live/today charts fresh
const barCache = new GraphCache(300);   // 5 mins — historical bar data is stable

module.exports = { lineCache, barCache };
