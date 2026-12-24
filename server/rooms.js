// Rooms: codes, seats, hosts, bots, reconnects. Owns the Game and decides what each player sees.
import crypto from 'node:crypto';
import { Game, GameError, scoreHaul } from './game.js';
import { botMove, BOT_LEVELS } from './bots.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
const BOT_NAMES = ['Wren', 'Juniper', 'Basil', 'Clover', 'Rowan', 'Sorrel', 'Hazel', 'Fennel'];
export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 3;

export class RoomError extends Error {}

function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
  if (!s) throw new RoomError('Enter a name');
  return s;
}

const newId = () => crypto.randomBytes(6).toString('hex');
const newToken = () => crypto.randomBytes(18).toString('base64url');

export class Room {
  constructor(code, { timing, onChange }) {
    this.code = code;
    this.players = []; // join order = seat order once the game starts
    this.hostId = null;
    this.options = { length: 'full', hiddenHarvest: false };
    this.game = null;
    this.ready = new Set();
    this.timing = timing;
    this.onChange = onChange;
    this.botTimer = null;
    this.lastActive = Date.now();
    this.emptySince = Date.now();
    this.seq = 0;
  }

  // ---------- membership
  uniqueName(name, exceptId) {
    const taken = new Set(this.players.filter((p) => p.id !== exceptId).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const n = `${name.slice(0, 13)} ${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
  }

  addHuman(rawName) {
    const name = cleanName(rawName);
    if (this.game) {
      // Mid-game: take over a bot's seat if there is one.
      const seat = this.players.find((p) => p.isBot);
      if (!seat) throw new RoomError('That game is already under way and every seat is taken');
      seat.isBot = false;
      seat.botLevel = null;
      seat.name = this.uniqueName(name, seat.id);
      seat.token = newToken();
      seat.connected = true;
      this.touch();
      return seat;
    }
    if (this.players.length >= MAX_PLAYERS) throw new RoomError('That room is full (4 players)');
    const p = {
      id: newId(), token: newToken(), name: this.uniqueName(name), isBot: false, botLevel: null,
      connected: true, disconnectedAt: null,
    };
    this.players.push(p);
    if (!this.hostId || !this.humanById(this.hostId)) this.hostId = p.id;
    this.touch();
    return p;
  }

  addBot(byId, level = 'hard') {
    this.requireHost(byId);
    if (this.game) throw new RoomError('The game has started');
    if (this.players.length >= MAX_PLAYERS) throw new RoomError('The table is full');
    if (!BOT_LEVELS.includes(level)) level = 'hard';
    const used = new Set(this.players.map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || `Bot ${this.players.length + 1}`;
    this.players.push({ id: newId(), token: null, name, isBot: true, botLevel: level, connected: true, disconnectedAt: null });
    this.touch();
  }

  removePlayer(byId, targetId) {
    this.requireHost(byId);
    if (this.game) throw new RoomError('You cannot remove players during a game');
    if (targetId === byId) throw new RoomError('Use Leave to leave the room');
    this.players = this.players.filter((p) => p.id !== targetId);
    this.touch();
  }

  leave(id) {
    const p = this.byId(id);
    if (!p) return;
    if (this.game) {
      // Keep the seat; a bot finishes the game for them.
      p.isBot = true;
      p.botLevel = 'hard';
      p.token = null;
      p.connected = true;
      p.name = this.uniqueName(`${p.name} (bot)`, p.id);
    } else {
      this.players = this.players.filter((x) => x.id !== id);
    }
    this.ready.delete(id);
    this.fixHost();
    this.touch();
  }

  resume(token) {
    const p = this.players.find((x) => x.token && x.token === token);
    if (!p) throw new RoomError('Your seat in that room is gone');
    p.connected = true;
    p.disconnectedAt = null;
    this.fixHost();
    this.touch();
    return p;
  }

  setConnected(id, connected) {
    const p = this.byId(id);
    if (!p || p.isBot) return;
    p.connected = connected;
    p.disconnectedAt = connected ? null : Date.now();
    this.fixHost();
    this.touch();
  }

  fixHost() {
    const host = this.humanById(this.hostId);
    if (host && host.connected) return;
    const next = this.players.find((p) => !p.isBot && p.connected) || this.players.find((p) => !p.isBot);
    if (next) this.hostId = next.id;
  }

  byId(id) { return this.players.find((p) => p.id === id); }
  humanById(id) { const p = this.byId(id); return p && !p.isBot ? p : null; }
  humans() { return this.players.filter((p) => !p.isBot); }
  connectedHumans() { return this.players.filter((p) => !p.isBot && p.connected); }

  requireHost(id) {
    if (id !== this.hostId) throw new RoomError('Only the host can do that');
  }

  // ---------- lobby
  setOptions(byId, opts) {
    this.requireHost(byId);
    if (this.game) throw new RoomError('The game has started');
    if (opts.length === 'full' || opts.length === 'short') this.options.length = opts.length;
    if (typeof opts.hiddenHarvest === 'boolean') this.options.hiddenHarvest = opts.hiddenHarvest;
    this.touch();
  }

  start(byId, rng = Math.random) {
    this.requireHost(byId);
    if (this.game) throw new RoomError('The game has already started');
    const n = this.players.length;
    if (n < MIN_PLAYERS) throw new RoomError('You need 3 or 4 players. Add a bot to fill a seat.');
    this.game = new Game({
      nplayers: n,
      hands: this.options.length === 'short' ? 2 : n,
      hiddenHarvest: this.options.hiddenHarvest,
      rng,
      firstDealer: Math.floor(rng() * n),
    });
    this.ready.clear();
    this.touch();
  }

  rematch(byId) {
    this.requireHost(byId);
    if (!this.game || this.game.phase !== 'gameOver') throw new RoomError('Finish this game first');
    this.game = null;
    this.ready.clear();
    // Drop seats of players who left; their bots stay only if they were real bots from the lobby.
    this.players = this.players.filter((p) => !(p.isBot && p.name.endsWith('(bot)')));
    this.touch();
  }

  // ---------- game actions
  seatOf(id) { return this.players.findIndex((p) => p.id === id); }

  act(id, action, cardId) {
    const g = this.game;
    if (!g) throw new RoomError('No game in progress');
    const seat = this.seatOf(id);
    if (seat < 0) throw new RoomError('You are not seated in this game');
    try {
      if (action === 'play') g.play(seat, String(cardId));
      else if (action === 'pick') g.pick(seat, String(cardId));
      else throw new RoomError('Unknown action');
    } catch (e) {
      if (e instanceof GameError) throw new RoomError(e.message);
      throw e;
    }
    if (g.phase === 'handEnd') this.ready.clear();
    this.touch();
  }

  continueHand(id, force = false) {
    const g = this.game;
    if (!g || g.phase !== 'handEnd') throw new RoomError('The hand is not over');
    if (force) this.requireHost(id);
    else this.ready.add(id);
    const waiting = this.connectedHumans().filter((p) => !this.ready.has(p.id));
    if (force || waiting.length === 0) {
      g.nextHand();
      this.ready.clear();
    }
    this.touch();
  }

  // ---------- bots + change notification
  touch() {
    this.lastActive = Date.now();
    this.seq++;
    if (this.connectedHumans().length) this.emptySince = null;
    else if (!this.emptySince) this.emptySince = Date.now();
    this.scheduleBot();
    this.onChange?.(this);
  }

  scheduleBot() {
    clearTimeout(this.botTimer);
    this.botTimer = null;
    const g = this.game;
    if (!g || (g.phase !== 'play' && g.phase !== 'pick')) return;
    const { seat, action } = g.current();
    const p = this.players[seat];
    if (!p) return;
    let delay;
    if (p.isBot) {
      delay = action === 'pick' ? this.timing.botPick : this.timing.botPlay;
      if (action === 'play' && g.trick.length === 0 && g.lastTrick) delay += this.timing.trickPause;
    } else if (!p.connected) {
      delay = Math.max(this.timing.botPlay, p.disconnectedAt + this.timing.awayAutoplay - Date.now());
    } else {
      return;
    }
    const seq = this.seq;
    this.botTimer = setTimeout(() => {
      if (seq !== this.seq || !this.game) return;
      const cur = this.game.current();
      if (cur.seat !== seat) return;
      const m = botMove(this.game, seat, p.botLevel || 'hard');
      if (!m) return;
      if (m.action === 'play') this.game.play(seat, m.cardId);
      else this.game.pick(seat, m.cardId);
      if (this.game.phase === 'handEnd') this.ready.clear();
      this.touch();
    }, delay);
    this.botTimer.unref?.();
  }

  dispose() {
    clearTimeout(this.botTimer);
  }

  // ---------- views
  publicPlayers() {
    return this.players.map((p, seat) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      botLevel: p.botLevel,
      connected: p.isBot ? true : p.connected,
      isHost: p.id === this.hostId,
      seat,
    }));
  }

  viewFor(id) {
    const me = this.byId(id);
    const view = {
      code: this.code,
      you: me ? { id: me.id, seat: this.seatOf(me.id), isHost: me.id === this.hostId } : null,
      hostId: this.hostId,
      options: { ...this.options },
      players: this.publicPlayers(),
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      game: null,
    };
    const g = this.game;
    if (!g) return view;
    const seat = view.you?.seat ?? -1;
    const cur = g.current();
    const hr = g.visibleHarvestRank();
    const over = g.phase === 'handEnd' || g.phase === 'gameOver';
    view.game = {
      phase: g.phase,
      handNo: g.handNo,
      totalHands: g.totalHands,
      trickNo: g.trickNo,
      tricksPerHand: g.tricksPerHand,
      dealer: g.dealer,
      leader: g.leader,
      hiddenHarvest: g.hiddenHarvest,
      harvestCard: hr == null ? null : g.harvestCard,
      current: cur,
      trick: g.trick,
      ledSuit: g.ledSuit(),
      spoils: g.spoils,
      pickOrder: g.pickOrder,
      pickIdx: g.pickIdx,
      hand: seat >= 0 ? g.hands[seat] : [],
      legal: seat >= 0 && cur.action === 'play' && cur.seat === seat ? g.legalCards(seat).map((c) => c.id) : [],
      handCounts: g.hands.map((h) => h.length),
      hauls: g.hauls,
      haulScores: g.hauls.map((h) => {
        const s = scoreHaul(h, over ? g.harvestRank : hr);
        return { total: s.total, groups: s.groups, clean: s.clean };
      }),
      totals: g.totals,
      lastTrick: g.lastTrick,
      events: g.events.slice(-12),
      handResult: over ? g.handResult : null,
      history: g.history.map((h) => ({ hand: h.hand, scores: h.scores.map((s) => s.total) })),
      ready: [...this.ready],
      winners: g.phase === 'gameOver' ? g.winners() : null,
    };
    return view;
  }
}

export class RoomManager {
  constructor({ timing = {}, onChange, maxRooms = 500 } = {}) {
    this.rooms = new Map();
    this.timing = {
      botPlay: 900, botPick: 800, trickPause: 1400, awayAutoplay: 30000,
      ...timing,
    };
    this.onChange = onChange;
    this.maxRooms = maxRooms;
  }

  newCode() {
    for (let i = 0; i < 1000; i++) {
      let c = '';
      for (let j = 0; j < 4; j++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(c)) return c;
    }
    throw new RoomError('Could not make a room code, try again');
  }

  create(name) {
    if (this.rooms.size >= this.maxRooms) throw new RoomError('The server is full right now');
    cleanName(name);
    const code = this.newCode();
    const room = new Room(code, { timing: this.timing, onChange: (r) => this.onChange?.(r) });
    this.rooms.set(code, room);
    const player = room.addHuman(name);
    return { room, player };
  }

  get(code) {
    const room = this.rooms.get(String(code ?? '').trim().toUpperCase());
    if (!room) throw new RoomError('No room with that code');
    return room;
  }

  /** Delete rooms nobody is connected to, or that have sat idle a long time. */
  sweep(now = Date.now(), { emptyMs = 20 * 60 * 1000, idleMs = 12 * 60 * 60 * 1000 } = {}) {
    for (const [code, room] of this.rooms) {
      const empty = room.emptySince && now - room.emptySince > emptyMs;
      const idle = now - room.lastActive > idleMs;
      if (empty || idle) {
        room.dispose();
        this.rooms.delete(code);
      }
    }
  }
}
