import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createServer } from '../server/index.js';

let srv, url;
before(async () => {
  srv = createServer({
    timing: { botPlay: 1, botPick: 1, trickPause: 1, awayAutoplay: 200 },
    limits: { eventsPerSecond: 10000, roomsPerWindow: 100 },
  });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});
after(async () => {
  srv.io.close();
  await new Promise((r) => srv.server.close(r));
});

function client() {
  const s = connect(url, { transports: ['websocket'], forceNew: true });
  s.latest = null;
  s.on('state', (v) => { s.latest = v; s.emit('_seen'); });
  s.call = (ev, payload = {}) => new Promise((res) => s.emit(ev, payload, res));
  return s;
}

const until = (fn, ms = 15000) => new Promise((res, rej) => {
  const t0 = Date.now();
  const tick = () => {
    let v; try { v = fn(); } catch { v = null; }
    if (v) return res(v);
    if (Date.now() - t0 > ms) return rej(new Error('timed out'));
    setTimeout(tick, 5);
  };
  tick();
});

/** Play whatever is legal/first whenever it is this client's turn. */
function autoplay(s) {
  let busy = false;
  const step = async () => {
    const v = s.latest;
    if (busy || !v?.game) return;
    const g = v.game;
    const mine = g.current.seat === v.you.seat;
    busy = true;
    try {
      if (mine && g.phase === 'play') await s.call('game:play', { cardId: g.legal[0] });
      else if (mine && g.phase === 'pick') await s.call('game:pick', { cardId: g.spoils[0].id });
      else if (g.phase === 'handEnd' && !g.ready.includes(v.you.id)) await s.call('game:continue');
    } finally { busy = false; }
  };
  const iv = setInterval(step, 3);
  return () => clearInterval(iv);
}

test('two people and two bots play a full game over sockets', async () => {
  const a = client(), b = client();
  const created = await a.call('room:create', { name: 'Ana' });
  assert.ok(created.ok, created.error);
  assert.match(created.code, /^[A-Z]{4}$/);
  const joined = await b.call('room:join', { code: created.code.toLowerCase(), name: 'ana' });
  assert.ok(joined.ok);
  await until(() => b.latest?.players.length === 2);
  assert.equal(b.latest.players[1].name, 'ana 2', 'duplicate names get a number');

  const notHost = await b.call('lobby:start');
  assert.equal(notHost.ok, false);
  const tooFew = await a.call('lobby:start');
  assert.match(tooFew.error, /3 or 4/);

  await a.call('lobby:addBot', { level: 'easy' });
  await a.call('lobby:addBot', { level: 'hard' });
  await a.call('lobby:options', { length: 'short' });
  const started = await a.call('lobby:start');
  assert.ok(started.ok, started.error);
  await until(() => a.latest?.game && b.latest?.game);
  assert.equal(a.latest.game.hand.length, 12);
  // Nobody else's hand leaks into my view
  assert.equal(JSON.stringify(a.latest).includes('"hands"'), false);

  const stopA = autoplay(a), stopB = autoplay(b);
  await until(() => a.latest.game.phase === 'gameOver', 30000);
  stopA(); stopB();
  const g = a.latest.game;
  assert.equal(g.history.length, 2);
  assert.ok(g.winners.length >= 1);

  const re = await a.call('game:rematch');
  assert.ok(re.ok);
  await until(() => a.latest.game === null && a.latest.players.length === 4);
  a.close(); b.close();
});

test('a reloaded page resumes its seat with the saved token; away players get a bot', async () => {
  const a = client(), b = client(), c = client();
  const { code } = await a.call('room:create', { name: 'Host' });
  await b.call('room:join', { code, name: 'Bea' });
  const cj = await c.call('room:join', { code, name: 'Cal' });
  await a.call('lobby:start');
  await until(() => c.latest?.game);
  const handBefore = c.latest.game.hand.map((x) => x.id).join();

  c.close(); // Cal's phone locks
  await until(() => a.latest.players.find((p) => p.name === 'Cal')?.connected === false);
  const stranger = client();
  const bad = await stranger.call('room:resume', { code, token: 'nope' });
  assert.equal(bad.ok, false);
  stranger.close();

  const c2 = client();
  const res = await c2.call('room:resume', { code, token: cj.token });
  assert.ok(res.ok, res.error);
  await until(() => c2.latest?.game);
  assert.equal(c2.latest.you.id, cj.playerId);
  assert.equal(c2.latest.game.hand.map((x) => x.id).join().length > 0, true);
  assert.ok(handBefore.length > 0);

  // Bea vanishes; after the away delay a bot plays her turns so the game keeps moving.
  b.close();
  const stopA = autoplay(a), stopC = autoplay(c2);
  await until(() => a.latest.game.trickNo >= 4, 20000);
  stopA(); stopC();

  // Joining a full game fails clearly
  const d = client();
  const full = await d.call('room:join', { code, name: 'Dee' });
  assert.equal(full.ok, false);
  a.close(); c2.close(); d.close();
});

test('serves the client, health check and a QR code', async () => {
  const html = await (await fetch(url + '/')).text();
  assert.match(html, /Gleaners/);
  const health = await (await fetch(url + '/healthz')).json();
  assert.equal(health.ok, true);
  const qr = await fetch(url + '/qr/ABCD.svg');
  assert.equal(qr.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
  assert.match(await qr.text(), /<svg/);
});

test('limits: room creation per address, event floods, connections per address', async () => {
  const lim = createServer({ limits: { roomsPerWindow: 2, eventsPerSecond: 5, connectionsPerAddress: 3 } });
  await new Promise((r) => lim.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${lim.server.address().port}`;
  const mk = (ip) => {
    const s = connect(base, { transports: ['websocket'], forceNew: true, extraHeaders: { 'cf-connecting-ip': ip } });
    s.call = (ev, payload = {}) => new Promise((res) => s.emit(ev, payload, res));
    return s;
  };
  const a = mk('203.0.113.1');
  assert.ok((await a.call('room:create', { name: 'A' })).ok);
  assert.ok((await a.call('room:create', { name: 'A' })).ok);
  const third = await a.call('room:create', { name: 'A' });
  assert.match(third.error, /Too many new rooms/);
  const other = mk('203.0.113.2'); // a different household is unaffected
  assert.ok((await other.call('room:create', { name: 'B' })).ok);

  const results = await Promise.all(Array.from({ length: 12 }, () => a.call('lobby:options', { length: 'short' })));
  assert.ok(results.some((r) => r.error === 'Slow down a little'));

  const extra = [mk('198.51.100.9'), mk('198.51.100.9'), mk('198.51.100.9')];
  await Promise.all(extra.map((s) => new Promise((r) => s.on('connect', r))));
  const blocked = mk('198.51.100.9');
  const err = await new Promise((r) => blocked.on('connect_error', (e) => r(e.message)));
  assert.match(err, /Too many connections/);
  for (const s of [a, other, blocked, ...extra]) s.close();
  lim.io.close();
  await new Promise((r) => lim.server.close(r));
});
