// Not part of the suite: two browsers against the real youtube.com, to see
// whether YouTube has changed under us. It prints what each player is doing, and
// fails if they don't do as they should. Run `npm test` first; it builds what
// this needs.
//   npm run check:youtube [-- <folder for screenshots>]
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const VIDEO = 'aqz-KE-bpKQ'; // Big Buck Bunny
const ADS = 90_000; // long enough for a break before the video

const shots = process.argv[2];
const dir = mkdtempSync(path.join(tmpdir(), 'backrow-real-'));
const args = ['-addr', 'localhost:8799', '-url', 'http://localhost:8799', '-data', path.join(dir, 'room.json')];
const ext = path.join(dir, 'backrow-chrome');
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
let friends = [];
let proc;

async function open(name, room) {
  const c = await chromium.launchPersistentContext('', {
    channel: 'chromium', viewport: { width: 1280, height: 760 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.resolve('test/.tmp/silence.wav')}`, '--allow-loopback-in-peer-connection', '--mute-audio'],
  });
  const f = { name, c, r: await c.newPage(), movie: () => c.pages().find((p) => /youtube/.test(p.url())) };
  await f.r.goto(room);
  await f.r.getByLabel('Your name').fill(name);
  await f.r.getByRole('button', { name: 'Come in' }).click();
  await f.r.locator('#room').waitFor();
  // `clock` is where the player is, less the time of day: alike when in step.
  f.look = () => f.movie()?.evaluate(() => {
    const v = document.querySelector('#movie_player video');
    const o = document.querySelector('backrow-overlay')?.shadowRoot;
    return {
      id: new URLSearchParams(location.search).get('v'), overlay: !!o, t: v?.currentTime, clock: v && v.currentTime - Date.now() / 1000,
      paused: v?.paused, ready: v?.readyState, rate: v?.playbackRate, ad: !!document.querySelector('.ad-showing'),
      says: o && [...o.querySelectorAll('.top .line:not([hidden])')].map((x) => x.textContent),
    };
  }).catch(() => null); // it's on its way to another page
  return f;
}

// Waits until both players are as they should be, and says so.
async function until(what, fits, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const seen = await Promise.all(friends.map((f) => f.look()));
    const ok = seen.every((s) => s?.t != null) && fits(...seen);
    if (ok || Date.now() > end) {
      console.log(`${ok ? '✓' : '✗'} ${what}`);
      friends.forEach((f, i) => console.log(`    ${f.name} ${JSON.stringify(seen[i] ?? 'no player')}`));
      if (!ok) throw new Error(what);
      return seen;
    }
    await wait(200);
  }
}
const inStep = (a, b) => !a.paused && !b.paused && !a.ad && !b.ad && Math.abs(a.clock - b.clock) < 0.25;

try {
  execFileSync('test/.tmp/backrow', [...args, 'extension', dir], { stdio: 'ignore' });
  proc = spawn('test/.tmp/backrow', args);
  const room = await new Promise((ok, fail) => {
    proc.stderr.on('data', (b) => { const m = /Your room: (\S+)/.exec(b); if (m) ok(m[1]); });
    proc.on('error', fail);
    proc.on('exit', () => fail(new Error('the server stopped: is something else on port 8799?')));
  });
  friends = [await open('Ana', room), await open('Sam', room)];
  const [ana, sam] = friends;
  await ana.r.getByLabel('Put something on').fill(`https://www.youtube.com/watch?v=${VIDEO}`);
  await ana.r.getByRole('button', { name: 'Put it on' }).click();
  for (const f of friends) await f.r.getByRole('button', { name: 'I’m in' }).click();
  await until('the video opens for both, and waits at the start', (...all) => all.every((s) => s.id === VIDEO && s.overlay && s.ready >= 3 && s.paused && !s.ad && s.t < 1), ADS);

  await ana.r.getByRole('button', { name: 'Play' }).click();
  await until('Play starts both, in step', (a, b) => inStep(a, b) && a.t > 2, ADS);
  await wait(4000);
  await until('they stay in step', inStep);
  await ana.r.locator('#on-title', { hasText: 'Big Buck Bunny' }).waitFor({ timeout: 5000 })
    .catch(() => { throw new Error('the room never learned what the video is called'); });
  console.log('✓ the room knows what it’s called');

  await sam.movie().keyboard.press('k'); // YouTube's own pause key
  await until('pausing in YouTube pauses both, at the same spot', (a, b) => a.paused && b.paused && Math.abs(a.t - b.t) < 0.6);
  await wait(1000);
  await sam.movie().keyboard.press('k');
  await until('and playing plays both', inStep);
  await wait(1000);
  const [before] = await until('in step again', inStep);
  await sam.movie().keyboard.press('l'); // YouTube's own ten-second jump
  await until('jumping in YouTube moves both', (a, b) => inStep(a, b) && a.clock - before.clock > 9); // not just played on
  console.log('\nBackrow works on YouTube.');
} catch (e) {
  console.error(`\nFailed: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (shots) await Promise.all(friends.map((f) => f.movie()?.screenshot({ path: path.join(shots, `youtube-${f.name}.png`) }).catch(() => {})));
  await Promise.all(friends.map((f) => f.c.close()));
  if (proc?.exitCode === null) { // it saves the room on its way out
    proc.removeAllListeners('exit');
    await new Promise((ok) => { proc.on('exit', ok); proc.kill(); });
  }
  rmSync(dir, { recursive: true, force: true });
}
