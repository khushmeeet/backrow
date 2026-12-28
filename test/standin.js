// The page the tests serve in place of Netflix and YouTube. It plays through
// MediaSource like the real ones, so a stall is a real stall, and copies the
// habits Backrow has to cope with:
//   YouTube  plays as soon as it loads, resumes where it likes, changes video
//            without reloading, and autoplays another one at the end
//   Netflix  breaks if its video is moved by anything but its own player, and
//            swaps a show's id for an episode's
(() => {
  const netflix = location.hostname.endsWith('netflix.com');
  const video = document.querySelector('video');
  const get = (name) => fetch(`/${name}.webm`).then((r) => r.arrayBuffer());
  const film = Promise.all([get('video'), get('audio')]);
  let buffers = [];
  let ownSeek = 0;
  const idle = (b) => new Promise((ok) => {
    if (!b.updating) ok();
    else b.addEventListener('updateend', ok, { once: true });
  });
  // Runs one step on both buffers and waits for both.
  const each = async (step) => {
    const files = await film;
    await Promise.all(buffers.map(async (b, i) => { await idle(b); step(b, files[i]); await idle(b); }));
  };

  async function load({ resumeAt = 0, length = 600 } = {}) {
    const source = new MediaSource();
    video.src = URL.createObjectURL(source);
    await new Promise((ok) => source.addEventListener('sourceopen', ok, { once: true }));
    buffers = ['video/webm; codecs="vp8"', 'audio/webm; codecs="opus"'].map((t) => source.addSourceBuffer(t));
    await each((b, file) => b.appendBuffer(file));
    if (length < 600) {
      await each((b) => b.remove(length, Infinity));
      source.duration = length;
      source.endOfStream();
    }
    if (resumeAt) standin.seek(resumeAt);
    video.play().catch(() => {});
    standin.loaded = true;
  }

  const standin = {
    error: '',
    loaded: false, // has gone where it likes to start, and tried to play
    adsCounted: 0, // seconds of ads Netflix's video element counts and its player doesn't
    async stall(on) {
      await each((b, file) => (on ? b.remove(video.currentTime + 1, Infinity) : b.appendBuffer(file)));
    },
    ad(on) {
      if (netflix) {
        document.querySelector('[data-uia="ads-info-container"]')?.remove();
        if (on) document.body.append(Object.assign(document.createElement('div'), { textContent: 'Ad' }));
        if (on) document.body.lastChild.dataset.uia = 'ads-info-container';
      } else {
        document.querySelector('#movie_player').classList.toggle('ad-showing', on);
      }
    },
    // An ad as YouTube shows one: a video of its own in the same player, which
    // starts a little before the page says it's an ad.
    async adBreak(on, late = 0) {
      if (on) standin.left = video.currentTime;
      await load(on ? { length: 15 } : { resumeAt: standin.left });
      setTimeout(() => standin.ad(on), late);
    },
    // Changing title inside the page, as both sites do.
    go(id, opts) {
      history.pushState({}, '', netflix ? `/watch/${id}` : `/watch?v=${id}`);
      return load(opts);
    },
    seek(s) { ownSeek = Date.now(); video.currentTime = s; },
  };
  window.standin = standin;

  if (netflix) {
    const player = {
      seek: (ms) => standin.seek(ms / 1000 + standin.adsCounted),
      play: () => video.play().catch(() => {}),
      pause: () => video.pause(),
      getCurrentTime: () => Math.round((video.currentTime - standin.adsCounted) * 1000),
    };
    window.netflix = { appContext: { state: { playerApp: { getAPI: () => ({
      videoPlayer: {
        getAllPlayerSessionIds: () => ['motion-billboard-1', 'watch-2'],
        getVideoPlayerBySessionId: (id) => (id === 'watch-2' ? player : null),
      },
    }) } } } };
    video.addEventListener('seeking', () => {
      if (Date.now() - ownSeek > 1000) standin.error = 'M7375';
    });
    // A show's link opens an episode.
    if (location.pathname === '/watch/81000000') setTimeout(() => history.replaceState({}, '', '/watch/81000001'), 300);
    load();
  } else {
    video.addEventListener('ended', () => setTimeout(() => standin.go('zzzzzzzzzzz'), 500));
    document.querySelector('#next').addEventListener('click', (e) => {
      e.preventDefault();
      standin.go('bbbbbbbbbbb');
    });
    const id = new URLSearchParams(location.search).get('v');
    if (id === 'needsaclick') {
      // What's left when the browser refuses autoplay: nothing loads until
      // the player is asked, by a click.
      let pressed = 0;
      window.addEventListener('pointerdown', () => { pressed = Date.now(); }, true);
      document.querySelector('#movie_player').playVideo = () => { if (Date.now() - pressed < 1000) load(); };
    } else {
      load(id === 'shortshorts' ? { length: 20 } : { resumeAt: 42 });
    }
  }
  document.querySelector('#full').addEventListener('click', () => document.querySelector('.watch-video, #movie_player').requestFullscreen());
})();
