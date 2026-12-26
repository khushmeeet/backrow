// Runs in the room's page and does one thing: passes messages between the page
// and the extension.
(() => {
  if (location.origin !== globalThis.BACKROW_ROOM || globalThis.backrowRoom) return;
  globalThis.backrowRoom = true;
  const api = globalThis.browser ?? globalThis.chrome;
  let port = null;
  let hello = null; // how the page last introduced itself
  let gone = false;

  // The extension was removed, turned off or updated. An updated one puts a new
  // copy of this script in the page.
  function over() {
    if (gone) return;
    gone = true;
    clearInterval(pings);
    window.postMessage({ backrow: 'ext', m: { t: 'gone' } }, location.origin);
  }

  function connect() {
    if (!api.runtime?.id) return over();
    try { port = api.runtime.connect({ name: 'room' }); } catch { return over(); }
    port.onMessage.addListener((m) => window.postMessage({ backrow: 'ext', m }, location.origin));
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 300);
    });
    if (hello) send(hello);
  }

  function send(m) {
    try { port?.postMessage(m); } catch { /* reconnecting */ }
  }

  window.addEventListener('message', (e) => {
    if (gone || e.source !== window || e.origin !== location.origin || e.data?.backrow !== 'page') return;
    if (e.data.m.t === 'hello') hello = e.data.m;
    send(e.data.m);
  });
  const pings = setInterval(() => send({ t: 'ping' }), 20000); // keeps the background awake
  connect();
  window.postMessage({ backrow: 'ext', m: { t: 'installed' } }, location.origin);
})();
