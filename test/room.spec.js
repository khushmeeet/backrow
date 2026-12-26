import { test, expect, inStep } from './friends.js';

const CLIP = 'https://youtu.be/aaaaaaaaaaa';
const FILM = 'https://www.netflix.com/watch/80000001';

test('friends come in, hear and see each other, without the extension', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { talking: true, extension: false }), friend('Sam', { extension: false })]);
  await ana.comeIn();
  await sam.room.goto(sam.server.room);
  await expect(sam.room.getByText('Ana is here.')).toBeVisible();
  await sam.comeIn();

  await expect(sam.room.locator('.person', { hasText: 'Ana' })).not.toContainText('Connecting');
  await expect(sam.room.locator('.person.speaking', { hasText: 'Ana' })).toBeVisible();
  await expect(ana.room.locator('.person.speaking', { hasText: 'Sam' })).toHaveCount(0);

  await ana.room.getByRole('button', { name: 'Turn camera on' }).click();
  const picture = sam.room.locator('.person', { hasText: 'Ana' }).locator('video');
  await expect.poll(() => picture.evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
  await ana.room.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(picture).toBeHidden();

  await sam.room.getByRole('button', { name: 'Mute' }).click();
  await expect(ana.room.locator('.person', { hasText: 'Sam' })).toContainText('Muted');

  await expect(sam.room.getByRole('heading', { name: 'Set up this browser' })).toBeVisible();
  await sam.room.getByRole('button', { name: 'Leave the room' }).click();
  await expect(ana.room.locator('.person')).toHaveCount(1);
});

// Chrome drops a call whose first offers cross, so nobody may offer twice over.
test('friends who come in at the same instant all get through', async ({ friend }) => {
  const all = await Promise.all(['Ana', 'Sam', 'Lee'].map((n) => friend(n, { extension: false })));
  for (let i = 0; i < 4; i++) {
    await Promise.all(all.map((f) => f.comeIn()));
    for (const f of all) {
      await expect(f.room.locator('.person')).toHaveCount(3);
      await expect(f.room.locator('#people')).not.toContainText('Connecting', { timeout: 5000 });
    }
    await Promise.all(all.map((f) => f.room.goto('about:blank')));
  }
});

// A note can vanish while someone's connection blinks. The call itself carries
// on, so nothing else would show that a camera never made it across.
test('cameras get through even when the notes about them are lost', async ({ friend }) => {
  const both = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  const lost = new Map();
  for (const f of both) {
    await f.room.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => {
        if (lost.get(f) === 0 && JSON.parse(m).data?.description?.type === 'offer') lost.set(f, 1);
        else server.send(m);
      });
    });
  }
  const [ana, sam] = both;
  await ana.comeIn();
  await sam.comeIn();
  for (const [f, other] of [[ana, 'Sam'], [sam, 'Ana']]) {
    await expect(f.room.locator('.person', { hasText: other })).not.toContainText('Connecting');
  }
  for (const f of both) lost.set(f, 0);
  await Promise.all(both.map((f) => f.room.getByRole('button', { name: 'Turn camera on' }).click()));
  await expect.poll(() => [...lost.values()]).toEqual([1, 1]);
  for (const [f, other] of [[ana, 'Sam'], [sam, 'Ana']]) {
    const picture = f.room.locator('.person', { hasText: other }).locator('video');
    await expect.poll(() => picture.evaluate((v) => v.videoWidth), { message: `${f.name} sees ${other}` }).toBeGreaterThan(0);
  }
});

for (const [site, link] of [['YouTube', CLIP], ['Netflix', FILM]]) {
  test(`${site}: play, pause and jump reach everyone`, async ({ friend }) => {
    const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
    await Promise.all([ana.comeIn(), sam.comeIn()]);
    await ana.put('not a link');
    await expect(ana.room.getByText('That isn’t a Netflix or YouTube')).toBeVisible();
    await ana.put(link);
    await expect(ana.room.getByLabel('Put something on')).toHaveValue('');
    await sam.put(link);
    await expect(sam.room.getByText('That’s already on. Press I’m in to watch it.')).toBeVisible();
    await Promise.all([ana.watch(), sam.watch()]);
    await expect(sam.room.locator('#link-error')).toBeHidden();
    await Promise.all([ana.paused(true), sam.paused(true)]);

    await sam.room.getByRole('button', { name: 'Play' }).click();
    await Promise.all([ana.paused(false), sam.paused(false)]);
    await inStep(ana, sam);
    await expect(ana.overlay('.toast')).toContainText('Sam pressed play');

    await ana.movie.waitForTimeout(1500);
    await ana.movie.evaluate(() => document.querySelector('video').pause()); // in the player itself
    await sam.paused(true);
    await sam.movie.waitForTimeout(1000);
    await sam.standin('seek', 300);
    await expect.poll(async () => Math.abs((await ana.player()).at - 300)).toBeLessThan(1);
    await sam.movie.waitForTimeout(1000);
    await sam.movie.evaluate(() => document.querySelector('video').play());
    await ana.paused(false);
    await inStep(ana, sam);
    expect((await ana.player()).error).toBe('');
    expect((await sam.player()).error).toBe('');
  });
}

test('someone late lands at the current moment; leaving keeps the place', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await ana.paused(false);
  await ana.movie.waitForTimeout(1000);
  await ana.standin('seek', 200);
  await ana.movie.waitForTimeout(500);

  await sam.comeIn();
  await sam.watch();
  await inStep(ana, sam);
  await ana.paused(false);

  await sam.movie.close();
  await expect(sam.room.getByRole('button', { name: 'I’m in' })).toBeVisible();
  await ana.paused(false);
  await ana.reach(); // the controls fade until the mouse moves
  await ana.overlay('[aria-label="Leave the movie"]').click();
  await expect(sam.room.locator('#on-status')).toContainText(/Paused at 3:2|Paused at 3:3|Paused at 3:4/);
});

test('a stall or an ad holds the movie, and Keep playing lets it go', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(FILM);
  await Promise.all([ana.watch(), sam.watch()]);
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await inStep(ana, sam);

  await sam.standin('stall', true);
  await expect(ana.overlay('[role=status]').first()).toContainText('Waiting for Sam to load');
  await ana.paused(true);
  await sam.standin('stall', false);
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await inStep(ana, sam);

  await sam.standin('ad', true);
  await expect(ana.overlay('[role=status]').first()).toContainText('Waiting for Sam, who got an ad');
  await ana.paused(true);
  await sam.paused(false); // the ad itself has to keep running
  await ana.overlay('button', { hasText: 'Keep playing' }).getByText('Keep playing').click();
  await ana.paused(false);
  await sam.standin('ad', false);
  await inStep(ana, sam);
});

test('Netflix: a show opens the same episode for everyone, and the next one moves everyone', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put('https://www.netflix.com/title/81000000');
  await Promise.all([ana.watch(), sam.watch()]);
  await expect.poll(() => sam.movie.url()).toContain('/watch/81000001');
  await expect(ana.room.locator('#on-status')).toContainText('Ready to start');
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await inStep(ana, sam);
  await ana.movie.waitForTimeout(1000);

  await ana.standin('go', '81000002');
  await expect.poll(() => sam.movie.url()).toContain('/watch/81000002');
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await inStep(ana, sam);
});

test('YouTube: another video moves everyone, and the end stops instead of autoplaying', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  // YouTube starts partway in, so back at the start means Backrow has this tab.
  // A click before then is undone as the tab being on the wrong video.
  await expect.poll(() => ana.movie.evaluate(() => {
    const v = document.querySelector('video');
    return v.played.length > 0 && v.paused && v.currentTime < 1;
  })).toBe(true);
  await ana.movie.locator('#next').click();
  await expect.poll(() => sam.movie.url()).toContain('bbbbbbbbbbb');
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await inStep(ana, sam);

  await ana.put('https://www.youtube.com/watch?v=shortshorts');
  await expect.poll(() => sam.movie.url()).toContain('shortshorts');
  await expect(ana.room.locator('#time-end')).toHaveText('0:20');
  await expect.poll(() => sam.player().then((p) => p.ready)).toBeGreaterThan(2);
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await ana.movie.waitForTimeout(1500);
  await ana.standin('seek', 16);
  await Promise.all([ana.paused(true), sam.paused(true)]);
  await ana.movie.waitForTimeout(2500);
  for (const f of [ana, sam]) {
    expect(f.movie.url()).toContain('shortshorts');
    expect((await f.player()).at).toBeGreaterThan(18);
  }
  await ana.room.getByRole('button', { name: 'Play' }).click(); // from the top
  await expect.poll(() => sam.player().then((p) => !p.paused && p.at < 10)).toBe(true);
});

test('over the movie: the dip, keys, faces and full screen', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { talking: true }), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  await ana.room.getByRole('button', { name: 'Turn camera on' }).click();
  await sam.room.getByRole('button', { name: 'Play' }).click();
  await sam.paused(false);

  // The movie dips for a friend, not for yourself.
  await expect.poll(() => sam.player().then((p) => p.volume), { intervals: [100] }).toBeCloseTo(0.35, 1);
  expect((await ana.player()).volume).toBe(1);
  await expect.poll(() => sam.player().then((p) => p.volume), { intervals: [100] }).toBe(1);
  await sam.overlay('input').nth(1).fill('0.5');
  await expect(sam.room.locator('#movie-volume')).toHaveValue('0.5');
  await sam.room.getByLabel('Quiet the movie').uncheck();
  await expect.poll(() => sam.player().then((p) => p.volume)).toBe(0.5);

  // Ana's face reaches Sam's movie tab, and grows when it's paused.
  const face = sam.overlay('.face');
  await expect.poll(() => face.locator('video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
  await expect(face.locator('video')).toHaveClass('live');
  expect((await face.boundingBox()).width).toBe(72);
  await sam.movie.waitForTimeout(1000);
  await sam.movie.evaluate(() => document.querySelector('video').pause());
  await expect.poll(async () => (await face.boundingBox()).width).toBe(148);

  // Full screen keeps them on top.
  await sam.movie.locator('#full').click();
  await sam.reach();
  await expect.poll(() => sam.movie.evaluate(() => {
    const host = document.querySelector('backrow-overlay');
    const box = host.shadowRoot.querySelector('.dock').getBoundingClientRect();
    return !!document.fullscreenElement && document.elementFromPoint(box.x + 20, box.y + 20) === host;
  })).toBe(true);
  await sam.overlay('[aria-label="Hide faces"]').click();
  await expect(face).toHaveCount(0);
  await sam.overlay('[aria-label="Show faces"]').click();
  await expect(face.locator('video')).toHaveClass('live');
  await sam.movie.evaluate(() => document.exitFullscreen());

  // V, but not while typing.
  await sam.movie.locator('#search').fill('');
  await sam.movie.locator('#search').press('v');
  await expect(sam.overlay('.muted')).toBeHidden();
  await sam.movie.locator('#search').blur();
  await sam.movie.keyboard.press('v');
  await expect(sam.overlay('.muted')).toContainText('You’re muted');
  await expect(ana.room.locator('.person', { hasText: 'Sam' })).toContainText('Muted');
  await sam.movie.keyboard.press('Shift+V');
  await expect(sam.overlay('.face')).toHaveCount(2);
  await ana.room.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(sam.overlay('.face')).toHaveCount(1);
  await sam.reach();
  await sam.overlay('[aria-label="Hide faces"]').click();
  await expect(sam.overlay('.face')).toHaveCount(0);
});

test('a video that won’t start without a click asks for one, and catches up', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put('https://www.youtube.com/watch?v=needsaclick');
  for (const f of [ana, sam]) await f.room.getByRole('button', { name: 'I’m in' }).click();
  await expect(sam.room.locator('.person', { hasText: 'Ana' })).toContainText('Watching');
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => !!ana.movie && !!sam.movie).toBe(true); // both tabs are open
  await ana.overlay('.action').getByText('Start watching').click();
  await ana.paused(false);
  await sam.overlay('.action').getByText('Start watching').click();
  await sam.paused(false);
  await inStep(ana, sam);
  await expect(sam.overlay('.action').getByText('Start watching')).toBeHidden();
});

test('the toolbar button puts a video on and I’m in uses that tab', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  const tab = await ana.context.newPage();
  await tab.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  await expect(tab.locator('backrow-overlay')).toHaveCount(0); // Backrow stays out of other tabs
  const worker = ana.context.serviceWorkers()[0];
  await worker.evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    chrome.action.onClicked.dispatch(t);
  });
  await expect(sam.room.getByRole('heading', { name: 'A clip' })).toBeVisible();
  const before = ana.context.pages().length;
  await ana.watch();
  expect(ana.context.pages().length).toBe(before);
  await ana.paused(true);
});

// Anything can make the room describe itself again: someone mutes, a clock is
// corrected. None of it may undo what a person just did in their player.
test('a press in the player counts even while the room is busy', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await inStep(ana, sam);
  await sam.room.evaluate(() => setInterval(() => document.querySelector('#movie-volume').dispatchEvent(new Event('input')), 20));
  for (const press of ['pause', 'play', 'pause']) {
    await sam.movie.waitForTimeout(1500);
    await sam.movie.evaluate((what) => {
      document.querySelector('video')[what]();
      // Something else to look at, before the player's own event is out.
      document.dispatchEvent(new CustomEvent('backrow:command', { detail: '{"t":"report"}' }));
    }, press);
    await ana.paused(press === 'pause');
    await sam.paused(press === 'pause');
  }
  await sam.movie.waitForTimeout(1500);
  await sam.standin('seek', 300);
  await expect.poll(async () => Math.abs((await ana.player()).at - 300)).toBeLessThan(1);
});

test('survives the browser stopping the extension, and the room reloading', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await inStep(ana, sam);

  const cdp = await sam.context.newCDPSession(sam.room);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  await sam.room.waitForTimeout(1500);
  await ana.room.getByRole('button', { name: 'Pause' }).click();
  await sam.paused(true);
  await sam.movie.waitForTimeout(1000);
  await sam.movie.evaluate(() => document.querySelector('video').play());
  await ana.paused(false);

  await sam.room.reload();
  await sam.comeIn();
  await expect(sam.room.getByRole('button', { name: 'Leave the movie' })).toBeVisible();
  await inStep(ana, sam);
  await ana.room.getByRole('button', { name: 'Pause' }).click();
  await sam.paused(true);
});
