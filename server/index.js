import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { RoomManager, RoomError } from './rooms.js';
import { RateLimiter, clientAddress, limitsFromEnv } from './limits.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createServer({ timing, publicUrl = process.env.PUBLIC_URL, limits = {} } = {}) {
  const lim = { ...limitsFromEnv(), ...limits };
  const app = express();
  app.set('trust proxy', true);
  const server = http.createServer(app);
  const io = new Server(server, {
    pingInterval: 10000,
    pingTimeout: 8000,
    maxHttpBufferSize: 16 * 1024, // every message is tiny
  });

  const manager = new RoomManager({
    timing,
    maxRooms: lim.maxRooms,
    onChange: (room) => broadcast(room),
  });
  const roomCreates = new RateLimiter({ limit: lim.roomsPerWindow, windowMs: lim.roomWindowMs });
  const connections = new Map(); // address -> open sockets

  function broadcast(room) {
    for (const p of room.players) {
      if (p.isBot || !p.socketId) continue;
      io.to(p.socketId).emit('state', room.viewFor(p.id));
    }
  }

  app.get('/healthz', (_req, res) => res.json({ ok: true, rooms: manager.rooms.size }));

  // QR code that opens the join screen with the room code filled in.
  app.get('/qr/:code.svg', async (req, res) => {
    const code = String(req.params.code).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    const base = publicUrl || `${req.protocol}://${req.get('host')}`;
    const svg = await QRCode.toString(`${base.replace(/\/$/, '')}/?room=${code}`, {
      type: 'svg', margin: 1, color: { dark: '#1d2b22', light: '#ffffff' },
    });
    res.type('image/svg+xml').set('Cache-Control', 'public, max-age=3600').send(svg);
  });

  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], maxAge: '5m' }));

  io.use((socket, next) => {
    const addr = clientAddress(socket);
    const open = connections.get(addr) || 0;
    if (open >= lim.connectionsPerAddress) return next(new Error('Too many connections from your network'));
    connections.set(addr, open + 1);
    socket.data.addr = addr;
    socket.once('disconnect', () => {
      const n = (connections.get(addr) || 1) - 1;
      if (n <= 0) connections.delete(addr); else connections.set(addr, n);
    });
    next();
  });

  io.on('connection', (socket) => {
    const events = new RateLimiter({ limit: lim.eventsPerSecond, windowMs: 1000 });
    const handle = (name, fn) => {
      socket.on(name, async (payload = {}, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!events.allow('e')) return reply({ ok: false, error: 'Slow down a little' });
        try {
          const result = await fn(payload || {});
          reply({ ok: true, ...(result || {}) });
        } catch (e) {
          if (e instanceof RoomError) reply({ ok: false, error: e.message });
          else {
            console.error(`[${name}]`, e);
            reply({ ok: false, error: 'Something went wrong' });
          }
        }
      });
    };

    const ctx = () => {
      const { code, playerId } = socket.data;
      if (!code) throw new RoomError('You are not in a room');
      const room = manager.get(code);
      if (!room.byId(playerId)) throw new RoomError('You are not in this room');
      return { room, playerId };
    };

    const attach = (room, player) => {
      // A player may only be in one room per socket.
      if (socket.data.code && socket.data.code !== room.code) {
        try {
          const old = manager.get(socket.data.code);
          old.setConnected(socket.data.playerId, false);
        } catch { /* old room gone */ }
      }
      socket.data.code = room.code;
      socket.data.playerId = player.id;
      player.socketId = socket.id;
      broadcast(room);
      return { code: room.code, playerId: player.id, token: player.token };
    };

    handle('room:create', ({ name }) => {
      if (!roomCreates.allow(socket.data.addr)) {
        throw new RoomError('Too many new rooms from your network. Try again in a few minutes.');
      }
      const { room, player } = manager.create(name);
      return attach(room, player);
    });

    handle('room:join', ({ code, name }) => {
      const room = manager.get(code);
      const player = room.addHuman(name);
      return attach(room, player);
    });

    handle('room:resume', ({ code, token }) => {
      const room = manager.get(code);
      const player = room.resume(String(token || ''));
      return attach(room, player);
    });

    handle('room:leave', () => {
      const { room, playerId } = ctx();
      room.leave(playerId);
      socket.data.code = null;
      socket.data.playerId = null;
    });

    handle('lobby:addBot', ({ level }) => { const { room, playerId } = ctx(); room.addBot(playerId, level); });
    handle('lobby:remove', ({ playerId: target }) => { const { room, playerId } = ctx(); room.removePlayer(playerId, target); });
    handle('lobby:options', (opts) => { const { room, playerId } = ctx(); room.setOptions(playerId, opts); });
    handle('lobby:start', () => { const { room, playerId } = ctx(); room.start(playerId); });
    handle('game:play', ({ cardId }) => { const { room, playerId } = ctx(); room.act(playerId, 'play', cardId); });
    handle('game:pick', ({ cardId }) => { const { room, playerId } = ctx(); room.act(playerId, 'pick', cardId); });
    handle('game:continue', ({ force }) => { const { room, playerId } = ctx(); room.continueHand(playerId, !!force); });
    handle('game:rematch', () => { const { room, playerId } = ctx(); room.rematch(playerId); });

    socket.on('disconnect', () => {
      const { code, playerId } = socket.data;
      if (!code) return;
      try {
        const room = manager.get(code);
        const p = room.byId(playerId);
        if (p && p.socketId === socket.id) {
          p.socketId = null;
          room.setConnected(playerId, false);
        }
      } catch { /* room gone */ }
    });
  });

  const sweeper = setInterval(() => { manager.sweep(); roomCreates.sweep(); }, 60 * 1000);
  sweeper.unref();
  server.on('close', () => clearInterval(sweeper));

  return { app, server, io, manager };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createServer();
  server.listen(port, host, () => console.log(`Gleaners listening on http://${host}:${port}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
