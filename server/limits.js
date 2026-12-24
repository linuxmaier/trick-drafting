// Abuse limits for running on the open internet. Generous enough that a household
// behind one router never notices them.

/** Sliding-window counter: allow `limit` hits per `windowMs` for each key. */
export class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(key, now = Date.now()) {
    const cutoff = now - this.windowMs;
    const list = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    return true;
  }

  sweep(now = Date.now()) {
    const cutoff = now - this.windowMs;
    for (const [k, list] of this.hits) {
      if (!list.some((t) => t > cutoff)) this.hits.delete(k);
    }
  }
}

/**
 * The player's address. Behind Cloudflare the tunnel sets CF-Connecting-IP; behind another
 * proxy, the first X-Forwarded-For entry. Spoofing either only gets a client its own bucket.
 */
export function clientAddress(socket) {
  const h = socket.handshake.headers;
  const cf = h['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const xff = h['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  return socket.handshake.address;
}

export function limitsFromEnv(env = process.env) {
  const num = (k, d) => (Number.isFinite(Number(env[k])) && env[k] !== '' && env[k] != null ? Number(env[k]) : d);
  return {
    roomsPerWindow: num('ROOM_CREATE_LIMIT', 10),
    roomWindowMs: num('ROOM_CREATE_WINDOW_MS', 10 * 60 * 1000),
    eventsPerSecond: num('EVENTS_PER_SECOND', 20),
    connectionsPerAddress: num('CONNECTIONS_PER_ADDRESS', 40),
    maxRooms: num('MAX_ROOMS', 300),
  };
}
