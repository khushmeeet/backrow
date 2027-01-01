// Runs in the movie tab. Keeps this player in step with the room, and tells the
// room when the person at this player does something.
(() => {
  if (globalThis.backrowMovie) return globalThis.backrowMovie.begin();

  const Media = globalThis.BackrowMedia;
  const Overlay = globalThis.BackrowOverlay;
  const api = globalThis.browser ?? globalThis.chrome;

  const TICK = 250;
  const STALL = 1200; // buffering for longer than this holds the room
  const NUDGE = 0.12; // drift, in seconds, that changes the speed
  const JUMP = 1.5; // drift that jumps
  const PAUSED_JUMP = 0.5; // a still picture can't be sped up
  const DIP = 0.35; // the movie's volume while a friend speaks

  let port = null;
  let active = false;
  let timer = 0;
  let view = null; // the room, as the room tab last described it
  let sent = ''; // the title this tab was sent to
  let site = { ad: false, skew: 0, title: '', length: 0 };
  let overlay = null;

  const send = (m) => { try { port?.postMessage(m); } catch { /* reconnecting */ } };
  const command = (t, at) => document.dispatchEvent(new CustomEvent('backrow:command', { detail: JSON.stringify({ t, at }) }));
  document.addEventListener('backrow:player', (e) => {
    const s = JSON.parse(e.detail);
    if (site.ad && !s.ad) adUntil = Date.now() + 2000;
    site = { ad: !!s.ad, skew: Number(s.skew) || 0, title: String(s.title || ''), length: Number(s.length) || 0 };
    if (active) tick();
  });

  // ---- Connection ----

  function connect() {
    if (!api.runtime?.id) return stop();
    try { port = api.runtime.connect({ name: 'movie' }); } catch { return stop(); }
    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(() => {
      port = null;
      if (active) setTimeout(connect, 300);
    });
  }

  function receive(m) {
    if (m.t === 'hello') {
      sent = been ? '' : m.sent || '';
      send({ t: 'movie' });
    } else if (m.t === 'room') {
      lastStatus = ''; // the room tab is back after a reload, and hasn't heard
      send({ t: 'movie' });
    } else if (m.t === 'bye') {
      stop();
    } else if (m.t === 'view') {
      const before = view;
      view = m;
      if (!Media.same(before?.media, m.media)) newTitle();
      // The same room described again isn't its answer to what we told it.
      if (!before || before.playing !== m.playing || before.running !== m.running || before.position !== m.position) waitUntil = seekAfter = 0;
      if (volume === null || !before || before.settings.movie !== m.settings.movie) volume = m.settings.movie;
      overlay.render(m);
      tick();
      // Everyone starts at the same moment, not at our next look.
      if (m.running && m.at > Date.now()) setTimeout(tick, m.at - Date.now());
    } else if (m.t === 'voice') {
      overlay.voice(m.ids);
      dip(m.friend && view?.settings.dip);
    } else if (m.t === 'note') {
      overlay.toast(m.text);
    } else if (m.t === 'faces') {
      overlay.faces(m);
    }
  }

  function begin() {
    if (active) return;
    active = true;
    been = false;
    view = null;
    overlay = Overlay.create({ send, play: startByHand });
    connect();
    timer = setInterval(tick, TICK);
    command('report');
  }

  function stop() {
    if (!active) return;
    active = false;
    clearInterval(timer);
    clearInterval(dipTimer);
    if (video) {
      if (volume !== null) video.volume = volume;
      video.playbackRate = 1;
    }
    attach(null);
    overlay.remove();
    try { port?.disconnect(); } catch { /* already gone */ }
    port = null;
  }

  // ---- Which title ----

  let arrived = ''; // the room's title, once this tab has been on it
  let arrivedAt = 0;
  let been = false; // on any of the room's titles, since we were put in this page
  let goAt = 0; // when to follow the room to its title
  let awayFrom = 0; // since when this tab has been on no title at all
  let movedTo = ''; // a move we've told the room about
  let gesture = 0; // when the person last clicked or pressed a key

  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, (e) => { if (e.isTrusted) gesture = Date.now(); }, true);
  }

  function newTitle() {
    movedTo = '';
    waitUntil = 0;
    lastStatus = '';
    landed = false;
    settledAt = Infinity;
    finished = false;
    stallFrom = 0;
    // At the end of an episode Netflix is usually about to move this tab along
    // by itself, which keeps full screen. Give it a moment before reloading.
    const here = Media.parse(location.href);
    goAt = Date.now() + (arrived && here?.service === 'netflix' && view.media?.service === 'netflix' ? 1500 : 0);
    arrived = '';
  }

  // Is this tab on the room's title? If not, work out who should move.
  function onTitle() {
    const now = Date.now();
    const want = view.media;
    const here = Media.isPlayer(location.href) ? Media.parse(location.href) : null;
    if (Media.same(here, want)) {
      if (!arrived) arrivedAt = now;
      arrived = Media.key(want);
      been = true;
      sent = ''; // it did its job; the same title later on is someone's choice
      awayFrom = 0;
      return true;
    }
    if (arrived) {
      // It was, so something here moved it.
      if (!here) {
        awayFrom ||= now;
        if (now - awayFrom > 3000) { send({ t: 'left' }); stop(); }
        return false;
      }
      const byHand = now - gesture < 5000;
      const next = here.service === 'netflix' && !byHand;
      // Netflix swaps a show's link for an episode's soon after opening it.
      const resolved = here.service === 'netflix' && now - arrivedAt < 10000 && !view.playing && !finished;
      if (here.service === 'youtube' && !byHand) {
        if (now > goAt) follow(want); // YouTube's autoplay: go back
      } else if (movedTo !== Media.key(here)) {
        movedTo = Media.key(here);
        goAt = now + 3000; // if the room went elsewhere first, follow it
        send({ t: 'moved', from: want.id, ...here, next, resolved });
      } else if (now > goAt) {
        follow(want);
      }
      return false;
    }
    // The same swap, when it was quicker than us. Everyone would get the
    // episode they're up to themselves; the first to open settles it for all.
    if (sent === Media.key(want) && here?.service === 'netflix' && want.service === 'netflix') {
      if (findVideo()?.readyState >= 1 && movedTo !== Media.key(here)) {
        movedTo = Media.key(here);
        send({ t: 'moved', from: want.id, ...here, resolved: true });
      }
      return false;
    }
    // Signing in or choosing a profile, on the way to the right title.
    if (sent === Media.key(want) && !here) return false;
    if (now > goAt) follow(want);
    return false;
  }

  function follow(m) {
    goAt = Date.now() + 10000; // once is enough while the page loads
    send({ t: 'go', service: m.service, id: m.id });
  }

  // ---- This player ----

  let video = null;
  let landed = false; // has been at the room's position on this title
  let settledAt = Infinity; // from when what happens here counts as the person's doing
  let finished = false;
  let lastStatus = '';
  let stallFrom = 0;
  let adUntil = 0;
  let waitUntil = 0; // told the room something; don't correct until it answers
  let seenPaused; // whether it was paused when we last looked
  let looking = 0; // presses and jumps we're making sure of; don't correct those either
  let seekAfter = 0; // when we may jump again
  let nudging = false;
  let playFrom = 0; // since when we've been asking it to play
  const last = { play: 0, pause: 0, seek: 0, to: 0 };

  const findVideo = () => document.querySelector('video[data-backrow="movie"]');
  const position = () => video.currentTime + site.skew;
  // The player has just been given something else to play, and may be about to
  // say it's an ad. Nothing it does now is the title's doing, or the person's.
  const swapping = () => Number.isFinite(video?.duration) && !site.length;
  const settled = () => Date.now() > settledAt && Date.now() > adUntil && !site.ad && !swapping();

  function target() {
    if (!view.running) return view.position;
    return view.position + Math.max(0, Date.now() - view.at) / 1000;
  }

  const handlers = { play: onPlayPause, pause: onPlayPause, seeking: onSeeking, ended: onEnd, timeupdate: onTime, volumechange: onVolume };

  function attach(v) {
    if (v === video) return;
    for (const [type, fn] of Object.entries(handlers)) {
      video?.removeEventListener(type, fn);
      v?.addEventListener(type, fn);
    }
    video = v;
    seenPaused = v?.paused;
    stallFrom = 0;
  }

  function act(what, at) {
    last[what] = Date.now();
    if (what === 'seek') last.to = at;
    command(what, at);
  }

  function setRate(r) {
    if (video.playbackRate !== r) video.playbackRate = r;
  }

  function report(block) {
    const s = { t: 'status', id: view.media.id, block, landed, duration: site.ad ? 0 : site.length };
    const key = JSON.stringify(s);
    if (key !== lastStatus) { lastStatus = key; send(s); }
  }

  let ticking = false;
  function tick() {
    if (!active || ticking) return;
    ticking = true;
    try {
      command('look'); // answers at once: is this an ad now?
      look();
    } finally {
      ticking = false;
    }
  }

  function look() {
    overlay.check();
    if (!view?.media || !onTitle()) { attach(null); return; }
    attach(findVideo());
    if (!video) return;
    const now = Date.now();
    if (site.title) nameIt();

    if (site.ad) {
      // Leave an ad alone; it has to play for this to end.
      setRate(1);
      report('ad');
      if (video.paused && view.playing) { // it was never allowed to start
        start(now);
      } else {
        playFrom = 0;
        overlay.blocked(false);
      }
      return;
    }
    if (video.readyState === 0) {
      // Nothing loaded: a player can sit like this until it's asked to play, and
      // the room may be waiting for it, so don't wait for the room.
      if (view.playing && now >= waitUntil) start(now);
      return;
    }

    if (swapping()) return;

    const nearEnd = Number.isFinite(video.duration) && video.duration - video.currentTime < 0.7;
    if (!video.ended && !nearEnd && (video.seeking || video.readyState < 3)) {
      stallFrom ||= now;
      if (now - stallFrom > STALL) report('buffering');
    } else {
      stallFrom = 0;
      report('');
    }
    applyVolume();

    // A player stops a moment before its event says so. Don't get in between.
    if (video.paused !== seenPaused) onPlayPause();
    if (looking || now < waitUntil) return;
    if (view.running && !finished) keepUp(now);
    else holdStill(now);
  }

  function holdStill(now) {
    nudging = false;
    playFrom = 0;
    overlay.blocked(false);
    setRate(1);
    if (!video.paused) act('pause');
    const off = position() - view.position;
    if (Math.abs(off) > PAUSED_JUMP && !finished && !video.seeking) {
      if (now > seekAfter) { seekAfter = now + 3000; act('seek', view.position); }
    } else if (video.paused) {
      land(now);
    }
  }

  function keepUp(now) {
    // The start is a beat away. A hidden tab's timers can miss it by a second or
    // more, and a beat early is easier to make up.
    if (now < view.at && !(document.hidden && video.paused)) return;
    if (video.ended) {
      // The room has started it over, or gone back: this player has to be moved.
      if (target() < video.duration + site.skew - 2 && now > seekAfter) {
        seekAfter = now + 3000;
        act('seek', target() + 0.2);
      }
      return;
    }
    if (video.paused) { start(now); return; }
    playFrom = 0;
    overlay.blocked(false);
    if (video.seeking || video.readyState < 3) return;

    const drift = position() - target();
    const off = Math.abs(drift);
    if (off > JUMP) {
      nudging = false;
      setRate(1);
      if (now > seekAfter) {
        seekAfter = now + 3000;
        // Aim a touch ahead: a jump takes a moment to land.
        act('seek', target() + 0.2);
      }
      return;
    }
    land(now);
    if (off > NUDGE) nudging = true;
    else if (off < 0.03) nudging = false;
    setRate(nudging ? 1 - Math.sign(drift) * (off > 0.5 ? 0.1 : 0.05) : 1);
  }

  // Browsers can refuse to start sound in a tab nobody has clicked in. Keep
  // asking, and before long ask the person.
  function start(now) {
    playFrom ||= now;
    if (now - last.play > 500) act('play');
    if (now - playFrom > (video.readyState >= 3 ? 1500 : 4000)) overlay.blocked(true);
  }

  function land(now) {
    if (landed) return;
    landed = true;
    // Sites restore their own position a moment after loading. Part of that
    // moment has gone by already, waiting for the length to hold still.
    settledAt = now + 550;
    report('');
  }

  function startByHand() {
    act('play'); // still counts as their click on the other side
    playFrom = 0;
    overlay.blocked(false);
  }

  let named = '';
  function nameIt() {
    const key = Media.key(view.media) + site.title;
    if (named === key || !landed) return;
    named = key;
    send({ t: 'title', id: view.media.id, title: site.title });
  }

  // ---- What the person at this player does ----

  let playTimer = null;
  function onPlayPause() {
    seenPaused = video.paused;
    if (!view?.media || !settled() || (finished && video.paused)) return;
    if (video.paused === !view.running) return; // as the room has it
    const what = video.paused ? 'pause' : 'play';
    if (Date.now() - last[what] < 700) return; // that was us
    // Players flicker between the two while seeking or loading. Look again.
    playTimer = lookAgain(playTimer, 120, () => {
      if (!video || !settled() || video.ended || video.paused !== (what === 'pause')) return;
      if (what === 'pause' && view.running && video.readyState >= 3) tell({ t: 'pause' });
      if (what === 'play' && !view.playing) tell({ t: 'play' });
    });
  }

  // Hidden tabs run timers late and in bunches, so correcting waits for the
  // look itself and not for a time.
  function lookAgain(timer, ms, look) {
    if (timer) { clearTimeout(timer.id); looking -= timer.on; }
    const t = { on: 1 };
    looking++;
    t.id = setTimeout(() => { looking -= t.on; t.on = 0; look(); }, ms);
    return t;
  }

  let seekTimer = null;
  function onSeeking() {
    if (!view?.media || !settled()) return;
    if (Date.now() - last.seek < 1500 && Math.abs(position() - last.to) < 3) return; // that was us
    // Dragging along the bar is many jumps. Send where it stops.
    seekTimer = lookAgain(seekTimer, 300, () => {
      if (!video || !settled()) return;
      if (Math.abs(position() - target()) > (view.running ? 1 : 0.3)) tell({ t: 'jump', at: position() });
    });
  }

  function tell(m) {
    waitUntil = Date.now() + 1500;
    send(m);
  }

  // YouTube starts another video when one ends. Stopping just short of the end
  // means that never begins.
  function onTime() {
    if (view?.media?.service !== 'youtube' || !view.running || site.ad || swapping() || !landed || finished) return;
    if (Number.isFinite(video.duration) && video.duration - video.currentTime < 0.5) onEnd();
  }
  function onEnd() {
    if (!view?.media || site.ad || swapping() || !landed || finished) return;
    finished = true;
    if (!video.paused) act('pause');
    send({ t: 'ended', id: view.media.id });
    // Started again from the top, or the room wasn't at the end after all.
    const again = setInterval(() => {
      if (!active || !finished || target() < (video?.duration || 0) - 2) { finished = false; clearInterval(again); }
    }, TICK);
  }

  // ---- Volume ----

  let volume = null; // the movie's own volume; null until known
  let level = 1; // 1, or on the way to and from DIP
  let dipTo = 1;
  let dipTimer = 0;
  let applied = -1;

  // exact: the ramp's last step, which must land even when it's tiny, or the
  // movie stays just under the friend's own volume.
  function applyVolume(exact = false) {
    if (volume === null) {
      // First time: start from whatever this player was set to.
      if (landed) send({ t: 'set', movie: video.volume });
      return;
    }
    const v = Math.min(1, Math.max(0, volume * level));
    if (video.volume !== v && (exact || Math.abs(video.volume - v) > 1e-4)) { applied = v; video.volume = v; }
  }

  function onVolume() {
    if (volume === null || !settled() || Math.abs(video.volume - applied) < 0.01) return;
    volume = Math.min(1, video.volume / level); // their own slider or keys
    applied = video.volume;
    send({ t: 'set', movie: volume });
  }

  function dip(on) {
    dipTo = on ? DIP : 1;
    clearInterval(dipTimer);
    const speed = (1 - DIP) / (on ? 200 : 1200); // quick down, gentle back
    let then = performance.now();
    dipTimer = setInterval(() => {
      const now = performance.now();
      const step = speed * (now - then);
      then = now;
      level = dipTo < level ? Math.max(dipTo, level - step) : Math.min(dipTo, level + step);
      if (video && view?.media && !site.ad) applyVolume(level === dipTo);
      if (level === dipTo) clearInterval(dipTimer);
    }, 30);
  }

  // ---- Keys ----

  window.addEventListener('keydown', (e) => {
    if (!active || !view || e.code !== 'KeyV' || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.composedPath()[0];
    if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'range') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    overlay.wake();
    send({ t: e.shiftKey ? 'camera' : 'mic' });
  }, true);

  setInterval(() => { if (active) send({ t: 'ping' }); }, 20000);

  globalThis.backrowMovie = { begin };
  begin();
})();
