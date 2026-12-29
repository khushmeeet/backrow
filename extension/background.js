// Connects the two tabs: the room and the movie. It passes messages between
// them, opens the movie, and puts the movie script in that one tab only.
if (typeof importScripts === 'function') importScripts('config.js', 'media.js');

const api = globalThis.browser ?? globalThis.chrome;
const Media = globalThis.BackrowMedia;
const ROOM = globalThis.BACKROW_ROOM;

const rooms = new Map(); // every room tab's port -> has its person come in?
let room = null; // the one that leads the movie
let movie = null; // port to the movie tab

// The browser can stop this script whenever it's quiet, so what has to outlast
// that lives in session storage:
//   movieTab  the one tab Backrow acts in
//   sent      the title that tab was last sent to
//   candidate a tab where the toolbar button was pressed, used when the movie opens
//   pending   a link waiting for the room to open
const session = {
  get: () => api.storage.session.get(['movieTab', 'sent', 'candidate', 'pending']),
  set: (values) => api.storage.session.set(values),
};

const post = (port, m) => { try { port?.postMessage(m); } catch { /* its tab just went away */ } };
const isRoom = (url) => { try { return new URL(url).origin === ROOM; } catch { return false; } };
const getTab = async (id) => { try { return id ? await api.tabs.get(id) : null; } catch { return null; } };
const tabOf = (port) => getTab(port?.sender.tab.id); // as it is now: it may have moved to another window

async function bringForward(tab) {
  await api.tabs.update(tab.id, { active: true });
  await api.windows?.update(tab.windowId, { focused: true });
}

// Whether a tab can really be seen, once the browser has had a moment to get
// there. A page we can't ask gets the benefit of the doubt.
async function inSight(tab) {
  const ask = { target: { tabId: tab.id }, func: () => document.visibilityState, injectImmediately: true };
  for (let i = 0; i < 10; i++) {
    const [answer] = await api.scripting.executeScript(ask).catch(() => []);
    if (answer?.result !== 'hidden') return true;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  return false;
}

// Goes from the tab the person is on to another, and says whether that worked.
// Dia can believe a tab is in front when it isn't, and then does nothing, so
// that's put right by first telling it which tab really is.
async function show(tab, from) {
  await bringForward(tab);
  if (await inSight(tab)) return true;
  if (!from || from.id === tab.id) return false;
  await bringForward(from);
  await bringForward(tab);
  return inSight(tab);
}

api.runtime.onConnect.addListener((port) => {
  if (port.name === 'room' && isRoom(port.sender?.url)) roomPort(port);
  else if (port.name === 'movie') moviePort(port);
  else port.disconnect();
});

// The room can be open in more than one tab. The one its person came in from
// last leads the movie; a tab still at the door never takes over.
function roomPort(port) {
  rooms.set(port, false);
  port.onMessage.addListener(async (m) => {
    if (m.t === 'ping') return;
    if (m.t === 'hello') {
      rooms.delete(port);
      rooms.set(port, !!m.in); // the newest goes last
      if (m.in) {
        if (room && room !== port) post(room, { t: 'elsewhere' });
        room = port;
      } else if (room === port) {
        room = null;
      }
      api.storage.local.set({ roomUrl: port.sender.url });
      const { movieTab, pending } = await session.get();
      const movieIn = await getTab(movieTab);
      const leads = room === port; // asked last: another tab may have taken over meanwhile
      post(port, { t: 'ext', leads, movie: leads && !!movieIn, was: m.watching });
      if (pending) {
        await session.set({ pending: null });
        post(port, { t: 'put', ...pending });
      }
      if (room === port) post(movie, { t: 'room' });
      return;
    }
    if (port !== room) return;
    if (m.t === 'open') {
      open(m).catch(() => {
        post(room, { t: 'left' });
        release();
      });
    } else if (m.t === 'front') show(await tabOf(port));
    else if (m.t === 'close') release();
    else post(movie, m);
  });
  port.onDisconnect.addListener(async () => {
    rooms.delete(port);
    if (room === port) {
      room = [...rooms].filter(([, inside]) => inside).at(-1)?.[0] ?? null;
      if (room) { // another tab they had come in from
        const { movieTab } = await session.get();
        post(room, { t: 'ext', leads: true, movie: !!(await getTab(movieTab)) });
        post(movie, { t: 'room' });
        return;
      }
    }
    // A reload brings it straight back, by way of the door. Otherwise give the
    // movie tab its player back.
    setTimeout(() => { if (!rooms.size) letGo(); }, 3000);
    setTimeout(() => { if (!room) letGo(); }, 30000);
  });
}

// Stops leading the movie tab, but remembers it for the next time.
async function letGo() {
  const { movieTab } = await session.get();
  if (!movieTab) return;
  await release();
  await session.set({ candidate: movieTab });
}

function moviePort(port) {
  // Only the one tab we opened may speak to the room.
  const allowed = session.get().then(({ movieTab, sent }) => {
    if (port.sender?.tab?.id !== movieTab) {
      port.disconnect();
      return false;
    }
    movie = port;
    post(port, { t: 'hello', sent });
    return true;
  });
  port.onMessage.addListener(async (m) => {
    if (m.t === 'ping' || !(await allowed)) return;
    if (m.t === 'go') {
      go(m);
    } else {
      post(room, m);
      if (m.t === 'left') release();
    }
  });
  port.onDisconnect.addListener(() => { if (movie === port) movie = null; });
}

// Opens the movie: in the tab that already has the title, or the movie tab, or a new one.
async function open(m) {
  if (!Media.valid(m)) return;
  const site = m.service === 'youtube' ? 'https://www.youtube.com/*' : 'https://www.netflix.com/*';
  // Without leave the tab would be no use, and would cover the page that says why.
  const { movieTab, sent, candidate } = await session.get();
  if (!(await api.permissions.contains({ origins: [site] }))) {
    post(room, { t: 'no-access', service: m.service });
    if (candidate) { // they're there, waiting for it to open
      await session.set({ candidate: null });
      await show(await tabOf(room));
    }
    return;
  }

  const fits = (t) => t?.url && Media.same(Media.parse(t.url), m) && Media.isPlayer(t.url);
  const old = await getTab(movieTab);
  const here = await tabOf(room);
  const picked = await getTab(candidate);
  const ready = fits(old) ? old : fits(picked) ? picked : null;
  if (ready) {
    await session.set({ movieTab: ready.id, sent: Media.key(m), candidate: null });
    await inject(ready.id).catch(() => {}); // if it's still loading, onUpdated does it
    if (!(await show(ready, here))) await openAfresh(m, ready);
    return;
  }
  if (!old) return openAfresh(m);
  // Halfway through signing in, on the way there. Starting over would lose what they've typed.
  if (sent === Media.key(m) && old.url && Media.isSignIn(old.url)) return void await show(old, here);
  await session.set({ sent: Media.key(m), candidate: null });
  const tab = await api.tabs.update(old.id, { url: Media.url(m) }); // onUpdated puts the script in as the page loads
  if (!(await show(tab, here))) await openAfresh(m, tab);
}

// Opens the movie in a new tab, in place of one that can't be brought forward.
async function openAfresh(m, old) {
  const tab = await api.tabs.create({ url: Media.url(m), active: true });
  await session.set({ movieTab: tab.id, sent: Media.key(m), candidate: null });
  await api.windows?.update(tab.windowId, { focused: true });
  if (old) await api.tabs.remove(old.id);
}

// The room moved to another title: take the movie tab there.
async function go(m) {
  const { movieTab } = await session.get();
  if (!Media.valid(m) || !movieTab) return;
  await session.set({ sent: Media.key(m) });
  await api.tabs.update(movieTab, { url: Media.url(m) });
}

async function release() {
  post(movie, { t: 'bye' });
  await session.set({ movieTab: null, sent: null });
}

async function inject(tabId) {
  const target = { tabId };
  await api.scripting.executeScript({ target, files: ['player.js'], world: 'MAIN', injectImmediately: true });
  await api.scripting.executeScript({ target, files: ['media.js', 'overlay.js', 'movie.js'], injectImmediately: true });
}

api.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!info.status) return;
  const { movieTab } = await session.get();
  if (tabId !== movieTab) return;
  try {
    await inject(tabId);
  } catch {
    // Not a page we can reach. Once it has loaded, that means they went
    // somewhere else in this tab, or the browser hasn't been given leave.
    if (info.status === 'complete') {
      post(room, { t: 'left' });
      release();
    }
  }
});

api.tabs.onRemoved.addListener(async (tabId) => {
  const { movieTab } = await session.get();
  if (tabId !== movieTab) return;
  post(room, { t: 'left' });
  movie = null;
  await session.set({ movieTab: null, sent: null });
});

// The toolbar button: put this page's video on. It opens right here, or in the
// movie's tab if there is one. Anywhere else, that tab included, go to the room.
api.action.onClicked.addListener(async (tab) => {
  const { movieTab } = await session.get();
  const media = tab.id !== movieTab && Media.parse(tab.url || '');
  if (media) await session.set({ candidate: tab.id });
  const put = media && { link: Media.url(media), title: pageTitle(tab.title) };

  const port = room ?? [...rooms.keys()].at(-1);
  const roomTab = await tabOf(port);
  if (roomTab) {
    if (put) post(port, { t: 'put', ...put });
    const movieIn = await getTab(movieTab);
    if (!put || port !== room) await show(roomTab, tab);
    else if (movieIn) await show(movieIn, tab);
    return;
  }
  if (put) await session.set({ pending: put });
  const { roomUrl } = await api.storage.local.get('roomUrl');
  await api.tabs.create({ url: isRoom(roomUrl) ? roomUrl : ROOM });
});

function pageTitle(t = '') {
  t = t.replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, '').replace(/ [|-] Netflix.*$/, '').trim();
  return /^(YouTube|Netflix)$/i.test(t) ? '' : t;
}

// A room that was already open when the extension was installed gets connected
// without a reload.
api.runtime.onInstalled.addListener(async () => {
  const u = new URL(ROOM);
  const tabs = await api.tabs.query({ url: `${u.protocol}//${u.hostname}/*` });
  for (const t of tabs) {
    api.scripting.executeScript({ target: { tabId: t.id }, files: ['config.js', 'room.js'] }).catch(() => {});
  }
});
