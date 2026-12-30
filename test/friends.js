// Fixtures: a Backrow server, and friends who each have a whole browser of
// their own with the real extension in it.
import { test as base, chromium, expect } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createTLS } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BIN = path.resolve('test/.tmp/backrow');
const page = (netflix) => `<!doctype html><title>${netflix ? 'Netflix' : 'A clip - YouTube'}</title>
<style>body{margin:0;background:#000;color:#888} video{width:100vw;height:80vh}</style>
${netflix
    ? '<div class="watch-video"><video></video></div>'
    : '<div id="movie_player"><video></video></div><ytd-watch-metadata><h1>A clip</h1></ytd-watch-metadata><a id="next" href="/watch?v=bbbbbbbbbbb">Another video</a>'}
<button id="full">Full screen</button><input id="search"><script src="/standin.js"></script>`;

const freePort = () => new Promise((ok) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
});

export const test = base.extend({
  standins: [async ({}, use) => {
    const s = createTLS({ key: readFileSync('test/.tmp/key.pem'), cert: readFileSync('test/.tmp/cert.pem') }, (req, res) => {
      const netflix = req.headers.host.endsWith('netflix.com');
      const { pathname } = new URL(req.url, 'https://x');
      const [type, body] = {
        '/video.webm': ['video/webm', () => readFileSync('test/.tmp/video.webm')],
        '/audio.webm': ['audio/webm', () => readFileSync('test/.tmp/audio.webm')],
        '/standin.js': ['text/javascript', () => readFileSync('test/standin.js')],
      }[pathname] ?? ['text/html', () => page(netflix)];
      // YouTube's real policy: scripts can't write HTML into the page.
      if (!netflix) res.setHeader('Content-Security-Policy', "require-trusted-types-for 'script'");
      res.setHeader('Content-Type', type);
      res.end(body());
    });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
    await use(s.address().port);
    s.closeAllConnections();
    s.close();
  }, { scope: 'worker' }],

  server: async ({ standins }, use) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'backrow-'));
    const port = await freePort();
    const url = `http://localhost:${port}`;
    const args = ['-addr', `localhost:${port}`, '-url', url, '-data', path.join(dir, 'room.json')];
    execFileSync(BIN, [...args, 'extension', dir], { stdio: 'ignore' });
    // The dead proxy keeps title lookups from reaching the real services.
    let proc;
    const start = () => new Promise((ok, fail) => {
      proc = spawn(BIN, args, { env: { ...process.env, HTTPS_PROXY: 'http://127.0.0.1:9' } });
      proc.stderr.on('data', (b) => { const m = /Your room: (\S+)/.exec(b); if (m) ok(m[1]); });
      proc.on('exit', (code) => fail(new Error(`the server stopped: ${code}`)));
    });
    const stop = (signal) => new Promise((ok) => {
      proc.removeAllListeners('exit');
      proc.on('exit', ok);
      proc.kill(signal);
    });
    // As a crash would have it: no time to save anything. Answers with the room's link.
    const crash = async () => { await stop('SIGKILL'); return start(); };
    // Starts again with something else on.
    const restartWith = async (media) => {
      await stop();
      const saved = JSON.parse(readFileSync(path.join(dir, 'room.json')));
      writeFileSync(path.join(dir, 'room.json'), JSON.stringify({ ...saved, media }));
      return start();
    };
    await use({ url, room: await start(), dir, standins, crash, restartWith });
    await stop();
    rmSync(dir, { recursive: true, force: true });
  },

  // A relay of our own, and the login for it.
  relay: async ({}, use) => {
    const proc = spawn(path.resolve('test/.tmp/relay'));
    const at = await new Promise((ok, fail) => {
      proc.stdout.on('data', (b) => ok(String(b).trim()));
      proc.on('error', fail);
      proc.on('exit', (code) => fail(new Error(`the relay stopped: ${code}`)));
    });
    await use({ urls: [`turn:${at}?transport=udp`], username: 'friend', credential: 'secret' });
    proc.kill();
  },

  friend: async ({ server }, use, info) => {
    const all = [];
    await use(async (name, { talking = false, extension = true } = {}) => {
      const f = new Friend(name, server);
      await f.open({ talking, extension });
      all.push(f);
      return f;
    });
    const uncaught = all.flatMap((f) => f.uncaught);
    if (info.status !== info.expectedStatus || uncaught.length) {
      for (const f of all) {
        for (const [i, p] of f.context.pages().entries()) {
          await info.attach(`${f.name}-${i}`, { body: await p.screenshot().catch(() => Buffer.from('')), contentType: 'image/png' });
        }
        if (f.log.length) console.log(`--- ${f.name}\n${f.log.join('\n')}`);
      }
    }
    await Promise.all(all.map((f) => f.context.close()));
    expect(uncaught, 'errors nobody caught in a page').toEqual([]);
  },
});

class Friend {
  log = [];
  uncaught = [];
  constructor(name, server) { Object.assign(this, { name, server }); }

  async open({ talking, extension }) {
    const ext = path.join(this.server.dir, 'backrow-chrome');
    const mic = path.resolve(`test/.tmp/${talking ? 'talking' : 'silence'}.wav`);
    this.context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      viewport: { width: 1200, height: 760 },
      args: [
        ...(extension ? [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] : []),
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${mic}`,
        // Netflix and YouTube are the stand-ins, and nothing else resolves.
        `--host-resolver-rules=MAP * 127.0.0.1:${this.server.standins}, EXCLUDE localhost`, '--ignore-certificate-errors',
        '--autoplay-policy=no-user-gesture-required',
        // Friends here share one computer, and its firewall may block one browser
        // from reaching another any other way.
        '--allow-loopback-in-peer-connection',
      ],
    });
    this.context.on('page', (p) => this.#watchLog(p));
    this.room = await this.context.newPage();
  }

  #watchLog(p) {
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) this.log.push(`${m.type()}: ${m.text()}`); });
    p.on('pageerror', (e) => {
      this.log.push(`uncaught: ${e.stack}`);
      this.uncaught.push(`${this.name}: ${e.stack}`);
    });
  }

  async comeIn() {
    await this.room.goto(this.server.room);
    await this.room.getByLabel('Your name').fill(this.name);
    await this.room.getByRole('button', { name: 'Come in' }).click();
    await expect(this.room.locator('#room')).toBeVisible();
    return this;
  }

  get link() { return this.room.getByPlaceholder('Netflix or YouTube link').filter({ visible: true }); }

  async put(link) {
    await this.link.fill(link);
    await this.room.getByRole('button', { name: 'Put it on' }).click();
  }

  // Someone in the room, as this friend sees them.
  person(name) { return this.room.locator('.person', { hasText: name }); }

  // Opens the movie by hand. It opens by itself the first time.
  async go() {
    await this.room.getByRole('button', { name: 'Go to the movie' }).click();
  }

  // Waits until the movie is open and this player has landed.
  async watch() {
    await expect.poll(() => this.movie?.locator('backrow-overlay').count()).toBe(1);
    await expect.poll(() => this.player().then((p) => p.ready)).toBeGreaterThan(2);
    return this;
  }

  get movie() {
    return this.context.pages().find((p) => /netflix|youtube/.test(p.url()));
  }

  player() {
    return this.movie.evaluate(() => {
      const v = document.querySelector('video');
      return { at: v.currentTime, paused: v.paused, volume: v.volume, rate: v.playbackRate, ready: v.readyState, now: Date.now(), error: window.standin.error, url: location.href };
    });
  }

  overlay(selector) { return this.movie.locator('backrow-overlay').locator(selector); }
  // One of the small buttons over the movie, which have a name but no words.
  control(name) { return this.movie.locator('backrow-overlay').getByRole('button', { name, exact: true }); }
  // How visible a part of the overlay is, from '0' to '1'.
  opacity(selector) { return this.overlay(selector).evaluate((e) => getComputedStyle(e).opacity); }
  standin(what, ...args) { return this.movie.evaluate(([w, a]) => window.standin[w](...a), [what, args]); }

  async reach() {
    await this.movie.mouse.move(300, 300);
    await this.movie.mouse.move(320, 320);
  }

  async paused(want) {
    await expect.poll(() => this.player().then((p) => p.paused), { message: `${this.name}’s player paused` }).toBe(want);
  }
}

// How far apart two players are, in seconds, allowing for asking at different times.
// Two that are stopped at the same spot aren't in step: nothing is playing.
export async function apart(a, b) {
  const [x, y] = await Promise.all([a.player(), b.player()]);
  if (x.paused || y.paused) return Infinity;
  return Math.abs((x.at - x.now / 1000) - (y.at - y.now / 1000));
}
// Each player may be 0.12 s off the room before it's corrected (NUDGE in movie.js),
// so two can stay 0.24 s apart, one ahead and one behind.
export const inStep = (a, b) => expect.poll(() => apart(a, b), { message: 'seconds apart', timeout: 15_000 }).toBeLessThan(0.25);
export { expect };
