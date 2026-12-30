// What Backrow draws over the movie: faces down the right side, small controls
// under them once the mouse moves, and a line at the top when something needs saying. It lives in a shadow
// root, so the site's styles and Backrow's stay apart.
globalThis.BackrowOverlay ??= (() => {
  const QUIET = 6000; // faces fade after this long with nobody speaking
  const IDLE = 3000; // the controls go this long after the mouse stops

  // The colors and buttons are bevel's dark ones, as on the room's page.
  const CSS = `
    :host {
      all: initial;
      --text: #ECE6DC; --muted: #A39B8E; --surface: #1C1916; --surface-alt: #25211D; --border: #36312B; --border-strong: #6A6257;
      --track: #2E2924; --primary: #2360DA; --focus: #79A8F7; --warning: #F4A59C;
    }
    :host(:popover-open), :host {
      position: fixed; inset: 0; width: 100vw; height: 100vh; margin: 0; padding: 0; border: 0;
      background: none; overflow: hidden; pointer-events: none; z-index: 2147483647;
      font: 400 13px/18px system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--text);
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }

    /* Halfway down the right edge, clear of the player's own controls. */
    .side { --bubble: 108px; position: absolute; right: 24px; top: 50%; transform: translateY(-50%); font-size: 12px; line-height: 20px; }
    .side.big { --bubble: 148px; }

    .faces { display: flex; flex-direction: column; align-items: flex-end; gap: 12px; transition: opacity .6s ease; }
    .quiet:not(.big) .faces { opacity: 0; }
    .faces.off { visibility: hidden; } /* keeps its place, so the controls don't jump */
    .face {
      /* Smaller if need be, so the controls below stay on the screen and off the player's: 158px of it. */
      --size: clamp(36px, (100vh - 2 * 158px + 12px) / var(--n) - 12px, var(--bubble));
      position: relative; display: grid; place-items: center; flex: none; overflow: hidden;
      width: var(--size); height: var(--size); border-radius: 50%; background: var(--surface-alt);
      box-shadow: 0 0 0 1px rgba(255,255,255,.16), 0 2px 8px rgba(0,0,0,.35);
      font-size: calc(var(--size) * .3); font-weight: 600;
      transition: width .35s cubic-bezier(.2,.8,.2,1), height .35s cubic-bezier(.2,.8,.2,1);
    }
    .face.speaking { outline: 2px solid var(--focus); outline-offset: 2px; }
    .face video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0; transition: opacity .3s; }
    .face video.live { opacity: 1; }
    .face.me video { transform: scaleX(-1); }

    /* What hangs below the faces, so they stay still when it appears: the
       controls or, while those are away, that you're muted. */
    .tools, .muted { position: absolute; right: 0; top: calc(100% + 12px); transition: opacity .15s; }
    .tools { display: flex; align-items: center; gap: 6px; opacity: 0; }
    .side.awake .tools, .tools:focus-within { opacity: 1; pointer-events: auto; }
    .side.awake .muted, .tools:focus-within + .muted { opacity: 0; }
    .muted { padding: 2px 10px; white-space: nowrap; color: var(--warning); }
    .muted span { color: var(--muted); }

    /* The volumes open to the left, in the same thin row. */
    .volumes {
      display: flex; gap: 14px; height: 26px; padding: 0 10px;
      border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface);
    }
    label { display: flex; align-items: center; gap: 8px; width: 128px; }

    .group { display: flex; }
    .group button { justify-content: center; width: 28px; height: 26px; padding: 0; }
    .group button + button { margin-left: -1px; }
    .group button:not(:first-child) { border-top-left-radius: 0; border-bottom-left-radius: 0; }
    .group button:not(:last-child) { border-top-right-radius: 0; border-bottom-right-radius: 0; }
    .group button:is(:hover, :focus-visible) { position: relative; z-index: 1; }
    .group button[aria-expanded=true] { color: var(--focus); }

    .box { border: 1px solid var(--border); border-radius: 9px; background: var(--surface); box-shadow: 0 2px 10px rgba(0,0,0,.4); }
    button {
      all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px;
      font-weight: 600; white-space: nowrap; cursor: pointer;
      border: 1px solid #48423A; border-radius: 7px; background: linear-gradient(#36312B, transparent) #2B2723;
      box-shadow: inset 0 1px 0 rgba(255,255,255,.06), 0 1px 1px rgba(0,0,0,.4);
      transition: transform 80ms, box-shadow 80ms, background-color 150ms;
    }
    button:hover { background-color: #322D28; }
    button:active { background: #211E1A; box-shadow: inset 0 1px 2px rgba(0,0,0,.45); transform: translateY(1px); }
    button.primary { color: #fff; border-color: #1A4BAF; background: linear-gradient(#4477E4, transparent) var(--primary); }
    button.primary:hover { background-color: #1F58CB; }
    button.primary:active { background: var(--primary); }
    button:focus-visible, input:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    svg { width: 15px; height: 15px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

    input { --at: 50%; appearance: none; width: 100%; min-width: 0; height: 20px; margin: 0; background: none; cursor: pointer; }
    input::-webkit-slider-runnable-track {
      height: 6px; border-radius: 99px; background: linear-gradient(90deg, var(--primary) var(--at), var(--track) var(--at));
      box-shadow: inset 0 1px 2px rgba(0,0,0,.35), 0 0 0 1px var(--border);
    }
    input::-webkit-slider-thumb {
      appearance: none; width: 16px; height: 16px; margin-top: -5px; border: 1px solid var(--border-strong); border-radius: 50%;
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

    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `;

  const ICONS = {
    mic: 'M8 1.5a2.25 2.25 0 0 0-2.25 2.25v4a2.25 2.25 0 0 0 4.5 0v-4A2.25 2.25 0 0 0 8 1.5zM3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2.25',
    micOff: 'M10.25 6V3.75a2.25 2.25 0 0 0-4.3-.95M5.75 5.75v2a2.25 2.25 0 0 0 3.4 1.95M3.25 7.5a4.75 4.75 0 0 0 7.5 3.9M12.75 7.5a4.7 4.7 0 0 1-.3 1.7M8 12.25v2.25M2 2l12 12',
    camera: 'M2.75 4h6.5a1.25 1.25 0 0 1 1.25 1.25v5.5A1.25 1.25 0 0 1 9.25 12h-6.5a1.25 1.25 0 0 1-1.25-1.25v-5.5A1.25 1.25 0 0 1 2.75 4zM10.5 7l4-2.25v6.5l-4-2.25',
    cameraOff: 'M6 4h3.25a1.25 1.25 0 0 1 1.25 1.25V7l4-2.25v6.5M10.5 10.75A1.25 1.25 0 0 1 9.25 12h-6.5a1.25 1.25 0 0 1-1.25-1.25v-5.5A1.25 1.25 0 0 1 2.75 4M2 2l12 12',
    sound: 'M7.5 3 4.5 5.5H2v5h2.5L7.5 13zM10.25 6a2.8 2.8 0 0 1 0 4M12.25 4a5.6 5.6 0 0 1 0 8',
    eye: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM6.5 8a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0',
    eyeOff: 'M2 8s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4zM2.5 13.5l11-11',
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

  // A button that's only an icon. say() sets that and its name; the key that
  // does the same is in the tooltip.
  function iconButton(key, onclick) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const path = svg.appendChild(document.createElementNS(ns, 'path'));
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    // Afterwards the keyboard belongs to the player again.
    const b = el('button', { type: 'button', onclick: () => { onclick(); b.blur(); } }, svg);
    b.say = (icon, name) => {
      path.setAttribute('d', ICONS[icon]);
      b.title = key ? `${name} (${key})` : name;
      b.setAttribute('aria-label', name);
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
    const sound = iconButton('', () => openVolumes(volumes.hidden));
    const facesToggle = iconButton('', () => send({ t: 'set', faces: !view.settings.faces }));
    const friends = slider((v) => send({ t: 'set', friends: v }));
    const movie = slider((v) => send({ t: 'set', movie: v }));

    const facesBox = el('div', { className: 'faces' });
    const volumes = el('div', { id: 'volumes', className: 'volumes' }, el('label', {}, 'Friends', friends), el('label', {}, 'Movie', movie));
    const tools = el('div', { className: 'tools' }, volumes, el('div', { className: 'group' }, mic, camera, sound, facesToggle));
    const muted = el('div', { className: 'muted box', hidden: true });
    const side = el('div', { className: 'side' }, facesBox, tools, muted);

    function openVolumes(open) {
      volumes.hidden = !open;
      sound.setAttribute('aria-expanded', open);
    }
    sound.say('sound', 'Sound');
    sound.setAttribute('aria-controls', volumes.id);
    openVolumes(false);

    const holdText = el('span');
    const hold = status({ className: 'line box' }, holdText,
      el('button', { type: 'button', textContent: 'Keep playing', onclick: () => send({ t: 'keep' }) }));
    const click = el('div', { className: 'line box', hidden: true }, 'Your video hasn’t started',
      el('button', { className: 'primary', type: 'button', textContent: 'Start watching', onclick: play }));
    const toast = status({ className: 'line box toast' });

    root.append(side, el('div', { className: 'top' }, hold, click, toast));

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
      side.classList.remove('quiet');
      clearTimeout(quietTimer);
      if (!speaking.length) quietTimer = setTimeout(() => side.classList.add('quiet'), QUIET);
    }
    function moved() {
      wake();
      side.classList.add('awake');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(rest, IDLE);
    }
    // The controls go, unless they're in use. Taking the keyboard away from a
    // slider would hand its next arrow key to the player, and move everyone.
    function rest() {
      if (tools.matches(':hover, :active, :focus-within')) return moved();
      side.classList.remove('awake');
      openVolumes(false);
    }
    for (const type of ['pointermove', 'keydown']) window.addEventListener(type, moved, true);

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
      const shown = view.members.filter((m) => m.camera);
      for (const id of bubbles.keys()) if (!shown.some((m) => m.id === id)) bubbles.delete(id);
      facesBox.classList.toggle('off', !view.settings.faces);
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
        const wasBig = side.classList.contains('big');
        side.classList.toggle('big', !!v.media && !v.playing);
        if (wasBig && v.playing) wake();
        mic.say(v.muted ? 'micOff' : 'mic', v.muted ? 'Unmute' : 'Mute');
        camera.say(v.camera ? 'camera' : 'cameraOff', v.camera ? 'Turn camera off' : 'Turn camera on');
        facesToggle.say(v.settings.faces ? 'eyeOff' : 'eye', v.settings.faces ? 'Hide faces' : 'Show faces');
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
      wake: moved,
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
        for (const type of ['pointermove', 'keydown']) window.removeEventListener(type, moved, true);
        host.remove();
      },
    };
  }

  return { create };
})();
