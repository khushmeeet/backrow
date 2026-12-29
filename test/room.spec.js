import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
  await expect(ana.person('Sam').getByLabel('muted')).toBeVisible();

  await expect(sam.room.getByRole('heading', { name: 'Set up this browser' })).toBeVisible();
  await sam.room.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(ana.room.locator('.person')).toHaveCount(1);
});

test('muting stops the sound itself, not only the label', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { talking: true, extension: false })]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  const heard = ana.room.locator('.person.speaking', { hasText: 'Sam' }); // from the sound that arrives
  await expect(heard).toBeVisible();
  await sam.room.getByRole('button', { name: 'Mute', exact: true }).click();
  await expect(heard).toHaveCount(0);
  // Sam talks for two seconds in every eight, so this is longer than any gap.
  await expect(heard.waitFor({ timeout: 9000 })).rejects.toThrow(/Timeout/);
  await sam.room.getByRole('button', { name: 'Unmute' }).click();
  await expect(heard).toBeVisible();
});

test('the friends’ volume slider changes how loud friends are', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await ana.room.addInitScript(() => {
    const Real = window.Audio;
    window.sounds = [];
    window.Audio = function () { const a = new Real(); window.sounds.push(a); return a; };
  });
  const loud = () => ana.room.evaluate(() => window.sounds.filter((a) => a.srcObject).map((a) => a.volume));
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await expect.poll(loud).toEqual([1]);
  await ana.room.locator('#friends-volume').fill('0.3');
  await expect.poll(loud).toEqual([0.3]);
  await sam.room.goto('about:blank');
  await expect(ana.room.locator('.person')).toHaveCount(1);
  await sam.comeIn(); // whoever comes in later is as loud
  await expect.poll(loud).toEqual([0.3]);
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

// Everyone's computer keeps its own time, and some are well off.
test('friends whose clocks are wrong still play in step', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  // A server that's this much ahead looks the same as a computer that's behind.
  for (const [f, off] of [[ana, 20_000], [sam, -20_000]]) {
    await f.room.routeWebSocket(/\/ws$/, (ws) => {
      ws.connectToServer().onMessage((data) => {
        const m = JSON.parse(data);
        if (m.t === 'time') m.s += off;
        if (m.t === 'state') m.at += off;
        ws.send(JSON.stringify(m));
      });
    });
  }
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await ana.movie.waitForTimeout(2000); // both begin at 0:00, so they'd look in step at first
  await inStep(ana, sam);
  await sam.standin('seek', 300);
  await expect.poll(async () => Math.abs((await ana.player()).at - 300)).toBeLessThan(2);
  await inStep(ana, sam);
  await expect(ana.room.locator('#time-now')).toContainText('5:');
});

// Chrome doesn't announce a friend's picture if our own camera is added while
// their offer is being taken in.
test('cameras turned on at the same moment both get through', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await sam.room.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const s = await real(c);
      if (c.video) await new Promise((ok) => { window.cameraReady = ok; });
      return s;
    };
    const Real = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Real {
      setRemoteDescription(d) {
        const done = super.setRemoteDescription(d);
        if (d.type === 'offer' && d.sdp.includes('m=video')) window.cameraReady();
        return done;
      }
    };
  });
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  for (const f of [ana, sam]) await expect(f.room.locator('.person')).toHaveCount(2);
  for (const f of [ana, sam]) await expect(f.room.locator('#people')).not.toContainText('Connecting');
  await sam.room.getByRole('button', { name: 'Turn camera on' }).click();
  await expect.poll(() => sam.room.evaluate(() => !!window.cameraReady)).toBe(true);
  await ana.room.getByRole('button', { name: 'Turn camera on' }).click();
  for (const [f, other] of [[ana, 'Sam'], [sam, 'Ana']]) {
    const picture = f.room.locator('.person', { hasText: other }).locator('video');
    await expect.poll(() => picture.evaluate((v) => v.videoWidth), { message: `${f.name} sees ${other}` }).toBeGreaterThan(0);
  }
});

// An offer goes out again when its answer is slow. Here it comes round just as
// Sam's camera is added, after the first answer has settled things for Ana.
test('a camera isn’t lost when an offer comes twice', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await sam.room.addInitScript(() => {
    let again = () => {};
    const Socket = window.WebSocket;
    window.WebSocket = class extends Socket {
      constructor(...a) {
        super(...a);
        this.addEventListener('message', ({ data }) => {
          const { description } = JSON.parse(data).data ?? {};
          if (description?.type === 'offer' && description.sdp.includes('m=video')) again = () => { window.cameTwice = true; this.onmessage({ data }); };
        });
      }
    };
    const { addTrack } = RTCPeerConnection.prototype;
    RTCPeerConnection.prototype.addTrack = function (track, ...streams) {
      const sender = addTrack.call(this, track, ...streams);
      if (track.kind === 'video') again();
      return sender;
    };
  });
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  for (const f of [ana, sam]) await expect(f.room.locator('.person')).toHaveCount(2);
  for (const f of [ana, sam]) await expect(f.room.locator('#people')).not.toContainText('Connecting');
  for (const [f, other] of [[ana, sam], [sam, ana]]) {
    await f.room.getByRole('button', { name: 'Turn camera on' }).click();
    const picture = other.room.locator('.person', { hasText: f.name }).locator('video');
    await expect.poll(() => picture.evaluate((v) => v.videoWidth), { message: `${other.name} sees ${f.name}` }).toBeGreaterThan(0);
  }
  expect(await sam.room.evaluate(() => window.cameTwice)).toBe(true);
});

test('a call gets through when only the relay can carry it, and cameras leave room for the movie', async ({ friend, relay }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { talking: true, extension: false }), friend('Sam', { extension: false })]);
  for (const f of [ana, sam]) {
    await f.room.routeWebSocket(/\/ws$/, (ws) => {
      ws.connectToServer().onMessage((data) => {
        const m = JSON.parse(data);
        ws.send(JSON.stringify(m.t === 'welcome' ? { ...m, ice: [relay] } : m));
      });
    });
    await f.room.addInitScript(() => {
      const Real = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Real {
        constructor(c) { super({ ...c, iceTransportPolicy: 'relay' }); window.friend = this; } // as if every direct way were blocked
      };
    });
  }
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await expect(sam.room.locator('.person.speaking', { hasText: 'Ana' })).toBeVisible();
  await ana.room.getByRole('button', { name: 'Turn camera on' }).click();
  const picture = sam.room.locator('.person', { hasText: 'Ana' }).locator('video');
  await expect.poll(() => picture.evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
  expect(await ana.room.evaluate(() => window.friend.getSenders()
    .find((s) => s.track?.kind === 'video').getParameters().encodings[0].maxBitrate)).toBe(350_000);
});

test('six friends all hear, see and watch together', async ({ friend }) => {
  test.slow(); // six whole browsers
  const all = await Promise.all(['Ana', 'Sam', 'Lee', 'Bo', 'Cy', 'Di'].map((n) => friend(n, { talking: n === 'Ana' })));
  await Promise.all(all.map((f) => f.comeIn()));
  for (const f of all) {
    await expect(f.room.locator('.person')).toHaveCount(6);
    await expect(f.room.locator('#people')).not.toContainText('Connecting');
  }
  await Promise.all(all.map((f) => expect(f.room.locator('.person.speaking', { hasText: 'Ana' })).toBeVisible()));
  await all[0].put(CLIP);
  await Promise.all(all.map((f) => f.watch()));
  await Promise.all(all.map((f) => f.room.getByRole('button', { name: 'Turn camera on' }).click()));
  for (const f of all) await expect(f.overlay('.face video.live')).toHaveCount(6);
  // Six faces, at their largest, still leave the controls clear of the player's.
  await all[0].movie.waitForTimeout(500); // until they're done growing
  expect((await all[0].overlay('.face').first().boundingBox()).y).toBeGreaterThan(0);
  const { y, height } = await all[0].overlay('.tools').boundingBox();
  expect(y + height).toBeLessThanOrEqual(all[0].movie.viewportSize().height - 120);
  await all[5].room.getByRole('button', { name: 'Play' }).click();
  await Promise.all(all.map((f) => f.paused(false)));
  for (const f of all.slice(1)) await inStep(all[0], f);
});

for (const [site, link] of [['YouTube', CLIP], ['Netflix', FILM]]) {
  test(`${site}: play, pause and jump reach everyone`, async ({ friend }) => {
    const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
    await Promise.all([ana.comeIn(), sam.comeIn()]);
    await ana.put('not a link');
    await expect(ana.room.locator('.link-error:visible')).toContainText('That isn’t a Netflix or YouTube');
    await ana.put(link);
    await expect(ana.link).toHaveValue('');
    await expect(ana.room.locator('.link-error:visible')).toHaveCount(0);
    await Promise.all([ana.watch(), sam.watch()]); // it opens for everyone
    await sam.put(link);
    await expect(sam.room.locator('.link-error:visible')).toContainText('That’s already on.');
    await Promise.all([ana.paused(true), sam.paused(true)]);

    await sam.room.getByRole('button', { name: 'Play' }).click();
    await Promise.all([ana.paused(false), sam.paused(false)]);
    await inStep(ana, sam);
    await expect(ana.overlay('.toast')).toContainText('Sam pressed play');
    await expect(ana.room.locator('#status')).toHaveText('Sam pressed play');
    await expect(sam.room.locator('#status')).toHaveText('You pressed play');

    await ana.movie.waitForTimeout(1500);
    await ana.movie.evaluate(() => document.querySelector('video').pause()); // in the player itself
    await sam.paused(true);
    await expect(ana.room.locator('#status')).toHaveText('You paused it');
    await expect(sam.room.locator('#status')).toHaveText('Ana paused it');
    await sam.movie.waitForTimeout(1000);
    await sam.standin('seek', 300);
    await expect.poll(async () => Math.abs((await ana.player()).at - 300)).toBeLessThan(1);
    await expect(ana.room.locator('#status')).toHaveText('Sam went to 5:00');
    await expect(sam.room.locator('#status')).toHaveText('You went to 5:00');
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
  // Under way from the start, and not still where YouTube left off.
  await expect.poll(() => ana.player().then((p) => !p.paused && p.at > 2 && p.at < 20)).toBe(true);
  await ana.standin('seek', 200);
  await ana.movie.waitForTimeout(500);

  await sam.comeIn();
  await sam.watch();
  await inStep(ana, sam);
  await ana.paused(false);

  await sam.movie.close();
  await expect(sam.person('Sam')).toContainText('Not watching');
  await expect(sam.room.locator('#status')).toContainText('Ana is watching');
  await ana.paused(false);
  await ana.movie.close();
  await expect(sam.room.locator('#status')).toHaveText('Paused'); // nobody pressed anything
  await expect(sam.room.locator('#time-now')).toHaveText(/3:[234]./);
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
  await expect(ana.room.locator('#status')).toHaveText('You put this on');
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await inStep(ana, sam);
  await ana.movie.waitForTimeout(1000);

  await ana.standin('go', '81000002');
  await expect.poll(() => sam.movie.url()).toContain('/watch/81000002');
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await inStep(ana, sam);
});

test('Netflix: ads its video counts don’t put anyone out of step', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(FILM);
  await Promise.all([ana.watch(), sam.watch()]);
  await sam.movie.evaluate(() => { window.standin.adsCounted = 30; });
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await Promise.all([ana.paused(false), sam.paused(false)]);
  const ahead = async () => {
    const [a, s] = await Promise.all([ana.player(), sam.player()]);
    return (s.at - s.now / 1000) - (a.at - a.now / 1000);
  };
  await expect.poll(async () => Math.abs(await ahead() - 30), { message: 'seconds from where the ads put it' }).toBeLessThan(0.25);
  await sam.movie.waitForTimeout(1000);
  await sam.standin('seek', 330); // five minutes into the film
  await expect.poll(async () => Math.abs((await ana.player()).at - 300)).toBeLessThan(2);
  expect((await sam.player()).error).toBe('');
});

test('Netflix: the player says what it’s called', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(FILM);
  await expect(ana.room.getByRole('heading', { name: 'A Netflix title' })).toBeVisible();
  await ana.watch();
  await ana.movie.evaluate(() => {
    const title = document.createElement('div');
    title.dataset.uia = 'video-title';
    for (const s of ['A Show', 'E1', 'The First One']) title.append(Object.assign(document.createElement('span'), { textContent: s }));
    document.body.append(title);
  });
  await expect(ana.room.getByRole('heading', { name: 'A Show · E1 · The First One' })).toBeVisible();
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
    return window.standin.loaded && v.paused && v.currentTime < 1;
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
  await sam.reach();
  await sam.control('Sound').click();
  await sam.overlay('input').nth(1).fill('0.5');
  await expect(sam.room.locator('#movie-volume')).toHaveValue('0.5');
  await sam.room.getByLabel('Quiet the movie').uncheck();
  await expect.poll(() => sam.player().then((p) => p.volume)).toBe(0.5);

  // Ana's face reaches Sam's movie tab, and grows when it's paused.
  const face = sam.overlay('.face');
  await expect.poll(() => face.locator('video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
  await expect(face.locator('video')).toHaveClass('live');
  expect((await face.boundingBox()).width).toBe(108);
  await sam.movie.waitForTimeout(1000);
  await sam.movie.evaluate(() => document.querySelector('video').pause());
  await expect.poll(async () => (await face.boundingBox()).width).toBe(148);

  // Full screen keeps them on top.
  await sam.movie.locator('#full').click();
  await sam.reach();
  await expect.poll(() => sam.movie.evaluate(() => {
    const host = document.querySelector('backrow-overlay');
    const box = host.shadowRoot.querySelector('.group').getBoundingClientRect();
    return !!document.fullscreenElement && document.elementFromPoint(box.x + 14, box.y + 13) === host;
  })).toBe(true);
  await sam.control('Hide faces').click();
  await expect(face).toBeHidden();
  await sam.control('Show faces').click();
  await expect(face).toBeVisible();
  await expect(face.locator('video')).toHaveClass('live');
  await sam.movie.evaluate(() => document.exitFullscreen());

  // V, but not while typing.
  await sam.movie.locator('#search').fill('');
  await sam.movie.locator('#search').press('v');
  await expect(sam.overlay('.muted')).toBeHidden();
  await sam.movie.locator('#search').blur();
  await sam.movie.keyboard.press('v');
  await expect(sam.overlay('.muted')).toContainText('You’re muted');
  await expect(ana.person('Sam').getByLabel('muted')).toBeVisible();
  await sam.movie.keyboard.press('Shift+V');
  await expect(sam.overlay('.face')).toHaveCount(2);
  await ana.room.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(sam.overlay('.face')).toHaveCount(1);
  await sam.reach();
  await sam.control('Hide faces').click();
  await expect(sam.overlay('.face')).toBeHidden();
});

test('faces fade once it’s quiet, and the player’s own volume is followed', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  await ana.room.getByRole('button', { name: 'Turn camera on' }).click();
  await expect(ana.overlay('.face video')).toHaveClass('live');
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await ana.paused(false);

  const shown = () => ana.opacity('.faces');
  await ana.reach();
  await expect.poll(shown).toBe('1');
  await ana.movie.waitForTimeout(3000);
  expect(await shown()).toBe('1'); // not yet
  await expect.poll(shown).toBe('0');
  await ana.reach();
  await expect.poll(shown).toBe('1');

  await ana.movie.evaluate(() => { document.querySelector('video').volume = 0.4; });
  await expect(ana.room.locator('#movie-volume')).toHaveValue('0.4');
  await ana.movie.waitForTimeout(1000);
  expect((await ana.player()).volume).toBeCloseTo(0.4);
});

test('a video that won’t start without a click asks for one, and catches up', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put('https://www.youtube.com/watch?v=needsaclick');
  for (const name of ['Ana', 'Sam']) await expect(sam.person(name)).not.toContainText('Not watching');
  await ana.room.getByRole('button', { name: 'Play' }).click();
  await expect.poll(() => !!ana.movie && !!sam.movie).toBe(true); // both tabs are open
  await ana.overlay('button').getByText('Start watching').click();
  await expect(ana.overlay('[role=status]').first()).toContainText('Waiting for Sam to load');
  await sam.overlay('button').getByText('Start watching').click();
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await inStep(ana, sam);
  await expect(sam.overlay('button').getByText('Start watching')).toBeHidden();
});

test('the toolbar button puts a video on, in that tab', async ({ friend }) => {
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
  await Promise.all([ana.watch(), sam.watch()]);
  expect(ana.movie).toBe(tab);
  expect(ana.context.pages().filter((p) => /youtube/.test(p.url()))).toHaveLength(1);
  await ana.paused(true);
});

test('the toolbar button opens the room if it isn’t open, and puts the video on', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn(); // so the extension knows where the room is
  await ana.room.close();
  const tab = await ana.context.newPage();
  await tab.goto('https://www.youtube.com/shorts/aaaaaaaaaaa');
  await tab.evaluate(() => { document.title = '(3) A short one - YouTube'; });
  await ana.context.serviceWorkers()[0].evaluate(async () => {
    const [t] = await chrome.tabs.query({ url: 'https://www.youtube.com/*' });
    chrome.action.onClicked.dispatch(t);
  });
  const opened = () => ana.context.pages().find((p) => p.url() === ana.server.room);
  await expect.poll(() => !!opened()).toBe(true);
  ana.room = opened();
  await ana.room.getByRole('button', { name: 'Come in' }).click();
  await expect(ana.room.getByRole('heading', { name: 'A short one', exact: true })).toBeVisible();
  // A short's page isn't a player Backrow can use, so it opens in one that is.
  const player = () => ana.context.pages().find((p) => p.url().includes('/watch?v=aaaaaaaaaaa'));
  await expect.poll(() => player()?.locator('backrow-overlay').count()).toBe(1);
});

test('the room’s own keys and buttons work, and a refused camera says so', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await ana.room.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      if (c.video && !window.allowed) throw new DOMException('no', 'NotAllowedError');
      return real(c);
    };
  });
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await Promise.all([ana.watch(), sam.watch()]);
  const seen = sam.room.locator('.person', { hasText: 'Ana' });
  await ana.room.bringToFront();

  // V, but not while typing.
  const { link } = ana;
  await link.press('v');
  await expect(link).toHaveValue('v');
  await link.fill('');
  await link.blur();
  await expect(ana.room.locator('#mic')).toHaveText('Mute');
  await ana.room.keyboard.press('v');
  await expect(seen.getByLabel('muted')).toBeVisible();
  await ana.room.keyboard.press('v');
  await expect(seen.getByLabel('muted')).toBeHidden();

  await ana.room.keyboard.press('Shift+V');
  await expect(ana.room.locator('#problem')).toContainText('didn’t allow the camera');
  await expect(ana.overlay('.toast')).toContainText('The camera isn’t allowed');
  await ana.room.evaluate(() => { window.allowed = true; });
  await ana.room.keyboard.press('Shift+V');
  await expect(ana.room.locator('#problem')).toBeHidden();
  await expect(seen.locator('video')).toBeVisible();

  await ana.room.getByRole('button', { name: 'Play' }).click();
  await Promise.all([ana.paused(false), sam.paused(false)]);
  await sam.standin('ad', true);
  await expect(ana.room.locator('#hold')).toContainText('Waiting for Sam, who got an ad');
  await ana.paused(true);
  await ana.room.getByRole('button', { name: 'Keep playing' }).click();
  await expect(ana.room.locator('#hold')).toBeHidden();
  await ana.paused(false);

  await ana.movie.close();
  await expect(seen).toContainText('Not watching');
  await ana.go();
  await ana.watch();
  await expect(seen).not.toContainText('Not watching');
  const other = await ana.context.newPage(); // in front of the movie
  await ana.go();
  await expect.poll(() => ana.movie.evaluate(() => document.visibilityState)).toBe('visible');
  await other.close();
});

test('a name and the volumes are remembered', async ({ friend }) => {
  const ana = await friend('Ana', { extension: false });
  await ana.comeIn();
  await ana.room.locator('#friends-volume').fill('0.3');
  await ana.room.locator('#movie-volume').fill('0.6');
  await ana.room.getByLabel('Quiet the movie').uncheck();
  await ana.room.reload();
  await expect(ana.room.getByLabel('Your name')).toHaveValue('Ana');
  await ana.room.getByRole('button', { name: 'Come in' }).click();
  await expect(ana.room.locator('#room')).toBeVisible();
  await expect(ana.room.locator('#friends-volume')).toHaveValue('0.3');
  await expect(ana.room.locator('#movie-volume')).toHaveValue('0.6');
  await expect(ana.room.getByLabel('Quiet the movie')).not.toBeChecked();
});

test('each browser is told how to set itself up', async ({ friend }) => {
  const ana = await friend('Ana', { extension: false });
  const cdp = await ana.context.newCDPSession(ana.room);
  const safari = (system, more = '') => `Mozilla/5.0 (${system}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 ${more}Safari/605.1.15`;
  const mac = safari('Macintosh; Intel Mac OS X 10_15_7');
  for (const [name, userAgent, touches, heading] of [
    ['Safari on a Mac', mac, 0, 'Set up Safari'],
    ['an iPad, which says it’s a Mac', mac, 5, 'You’re on the call'],
    ['an iPhone', safari('iPhone; CPU iPhone OS 18_0 like Mac OS X', 'Mobile/15E148 '), 5, 'You’re on the call'],
    ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36', 5, 'You’re on the call'],
  ]) {
    await cdp.send('Emulation.setUserAgentOverride', { userAgent });
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: touches > 0, maxTouchPoints: touches || 1 });
    await ana.comeIn();
    await expect(ana.room.locator('#setup h2:visible'), name).toHaveText([heading]);
  }
});

test('only the movie tab may speak for the movie', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  const other = await ana.context.newPage();
  await other.goto('https://www.youtube.com/watch?v=bbbbbbbbbbb');
  const answer = await ana.context.serviceWorkers()[0].evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => new Promise((ok) => {
        const port = chrome.runtime.connect({ name: 'movie' });
        port.onDisconnect.addListener(() => ok('turned away'));
        port.onMessage.addListener((m) => ok(`told ${m.t}`));
        port.postMessage({ t: 'play' });
      }),
    });
    return result;
  });
  expect(answer).toBe('turned away');
  await ana.room.waitForTimeout(500);
  await expect(ana.room.getByRole('button', { name: 'Play' })).toBeVisible(); // still paused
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
  await expect(sam.person('Sam')).not.toContainText('Not watching');
  await inStep(ana, sam);
  await ana.room.getByRole('button', { name: 'Pause' }).click();
  await sam.paused(true);
});

test('the movie opens for everyone, but nobody who closed it is dragged back by the next episode', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana'), friend('Sam')]);
  await ana.comeIn();
  await ana.put(FILM);
  await sam.comeIn(); // to a room with something on
  await Promise.all([ana.watch(), sam.watch()]);
  await sam.movie.close();
  await expect(ana.person('Sam')).toContainText('Not watching');
  await ana.standin('go', '80000002'); // so soon, it's Netflix finding the episode
  await sam.room.waitForTimeout(1500);
  expect(sam.movie).toBeUndefined();
  await ana.watch();
  await ana.movie.evaluate(() => document.querySelector('video').play());
  await ana.paused(false);
  await ana.movie.waitForTimeout(1500);
  await ana.standin('go', '80000003');
  await expect(sam.room.locator('#status')).toContainText('The next episode is on');
  await sam.room.waitForTimeout(1500);
  expect(sam.movie).toBeUndefined();
  await ana.put(CLIP); // someone's own choice is another matter
  await sam.watch();
  await expect(ana.person('Sam')).not.toContainText('Not watching');
});

test('the door says what’s on, and the camera can come on with you', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await sam.room.goto(sam.server.room);
  await expect(sam.room.locator('#door-people')).toHaveText('0 here, space for 6 more');
  await expect(sam.room.locator('#door-movie')).toBeHidden();
  await expect(sam.room.locator('#door-name')).toBeHidden();

  await ana.comeIn();
  await expect(ana.room.getByRole('heading', { name: 'What are we watching?' })).toBeVisible();
  await expect(ana.room.getByRole('button', { name: 'Send the link' })).toBeVisible();
  await ana.put(FILM);
  await ana.room.getByRole('button', { name: 'Name this room' }).click();
  await ana.room.getByLabel('The room’s name').fill('Movie crew');
  await ana.room.getByRole('button', { name: 'Save' }).click();
  await expect(ana.room.locator('#room-name')).toHaveText('Movie crew');

  await expect(sam.room.locator('#door-name')).toHaveText('Movie crew');
  await expect(sam.room.locator('#door-title')).toHaveText('A Netflix title');
  await expect(sam.room.locator('#door-status')).toHaveText('Ready to start');
  await expect(sam.room.locator('#door-people')).toHaveText('1 here, space for 5 more');
  await sam.room.getByLabel('Your name').fill('Sam');
  await sam.room.getByLabel('Turn my camera on too').check();
  await sam.room.getByRole('button', { name: 'Come in' }).click();
  await expect.poll(() => ana.person('Sam').locator('video').evaluate((v) => v.videoWidth)).toBeGreaterThan(0);
  await expect(ana.room.getByRole('button', { name: 'Send the link' })).toBeHidden();

  await ana.room.getByRole('button', { name: 'Rename' }).click();
  await ana.room.getByLabel('The room’s name').fill('Not this');
  await ana.room.getByLabel('The room’s name').press('Escape');
  await expect(sam.room.locator('#room-name')).toHaveText('Movie crew');
});

test('the room’s link is copied, and a link being typed survives a friend’s choice', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await ana.context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.room.getByRole('button', { name: 'Copy room link' }).click();
  await expect(ana.room.getByRole('button', { name: 'Link copied' })).toBeVisible();
  expect(await ana.room.evaluate(() => navigator.clipboard.readText())).toBe(ana.server.room);
  await expect(ana.room.getByRole('button', { name: 'Copy room link' })).toBeVisible();

  await ana.put(CLIP);
  await expect(ana.room.getByRole('heading', { name: 'A YouTube video' })).toBeVisible();
  await ana.link.fill('https://youtu.be/half');
  await sam.put(FILM);
  await expect(ana.room.getByRole('heading', { name: 'A Netflix title' })).toBeVisible();
  await expect(ana.link).toHaveValue('https://youtu.be/half');
});

test('while the controls are hidden, the mouse goes to the player', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  await ana.reach();
  const mute = ana.control('Mute');
  const shown = () => ana.opacity('.tools');
  await expect.poll(shown).toBe('1');
  await expect.poll(shown).toBe('0');
  await ana.movie.waitForTimeout(300); // until it's done moving
  const { x, y, width, height } = await mute.boundingBox();
  const under = () => ana.movie.evaluate(([a, b]) => document.elementFromPoint(a, b)?.localName, [x + width / 2, y + height / 2]);
  expect(await under()).not.toBe('backrow-overlay');
  await ana.reach();
  await expect.poll(shown).toBe('1');
  await mute.click();
  await expect(ana.person('Ana').getByLabel('muted')).toBeVisible();
});

test('over the movie, the volumes stay open while the mouse is on them, and being muted stays on screen', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  const friends = ana.overlay('input').first();
  await ana.reach();
  await expect(friends).toBeHidden();
  await ana.control('Sound').click();
  await expect(ana.control('Sound')).toHaveAttribute('aria-expanded', 'true');
  await friends.hover();
  await ana.movie.waitForTimeout(4000);
  await expect(friends).toBeVisible();
  expect(await ana.opacity('.tools')).toBe('1');
  await ana.reach();
  await expect(friends).toBeHidden(); // they close as the controls go
  await expect.poll(() => ana.opacity('.tools')).toBe('0');

  // Nor does the keyboard lose its place: the player would take the next arrow key.
  await ana.reach();
  await ana.control('Sound').click();
  await ana.reach(); // so it isn't the mouse that keeps them
  await ana.overlay('input').nth(1).focus();
  await ana.movie.keyboard.press('ArrowLeft');
  await ana.movie.waitForTimeout(4000);
  await ana.movie.keyboard.press('ArrowLeft');
  await expect(ana.overlay('input').nth(1)).toHaveValue('0.98');
  await ana.overlay('input').nth(1).blur();
  await expect.poll(() => ana.opacity('.tools')).toBe('0');

  await expect(ana.overlay('.muted')).toBeHidden();
  await ana.movie.keyboard.press('v');
  await expect(ana.control('Unmute')).toBeVisible();
  await expect(ana.overlay('.muted')).toHaveText('You’re muted · V to talk');
  await expect.poll(() => ana.opacity('.muted')).toBe('0'); // the button says so
  await expect.poll(() => ana.opacity('.muted')).toBe('1');
  await ana.reach();
  await ana.control('Unmute').click();
  await expect(ana.overlay('.muted')).toBeHidden();
});

test('a title with no artwork shows its own service’s icon', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await ana.comeIn();
  await ana.put(FILM);
  await expect(ana.room.locator('#picture')).toHaveAttribute('src', '/static/netflix.svg');
  await ana.put(CLIP);
  await expect(ana.room.locator('#picture')).toHaveAttribute('src', '/static/youtube.svg');

  await sam.room.goto(sam.server.room);
  await expect(sam.room.locator('#door-picture')).toHaveAttribute('src', '/static/youtube.svg');
  const room = await sam.room.locator('#door-picture').evaluate((img) => {
    const s = getComputedStyle(img);
    return [img.offsetWidth, img.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)];
  });
  expect(room[0]).toBe(104);
  expect(room[1]).toBeGreaterThan(20);
});

test('a title’s artwork is shown, and its service’s icon if that fails', async ({ friend, server }) => {
  let there = true;
  const service = createServer((req, res) => {
    res.writeHead(there ? 200 : 404, { 'Content-Type': 'image/png' }).end(there ? readFileSync('web/icon.png') : '');
  });
  await new Promise((ok) => service.listen(0, '127.0.0.1', ok));
  try {
    await server.restartWith({ service: 'netflix', id: '80000001', title: 'A Film', picture: `http://127.0.0.1:${service.address().port}/a.png` });
    // What's drawn: from where, whether it loaded, and whether it's treated as an icon.
    const drawn = (f, id) => f.room.locator(id).evaluate((img) => [new URL(img.src).pathname, img.naturalWidth > 0, img.classList.contains('plain')]);
    const artwork = [`${new URL(server.room).pathname}/picture/80000001`, true, false];
    const icon = ['/static/netflix.svg', true, true];

    const ana = await friend('Ana', { extension: false });
    await ana.room.goto(server.room);
    await expect(ana.room.locator('#door-title')).toHaveText('A Film');
    await expect.poll(() => drawn(ana, '#door-picture')).toEqual(artwork);
    await ana.comeIn();
    await expect.poll(() => drawn(ana, '#picture')).toEqual(artwork);

    there = false;
    const sam = await friend('Sam', { extension: false });
    await sam.room.goto(server.room);
    await expect.poll(() => drawn(sam, '#door-picture')).toEqual(icon);
    await sam.comeIn();
    await expect.poll(() => drawn(sam, '#picture')).toEqual(icon);
  } finally {
    service.closeAllConnections();
    service.close();
  }
});

test('a link pasted a second time isn’t cleared by someone else’s choice', async ({ friend }) => {
  const [ana, sam] = await Promise.all([friend('Ana', { extension: false }), friend('Sam', { extension: false })]);
  await Promise.all([ana.comeIn(), sam.comeIn()]);
  await ana.put(CLIP);
  await expect(ana.room.getByRole('heading', { name: 'A YouTube video' })).toBeVisible();
  await sam.put(FILM);
  await expect(ana.room.getByRole('heading', { name: 'A Netflix title' })).toBeVisible();
  await ana.link.fill(CLIP);
  await sam.put('https://youtu.be/bbbbbbbbbbb');
  await expect(ana.room.getByRole('heading', { name: 'A YouTube video' })).toBeVisible();
  await expect(ana.link).toHaveValue(CLIP);
});

test('the toolbar button goes to the movie when it’s open in another tab', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(CLIP);
  await ana.watch();
  const { movie } = ana;
  const tab = await ana.context.newPage();
  await tab.goto('https://www.youtube.com/watch?v=bbbbbbbbbbb');
  await ana.context.serviceWorkers()[0].evaluate(async () => {
    const [t] = await chrome.tabs.query({ active: true, url: 'https://www.youtube.com/*' });
    chrome.action.onClicked.dispatch(t);
  });
  await expect.poll(() => movie.url()).toContain('bbbbbbbbbbb');
  const inFront = () => ana.context.serviceWorkers()[0].evaluate(async () => {
    const { movieTab } = await chrome.storage.session.get('movieTab');
    return (await chrome.tabs.get(movieTab)).active;
  });
  await expect.poll(inFront).toBe(true);
});

test('without leave to be on the site, nothing opens over the page that says so', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  const worker = ana.context.serviceWorkers()[0];
  await worker.evaluate(() => { chrome.permissions.contains = async () => false; });
  await ana.put(FILM);
  await expect(ana.room.locator('#problem')).toContainText('Backrow isn’t allowed on Netflix yet');
  await expect(ana.person('Ana')).toContainText('Not watching');
  await ana.room.waitForTimeout(1500); // a tab would have opened by now
  expect(ana.movie).toBeUndefined();
  await worker.evaluate(() => { chrome.permissions.contains = async () => true; });
  await ana.go();
  await ana.watch();
  await expect(ana.room.locator('#problem')).toBeHidden();
});

// Dia can take a tab for the one in front when it isn't, and then ignores being
// asked for it. These stand in for that: one comes round when told which tab
// really is in front, the other never does.
for (const [how, stubborn] of [['by way of the room', false], ['in a new tab if nothing else works', true]]) {
  test(`a browser that wrongly thinks the movie is in front still goes to it, ${how}`, async ({ friend }) => {
    const ana = await friend('Ana');
    await ana.comeIn();
    await ana.put(CLIP);
    await ana.watch();
    const worker = ana.context.serviceWorkers()[0];
    // The room has since been moved to a window of its own.
    const roomWindow = await worker.evaluate(async () => {
      const [room] = await chrome.tabs.query({ url: 'http://localhost/*' });
      return (await chrome.windows.create({ tabId: room.id })).id;
    });
    const before = await worker.evaluate(async (stubborn) => {
      const { movieTab } = await chrome.storage.session.get('movieTab');
      const { update } = chrome.tabs;
      const run = chrome.scripting.executeScript;
      let thinks = movieTab;
      let shows = 0; // the tab really in front
      chrome.tabs.update = (id, change) => {
        if (change.active && thinks !== id && !stubborn) thinks = shows = id;
        return update.call(chrome.tabs, id, change);
      };
      chrome.scripting.executeScript = (o) => (o.func && o.target.tabId === movieTab
        ? Promise.resolve([{ result: shows === movieTab ? 'visible' : 'hidden' }])
        : run.call(chrome.scripting, o));
      globalThis.inFront = () => shows === movieTab;
      globalThis.raised = [];
      const raise = chrome.windows.update;
      chrome.windows.update = (id, change) => { globalThis.raised.push(id); return raise.call(chrome.windows, id, change); };
      return movieTab;
    }, stubborn);

    await ana.go();
    const now = () => worker.evaluate(async () => (await chrome.storage.session.get('movieTab')).movieTab);
    if (stubborn) {
      await expect.poll(now).not.toBe(before);
      await expect.poll(() => ana.context.pages().filter((p) => p.url().includes('youtube')).length).toBe(1); // the old one is gone
    } else {
      await expect.poll(() => worker.evaluate(() => globalThis.inFront())).toBe(true);
      expect(await now()).toBe(before);
      expect(await worker.evaluate(() => globalThis.raised)).toContain(roomWindow);
    }
    await ana.watch();
    await expect(ana.person('Ana')).not.toContainText('Not watching');
  });
}

test('going to the movie while signing in to Netflix doesn’t start that over', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.comeIn();
  await ana.put(FILM);
  await ana.watch();
  await ana.movie.goto('https://www.netflix.com/login?nextpage=1');
  await ana.movie.locator('#search').fill('a code');
  await ana.go();
  await ana.movie.waitForTimeout(1500);
  expect(ana.movie.url()).toContain('/login');
  await expect(ana.movie.locator('#search')).toHaveValue('a code');
  // Anywhere else that isn't the title, it goes there.
  await ana.movie.goto('https://www.netflix.com/browse');
  await ana.go();
  await expect.poll(() => ana.movie.url()).toBe(FILM);
  await ana.watch();
});

test('when the toolbar button can’t put a video on, the room comes forward to say why', async ({ friend }) => {
  const ana = await friend('Ana');
  await ana.room.routeWebSocket(/\/ws$/, (ws) => {
    if (ana.cut) { ws.close(); return; }
    ws.connectToServer();
    ana.line = ws;
  });
  await ana.comeIn();
  const worker = ana.context.serviceWorkers()[0];
  const tab = await ana.context.newPage();
  await tab.goto(FILM);
  const press = async () => {
    await tab.bringToFront();
    await worker.evaluate(async () => {
      const [t] = await chrome.tabs.query({ url: 'https://www.netflix.com/*' });
      await chrome.tabs.update(t.id, { active: true });
      chrome.action.onClicked.dispatch(t);
    });
  };
  const roomInFront = () => worker.evaluate(async () => (await chrome.tabs.query({ url: 'http://localhost/*' }))[0].active);

  ana.cut = true;
  await ana.line.close();
  await expect(ana.room.locator('#offline')).toBeVisible();
  await press();
  await expect.poll(roomInFront).toBe(true);
  await expect(ana.room.locator('#problem')).toContainText('wasn’t put on');
  ana.cut = false;
  await expect(ana.room.locator('#offline')).toBeHidden();

  await worker.evaluate(() => { chrome.permissions.contains = async () => false; });
  await press();
  await expect(ana.room.locator('#problem')).toContainText('Backrow isn’t allowed on Netflix yet');
  await expect.poll(roomInFront).toBe(true);
});
