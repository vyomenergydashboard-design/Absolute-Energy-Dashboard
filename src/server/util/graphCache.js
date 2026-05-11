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
const lineCache = new GraphCache(300); // 5 mins
const barCache = new GraphCache(600);  // 10 mins

module.exports = { lineCache, barCache };
