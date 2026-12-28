// What Backrow draws over the movie: faces, a bar of controls once the mouse
// moves, and a line at the top when something needs saying. It lives in a shadow
// root, so the site's styles and Backrow's stay apart.
globalThis.BackrowOverlay ??= (() => {
  const QUIET = 6000; // faces fade after this long with nobody speaking
  const IDLE = 3000; // the controls go this long after the mouse stops

  // The colors and buttons are bevel's dark ones, as on the room's page.
  const CSS = `
    :host {
      all: initial;
      --text: #ECE6DC; --muted: #A39B8E; --surface: #1C1916; --surface-alt: #25211D; --border: #36312B;
      --track: #2E2924; --primary: #2360DA; --focus: #79A8F7; --warning: #F4A59C;
      --site: 120px; /* how much of the bottom Netflix's and YouTube's own controls take */
      --bar: 48px;
    }
    :host(:popover-open), :host {
      position: fixed; inset: 0; width: 100vw; height: 100vh; margin: 0; padding: 0; border: 0;
      background: none; overflow: hidden; pointer-events: none; z-index: 2147483647;
      font: 400 13px/18px system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--text);
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }

    /* The bottom right corner. The site shows its controls when the mouse moves,
       as we do, so ours go above them. */
    .corner { position: absolute; right: 24px; bottom: 24px; transition: transform .25s ease; }
    .stack { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; transition: transform .25s ease; }
    .corner:is(.awake, :has(.panel:is(:hover, :focus-within))) {
      transform: translateY(calc(24px - var(--site)));
      .stack { transform: translateY(calc(-10px - var(--bar))); }
      .panel { opacity: 1; pointer-events: auto; }
    }

    .faces { display: flex; gap: 12px; transition: opacity .6s ease; }
    .quiet .faces { opacity: 0; }
    .big .faces { opacity: 1; }
    .face {
      --size: min(108px, calc((100vw - 48px) / var(--n) - 12px));
      position: relative; display: grid; place-items: center; flex: none; overflow: hidden;
      width: var(--size); height: var(--size); border-radius: 50%; background: var(--surface-alt);
      box-shadow: 0 0 0 1px rgba(255,255,255,.16), 0 2px 8px rgba(0,0,0,.35);
      font-size: calc(var(--size) * .3); font-weight: 600;
      transition: width .35s cubic-bezier(.2,.8,.2,1), height .35s cubic-bezier(.2,.8,.2,1);
    }
    .big .face { --size: min(148px, calc((100vw - 48px) / var(--n) - 12px)); }
    .face.speaking { outline: 2px solid var(--focus); outline-offset: 2px; }
    .face video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity .3s; }
    .face video.live { opacity: 1; }
    .face.me video { transform: scaleX(-1); }

    .box { border: 1px solid var(--border); border-radius: 9px; background: var(--surface); box-shadow: 0 2px 10px rgba(0,0,0,.4); }
    .panel {
      position: absolute; right: 0; bottom: 0; display: flex; align-items: center; gap: 6px; height: var(--bar); padding: 8px;
      opacity: 0; transition: opacity .25s ease;
    }
    label { display: flex; align-items: center; gap: 8px; width: 148px; margin: 0 8px; }
    .muted { padding: 5px 12px; color: var(--warning); }
    .muted span { color: var(--muted); }

    button {
      all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px;
      font-weight: 600; white-space: nowrap; cursor: pointer;
      border: 1px solid #48423A; border-radius: 7px; background: linear-gradient(#36312B, transparent) #2B2723;
      box-shadow: inset 0 1px 0 rgba(255,255,255,.06), 0 1px 1px rgba(0,0,0,.4);
    }
    button:hover { background-color: #322D28; }
    button:active { background: #211E1A; box-shadow: inset 0 1px 2px rgba(0,0,0,.45); }
    button.primary { color: #fff; border-color: #1A4BAF; background: linear-gradient(#4477E4, transparent) var(--primary); }
    button.primary:hover { background-color: #1F58CB; }
    button.primary:active { background: var(--primary); }
    button:focus-visible, input:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
    svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

    input { --at: 50%; appearance: none; width: 100%; min-width: 0; height: 20px; margin: 0; background: none; cursor: pointer; }
    input::-webkit-slider-runnable-track {
      height: 6px; border-radius: 99px; background: linear-gradient(90deg, var(--primary) var(--at), var(--track) var(--at));
      box-shadow: inset 0 1px 2px rgba(0,0,0,.35), 0 0 0 1px var(--border);
    }
    input::-webkit-slider-thumb {
      appearance: none; width: 16px; height: 16px; margin-top: -5px; border: 1px solid #6A6257; border-radius: 50%;
      background: linear-gradient(#ECE6DC, #CFC7BA); box-shadow: 0 1px 1px rgba(0,0,0,.4);
    }

    .top {
      position: absolute; top: 24px; left: 50%; transform: translateX(-50%); max-width: min(560px, 80vw);
      display: flex; flex-direction: column; align-items: center; gap: 8px;
    }
    .line { display: flex; align-items: center; gap: 12px; padding: 8px 8px 8px 14px; font-size: 14px; }
    .top button { pointer-events: auto; }
    .toast { padding-right: 14px; transition: opacity .25s; }
    .toast.out { opacity: 0; }

    /* No room for the words: the icons have to do. */
    @media (width < 780px) {
      .panel button { position: relative; }
      .panel button span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      label { width: 120px; }
    }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `;

  const ICONS = {
    mic: 'M8 1.500a2.250 2.250 0 0 0-2.250 2.250v4a2.250 2.250 0 0 0 4.500 0v-4A2.250 2.250 0 0 0 8 1.500zM3.250 7.500a4.750 4.750 0 0 0 9.500 0M8 12.250v2.250',
    micOff: 'M8 1.500a2.250 2.250 0 0 0-2.250 2.250v4a2.250 2.250 0 0 0 4.500 0v-4A2.250 2.250 0 0 0 8 1.500zM3.250 7.500a4.750 4.750 0 0 0 9.500 0M8 12.250v2.250M2.500 13.500l11-11',
    camera: 'M2.750 4h6.500a1.250 1.250 0 0 1 1.250 1.250v5.500A1.250 1.250 0 0 1 9.250 12h-6.500a1.250 1.250 0 0 1-1.250-1.250v-5.500A1.250 1.250 0 0 1 2.750 4zM10.500 7l4-2.250v6.500l-4-2.250',
    cameraOff: 'M6 4h3.250a1.250 1.250 0 0 1 1.250 1.250V7l4-2.250v6.500M10.500 10.750A1.250 1.250 0 0 1 9.250 12h-6.500a1.250 1.250 0 0 1-1.250-1.250v-5.500A1.250 1.250 0 0 1 2.750 4M2 2l12 12',
    faces: 'M2 8s2.200-4 6-4 6 4 6 4-2.200 4-6 4-6-4-6-4z',
    facesOff: 'M2 8s2.200-4 6-4 6 4 6 4-2.200 4-6 4-6-4-6-4zM2.500 13.500l11-11',
  };

  function el(tag, props = {}, ...children) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...children);
    return e;
  }
  const status = (props, ...children) => {
    const e = el('div', { ...props, hidden: true }, ...children);
    e.setAttribute('role', 'status');
    return e;
  };

  // A button with an icon and words, both set by say().
  function iconButton(keys, onclick) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const path = svg.appendChild(document.createElementNS(ns, 'path'));
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const words = el('span');
    // Afterwards the keyboard belongs to the player again.
    const b = el('button', { type: 'button', title: keys, onclick: () => { onclick(); b.blur(); } }, svg, words);
    b.say = (icon, s) => {
      path.setAttribute('d', ICONS[icon]);
      if (words.textContent !== s) words.textContent = s;
    };
    return b;
  }

  function slider(onchange) {
    const fill = () => input.style.setProperty('--at', `${input.value * 100}%`);
    const input = el('input', {
      type: 'range', min: 0, max: 1, step: 0.01,
      oninput: () => { fill(); onchange(Number(input.value)); },
      onpointerdown: () => {
        window.addEventListener('pointerup', () => setTimeout(() => input.blur()), { once: true, capture: true });
      },
    });
    input.move = (v) => { if (!input.matches(':focus')) { input.value = v; fill(); } };
    return input;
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

    const mic = iconButton('V', () => send({ t: 'mic' }));
    const camera = iconButton('Shift+V', () => send({ t: 'camera' }));
    const facesToggle = iconButton('', () => send({ t: 'set', faces: !view.settings.faces }));
    const friends = slider((v) => send({ t: 'set', friends: v }));
    const movie = slider((v) => send({ t: 'set', movie: v }));

    const facesBox = el('div', { className: 'faces' });
    const muted = el('div', { className: 'muted box', hidden: true });
    const corner = el('div', { className: 'corner' },
      el('div', { className: 'stack' }, facesBox, muted),
      el('div', { className: 'panel box' }, mic, camera, facesToggle, el('label', {}, 'Friends', friends), el('label', {}, 'Movie', movie)));

    const holdText = el('span');
    const hold = status({ className: 'line box' }, holdText,
      el('button', { type: 'button', textContent: 'Keep playing', onclick: () => send({ t: 'keep' }) }));
    const click = el('div', { className: 'line box', hidden: true }, 'Your video hasn’t started',
      el('button', { className: 'primary', type: 'button', textContent: 'Start watching', onclick: play }));
    const toast = status({ className: 'line box toast' });

    root.append(corner, el('div', { className: 'top' }, hold, click, toast));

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
      for (const f of bubbles.values()) f.video.play().catch(() => {});
    }
    document.addEventListener('fullscreenchange', raise);

    // ---- Fading ----

    let quietTimer = 0;
    let idleTimer = 0;
    function wake() {
      corner.classList.remove('quiet');
      clearTimeout(quietTimer);
      if (!speaking.length) quietTimer = setTimeout(() => corner.classList.add('quiet'), QUIET);
    }
    function moved() {
      wake();
      corner.classList.add('awake');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => corner.classList.remove('awake'), IDLE);
    }
    window.addEventListener('pointermove', moved, true);

    // ---- Faces ----

    const bubbles = new Map(); // member id -> { box, video, initials }
    const streams = new Map(); // member id -> MediaStream

    function addBubble(id) {
      const video = el('video', { muted: true, autoplay: true, playsInline: true });
      video.onplaying = () => video.classList.add('live');
      const initials = el('span');
      const b = { video, initials, box: el('div', { className: 'face' }, initials, video) };
      b.box.setAttribute('role', 'img');
      bubbles.set(id, b);
      return b;
    }

    function drawFace({ id, name }) {
      const b = bubbles.get(id) ?? addBubble(id);
      const stream = streams.get(id) ?? null;
      if (b.video.srcObject !== stream) {
        b.video.classList.remove('live'); // initials until there's a picture
        b.video.srcObject = stream;
        if (stream) b.video.play().catch(() => {});
      }
      b.initials.textContent = name.split(' ').map((w) => [...w][0]).slice(0, 2).join('').toUpperCase();
      b.box.setAttribute('aria-label', id === view.you ? 'You' : name);
      b.box.classList.toggle('me', id === view.you);
      b.box.classList.toggle('speaking', speaking.includes(id));
      return b.box;
    }

    function drawFaces() {
      if (!view) return;
      const shown = view.settings.faces ? view.members.filter((m) => m.camera) : [];
      for (const id of bubbles.keys()) if (!shown.some((m) => m.id === id)) bubbles.delete(id);
      facesBox.style.setProperty('--n', Math.max(1, shown.length));
      const boxes = shown.map(drawFace);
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
        const wasBig = corner.classList.contains('big');
        corner.classList.toggle('big', !!v.media && !v.playing);
        if (wasBig && v.playing) wake();
        mic.say(v.muted ? 'micOff' : 'mic', v.muted ? 'Unmute' : 'Mute');
        camera.say(v.camera ? 'cameraOff' : 'camera', v.camera ? 'Turn camera off' : 'Turn camera on');
        facesToggle.say(v.settings.faces ? 'facesOff' : 'faces', v.settings.faces ? 'Hide faces' : 'Show faces');
        friends.move(v.settings.friends);
        movie.move(v.settings.movie ?? 1);
        muted.hidden = !v.muted;
        muted.replaceChildren('You’re muted', el('span', { textContent: v.hasMic ? ' · V to talk' : ': no microphone' }));
        hold.hidden = !v.holdText;
        if (holdText.textContent !== v.holdText) holdText.textContent = v.holdText;
        drawFaces();
      },

      voice(ids) {
        speaking = ids;
        for (const [id, b] of bubbles) b.box.classList.toggle('speaking', ids.includes(id));
        wake();
      },

      faces,
      blocked(on) { click.hidden = !on; },

      toast(text) {
        toast.textContent = text;
        toast.hidden = false;
        toast.classList.remove('out');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          toast.classList.add('out');
          toastTimer = setTimeout(() => { toast.hidden = true; }, 300);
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
