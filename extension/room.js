// Runs in the room's page and does one thing: passes messages between the page
// and the extension.
(() => {
  if (location.origin !== globalThis.BACKROW_ROOM || globalThis.backrowRoom) return;
  globalThis.backrowRoom = true;
  const api = globalThis.browser ?? globalThis.chrome;
  let port = null;
  let hello = false;

  function connect() {
    if (!api.runtime?.id) return; // the extension was removed or updated
    try { port = api.runtime.connect({ name: 'room' }); } catch { return; }
    port.onMessage.addListener((m) => window.postMessage({ backrow: 'ext', m }, location.origin));
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 300);
    });
    if (hello) send({ t: 'hello' });
  }

  function send(m) {
    try { port?.postMessage(m); } catch { /* reconnecting */ }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.backrow !== 'page') return;
    if (e.data.m.t === 'hello') hello = true;
    send(e.data.m);
  });
  setInterval(() => send({ t: 'ping' }), 20000); // keeps the background awake
  connect();
  window.postMessage({ backrow: 'ext', m: { t: 'installed' } }, location.origin);
})();
