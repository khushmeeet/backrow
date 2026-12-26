// What the extension takes for a title, from the address of a tab. The server
// reads pasted links by its own copy of these rules: see TestParseLink.
import { test, expect } from '@playwright/test';
import '../extension/media.js';

const Media = globalThis.BackrowMedia;

test('titles are read from the addresses of tabs', () => {
  for (const [href, want] of [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=x&t=3s', 'youtube:dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube:dQw4w9WgXcQ'],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'youtube:dQw4w9WgXcQ'],
    ['https://www.youtube.com/live/dQw4w9WgXcQ?x=1', 'youtube:dQw4w9WgXcQ'],
    ['https://www.netflix.com/watch/80057281?trackId=1', 'netflix:80057281'],
    ['https://www.netflix.com/title/80057281', 'netflix:80057281'],
    ['https://www.netflix.com/gb-en/title/80057281', 'netflix:80057281'],
    ['https://www.netflix.com/browse?jbv=80057281', 'netflix:80057281'],
    ['https://www.netflix.com/browse', ''],
    ['https://www.youtube.com/', ''],
    ['https://www.youtube.com/watch?v=../../evil0', ''],
    ['https://notyoutube.com/watch?v=dQw4w9WgXcQ', ''],
    ['https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', ''],
    ['chrome://extensions', ''],
    ['', ''],
  ]) expect(Media.key(Media.parse(href)), href).toBe(want);
});

test('a title’s details aren’t its player', () => {
  for (const [href, want] of [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', true],
    ['https://www.netflix.com/watch/80057281', true],
    ['https://www.netflix.com/gb-en/watch/80057281', true],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', false],
    ['https://www.netflix.com/title/80057281', false],
    ['https://www.netflix.com/browse?jbv=80057281', false],
  ]) expect(Media.isPlayer(href), href).toBe(want);
});
