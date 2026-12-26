// Not part of the suite: two browsers against the real youtube.com, printing
// what each player is doing. Run `npm test` first; it builds what this needs.
//   npm run check:youtube [-- <folder for a screenshot>]
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const shots = process.argv[2];
const dir = mkdtempSync(path.join(tmpdir(), 'backrow-real-'));
const args = ['-addr', 'localhost:8799', '-url', 'http://localhost:8799', '-data', path.join(dir, 'room.json')];
execFileSync('test/.tmp/backrow', [...args, 'extension', dir]);
const proc = spawn('test/.tmp/backrow', args);
const room = await new Promise((ok) => proc.stderr.on('data', (b) => { const m = /Your room: (\S+)/.exec(b); if (m) ok(m[1]); }));
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const ext = path.join(dir, 'backrow-chrome');
const open = async (name) => {
  const c = await chromium.launchPersistentContext('', {
    channel: 'chromium', viewport: { width: 1280, height: 760 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${path.resolve('test/.tmp/silence.wav')}`, '--allow-loopback-in-peer-connection', '--mute-audio'],
  });
  const r = await c.newPage();
  await r.goto(room);
  await r.getByLabel('Your name').fill(name);
  await r.getByRole('button', { name: 'Come in' }).click();
  await r.locator('#room').waitFor();
  const f = { name, c, r, movie: () => c.pages().find((p) => /youtube/.test(p.url())) };
  f.look = async () => {
    const p = f.movie();
    if (!p) return 'no movie tab';
    return p.evaluate(() => {
      const v = document.querySelector('#movie_player video');
      const o = document.querySelector('backrow-overlay')?.shadowRoot;
      return JSON.stringify({ url: location.pathname + location.search, overlay: !!o, t: v && +v.currentTime.toFixed(2), wall: v && +(v.currentTime - Date.now() / 1000 % 100000).toFixed(3), paused: v?.paused, rs: v?.readyState, rate: v?.playbackRate, ad: !!document.querySelector('.ad-showing'), banner: o && [...o.querySelectorAll('.top .line:not([hidden])')].map((x) => x.textContent) });
    }).catch((e) => e.message.split('\n')[0]);
  };
  return f;
};
try {
  const [a, b] = await Promise.all([open('Ana'), open('Sam')]);
  const both = async (label) => console.log(`${label}\n   Ana ${await a.look()}\n   Sam ${await b.look()}\n   room: ${await a.r.locator('#on-title').textContent()} | ${await a.r.locator('#on-status').textContent()}`);
  await a.r.getByLabel('Put something on').fill('https://www.youtube.com/watch?v=aqz-KE-bpKQ');
  await a.r.getByRole('button', { name: 'Put it on' }).click();
  await wait(800);
  await Promise.all([a, b].map((f) => f.r.getByRole('button', { name: 'I’m in' }).click()));
  await wait(9000);
  await both('opened');
  await a.r.getByRole('button', { name: 'Play' }).click();
  await wait(7000);
  await both('playing');
  if (shots) await b.movie()?.screenshot({ path: path.join(shots, 'real-yt.png') });
  await b.movie()?.keyboard.press('k'); // YouTube's own pause key
  await wait(1500);
  await both('Sam pressed k in YouTube');
  await b.movie()?.keyboard.press('k');
  await wait(1500);
  await b.movie()?.keyboard.press('l'); // YouTube's own ten-second jump
  await wait(4500);
  await both('Sam pressed k, then l');
} finally {
  proc.kill();
  process.exit(0);
}
