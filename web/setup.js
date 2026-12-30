// How to add the extension, for the browser this is.
import { $, show } from './ui.js';

const ua = navigator.userAgent;
const version = (pattern) => Number(pattern.exec(ua)?.[1] ?? 0);
const phone = /Android|iPhone|iPad|Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const chrome = !phone && version(/Chrome\/(\d+)/) >= 116;
const safari = !phone && !/Chrome\//.test(ua) && version(/Version\/(\d+).*Safari\//) >= 18;

// base: the room's path, where the downloads are
export function prepareSetup(base) {
  for (const a of document.querySelectorAll('.download')) a.href = `${base}/backrow-${a.dataset.browser}.zip`;
  show($('setup-chrome'), chrome);
  show($('setup-safari'), safari);
  show($('setup-other'), !chrome && !safari);
}
