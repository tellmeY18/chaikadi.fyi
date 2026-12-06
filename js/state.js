import { CATEGORIES, validCode, GUEST_COLORS, GUEST_ANIMALS, MAX_PEOPLE } from './config.js';
import { validUpi, normalizeUpi } from './upi.js';

const clone = value => JSON.parse(JSON.stringify(value));
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const text = (value, max, label) => {
  assert(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max, `${label} must be 1–${max} characters.`);
  return value.trim();
};
const idString = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
const money = value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000;
const popularity = value => value === undefined || (Number.isInteger(value) && value >= 0 && value <= 1000);
const sameName = (a, b) => a.normalize('NFKC').toLowerCase() === b.normalize('NFKC').toLowerCase();
const cap = word => word[0].toUpperCase() + word.slice(1);
export const guestName = (color, animal) => `${cap(color)} ${cap(animal)}`;
// A colour+animal nobody at this table has yet (random: call outside the reducer).
export function randomGuest(state) {
  const free = [];
  for (const color in GUEST_COLORS) for (const animal in GUEST_ANIMALS) {
    if (!state.members.some(m => sameName(m.name, guestName(color, animal)))) free.push({ color, animal });
  }
  return free[Math.floor(Math.random() * free.length)] || null;
}

// Where an imported menu came from: a snapshot of the library prices (in
// minor units) so later edits can be offered back as suggested updates.
const LIBRARY_CATEGORIES = ['Tea', 'Coffee', 'Drinks', 'Snacks', 'Meal', 'Dessert', 'Other'];
function menuSource(value) {
  if (value === null || value === undefined) return null;
  assert(value && typeof value === 'object' && (/^(node|way|relation)\/[1-9][0-9]{0,14}$/.test(value.placeId) || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.placeId)) && value.placeId.length <= 60 &&
    /^[a-z]{2}\/[a-z0-9-]{1,60}\/[a-z0-9-]{1,60}$/.test(value.city) && /^\d{4}-\d{2}-\d{2}$/.test(value.lastConfirmed) &&
    Array.isArray(value.items) && value.items.length <= 300, 'Invalid menu library link.');
  return {
    placeId: value.placeId, city: value.city, name: text(value.name, 80, 'Library place name'), lastConfirmed: value.lastConfirmed,
    sample: value.sample === true,
    items: value.items.map(item => {
      assert(item && money(item.price) && LIBRARY_CATEGORIES.includes(item.category), 'Invalid library item.');
      return { name: text(item.name, 80, 'Library item name'), category: item.category, price: item.price };
    }),
  };
}

// Items of a library-linked menu whose price differs from the imported price.
export function libraryChanges(state, menuId = state.activeMenuId) {
  const menu = state.menus?.find(m => m.id === menuId);
  if (!menu?.source) return [];
  return state.menu.filter(i => i.menuId === menuId).flatMap(item => {
    const original = menu.source.items.find(s => sameName(s.name.slice(0, 60), item.name));
    return original && original.price !== item.price ? [{ name: original.name, category: original.category, price: item.price, before: original.price }] : [];
  });
}

export function newGroup({ id, code, name, memberId, memberName, roundId }) {
  assert(validCode(code), 'Invalid room code.');
  return {
    schema: 1,
    group: { id, roomCode: code, name: text(name, 60, 'Group name'), version: 1, hostId: memberId,
      ordererId: memberId, status: 'open', currency: 'Rs' },
    members: [{ id: memberId, name: text(memberName, 30, 'Display name'), online: true }],
    menus: [], activeMenuId: null, menu: [], picks: [], history: [], receipts: [],
    round: { id: roundId, actualTotal: null, splitMode: 'equal', payments: {}, ordered: [], batch: 1, received: {} }, log: [],
  };
}

// Groups saved before multiple menus existed: their items become one menu
// called "Menu". Deterministic, so host and members migrate identically.
// Additive storage migration. Older clients must update for multi-menu edits.
export function migrate(state) {
  if (!state?.round) return state;
  const legacy = !Array.isArray(state.menus) && Array.isArray(state.menu);
  if (!legacy && state.round.ordered && state.log) return state;
  const s = clone(state);
  if (legacy) {
    s.menus = s.menu.length ? [{ id: 'menu-1', name: 'Menu' }] : [];
    s.activeMenuId = s.menus[0]?.id || null;
    for (const item of s.menu) item.menuId = item.menuId || 'menu-1';
  }
  Object.assign(s.round, { ordered: s.round.ordered || [], batch: s.round.batch || 1, received: s.round.received || {} });
  s.log ||= [];
  return s;
}

export const activeItems = state => state.menu.filter(i => i.menuId === state.activeMenuId);
// Most-ordered first: an item's declared `popularity` (0–1000, part of the
// menu schema) plus how often the group has ordered it in finished rounds.
export function orderCounts(state) {
  const counts = new Map();
  for (const round of state.history || []) for (const pick of round.picks || []) counts.set(pick.itemId, (counts.get(pick.itemId) || 0) + pick.qty);
  return counts;
}
export function rankItems(state, items) {
  const counts = orderCounts(state);
  const score = item => (item.popularity || 0) + 10 * (counts.get(item.id) || 0);
  return items.map((item, index) => ({ item, index, score: score(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(x => x.item);
}
const fold = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export function searchItems(items, query = '') {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return words.length ? items.filter(item => words.every(w => fold(item.name).includes(w))) : items;
}
export const activeMenu = state => state.menus.find(m => m.id === state.activeMenuId) || null;

// Everything someone owes for: ordered batches (priced when ordered) plus the open queue.
export const lines = state => [...(state.round.ordered || []),
  ...state.picks.map(p => ({ ...p, batch: 0, price: state.menu.find(i => i.id === p.itemId)?.price || 0 }))];
export const payeeId = state => state.round.payeeId || state.group.ordererId;
export function subtotal(state, memberId) {
  return lines(state).filter(p => p.memberId === memberId).reduce((sum, p) => sum + p.qty * p.price, 0);
}

// Integer minor units throughout. Largest-remainder allocation conserves every
// cent, including negative differences (discounts) and all-zero menu prices.
export function costs(state) {
  const people = state.members.map(m => ({ ...m, subtotal: subtotal(state, m.id), owed: 0,
    participating: lines(state).some(p => p.memberId === m.id && p.qty > 0),
    received: state.round.received?.[m.id] || 0 }));
  const participants = people.filter(p => p.participating);
  const estimatedTotal = people.reduce((n, p) => n + p.subtotal, 0);
  const actualTotal = state.round.actualTotal ?? estimatedTotal;
  if (participants.length) {
    // Equal split means equal *difference*, not equal bill. When a discount
    // would make a person owe less than zero, cap there and reallocate fairly.
    let remaining = actualTotal - estimatedTotal;
    for (const p of participants) p.owed = p.subtotal;
    let active = [...participants];
    while (active.length && remaining !== 0) {
      const proportional = state.round.splitMode === 'proportional';
      const weightTotal = proportional ? active.reduce((n, p) => n + p.subtotal, 0) : 0;
      const shares = active.map(p => {
        const weight = weightTotal ? p.subtotal / weightTotal : 1 / active.length;
        const raw = Math.abs(remaining) * weight;
        return { p, whole: Math.floor(raw), fraction: raw - Math.floor(raw) };
      });
      let pennies = Math.abs(remaining) - shares.reduce((n, s) => n + s.whole, 0);
      shares.sort((a, b) => b.fraction - a.fraction || a.p.id.localeCompare(b.p.id));
      for (const s of shares) if (pennies-- > 0) s.whole++;
      const sign = Math.sign(remaining);
      let used = 0;
      for (const s of shares) {
        const delta = sign > 0 ? s.whole : -Math.min(s.whole, s.p.owed);
        s.p.owed += delta;
        used += delta;
      }
      remaining -= used;
      active = active.filter(p => p.owed > 0 || remaining > 0);
      if (!used) break;
    }
  }
  for (const p of people) p.due = Math.max(0, p.owed - p.received);
  return { people, estimatedTotal, actualTotal };
}

// A finished round as stored in history: everything needed to show it later.
export function roundRecord(s, date) {
  const totals = costs(s), { ordered, ...round } = clone(s.round);
  return { ...round, date, picks: clone(lines(s)), log: clone(s.log), menu: clone(activeItems(s)), menuName: activeMenu(s)?.name || '',
    members: clone(s.members), currency: s.group.currency, ordererId: payeeId(s),
    estimatedTotal: totals.estimatedTotal, amounts: totals.people.map(m => ({ id: m.id, name: m.name, owed: m.owed })) };
}

// A session is a group plus its current round. When it ends without Finish
// (idle too long, or the person leaves) whatever was entered is kept as
// history, so nothing typed is lost. Returns null for an empty session.
export const SESSION_ARCHIVE_LIMIT = 30;
export const isStale = (lastActive, now, ttl) => Number.isFinite(lastActive) && now - lastActive > ttl;
export function archiveSession(state, { endedAt, archivedAt = endedAt }) {
  if (!state) return null;
  const s = migrate(clone(state));
  const rounds = clone(s.history);
  const live = lines(s).length > 0;
  if (live) rounds.push(roundRecord(s, new Date(endedAt).toISOString()));
  if (!rounds.length) return null;
  return { id: `${s.group.id}:${s.round.id}`, name: s.group.name, roomCode: s.group.roomCode, currency: s.group.currency,
    unfinished: live, endedAt: new Date(endedAt).toISOString(), archivedAt: new Date(archivedAt).toISOString(), rounds };
}
export const addArchive = (archive, entry) => entry ? [entry, ...(archive || []).filter(e => e.id !== entry.id)].slice(0, SESSION_ARCHIVE_LIMIT) : archive || [];

// The only authoritative writer is the host. This pure reducer also drives
// offline optimistic previews; the host checks the same intents on reconnect.
// IDs and round IDs originate outside this function: no time/random side effects.
export function reduce(state, intent) {
  assert(state?.schema === 1 && intent && idString(intent.id), 'Invalid change.');
  if (state.receipts.includes(intent.id)) return state;
  const { type, payload: p = {}, senderId } = intent;
  assert(p && typeof p === 'object', 'Invalid change details.');
  const s = migrate(clone(state));
  const host = senderId === s.group.hostId;
  const member = s.members.find(m => m.id === senderId);
  const orderer = senderId === s.group.ordererId;
  assert(member, 'You are no longer in this group.');
  const open = () => assert(s.group.status === 'open', 'The order is locked. Ask the orderer to unlock it.');
  const ordererOnly = () => assert(orderer, 'Only the designated orderer can do that.');
  // The audit trail: who did what, in the order the host accepted it.
  const note = (k, d = {}) => { s.log.push({ at: Number.isFinite(intent.at) ? intent.at : 0, k, by: member.name, ...d }); if (s.log.length > 600) s.log.shift(); };
  const itemName = l => l.name || s.menu.find(i => i.id === l.itemId)?.name || '';
  const settling = () => assert(s.group.status === 'settling', 'Settle up first.');
  const hostOnly = () => assert(host, 'Only the host can do that.');
  if (['pick.set', 'menu.activate', 'order.lock', 'order.unlock', 'order.confirm', 'order.settle', 'line.fix', 'payee.set', 'bill.set', 'payment.set', 'round.finish'].includes(type)) {
    assert(intent.roundId === s.round.id, 'That round has finished. Your old change was not applied.');
  }
  switch (type) {
    case 'member.join': {
      hostOnly();
      assert(idString(p.id) && !s.members.some(m => m.id === p.id), 'Invalid member identity.');
      assert(s.members.length < MAX_PEOPLE, `This group is full (${MAX_PEOPLE} people maximum).`);
      const name = text(p.name, 30, 'Display name');
      assert(!s.members.some(m => sameName(m.name, name)), 'That display name is taken. Please choose another.');
      s.members.push({ id: p.id, name, online: true });
      break;
    }
    case 'member.online':
      hostOnly();
      assert(s.members.some(m => m.id === p.id), 'Unknown member.');
      s.members.find(m => m.id === p.id).online = !!p.online;
      break;
    case 'member.rename': {
      const name = text(p.name, 30, 'Display name');
      assert(!s.members.some(m => m.id !== senderId && sameName(m.name, name)), 'That display name is taken.');
      s.members.find(m => m.id === senderId).name = name;
      break;
    }
    case 'guest.add': {
      assert(idString(p.id) && !s.members.some(m => m.id === p.id), 'Invalid guest.');
      assert(s.members.length < MAX_PEOPLE, `This group is full (${MAX_PEOPLE} people maximum).`);
      assert(GUEST_COLORS[p.color] && GUEST_ANIMALS[p.animal], 'Choose a colour and an animal.');
      const name = guestName(p.color, p.animal);
      assert(!s.members.some(m => sameName(m.name, name)), 'That profile is taken. Pick another.');
      s.members.push({ id: p.id, name, guest: true, via: senderId, color: p.color, animal: p.animal, online: true });
      note('guest', { who: name });
      break;
    }
    case 'member.remove': {
      const gone = s.members.find(m => m.id === p.id);
      assert(host || (gone?.guest && gone.via === senderId), 'Only the host can do that.');
      assert(gone && p.id !== s.group.hostId, 'Cannot remove that member.');
      assert(!s.round.ordered.some(l => l.memberId === p.id), `${gone.name} already has items ordered, so they can’t be removed this round.`);
      open();
      note('removed', { who: gone.name });
      for (const m of s.members) if (m.via === p.id) m.via = s.group.hostId;
      if (s.round.payeeId === p.id) delete s.round.payeeId;
      s.members = s.members.filter(m => m.id !== p.id);
      s.picks = s.picks.filter(pick => pick.memberId !== p.id);
      s.upiProposals = (s.upiProposals || []).filter(x => x.forId !== p.id && x.byId !== p.id);
      delete s.round.payments[p.id];
      if (s.group.ordererId === p.id) s.group.ordererId = s.group.hostId;
      break;
    }
    case 'member.upi': {
      const me = s.members.find(m => m.id === senderId);
      if (p.upi === '' || p.upi === null) delete me.upi;
      else { assert(validUpi(p.upi), 'Enter a UPI ID like name@bank.'); me.upi = normalizeUpi(p.upi); }
      s.upiProposals = (s.upiProposals || []).filter(x => x.forId !== senderId);
      break;
    }
    // Someone scanned your UPI QR and proposes that ID for you. Nothing changes
    // until you approve it: only the owner can set their own UPI ID.
    case 'upi.propose': {
      assert(s.members.some(m => m.id === p.forId) && p.forId !== senderId, 'Ask someone else to show their UPI QR.');
      assert(validUpi(p.upi), 'That is not a UPI ID.');
      const target = s.members.find(m => m.id === p.forId);
      if (target.guest) { target.upi = normalizeUpi(p.upi); note('upi', { who: target.name }); break; }
      const name = typeof p.name === 'string' ? p.name.trim().slice(0, 40) : '';
      s.upiProposals = [...(s.upiProposals || []).filter(x => x.forId !== p.forId), { forId: p.forId, upi: normalizeUpi(p.upi), name, byId: senderId }];
      break;
    }
    case 'upi.decide': {
      const proposal = (s.upiProposals || []).find(x => x.forId === senderId);
      assert(proposal, 'Nothing to approve.');
      if (p.approve === true) {
        assert(p.upi === proposal.upi, 'The scanned UPI ID changed. Please review it again.');
        member.upi = proposal.upi;
      }
      s.upiProposals = s.upiProposals.filter(x => x.forId !== senderId);
      break;
    }
    case 'orderer.set':
      hostOnly();
      assert(s.members.some(m => m.id === p.id && !m.guest), 'A guest profile has no phone to order from.');
      s.group.ordererId = p.id;
      break;
    case 'menu.create': {
      assert(idString(p.id) && !s.menus.some(m => m.id === p.id), 'Invalid menu.');
      assert(s.menus.length < 20, 'A group can keep up to 20 menus.');
      const name = text(p.name, 60, 'Menu name');
      assert(!s.menus.some(m => sameName(m.name, name)), 'A menu with that name already exists.');
      const source = menuSource(p.source);
      s.menus.push(source ? { id: p.id, name, source } : { id: p.id, name });
      // The first menu becomes the round's menu automatically: no extra tap.
      if (!s.activeMenuId) s.activeMenuId = p.id;
      break;
    }
    case 'menu.source': {
      const menu = s.menus.find(m => m.id === p.id);
      assert(menu, 'That menu was removed.');
      const source = menuSource(p.source);
      if (source) menu.source = source; else delete menu.source;
      break;
    }
    case 'menu.rename': {
      assert(s.menus.some(m => m.id === p.id), 'That menu was removed.');
      const name = text(p.name, 60, 'Menu name');
      assert(!s.menus.some(m => m.id !== p.id && sameName(m.name, name)), 'A menu with that name already exists.');
      s.menus.find(m => m.id === p.id).name = name;
      break;
    }
    case 'menu.remove': {
      assert(s.menus.some(m => m.id === p.id), 'That menu was removed.');
      if (p.id === s.activeMenuId) {
        assert(orderer || host, 'Only the orderer or host can remove this round’s menu.');
        open();
      }
      const gone = new Set(s.menu.filter(i => i.menuId === p.id).map(i => i.id));
      s.menus = s.menus.filter(m => m.id !== p.id);
      s.menu = s.menu.filter(i => !gone.has(i.id));
      s.picks = s.picks.filter(pick => !gone.has(pick.itemId));
      if (s.activeMenuId === p.id) s.activeMenuId = s.menus[0]?.id || null;
      break;
    }
    case 'menu.activate': {
      // Picking where to order from is the orderer's (or host's) call.
      assert(orderer || host, 'Only the orderer or host can choose the menu for this round.');
      open();
      assert(!s.round.ordered.length, 'Items were already ordered this round. Finish it before switching menus.');
      assert(s.menus.some(m => m.id === p.id), 'That menu was removed.');
      s.activeMenuId = p.id;
      const active = new Set(s.menu.filter(i => i.menuId === p.id).map(i => i.id));
      s.picks = s.picks.filter(pick => active.has(pick.itemId));
      break;
    }
    case 'menu.upsert': {
      assert(idString(p.id) && money(p.price) && CATEGORIES.includes(p.category) && popularity(p.popularity), 'Enter a valid item, price and category.');
      const index = s.menu.findIndex(i => i.id === p.id);
      // Old clients omit menuId: keep the item's menu, else use the active one.
      const menuId = p.menuId || s.menu[index]?.menuId || s.activeMenuId;
      assert(s.menus.some(m => m.id === menuId), 'Create a menu first.');
      assert(index < 0 || s.menu[index].menuId === menuId, 'Items cannot be moved between menus. Add a new item instead.');
      if (menuId === s.activeMenuId || s.menu[index]?.menuId === s.activeMenuId) open();
      const item = { id: p.id, name: text(p.name, 60, 'Item name'), price: p.price, category: p.category, menuId };
      const rank = p.popularity ?? s.menu[index]?.popularity;
      if (rank) item.popularity = rank;
      assert(index >= 0 || s.menu.filter(i => i.menuId === menuId).length < 200, 'A menu can contain up to 200 items.');
      if (index >= 0) s.menu[index] = item;
      else s.menu.push(item);
      break;
    }
    case 'item.price': {
      // Starter items cost 0: the host (or orderer) declares prices, also
      // while the order is locked, until the bill is entered.
      // Anyone may fill in a missing (0) price; only the host or orderer can change a set one.
      assert(Array.isArray(p.prices) && p.prices.length <= 200, 'Invalid prices.');
      assert(s.group.status === 'open' || s.round.actualTotal === null, 'Unlock the order to change prices after the bill is entered.');
      for (const entry of p.prices) {
        const item = s.menu.find(i => i.id === entry?.id && i.menuId === s.activeMenuId);
        assert(item && money(entry.price), 'Enter a valid price.');
        if (item.price === entry.price) continue;
        assert(host || orderer || item.price === 0, 'Only the host or orderer can change a price that is already set.');
        item.price = entry.price;
        for (const l of s.round.ordered) if (l.itemId === item.id) l.price = entry.price;
      }
      break;
    }
    case 'menu.delete':
      if (s.menu.find(i => i.id === p.id)?.menuId === s.activeMenuId) open();
      s.menu = s.menu.filter(i => i.id !== p.id);
      s.picks = s.picks.filter(pick => pick.itemId !== p.id);
      break;
    case 'pick.set': {
      open();
      // A phone can order for itself and for guest profiles (people without a phone).
      const who = s.members.find(m => m.id === (p.forId || senderId));
      assert(who && (who.id === senderId || who.guest), 'You can only order for yourself or a guest profile.');
      assert(intent.batch === undefined || intent.batch === s.round.batch, `Batch ${intent.batch} was already ordered. Add this to batch ${s.round.batch}.`);
      assert(s.menu.some(i => i.id === p.itemId && i.menuId === s.activeMenuId), 'That item isn’t on this round’s menu any more.');
      assert(Number.isInteger(p.qty) && p.qty >= 0 && p.qty <= 99, 'Quantity must be 0–99.');
      assert(typeof p.note === 'string' && p.note.length <= 160, 'Notes can be up to 160 characters.');
      const before = s.picks.find(pick => pick.memberId === who.id && pick.itemId === p.itemId);
      s.picks = s.picks.filter(pick => pick !== before);
      if (p.qty) s.picks.push({ memberId: who.id, itemId: p.itemId, qty: p.qty, note: p.note.trim() });
      note('pick', { who: who.name, item: s.menu.find(i => i.id === p.itemId).name, qty: p.qty, prev: before?.qty || 0, text: p.note.trim() });
      break;
    }
    case 'order.lock':
      ordererOnly(); assert(s.group.status !== 'settling', 'Reopen the order first.');
      if (s.group.status === 'open') note('lock', { batch: s.round.batch });
      s.group.status = 'locked';
      break;
    case 'order.unlock':
      ordererOnly(); assert(s.group.status !== 'open', 'The order is already open.');
      note(s.group.status === 'settling' ? 'reopen' : 'unlock', { batch: s.round.batch });
      if (s.group.status === 'settling') s.round.actualTotal = null;
      s.group.status = 'open';
      break;
    // The orderer read the prepared batch to the waiter: it becomes part of the bill and the queue starts again.
    case 'order.confirm': {
      ordererOnly();
      assert(s.group.status === 'locked' && s.picks.length > 0, 'Prepare the order first.');
      for (const pick of s.picks) {
        const item = s.menu.find(i => i.id === pick.itemId);
        s.round.ordered.push({ batch: s.round.batch, memberId: pick.memberId, itemId: pick.itemId, qty: pick.qty, note: pick.note, name: item.name, price: item.price });
      }
      note('ordered', { batch: s.round.batch, count: s.picks.reduce((n, x) => n + x.qty, 0) });
      s.picks = []; s.round.batch++; s.group.status = 'open';
      break;
    }
    // Substitute, change or remove a line (item unavailable, wrong item): in the prepared batch (batch 0) or an ordered one.
    case 'line.fix': {
      ordererOnly();
      assert(s.group.status !== 'settling', 'Reopen the order before changing items.');
      const queue = p.batch === 0;
      assert(queue || Number.isInteger(p.batch), 'Invalid batch.');
      if (queue) assert(s.group.status === 'locked', 'Prepare the order before changing it.');
      const list = queue ? s.picks : s.round.ordered;
      const at = list.findIndex(l => l.memberId === p.memberId && l.itemId === p.itemId && (queue || l.batch === p.batch));
      assert(at >= 0, 'That line is no longer there.');
      const old = list[at], toId = p.toItemId || old.itemId;
      const to = s.menu.find(i => i.id === toId && i.menuId === s.activeMenuId);
      assert(to, 'Choose an item from this round’s menu.');
      const qty = p.qty ?? old.qty, text = p.note ?? old.note;
      assert(Number.isInteger(qty) && qty >= 0 && qty <= 99 && typeof text === 'string' && text.length <= 160, 'Enter a valid quantity and note.');
      list.splice(at, 1);
      if (qty) {
        const line = queue ? { memberId: old.memberId, itemId: toId, qty, note: text.trim() }
          : { batch: old.batch, memberId: old.memberId, itemId: toId, qty, note: text.trim(), name: to.name, price: toId === old.itemId ? old.price : to.price };
        const twin = list.find(l => l.memberId === line.memberId && l.itemId === toId && (queue || l.batch === old.batch));
        if (twin) twin.qty = Math.min(99, twin.qty + qty); else list.splice(at, 0, line);
      }
      note('fix', { who: s.members.find(m => m.id === old.memberId)?.name || '', from: itemName(old), to: to.name, qty, prev: old.qty, batch: queue ? s.round.batch : old.batch });
      break;
    }
    case 'order.settle':
      ordererOnly();
      assert(s.group.status === 'open', 'Finish the current batch first.');
      assert(!s.picks.length, 'Order or clear the queued items first.');
      assert(s.round.ordered.length > 0, 'Nothing has been ordered yet.');
      s.group.status = 'settling';
      note('settle');
      break;
    // Who paid the restaurant (default: the orderer). Guests are fine: any phone can scan their UPI QR.
    case 'payee.set':
      ordererOnly();
      assert(s.members.some(m => m.id === p.id), 'Unknown person.');
      assert(!Object.keys(s.round.payments).length, 'Payments were already marked. Unmark them first.');
      s.round.payeeId = p.id;
      note('payee', { who: s.members.find(m => m.id === p.id).name });
      break;
    case 'bill.set':
      ordererOnly(); settling();
      // null: no separate bill (e.g. menu prices already include GST); the total
      // is the sum of the picked items' prices.
      assert((p.actualTotal === null || money(p.actualTotal)) && ['equal', 'proportional'].includes(p.splitMode), 'Enter a valid bill and split mode.');
      assert(p.actualTotal === null || lines(s).length > 0 || p.actualTotal === 0, 'Order something before splitting a bill.');
      s.round.actualTotal = p.actualTotal; s.round.splitMode = p.splitMode;
      note('bill', { amount: p.actualTotal });
      break;
    // Only whoever is owed (or the orderer, for a guest without a phone) can mark money received. Amounts already received stay recorded if the bill changes.
    case 'payment.set': {
      settling();
      const payee = s.members.find(m => m.id === payeeId(s));
      assert(senderId === payee.id || (payee.guest && orderer), `Only ${payee.name} can mark payments received.`);
      const person = costs(s).people.find(m => m.id === p.id);
      assert(person && typeof p.paid === 'boolean', 'Invalid payment.');
      if (p.paid) { s.round.payments[p.id] = true; s.round.received[p.id] = person.owed; }
      else { delete s.round.payments[p.id]; delete s.round.received[p.id]; }
      note(p.paid ? 'paid' : 'unpaid', { who: person.name, amount: person.owed, onBehalf: senderId !== payee.id ? payee.name : '' });
      break;
    }
    case 'round.finish': {
      ordererOnly(); settling();
      assert(idString(p.nextRoundId) && p.nextRoundId !== s.round.id && typeof p.date === 'string' && Number.isFinite(Date.parse(p.date)), 'Invalid round.');
      s.history.push(roundRecord(s, p.date));
      s.picks = []; s.group.status = 'open'; s.log = [];
      s.round = { id: p.nextRoundId, actualTotal: null, splitMode: 'equal', payments: {}, ordered: [], batch: 1, received: {} };
      break;
    }
    case 'history.payment': {
      const round = s.history.find(r => r.id === p.roundId);
      assert(round && (round.ordererId === senderId || (round.members.find(m => m.id === round.ordererId)?.guest && senderId === s.group.ordererId)), 'Only whoever was paid for that round can update its payments.');
      assert(round.amounts.some(m => m.id === p.id) && typeof p.paid === 'boolean', 'Invalid payment.');
      round.payments[p.id] = p.paid;
      break;
    }
    case 'group.currency': hostOnly(); open(); s.group.currency = text(p.currency, 8, 'Currency'); break;
    case 'group.code': hostOnly(); assert(validCode(p.code), 'Invalid code.'); s.group.roomCode = p.code; break;
    default: throw new Error('Unknown change type.');
  }
  s.group.version++;
  s.receipts = [...s.receipts.slice(-1999), intent.id];
  return s;
}

export function debts(state) {
  const result = new Map();
  for (const round of state.history) for (const person of round.amounts) {
    if (!person.owed || person.id === round.ordererId || round.payments[person.id]) continue;
    const key = `${person.id}:${round.ordererId}:${round.currency}`;
    const debt = result.get(key) || { name: person.name,
      orderer: round.members.find(m => m.id === round.ordererId)?.name || 'Former member', currency: round.currency, amount: 0 };
    debt.amount += person.owed;
    result.set(key, debt);
  }
  return [...result.values()];
}

// One snapshot transaction includes identity, host-only pairing credentials,
// confirmed state and queued intents, so reloads never generate a new identity.
export class Persistence {
  constructor(onWarning = () => {}) { this.warning = onWarning; this.db = null; this.chain = Promise.resolve(); this.lastSavedAt = 0; }
  async open() {
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('chaikadi', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('snapshots');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('Database blocked'));
      });
    } catch { this.warning('IndexedDB unavailable. Using local storage; keep this browser’s site data.'); }
    return this;
  }
  async load() {
    let primary = null;
    if (this.db) {
      try {
        primary = await new Promise((resolve, reject) => {
          const req = this.db.transaction('snapshots').objectStore('snapshots').get('current');
          req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error);
        });
      } catch { this.warning('Could not read IndexedDB. Trying the local backup.'); }
    }
    let fallback = null;
    try { fallback = JSON.parse(localStorage.getItem('chaikadi.snapshot') || 'null'); } catch { /* unavailable */ }
    const value = (fallback?.savedAt || 0) > (primary?.savedAt || 0) ? fallback : primary || fallback;
    this.lastSavedAt = Math.max(primary?.savedAt || 0, fallback?.savedAt || 0);
    return value?.data || null;
  }
  save(data) {
    this.lastSavedAt = Math.max(Date.now(), this.lastSavedAt + 1);
    const snapshot = { savedAt: this.lastSavedAt, data: clone(data) };
    this.chain = this.chain.catch(() => {}).then(async () => {
      if (this.db) {
        try {
          await new Promise((resolve, reject) => {
            const tx = this.db.transaction('snapshots', 'readwrite');
            tx.objectStore('snapshots').put(snapshot, 'current');
            tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
          });
          try { localStorage.removeItem('chaikadi.snapshot'); } catch { /* unavailable */ }
          return;
        } catch { this.warning('Database save failed. Trying local storage.'); }
      }
      try { localStorage.setItem('chaikadi.snapshot', JSON.stringify(snapshot)); }
      catch { this.warning('Storage is full or disabled. Changes are in memory only. Export a backup in Settings now.'); throw new Error('Local save failed'); }
    });
    return this.chain;
  }
}
