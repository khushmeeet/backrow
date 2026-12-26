// The call on its own: both ends in one page, with the notes between them in
// our hands. The rest of the suite has it between whole browsers.
import { test, expect } from './friends.js';

// A page with two ends of a call in it. z makes the first offer.
// ends.pass(note, from) says whether a note arrives.
async function twoEnds(friend) {
  const { room, server } = await friend('Ana', { extension: false });
  await room.goto(server.url);
  await room.evaluate(async () => {
    const { Call } = await import('/static/call.js');
    const ends = { pass: () => true };
    const end = (id, other) => new Call({
      signal(_, data) {
        const note = JSON.parse(JSON.stringify(data));
        if (ends.pass(note, id)) setTimeout(() => ends[other].receive(id, note), 20);
      },
      onChange() {}, onVoice() {}, onDevice() {},
    });
    ends.a = end('a', 'z');
    ends.z = end('z', 'a');
    await Promise.all([ends.a.openMic(), ends.z.openMic()]);
    // How long until they're connected, in ms.
    ends.connected = async () => {
      const from = Date.now();
      while (!ends.a.connected('z') || !ends.z.connected('a')) {
        if (Date.now() - from > 25_000) return Infinity;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      return Date.now() - from;
    };
    window.ends = ends;
  });
  return room;
}

// Someone back after the server restarted can begin a call and at once begin it
// over. The friend has heard an offer from them by then, but not this one.
test('a friend who starts the call over gets through', async ({ friend }) => {
  const page = await twoEnds(friend);
  const { took, offers } = await page.evaluate(async () => {
    const { ends } = window;
    let offers = 0;
    ends.pass = ({ description }) => { if (description?.type === 'offer') offers++; return true; };
    ends.a.begin('a', []);
    ends.z.begin('z-before', []);
    ends.a.sync(['z']);
    ends.z.sync(['a']);
    await new Promise((ok) => setTimeout(ok, 200));
    ends.z.begin('z', []);
    ends.z.sync(['a']);
    return { took: await ends.connected(), offers };
  });
  expect(took).toBeLessThan(25_000);
  expect(offers).toBe(2); // one each time, and no need to try again
});

test('a call whose notes were lost gets through at the next try', async ({ friend }) => {
  const page = await twoEnds(friend);
  const took = await page.evaluate(async () => {
    const { ends } = window;
    let offers = 0;
    ends.pass = ({ description }) => {
      if (description?.type !== 'offer') return offers > 1; // only the first offer makes it, until the second
      offers++;
      return true;
    };
    ends.a.begin('a', []);
    ends.z.begin('z', []);
    ends.a.sync(['z']);
    ends.z.sync(['a']);
    return ends.connected();
  });
  expect(took).toBeGreaterThan(5000); // it did have to try again
  expect(took).toBeLessThan(12_000); // tries are 8 s apart
});
