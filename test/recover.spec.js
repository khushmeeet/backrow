// When something goes away and comes back: a tab, a connection, a device, the
// extension itself. Everyone should end up where they'd expect.
import { test, expect, inStep } from './friends.js';

const CLIP = 'https://youtu.be/aaaaaaaaaaa';
const FILM = 'https://www.netflix.com/watch/80000001';
const button = (f, name) => f.room.getByRole('button', { name });

// Two friends watching, with the movie paused at the start.
async function watching(friend, link = CLIP, before = () => {}) {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await before(ana, sam);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(link);
  await Promise.all([ana.watch(), sam.watch()]);
  return [ana, sam];
}

// Stands between a page and the server, so the connection can be cut and kept cut.
async function line(f) {
  const l = { up: true, live: null, drop: () => false };
  await f.room.routeWebSocket(/\/ws$/, (ws) => {
    if (!l.up) { ws.close(); return; }
    const server = ws.connectToServer();
    ws.onMessage((m) => { if (!l.drop(JSON.parse(m))) server.send(m); });
    l.live = ws;
  });
  l.cut = async () => { l.up = false; await l.live.close(); };
  l.mend = () => { l.up = true; };
  return l;
}

// Devices that can be taken away: tests set noDevices, and unplug what's in use.
const unpluggable = (f) => f.room.addInitScript(() => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.tracks = {};
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (window.noDevices) throw new DOMException('none', 'NotFoundError');
    const s = await real(c);
    for (const t of s.getTracks()) window.tracks[t.kind] = t;
    return s;
  };
  window.unplug = (kind) => { window.tracks[kind].stop(); window.tracks[kind].dispatchEvent(new Event('ended')); };
});

test('an ad’s own length never moves the room', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  await expect(ana.room.locator('#time-end')).toHaveText('10:00');
  await ana.room.locator('#seek').fill('300');
  await button(ana, 'Play').click();
  await inStep(ana, sam);
  for (let i = 0; i < 3; i++) {
    await sam.movie.waitForTimeout(700);
    await sam.standin('adBreak', true, 100 + i * 50); // the page says so a little late
    await expect(ana.room.locator('#hold')).toContainText('Waiting for Sam');
    await expect(ana.room.locator('#time-now')).toHaveText(/^5:/);
    await ana.room.waitForTimeout(700);
    await expect(ana.room.locator('#time-end')).toHaveText('10:00');
    await sam.standin('adBreak', false);
    await expect(ana.room.locator('#hold')).toBeHidden();
    await expect(ana.room.locator('#time-now')).toHaveText(/^5:/);
  }
  await inStep(ana, sam);
});

test('an ad that never started asks for a click', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  await sam.standin('ad', true);
  await button(ana, 'Play').click();
  await sam.paused(false); // asked to start, and it does
  // This browser won't start it without a click.
  await sam.movie.evaluate(() => { const v = document.querySelector('video'); v.play = () => Promise.reject(new Error('NotAllowedError')); v.pause(); });
  await expect(sam.overlay('button').getByText('Start watching')).toBeVisible();
});

test('putting the previous episode back on works', async ({ friend }) => {
  const [ana, sam] = await watching(friend, FILM);
  await button(ana, 'Play').click();
  await inStep(ana, sam);
  await ana.movie.waitForTimeout(1000);
  await ana.standin('go', '80000002');
  await expect.poll(() => sam.movie.url()).toContain('80000002');
  await inStep(ana, sam);
  await sam.put(FILM);
  await expect.poll(() => ana.movie.url()).toContain('80000001');
  await expect.poll(() => sam.movie.url()).toContain('80000001');
  await ana.room.waitForTimeout(2000);
  expect(ana.movie.url()).toContain('80000001');
});

test('Netflix: Play after the end starts over', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(FILM);
  await ana.watch();
  await ana.standin('go', '80000005', { length: 20 });
  await expect(ana.room.locator('#time-end')).toHaveText('0:20');
  await button(ana, 'Play').click();
  await ana.paused(false);
  await ana.room.waitForTimeout(1500);
  await ana.standin('seek', 18);
  await expect.poll(() => ana.movie.evaluate(() => document.querySelector('video').ended)).toBe(true);
  await expect(button(ana, 'Play')).toBeVisible();
  await button(ana, 'Play').click();
  await expect.poll(() => ana.player().then((p) => !p.paused && p.at > 0.5 && p.at < 10)).toBe(true);
});

test('a player that’s ready again while offline doesn’t hold the room', async ({ friend }) => {
  let l;
  const [ana, sam] = await watching(friend, CLIP, async (a, s) => { l = await line(s); });
  await button(ana, 'Play').click();
  await inStep(ana, sam);
  await expect.poll(() => sam.player().then((p) => p.at)).toBeLessThan(20); // not where YouTube left off
  await sam.standin('stall', true);
  await expect(ana.room.locator('#hold')).toContainText('Waiting for Sam');
  await l.cut();
  await sam.standin('stall', false);
  await sam.movie.waitForTimeout(1500);
  l.mend();
  await expect(sam.room.locator('#offline')).toBeHidden();
  await expect(ana.room.locator('#hold')).toBeHidden();
  await inStep(ana, sam);
});

test('coming in while the connection is down works once it’s back', async ({ friend }) => {
  const sam = await friend('Sam', { extension: false });
  const l = await line(sam);
  await sam.room.goto(sam.server.room);
  await expect(sam.room.getByText('Nobody’s here yet')).toBeVisible();
  await l.cut();
  await sam.room.getByLabel('Your name').fill('Sam');
  await button(sam, 'Come in').click();
  await sam.room.waitForTimeout(1500);
  l.mend();
  await expect(sam.room.locator('#room')).toBeVisible();
});

test('the server crashing during a movie costs seconds, not the evening', async ({ friend, server }) => {
  const [ana, sam] = await watching(friend);
  await ana.room.locator('#seek').fill('300');
  await button(ana, 'Play').click();
  await inStep(ana, sam);
  await ana.room.waitForTimeout(6000); // nobody touches anything, so only the clock writes the place down
  const { at } = await ana.player();
  expect(await server.crash()).toBe(server.room); // the link stays the same
  await expect(ana.room.locator('#status')).toHaveText('Paused');
  await expect(ana.room.locator('#time-now')).toHaveText(/^5:0/);
  await Promise.all([ana.paused(true), sam.paused(true)]);
  await expect.poll(async () => Math.abs((await sam.player()).at - at)).toBeLessThan(3.5); // saved every two seconds
  for (const f of [ana, sam]) {
    await expect(f.room.locator('.person')).toHaveCount(2);
    await expect(f.room.locator('#people')).not.toContainText(/onnecting/);
  }
  await button(sam, 'Play').click();
  await inStep(ana, sam);
  expect((await ana.player()).at).toBeGreaterThan(300);
});

// After a restart everyone has a new seat. The room is described before a page
// is told which is its own, and it mustn't call anyone as who it used to be.
test('nobody calls friends from a seat they no longer have', async ({ friend, server }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  let held = null; // Sam's welcome, until he has seen Ana back in the room
  let early = 0;
  let crashed = false;
  await sam.room.routeWebSocket(/\/ws$/, (ws) => {
    const s = ws.connectToServer();
    held = null;
    ws.onMessage((data) => {
      if (held && JSON.parse(data).t === 'signal') early++;
      s.send(data);
    });
    s.onMessage((data) => {
      const m = JSON.parse(data);
      if (m.t === 'welcome' && crashed) { held = data; return; }
      ws.send(data);
      if (m.t === 'welcome') sam.id = m.you;
      if (m.t === 'state' && held && m.members.some((p) => p.name === 'Ana')) {
        sam.sawAna = m.members.find((p) => p.name === 'Ana').id;
        const welcome = held;
        setTimeout(() => { if (held !== welcome) return; held = null; sam.was = sam.id; sam.id = JSON.parse(welcome).you; ws.send(welcome); }, 700);
      }
    });
  });
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  crashed = true;
  // Only one end makes the first offer, by their ids. Go on until it was Sam's to make.
  do {
    sam.was = null;
    await server.crash();
    await expect.poll(() => sam.was).not.toBeNull();
    for (const f of [ana, sam]) {
      await expect(f.room.locator('.person')).toHaveCount(2);
      await expect(f.room.locator('#people')).not.toContainText(/onnecting/);
    }
  } while (sam.was < sam.sawAna);
  expect(early, 'calls made before Sam had a seat').toBe(0);
});

test('a room that filled up meanwhile says so, and lets you try again', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await sam.room.routeWebSocket(/\/ws$/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => server.send(m));
    sam.reply = (m) => ws.send(JSON.stringify(m));
  });
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  sam.reply({ t: 'error', code: 'full' }); // what the server answers someone who lost their seat
  await expect(sam.room.locator('#door-problem')).toContainText('The room is full');
  await expect(sam.room.locator('#room')).toBeHidden();
  await expect(button(sam, 'Come in')).toBeEnabled();
});

test('closing the room tab lets go of the movie, and coming back picks it up', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  const before = sam.context.pages().length;
  await sam.room.close();
  await expect(sam.movie.locator('backrow-overlay')).toHaveCount(0);
  sam.room = await sam.context.newPage();
  await sam.comeIn();
  await sam.watch();
  expect(sam.context.pages().length).toBe(before); // the same tab
  await button(ana, 'Play').click();
  await sam.paused(false);
});

test('a second room tab doesn’t take the movie until you come in from it', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  const first = sam.room;
  const extra = await sam.context.newPage();
  await extra.goto(sam.server.room);
  await expect(extra.getByText('are here')).toBeVisible();
  await extra.waitForTimeout(500);
  await extra.close();
  await first.waitForTimeout(3500);
  await button(ana, 'Play').click();
  await sam.paused(false);

  // Coming in from it moves the movie there, and closing it moves it back.
  sam.room = await sam.context.newPage();
  await sam.comeIn();
  await expect(sam.room.locator('.person.me')).not.toContainText('Not watching');
  await expect(first.locator('.person.me')).toContainText('Not watching');
  await sam.room.close();
  sam.room = first;
  await expect(sam.room.locator('.person.me')).not.toContainText('Not watching');
  await ana.room.waitForTimeout(3500);
  await button(ana, 'Pause').click();
  await sam.paused(true);
});

test('the extension reloading during a movie is noticed, and the movie can be opened again', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  // Chrome turns an unpacked extension off on reload unless this is on, as it is
  // for anyone who loaded one.
  const settings = await sam.context.newPage();
  await settings.goto('chrome://extensions');
  await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  await settings.close();
  await sam.context.serviceWorkers()[0].evaluate(() => chrome.runtime.reload()).catch(() => {});
  await expect(ana.person('Sam')).toContainText('Not watching');
  await expect(button(sam, 'Go to the movie')).toBeEnabled();
  await sam.go();
  await button(ana, 'Play').click();
  await expect.poll(() => Promise.all(sam.context.pages().filter((p) => /youtube/.test(p.url()))
    .map((p) => p.evaluate(() => !!document.querySelector('backrow-overlay') && !document.querySelector('video').paused)))).toContain(true);
});

test('unplugged devices are noticed by everyone', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { talking: true, extension: false })]);
  await unpluggable(sam);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  const seen = ana.room.locator('.person', { hasText: 'Sam' });
  await button(sam, 'Turn camera on').click();
  await expect.poll(() => seen.locator('video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);

  await sam.room.evaluate(() => window.unplug('video'));
  await expect(seen.locator('video')).toBeHidden();
  await expect(button(sam, 'Turn camera on')).toBeVisible();

  await expect(ana.room.locator('.person.speaking', { hasText: 'Sam' })).toBeVisible();
  await sam.room.evaluate(() => { window.noDevices = true; window.unplug('audio'); });
  await expect(sam.room.locator('#no-mic')).toContainText('Your microphone was disconnected');
  await expect(seen.getByLabel('muted')).toBeVisible();
  await expect(ana.room.locator('.person.speaking', { hasText: 'Sam' })).toHaveCount(0);

  await sam.room.evaluate(() => { window.noDevices = false; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
  await expect(sam.room.locator('#no-mic')).toBeHidden();
  await expect(seen.getByLabel('muted')).toBeHidden();
  await expect(ana.room.locator('.person.speaking', { hasText: 'Sam' })).toBeVisible();
});

test('with no microphone at the door you still hear friends', async ({ friend }) => {
  const [ana, lee, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Lee', { extension: false }), friend('Sam', { talking: true, extension: false })]);
  for (const f of [ana, lee]) {
    await unpluggable(f);
    await f.room.addInitScript(() => { window.noDevices = true; });
  }
  await Promise.all([ana, lee, sam].map((f) => f.comeIn()));
  for (const f of [ana, lee]) {
    await expect(f.room.locator('#no-mic')).toContainText('didn’t allow the microphone');
    await expect(f.room.locator('.person')).toHaveCount(3);
    await expect(f.room.locator('#people')).not.toContainText('Connecting'); // to each other as well
    await expect(f.room.locator('.person.speaking', { hasText: 'Sam' })).toBeVisible();
  }
  await expect(sam.room.locator('.person').getByLabel('muted').filter({ visible: true })).toHaveCount(2);
});

test('someone who comes in while a microphone is unplugged hears it once it’s back', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { talking: true, extension: false }), friend('Sam', { extension: false })]);
  for (const f of [ana, sam]) {
    f.room.on('websocket', (ws) => ws.on('framereceived', ({ payload }) => {
      const m = JSON.parse(payload);
      if (m.t === 'welcome') f.id = m.you;
    }));
  }
  await unpluggable(ana);
  await ana.comeIn();
  // Who makes the first offer goes by their ids, and each end finds a place for
  // the missing microphone its own way.
  for (const offers of [true, false]) {
    await ana.room.evaluate(() => { window.noDevices = true; window.unplug('audio'); });
    await expect(ana.room.locator('#no-mic')).toBeVisible();
    do {
      await sam.room.goto('about:blank');
      await sam.comeIn();
    } while (ana.id > sam.id !== offers);
    await expect(sam.room.locator('.person')).toHaveCount(2);
    await expect(sam.room.locator('#people')).not.toContainText('Connecting');
    await ana.room.evaluate(() => { window.noDevices = false; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); });
    await expect(ana.room.locator('#no-mic')).toBeHidden();
    await expect(sam.room.locator('.person.speaking', { hasText: 'Ana' }), `Ana ${offers ? 'offers' : 'answers'}`).toBeVisible();
  }
});

test('without the speaking detector, or anywhere to keep settings, the call still works', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { talking: true, extension: false })]);
  await sam.room.route('**/voice-worklet.js', (r) => r.abort());
  await sam.room.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('blocked', 'SecurityError'); } }));
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await expect(sam.room.locator('#no-mic')).toBeHidden();
  await expect(ana.room.locator('.person.speaking', { hasText: 'Sam' })).toBeVisible();
});

test('faces come back when the way between the two tabs breaks', async ({ friend }) => {
  const [ana, sam] = await watching(friend, CLIP, (a, s) => s.room.addInitScript(() => {
    const R = window.RTCPeerConnection;
    window.pcs = [];
    window.RTCPeerConnection = class extends R { constructor(c) { super(c); if (!c) window.pcs.push(this); } }; // the one between tabs asks for no servers
  }));
  await button(ana, 'Turn camera on').click();
  const face = sam.overlay('.face video');
  await expect(face).toHaveClass('live');
  await sam.room.evaluate(() => {
    const pc = window.pcs.at(-1);
    pc.close();
    Object.defineProperty(pc, 'connectionState', { value: 'failed' });
    pc.dispatchEvent(new Event('connectionstatechange'));
  });
  await expect.poll(() => sam.room.evaluate(() => window.pcs.at(-1).connectionState)).toBe('connected');
  await expect(face).toHaveClass('live');
  const at = await face.evaluate((v) => v.currentTime);
  await expect.poll(() => face.evaluate((v) => v.currentTime)).toBeGreaterThan(at + 0.5);
});

test('after a volume slider, the keyboard goes back to the player', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  await ana.movie.evaluate(() => { window.keys = []; addEventListener('keydown', (e) => window.keys.push(e.code)); });
  await ana.reach();
  await ana.control('Sound').click();
  await ana.overlay('input').nth(1).click();
  await ana.movie.mouse.move(300, 300);
  await expect(ana.overlay('input').nth(1)).not.toBeFocused();
  await ana.movie.keyboard.press('Space');
  expect(await ana.movie.evaluate(() => window.keys)).toEqual(['Space']);
  await expect.poll(() => ana.opacity('.tools')).toBe('0');
});

test('a title put on while someone’s connection was down still opens for them', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  const l = await line(sam);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await sam.watch();
  await sam.movie.close(); // so only something new opens it again
  await expect(ana.person('Sam')).toContainText('Not watching');
  await l.cut();
  await expect(sam.room.locator('#offline')).toBeVisible();
  await ana.put(FILM);
  await expect(ana.room.getByRole('heading', { name: 'A Netflix title' })).toBeVisible();
  l.mend();
  await sam.watch();
});

test('a paused movie doesn’t wait for someone whose room page was reloaded', async ({ friend }) => {
  const [ana, sam] = await watching(friend);
  await sam.room.reload();
  await sam.comeIn();
  await expect(ana.person('Sam')).toHaveCount(1);
  await expect(ana.person('Sam')).not.toContainText('Not watching');
  await button(ana, 'Play').click();
  await inStep(ana, sam);
  await expect(ana.room.locator('#hold')).toBeHidden();
});

test('of two room tabs, only the last one in believes it leads the movie', async ({ friend }) => {
  const [, sam] = await watching(friend);
  const first = sam.room;
  sam.room = await sam.context.newPage();
  await sam.comeIn();
  await expect(sam.room.locator('.person.me')).not.toContainText('Not watching');
  // Both say hello at once, as when the browser restarts the extension, and the
  // answer to the first comes after the second has taken over.
  const worker = sam.context.serviceWorkers()[0];
  await worker.evaluate(() => {
    const { get } = chrome.storage.session;
    chrome.storage.session.get = async (...a) => { await new Promise((ok) => setTimeout(ok, 500)); return get.apply(chrome.storage.session, a); };
  });
  const hello = (p, watching) => p.evaluate((w) => postMessage({ backrow: 'page', m: { t: 'hello', in: true, watching: w } }, location.origin), watching);
  await hello(first, false);
  await hello(sam.room, true);
  await first.waitForTimeout(1500);
  await first.getByRole('button', { name: 'Go to the movie' }).click();
  await expect(first.locator('.person.me')).not.toContainText('Not watching');
  await expect(sam.room.locator('.person.me')).toContainText('Not watching');
});
