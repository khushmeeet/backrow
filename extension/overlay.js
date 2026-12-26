// What Backrow draws over the movie: faces, a small set of controls, and a line
// at the top when something needs saying. It lives in a shadow root, so the
// site's styles and Backrow's stay apart.
globalThis.BackrowOverlay ??= (() => {
  const QUIET = 6000; // faces fade after this long with nobody speaking

  const CSS = `
    :host { all: initial; }
    :host(:popover-open), :host {
      position: fixed; inset: 0; width: 100vw; height: 100vh; margin: 0; padding: 0; border: 0;
      background: none; overflow: hidden; pointer-events: none; z-index: 2147483647;
      font: 500 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #ECE6DC;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .side {
      position: absolute; right: 20px; top: 50%; transform: translateY(-50%);
      display: flex; flex-direction: column; align-items: flex-end; gap: 12px;
    }
    .faces { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; transition: opacity .6s ease; }
    .face {
      --size: 72px;
      position: relative; width: var(--size); height: var(--size); flex: none;
      transition: width .35s cubic-bezier(.2,.8,.2,1), height .35s cubic-bezier(.2,.8,.2,1);
    }
    .big .face { --size: min(148px, calc((100vh - 260px) / var(--n) - 10px)); }
    .round {
      position: absolute; inset: 0; border-radius: 50%; overflow: hidden; display: grid; place-items: center;
      background: #36312B; box-shadow: 0 0 0 1px rgba(255,255,255,.16), 0 4px 14px rgba(0,0,0,.4);
      font-size: calc(var(--size) * .34); font-weight: 600; transition: box-shadow .15s ease;
    }
    .face.speaking .round { box-shadow: 0 0 0 3px #79A8F7, 0 4px 14px rgba(0,0,0,.4); }
    .round video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity .3s; }
    .round video.live { opacity: 1; }
    .face.me .round video { transform: scaleX(-1); }
    .name {
      position: absolute; bottom: -2px; left: 50%; transform: translateX(-50%); max-width: 100%;
      padding: 1px 8px; border-radius: 99px; background: rgba(23,20,17,.86); font-size: 11px;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0; transition: opacity .2s;
    }
    .big .name { opacity: 1; }
    .pill {
      background: rgba(28,25,22,.92); border: 1px solid rgba(255,255,255,.1); border-radius: 12px;
      box-shadow: 0 6px 24px rgba(0,0,0,.4); pointer-events: auto;
    }
    .dock { padding: 6px; width: 172px; transition: opacity .3s ease; }
    .buttons { display: flex; justify-content: space-between; }
    button { all: unset; cursor: pointer; }
    button:focus-visible, input:focus-visible { outline: 2px solid #79A8F7; outline-offset: 2px; }
    .icon { width: 32px; height: 32px; border-radius: 8px; display: grid; place-items: center; }
    .icon:hover { background: rgba(255,255,255,.12); }
    .icon[aria-pressed="false"] { color: #8F877B; }
    .icon.mic[aria-pressed="false"] { color: #F4A59C; }
    svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    label { display: grid; grid-template-columns: 50px 1fr; align-items: center; gap: 6px; padding: 5px 6px 2px; font-size: 12px; color: #CFC7BA; }
    input { width: 100%; margin: 0; accent-color: #79A8F7; }
    .quiet .faces, .idle .dock { opacity: 0; }
    .idle .dock:not(:hover):not(:focus-within) { pointer-events: none; }
    .dock:hover, .dock:focus-within { opacity: 1 !important; }
    .big .faces { opacity: 1; }
    .muted { padding: 5px 12px; border-radius: 99px; color: #F4A59C; pointer-events: none; }
    .muted b { font-weight: 500; color: #CFC7BA; }
    .top {
      position: absolute; top: 24px; left: 50%; transform: translateX(-50%); max-width: min(560px, 80vw);
      display: flex; flex-direction: column; align-items: center; gap: 8px;
    }
    .line { display: flex; align-items: center; gap: 12px; padding: 8px 14px; font-size: 14px; }
    .action { padding: 4px 11px; border-radius: 7px; background: #2360DA; color: #fff; white-space: nowrap; }
    .action:hover { background: #1F58CB; }
    .toast { pointer-events: none; transition: opacity .25s; }
    .toast.out { opacity: 0; }
    @media (prefers-reduced-motion: reduce) { *, .face { transition: none !important; } }
  `;

  const ICONS = {
    mic: ['M10 3a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0v-4A2.5 2.5 0 0 0 10 3Z', 'M4.5 9.5a5.5 5.5 0 0 0 11 0', 'M10 15v2.5'],
    micOff: ['M12.5 8V5.5a2.5 2.5 0 0 0-4.9-.7', 'M7.5 8v1.5a2.5 2.5 0 0 0 3.7 2.2', 'M4.5 9.5a5.5 5.5 0 0 0 8.6 4.5', 'M10 15v2.5', 'M3 3l14 14'],
    camera: ['M3 6.5A1.5 1.5 0 0 1 4.5 5h6A1.5 1.5 0 0 1 12 6.500v7a1.5 1.5 0 0 1-1.5 1.500h-6A1.5 1.5 0 0 1 3 13.500Z', 'M12 9l5-2.500v7L12 11'],
    cameraOff: ['M8 5h2.500A1.5 1.5 0 0 1 12 6.500V9l5-2.500v7', 'M12 13.500a1.5 1.5 0 0 1-1.5 1.500h-6A1.5 1.5 0 0 1 3 13.500v-7A1.5 1.5 0 0 1 4 5.100', 'M3 3l14 14'],
    faces: ['M10 10.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z', 'M4.5 16.500a5.5 5.5 0 0 1 11 0'],
    room: ['M4 9l6-5 6 5v7H4Z', 'M8.5 16v-4h3v4'],
    leave: ['M8 4H4.500v12H8', 'M9 10h7.5', 'M13.5 7l3 3-3 3'],
  };

  function el(tag, props = {}, ...children) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  }
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 20 20');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  function create({ send, play }) {
    const host = el('backrow-overlay');
    host.setAttribute('popover', 'manual');
    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

    let view = null;
    let speaking = [];

    // ---- Pieces ----

    const iconButton = (onclick) => {
      const b = el('button', { className: 'icon', type: 'button', onclick: () => { onclick(); b.blur(); } });
      return b;
    };
    const mic = iconButton(() => send({ t: 'mic' }));
    mic.classList.add('mic');
    const camera = iconButton(() => send({ t: 'camera' }));
    const facesToggle = iconButton(() => send({ t: 'set', faces: !view.settings.faces }));
    const roomButton = iconButton(() => send({ t: 'show-room' }));
    const leave = iconButton(() => send({ t: 'left' }));
    const face = (b, name, label, pressed) => {
      if (b.dataset.icon !== name) { b.dataset.icon = name; b.replaceChildren(icon(name)); }
      b.title = label;
      b.setAttribute('aria-label', label);
      if (pressed !== undefined) b.setAttribute('aria-pressed', pressed);
    };
    face(roomButton, 'room', 'Go to the room');
    face(leave, 'leave', 'Leave the movie');

    const slider = (key) => el('input', {
      type: 'range', min: 0, max: 1, step: 0.01,
      oninput: (e) => send({ t: 'set', [key]: Number(e.target.value) }),
      // After the mouse lets go, the keyboard belongs to the player again.
      onpointerdown: (e) => {
        const s = e.target;
        window.addEventListener('pointerup', () => setTimeout(() => s.blur()), { once: true, capture: true });
      },
    });
    const friends = slider('friends');
    const movie = slider('movie');

    const facesBox = el('div', { className: 'faces' });
    const dock = el('div', { className: 'dock pill' },
      el('div', { className: 'buttons' }, mic, camera, facesToggle, roomButton, leave),
      el('label', {}, 'Friends', friends),
      el('label', {}, 'Movie', movie));
    const muted = el('div', { className: 'muted pill', hidden: true });
    const side = el('div', { className: 'side' }, facesBox, dock, muted);

    const hold = el('div', { className: 'line pill', hidden: true });
    hold.setAttribute('role', 'status');
    const holdText = el('span');
    hold.append(holdText, el('button', { className: 'action', type: 'button', textContent: 'Keep playing', onclick: () => send({ t: 'keep' }) }));
    const click = el('div', { className: 'line pill', hidden: true }, 'Your video hasn’t started',
      el('button', { className: 'action', type: 'button', textContent: 'Start watching', onclick: play }));
    const toastEl = el('div', { className: 'line pill toast', hidden: true });
    toastEl.setAttribute('role', 'status');
    const top = el('div', { className: 'top' }, hold, click, toastEl);

    root.append(side, top);

    // Clicks and keys on Backrow's controls shouldn't also pause the movie.
    for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup', 'keypress', 'wheel']) {
      host.addEventListener(type, (e) => e.stopPropagation());
    }

    // ---- Staying on top ----

    // A popover opened after full screen began is drawn above it. To be
    // clickable as well, it has to be inside the full-screen element: browsers
    // ignore clicks on anything else.
    function home() {
      const full = document.fullscreenElement;
      return full && !/^(VIDEO|IFRAME)$/.test(full.tagName) ? full : document.documentElement;
    }
    function raise() {
      if (host.parentNode !== home()) home().append(host);
      try {
        if (host.matches(':popover-open')) host.hidePopover();
        host.showPopover();
      } catch { /* the page is on its way out */ }
      for (const f of tiles.values()) f.video.play?.().catch(() => {});
    }
    document.addEventListener('fullscreenchange', raise);

    // ---- Fading ----

    let quietTimer = 0;
    let idleTimer = 0;
    function wake() {
      side.classList.remove('quiet');
      clearTimeout(quietTimer);
      if (!speaking.length) quietTimer = setTimeout(() => side.classList.add('quiet'), QUIET);
    }
    function moved() {
      wake();
      side.classList.remove('idle');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => side.classList.add('idle'), 3000);
    }
    window.addEventListener('pointermove', moved, true);

    // ---- Faces ----

    const tiles = new Map(); // member id -> { box, video, initials, name }
    const streams = new Map(); // member id -> MediaStream

    function tile(m) {
      let t = tiles.get(m.id);
      if (!t) {
        const video = el('video', { muted: true, autoplay: true, playsInline: true });
        video.onplaying = () => video.classList.add('live');
        const initials = el('span');
        const name = el('div', { className: 'name' });
        t = { video, initials, name, box: el('div', { className: 'face' }, el('div', { className: 'round' }, initials, video), name) };
        tiles.set(m.id, t);
      }
      const s = streams.get(m.id) ?? null;
      if (t.video.srcObject !== s) {
        t.video.classList.remove('live'); // initials until there's a picture
        t.video.srcObject = s;
        if (s) t.video.play().catch(() => {});
      }
      t.initials.textContent = m.name.split(' ').map((w) => [...w][0]).slice(0, 2).join('').toUpperCase();
      t.name.textContent = m.id === view.you ? 'You' : m.name;
      t.box.classList.toggle('me', m.id === view.you);
      t.box.classList.toggle('speaking', speaking.includes(m.id));
      return t.box;
    }

    function drawFaces() {
      if (!view) return;
      const shown = view.settings.faces ? view.members.filter((m) => m.camera) : [];
      for (const id of tiles.keys()) if (!shown.some((m) => m.id === id)) tiles.delete(id);
      facesBox.style.setProperty('--n', Math.max(1, shown.length));
      const boxes = shown.map(tile);
      // Moving a video in the page stops it, so only touch what changed.
      if (boxes.length !== facesBox.children.length || boxes.some((b, i) => b !== facesBox.children[i])) facesBox.replaceChildren(...boxes);
    }

    // Pictures come from the room tab over a connection that never leaves this
    // computer. The room tab always offers; this end only answers.
    let pc = null;
    let line = Promise.resolve();
    function faces(m) {
      line = line.then(async () => {
        if (m.offer) {
          if (!pc || pc.gen !== m.gen) {
            pc?.close();
            pc = new RTCPeerConnection();
            pc.gen = m.gen;
            pc.onicecandidate = (e) => { if (e.candidate) send({ t: 'faces', gen: m.gen, candidate: e.candidate.toJSON() }); };
          }
          await pc.setRemoteDescription(m.offer);
          await pc.setLocalDescription();
          send({ t: 'faces', gen: m.gen, answer: { type: 'answer', sdp: pc.localDescription.sdp } });
          for (const id of streams.keys()) if (!(id in m.who)) streams.delete(id);
          for (const [id, mid] of Object.entries(m.who)) {
            const track = pc.getTransceivers().find((t) => t.mid === mid)?.receiver.track;
            if (track && streams.get(id)?.getTracks()[0] !== track) streams.set(id, new MediaStream([track]));
          }
          drawFaces();
        } else if (m.candidate && pc?.gen === m.gen) {
          await pc.addIceCandidate(m.candidate);
        }
      }).catch(() => { /* initials show instead */ });
    }

    // ---- What the rest of the tab calls ----

    let toastTimer = 0;
    raise();
    moved();

    return {
      check() { if (host.parentNode !== home() || !host.matches(':popover-open')) raise(); },

      render(v) {
        view = v;
        const wasBig = side.classList.contains('big');
        side.classList.toggle('big', !!v.media && !v.playing);
        if (wasBig && v.playing) wake();
        face(mic, v.muted ? 'micOff' : 'mic', v.muted ? 'Unmute (V)' : 'Mute (V)', !v.muted);
        face(camera, v.camera ? 'camera' : 'cameraOff', v.camera ? 'Turn camera off (Shift+V)' : 'Turn camera on (Shift+V)', v.camera);
        face(facesToggle, 'faces', v.settings.faces ? 'Hide faces' : 'Show faces', v.settings.faces);
        if (root.activeElement !== friends) friends.value = v.settings.friends;
        if (root.activeElement !== movie) movie.value = v.settings.movie ?? 1;
        muted.hidden = !v.muted;
        if (v.hasMic) {
          muted.replaceChildren('You’re muted ', el('b', { textContent: '· V to talk' }));
        } else {
          muted.textContent = 'You’re muted: no microphone';
        }
        hold.hidden = !v.holdText;
        if (holdText.textContent !== v.holdText) holdText.textContent = v.holdText;
        drawFaces();
      },

      voice(ids) {
        speaking = ids;
        for (const [id, t] of tiles) t.box.classList.toggle('speaking', ids.includes(id));
        wake();
      },

      faces,
      blocked(on) { click.hidden = !on; },

      toast(text) {
        toastEl.textContent = text;
        toastEl.hidden = false;
        toastEl.classList.remove('out');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          toastEl.classList.add('out');
          toastTimer = setTimeout(() => { toastEl.hidden = true; }, 300);
        }, 3000);
      },

      remove() {
        pc?.close();
        document.removeEventListener('fullscreenchange', raise);
        window.removeEventListener('pointermove', moved, true);
        host.remove();
      },
    };
  }

  return { create };
})();
