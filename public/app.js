/* global io */
// Gleaners browser client. The server owns all game state; this file only renders views and sends intents.

const SUIT = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RED = new Set(['H', 'D']);
const RANK_LABEL = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const SCORE = [0, -1, 2, 6, 12];
const app = document.getElementById('app');
const params = new URLSearchParams(location.search);

const socket = io({ transports: ['websocket', 'polling'] });
let view = null;
let selected = null; // card id chosen but not yet confirmed
let overlayHidden = false;
let lastPhaseKey = '';
let busy = false;

// ---------------------------------------------------------------- storage
const store = {
  get session() { try { return JSON.parse(localStorage.getItem('gleaners.session')); } catch { return null; } },
  set session(v) { try { v ? localStorage.setItem('gleaners.session', JSON.stringify(v)) : localStorage.removeItem('gleaners.session'); } catch { /* private mode */ } },
  get name() { try { return localStorage.getItem('gleaners.name') || ''; } catch { return ''; } },
  set name(v) { try { localStorage.setItem('gleaners.name', v); } catch { /* ignore */ } },
};

// ---------------------------------------------------------------- tiny DOM helper
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only used with static strings
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const rankLabel = (r) => RANK_LABEL[r] || String(r);
const cardText = (c) => `${rankLabel(c.r)}${SUIT[c.s]}`;
const idText = (id) => `${id.slice(0, -1)}${SUIT[id.slice(-1)]}`;

function cardEl(c, { mini = false, harvest = false, onclick, cls = '', delta = null, label } = {}) {
  const tag = onclick ? 'button' : 'div';
  const el = h(tag, {
    class: `card ${RED.has(c.s) ? 'red' : ''} ${mini ? 'mini' : ''} ${harvest ? 'harvest' : ''} ${onclick ? 'playable' : ''} ${cls}`,
    onclick,
    'aria-label': label || `${rankLabel(c.r)} of ${{ S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' }[c.s]}`,
    type: onclick ? 'button' : null,
  }, h('span', { class: 'rk' }, rankLabel(c.r)), h('span', { class: 'st' }, SUIT[c.s]));
  if (delta != null) el.append(h('span', { class: `delta ${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}` }, delta > 0 ? `+${delta}` : String(delta)));
  return el;
}

function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.add('hidden'), ms);
}

function call(ev, payload = {}) {
  return new Promise((resolve) => {
    socket.timeout(8000).emit(ev, payload, (err, res) => resolve(err ? { ok: false, error: 'The server did not answer. Check your connection.' } : res));
  });
}

async function act(ev, payload) {
  if (busy) return null;
  busy = true;
  const res = await call(ev, payload);
  busy = false;
  if (!res.ok) toast(res.error);
  return res;
}

// ---------------------------------------------------------------- scoring (display only)
function scoreHaul(cards, harvestRank) {
  const counts = new Map();
  for (const c of cards) counts.set(c.r, (counts.get(c.r) || 0) + 1);
  let total = 0, singles = 0;
  for (const [r, n] of counts) {
    total += SCORE[Math.min(n, 4)] * (harvestRank != null && r === harvestRank ? 2 : 1);
    if (n === 1) singles++;
  }
  if (cards.length && !singles) total += 5;
  return total;
}

// ---------------------------------------------------------------- socket
socket.on('connect', async () => {
  document.getElementById('conn').classList.add('hidden');
  const s = store.session;
  if (s?.code && s?.token) {
    const res = await call('room:resume', { code: s.code, token: s.token });
    if (!res.ok) {
      store.session = null;
      view = null;
      toast(res.error);
      render();
    }
  } else if (!view) {
    render();
  }
});
socket.on('disconnect', () => document.getElementById('conn').classList.remove('hidden'));
socket.on('connect_error', (e) => { if (/Too many/.test(e?.message || '')) toast(e.message, 5000); });
socket.on('state', (v) => {
  const wasMine = myTurn(view);
  view = v;
  if (!myTurn(v)) selected = null;
  if (!wasMine && myTurn(v)) notifyTurn();
  render();
});

function myTurn(v) {
  return !!(v?.game && v.you && v.game.current.seat === v.you.seat && v.game.current.seat != null);
}

function notifyTurn() {
  try { navigator.vibrate?.(50); } catch { /* not supported */ }
  if (document.hidden) document.title = '• Your turn – Gleaners';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = 'Gleaners'; });

function enterRoom(res) {
  store.session = { code: res.code, token: res.token, playerId: res.playerId };
  history.replaceState(null, '', `/?room=${res.code}`);
}

async function leaveRoom() {
  await call('room:leave');
  store.session = null;
  view = null;
  history.replaceState(null, '', '/');
  render();
}

// ---------------------------------------------------------------- render
function render() {
  const handScroll = app.querySelector('.hand')?.scrollLeft;
  const overlayScroll = app.querySelector('.overlay .panel')?.scrollTop;
  app.replaceChildren(!view ? renderHome() : !view.game ? renderLobby() : renderGame());
  const hand = app.querySelector('.hand');
  if (hand && handScroll != null) hand.scrollLeft = handScroll;
  const ov = app.querySelector('.overlay .panel');
  if (ov && overlayScroll != null) ov.scrollTop = overlayScroll;
  fitHand();
}

// Overlap the hand just enough that every card fits on screen (down to a readable minimum).
function fitHand() {
  const hand = app.querySelector('.hand');
  if (!hand) return;
  const cards = hand.querySelectorAll('.card');
  if (!cards.length) return;
  const cw = cards[0].offsetWidth;
  const gaps = hand.querySelectorAll('.suit-gap').length * 8;
  const avail = hand.clientWidth - 8 - gaps;
  const step = Math.max(26, Math.min(cw + 4, (avail - cw) / Math.max(cards.length - 1, 1)));
  hand.style.setProperty('--step', `${step}px`);
}
window.addEventListener('resize', fitHand);

function rulesButton() {
  return h('button', { class: 'icon-btn', 'aria-label': 'How to play', onclick: () => document.getElementById('rules').showModal() }, '?');
}

// ---------- home
function renderHome() {
  const codeFromUrl = (params.get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  const name = h('input', { type: 'text', id: 'name', maxlength: 16, autocomplete: 'nickname', placeholder: 'Your name', value: store.name });
  const code = h('input', { type: 'text', id: 'code', class: 'code-input', maxlength: 4, autocomplete: 'off', autocapitalize: 'characters', placeholder: 'ABCD', value: codeFromUrl, inputmode: 'text' });
  code.addEventListener('input', () => { code.value = code.value.toUpperCase().replace(/[^A-Z]/g, ''); });

  const getName = () => {
    const n = name.value.trim();
    if (!n) { toast('Enter your name first'); name.focus(); return null; }
    store.name = n;
    return n;
  };
  const join = async () => {
    const n = getName(); if (!n) return;
    if (code.value.length !== 4) { toast('Room codes are 4 letters'); code.focus(); return; }
    const res = await act('room:join', { code: code.value, name: n });
    if (res?.ok) enterRoom(res);
  };
  const create = async () => {
    const n = getName(); if (!n) return;
    const res = await act('room:create', { name: n });
    if (res?.ok) enterRoom(res);
  };
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') (codeFromUrl || code.value ? join : create)(); });
  code.addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

  const joinBtn = h('button', { class: 'btn block', onclick: join }, 'Join room');
  const createBtn = h('button', { class: `btn block ${codeFromUrl ? 'secondary' : ''}`, onclick: create }, 'Start a new room');

  setTimeout(() => (name.value ? (codeFromUrl ? joinBtn : code) : name).focus?.(), 0);

  return h('section', { class: 'home' },
    h('div', { class: 'brand' },
      h('div', { class: 'fan' },
        cardEl({ r: 13, s: 'C' }), cardEl({ r: 2, s: 'H' }, { harvest: true }), cardEl({ r: 9, s: 'S' })),
      h('h1', {}, 'Gleaners'),
      h('p', {}, 'The trick-drafting card game for 3–4 players')),
    h('div', { class: 'panel' },
      h('label', { class: 'field' }, h('span', {}, 'Your name'), name),
      h('label', { class: 'field' }, h('span', {}, 'Room code'), code),
      joinBtn,
      h('div', { class: 'divider' }, 'or'),
      createBtn),
    h('p', { class: 'muted small', style: 'text-align:center' },
      'No accounts. One person starts a room, everyone else joins with the code. ',
      h('button', { class: 'linkish', onclick: () => document.getElementById('rules').showModal() }, 'How to play')));
}

// ---------- lobby
function renderLobby() {
  const v = view;
  const isHost = v.you?.isHost;
  const url = `${location.origin}/?room=${v.code}`;
  const n = v.players.length;

  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'Gleaners', text: `Join my Gleaners game — room ${v.code}`, url }); } catch { /* cancelled */ }
    } else {
      try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { toast(url, 5000); }
    }
  };

  const seats = [];
  for (const p of v.players) {
    seats.push(h('li', { class: 'seat' },
      h('div', { class: `avatar ${p.isBot ? 'bot' : ''}` }, p.isBot ? '🤖' : p.name[0].toUpperCase()),
      h('div', { class: 'name' }, p.name, p.id === v.you?.id ? ' (you)' : ''),
      p.isHost && h('span', { class: 'tag gold' }, 'host'),
      p.isBot && h('span', { class: 'tag' }, `${p.botLevel} bot`),
      !p.isBot && !p.connected && h('span', { class: 'tag' }, 'away'),
      isHost && p.id !== v.you.id && h('button', { class: 'btn ghost small', 'aria-label': `Remove ${p.name}`, onclick: () => act('lobby:remove', { playerId: p.id }) }, '✕')));
  }
  for (let i = n; i < v.maxPlayers; i++) {
    seats.push(h('li', { class: 'seat empty' },
      h('div', { class: 'avatar', style: 'background:transparent;border:2px dashed rgba(255,255,255,.15)' }, ''),
      h('div', { class: 'name' }, i < v.minPlayers ? 'Waiting for a player…' : 'Open seat (optional)')));
  }

  const opts = v.options;
  const hostControls = isHost && h('div', { class: 'panel' },
    h('div', { class: 'row' },
      h('button', { class: 'btn secondary small', disabled: n >= v.maxPlayers, onclick: () => act('lobby:addBot', { level: 'easy' }) }, '+ Easy bot'),
      h('button', { class: 'btn secondary small', disabled: n >= v.maxPlayers, onclick: () => act('lobby:addBot', { level: 'hard' }) }, '+ Hard bot')),
    h('div', { class: 'opt' },
      h('div', {}, h('div', {}, 'Game length'), h('div', { class: 'muted small' }, opts.length === 'full' ? `Everyone deals once (${n >= 3 ? n : '3–4'} hands)` : '2 hands, about 15 minutes')),
      h('div', { class: 'seg' },
        h('button', { class: opts.length === 'full' ? 'on' : '', onclick: () => act('lobby:options', { length: 'full' }) }, 'Full'),
        h('button', { class: opts.length === 'short' ? 'on' : '', onclick: () => act('lobby:options', { length: 'short' }) }, 'Short'))),
    h('div', { class: 'opt' },
      h('div', {}, h('div', {}, 'Hidden Harvest'), h('div', { class: 'muted small' }, 'The double-points rank stays secret until scoring')),
      h('button', { class: `switch ${opts.hiddenHarvest ? 'on' : ''}`, role: 'switch', 'aria-checked': String(opts.hiddenHarvest), 'aria-label': 'Hidden Harvest', onclick: () => act('lobby:options', { hiddenHarvest: !opts.hiddenHarvest }) })),
    h('button', { class: 'btn block', disabled: n < v.minPlayers, onclick: () => act('lobby:start') },
      n < v.minPlayers ? `Need ${v.minPlayers - n} more (add a bot?)` : `Start game with ${n}`));

  return h('section', { class: 'lobby' },
    h('div', { class: 'topbar' },
      h('button', { class: 'btn ghost small', onclick: leaveRoom }, '← Leave'),
      h('h2', {}, 'Lobby'),
      rulesButton()),
    h('div', { class: 'panel join-card' },
      h('div', {},
        h('div', { class: 'muted small' }, 'Room code'),
        h('div', { class: 'room-code' }, v.code),
        h('div', { class: 'join-url' }, url.replace(/^https?:\/\//, '')),
        h('div', { class: 'row', style: 'margin-top:10px' }, h('button', { class: 'btn secondary small', onclick: share }, 'Share link'))),
      h('div', { class: 'qr' }, h('img', { src: `/qr/${v.code}.svg`, alt: `QR code to join room ${v.code}` }))),
    h('ul', { class: 'seats' }, seats),
    hostControls || h('p', { class: 'muted', style: 'text-align:center' }, 'Waiting for the host to start the game…'),
    !isHost && h('p', { class: 'muted small', style: 'text-align:center' }, 'Tip: keep this page open. If your phone sleeps, it will rejoin your seat when you come back.'));
}

// ---------- game
function nameOf(seat) {
  const p = view.players[seat];
  if (!p) return '?';
  return seat === view.you?.seat ? 'You' : p.name;
}

function groupsEl(groups, harvestRank) {
  if (!groups.length) return h('div', { class: 'groups' }, h('span', { class: 'empty-haul' }, 'nothing yet'));
  return h('div', { class: 'groups' }, groups.map((g) => h('span', {
    class: `grp ${g.count === 1 ? 'single' : ''} n${Math.min(g.count, 4)} ${harvestRank != null && g.rank === harvestRank ? 'harvest' : ''}`,
    title: `${g.count} × ${rankLabel(g.rank)} = ${g.points} pts`,
  }, rankLabel(g.rank), g.count > 1 ? h('sub', {}, `×${g.count}`) : null)));
}

function renderGame() {
  const v = view, g = v.game, me = v.you?.seat ?? -1, n = v.players.length;
  const phaseKey = `${g.phase}-${g.handNo}`;
  if (phaseKey !== lastPhaseKey) { overlayHidden = false; lastPhaseKey = phaseKey; }
  const harvestRank = g.harvestCard ? g.harvestCard.r : null;
  const mine = myTurn(v);

  // HUD
  const hud = h('div', { class: 'hud' },
    h('div', { class: 'grow' },
      h('b', {}, v.code),
      h('span', {}, 'Hand ', h('b', {}, `${g.handNo}/${g.totalHands}`)),
      g.phase === 'play' || g.phase === 'pick' ? h('span', {}, 'Trick ', h('b', {}, `${g.trickNo}/${g.tricksPerHand}`)) : null),
    h('span', { class: 'harvest-chip', title: 'Sets of this rank score double' }, 'Harvest',
      g.harvestCard ? cardEl(g.harvestCard, { mini: true, harvest: true }) : h('div', { class: 'card mini unknown', title: 'Hidden Harvest' }, '?')),
    rulesButton());

  // Opponents
  const opps = [];
  for (let k = 1; k <= n; k++) {
    const seat = (Math.max(me, 0) + k) % n;
    if (seat === me) continue;
    const p = v.players[seat];
    const turn = g.current.seat === seat;
    opps.push(h('div', { class: `opp ${turn ? 'turn' : ''}` },
      h('div', { class: 'opp-head' },
        h('span', { class: 'name' }, p.name),
        p.isBot && h('span', { class: 'tag' }, 'bot'),
        !p.connected && h('span', { class: 'tag' }, 'away'),
        h('span', { class: 'pts' }, g.totals[seat], h('span', { class: 'hand-pts' }, signed(g.haulScores[seat].total)))),
      h('div', { class: 'opp-sub' },
        h('span', {}, `${g.handCounts[seat]} in hand`),
        seat === g.dealer && h('span', {}, 'dealer'),
        turn && h('span', { style: 'color:var(--gold)' }, g.current.action === 'pick' ? 'picking…' : 'playing…')),
      groupsEl(g.haulScores[seat].groups, harvestRank)));
  }

  return h('section', { class: 'game' },
    hud,
    h('div', { class: 'opponents' }, opps),
    renderTable(v, g, me, harvestRank, mine),
    renderDock(v, g, me, harvestRank, mine),
    (g.phase === 'handEnd' || g.phase === 'gameOver') && !overlayHidden ? renderResults(v, g, me) : null,
    (g.phase === 'handEnd' || g.phase === 'gameOver') && overlayHidden
      ? h('button', { class: 'btn', style: 'position:fixed;right:16px;bottom:calc(120px + env(safe-area-inset-bottom));z-index:30', onclick: () => { overlayHidden = false; render(); } }, 'Show scores')
      : null);
}

const signed = (x) => (x > 0 ? `+${x}` : String(x));

function renderTable(v, g, me, harvestRank, mine) {
  const n = v.players.length;
  let prompt = '', you = false, body;

  if (g.phase === 'pick') {
    const picker = g.current.seat;
    you = picker === me;
    prompt = you ? 'Your pick: take one card' : `${nameOf(picker)} ${v.players[picker]?.connected === false ? '(away) ' : ''}is picking…`;
    const myHaul = me >= 0 ? g.hauls[me] : [];
    const base = scoreHaul(myHaul, harvestRank);
    const spoils = h('div', { class: 'spoils' }, g.spoils.map((c) => cardEl(c, {
      harvest: harvestRank === c.r,
      cls: selected === c.id ? 'selected' : '',
      delta: me >= 0 ? scoreHaul([...myHaul, c], harvestRank) - base : null,
      onclick: you ? () => choose(c.id, 'pick') : null,
    })));
    const played = new Map(g.trick.map((t) => [t.seat, t.card]));
    const order = h('div', { class: 'order' }, g.pickOrder.map((seat, i) => h('span', {
      class: i < g.pickIdx ? 'done' : i === g.pickIdx ? 'now' : '',
    }, `${i + 1}. ${nameOf(seat)} ${cardText(played.get(seat))}`)));
    body = [spoils, order, h('div', { class: 'last' }, `${nameOf(g.pickOrder[0])} won the trick. Then lowest card picks next. Badges show what each card does to your score.`)];
  } else if (g.phase === 'play') {
    const cur = g.current.seat;
    you = cur === me;
    const led = g.ledSuit;
    if (you) {
      if (!led) prompt = 'Your lead: play any card';
      else if (g.hand.some((c) => c.s === led)) prompt = `Your turn: follow ${SUIT[led]}`;
      else prompt = `Your turn: no ${SUIT[led]}, so play anything`;
    } else {
      const p = v.players[cur];
      prompt = `${nameOf(cur)} ${p && !p.connected ? '(away, a bot will cover) ' : ''}is ${led ? 'playing' : 'leading'}…`;
    }
    const slots = [];
    for (let j = 0; j < n; j++) {
      const seat = (g.leader + j) % n;
      const t = g.trick[j];
      slots.push(h('div', { class: 'slot' },
        t ? cardEl(t.card, { harvest: harvestRank === t.card.r }) : h('div', { class: 'placeholder' }),
        h('div', { class: 'who' }, nameOf(seat))));
    }
    body = [h('div', { class: 'trick' }, slots)];
  } else {
    prompt = g.phase === 'gameOver' ? 'Game over' : `Hand ${g.handNo} is done`;
    body = [];
  }

  let last = null;
  if (g.lastTrick && g.phase === 'play') {
    const lt = g.lastTrick;
    const win = lt.trick.find((t) => t.seat === lt.winner);
    last = h('div', { class: 'last' },
      `Last trick: ${nameOf(lt.winner)} won with ${cardText(win.card)}. `,
      lt.taken.map((t) => `${nameOf(t.seat)} took ${idText(t.card)}`).join(', '), '.');
  }

  return h('div', { class: 'table' }, h('div', { class: `prompt ${you ? 'you' : ''}` }, prompt), body, last);
}

function choose(cardId, kind) {
  if (selected === cardId) {
    commit(kind);
    return;
  }
  selected = cardId;
  render();
}

async function commit(kind) {
  const id = selected;
  if (!id) return;
  selected = null;
  const res = await act(kind === 'pick' ? 'game:pick' : 'game:play', { cardId: id });
  if (!res?.ok) render();
}

function renderDock(v, g, me, harvestRank, mine) {
  if (me < 0) return h('div', { class: 'dock' }, h('div', { class: 'dock-inner muted' }, 'Watching'));
  const playing = mine && g.phase === 'play';
  const legal = new Set(g.legal);
  const cards = [];
  let prevSuit = null;
  for (const c of g.hand) {
    if (prevSuit && c.s !== prevSuit) cards.push(h('div', { class: 'suit-gap' }));
    prevSuit = c.s;
    const ok = playing && legal.has(c.id);
    cards.push(cardEl(c, {
      harvest: harvestRank === c.r,
      cls: `${playing && !ok ? 'dim' : ''} ${selected === c.id ? 'selected' : ''}`,
      onclick: ok ? () => choose(c.id, 'play') : null,
    }));
  }
  const kind = g.phase === 'pick' ? 'pick' : 'play';
  const sel = selected && (kind === 'play' ? g.hand.find((c) => c.id === selected) : g.spoils?.find((c) => c.id === selected));
  const confirm = mine && sel
    ? h('div', { class: 'confirm' },
      h('button', { class: 'btn secondary', onclick: () => { selected = null; render(); } }, 'Cancel'),
      h('button', { class: 'btn', onclick: () => commit(kind) }, `${kind === 'pick' ? 'Take' : 'Play'} ${cardText(sel)}`))
    : null;
  const myScore = g.haulScores[me];
  return h('div', { class: 'dock' }, h('div', { class: 'dock-inner' },
    h('div', { class: 'my-haul' },
      h('span', { class: 'label' }, 'Your haul'),
      groupsEl(myScore.groups, harvestRank),
      h('span', { class: 'pts', style: 'margin-left:auto;white-space:nowrap' }, g.totals[me], h('span', { class: 'hand-pts' }, signed(myScore.total)))),
    confirm,
    g.hand.length ? h('div', { class: 'hand', role: 'list', 'aria-label': 'Your hand' }, cards) : null));
}

function renderResults(v, g, me) {
  const over = g.phase === 'gameOver';
  const res = g.handResult;
  const n = v.players.length;
  const harvestRank = res.harvestCard.r;
  const winners = new Set(g.winners || []);
  const seats = [...Array(n).keys()].sort((a, b) => (over ? g.totals[b] - g.totals[a] : res.scores[b].total - res.scores[a].total));
  const rows = seats.map((seat) => {
    const s = res.scores[seat];
    return h('div', { class: `res ${over && winners.has(seat) ? 'winner' : ''}` },
      h('div', { class: 'name' }, nameOf(seat), over && winners.has(seat) ? ' 🏆' : ''),
      h('div', { class: 'big' }, over ? g.totals[seat] : signed(s.total)),
      groupsEl(s.groups, harvestRank),
      h('div', { class: 'line' },
        over ? `Hands: ${g.history.map((hh) => signed(hh.scores[seat])).join(' · ')} (cards from the last hand)`
          : `Game total ${g.totals[seat]}${s.clean ? ' · Clean Sweep +5!' : ''}`));
  });

  const isHost = v.you?.isHost;
  let actions;
  if (over) {
    actions = h('div', { class: 'row' },
      isHost ? h('button', { class: 'btn', onclick: () => act('game:rematch') }, 'Play again') : h('p', { class: 'muted small', style: 'flex:1' }, 'The host can start a rematch.'),
      h('button', { class: 'btn secondary', onclick: leaveRoom }, 'Leave'));
  } else {
    const ready = new Set(g.ready);
    const waiting = v.players.filter((p) => !p.isBot && p.connected && !ready.has(p.id)).map((p) => (p.id === v.you?.id ? 'you' : p.name));
    const iAmReady = ready.has(v.you?.id);
    actions = h('div', {},
      h('button', { class: 'btn block', disabled: iAmReady, onclick: () => act('game:continue') }, iAmReady ? 'Ready ✓' : `Ready for hand ${g.handNo + 1}`),
      waiting.length ? h('p', { class: 'muted small', style: 'text-align:center' }, `Waiting for ${waiting.join(', ')}`) : null,
      isHost && waiting.length ? h('button', { class: 'btn ghost block', onclick: () => act('game:continue', { force: true }) }, 'Start next hand now') : null);
  }

  let title;
  if (over) {
    const names = [...winners].map((s) => (s === me ? 'You' : v.players[s].name));
    title = names.length > 1 ? `Tie: ${names.join(' & ')}` : `${names[0]} ${names[0] === 'You' ? 'win' : 'wins'}!`;
  } else {
    title = `Hand ${g.handNo} of ${g.totalHands}`;
  }

  return h('div', { class: 'overlay' }, h('div', { class: 'panel' },
    h('div', { class: 'banner' },
      h('h2', {}, title),
      h('div', { class: 'muted small', style: 'display:flex;align-items:center;justify-content:center;gap:8px;margin-top:6px' },
        'Harvest rank was', cardEl(res.harvestCard, { mini: true, harvest: true }))),
    h('div', { class: 'results' }, rows),
    actions,
    h('button', { class: 'btn ghost block', onclick: () => { overlayHidden = true; render(); } }, 'See the table')));
}

render();
