// Everything that depends on how Netflix and YouTube are built. When either of
// them changes and Backrow breaks, this is the file to look at.
//
// It runs as part of the page, because Netflix's player can only be reached
// from there, and talks to movie.js through two events on the document.
(() => {
  if (window.__backrowPlayer) return;
  window.__backrowPlayer = true;

  // Netflix breaks with an error if the video element is moved directly, so
  // jumps go through its own, undocumented, player.
  function netflixPlayer() {
    try {
      const players = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
      const ids = players.getAllPlayerSessionIds();
      const id = ids.find((i) => String(i).startsWith('watch')) ?? ids[ids.length - 1];
      return players.getVideoPlayerBySessionId(id) ?? null;
    } catch {
      return null;
    }
  }

  const netflix = {
    video: () => document.querySelector('.watch-video video, [data-uia="player"] video') ?? document.querySelector('video'),
    seek: (v, s) => netflixPlayer()?.seek(Math.round(s * 1000)),
    play: (v) => { const p = netflixPlayer(); if (p) p.play(); else v.play().catch(() => {}); },
    pause: (v) => { const p = netflixPlayer(); if (p) p.pause(); else v.pause(); },
    // A guess: the names Netflix gives its ad countdown.
    ad: () => !!document.querySelector('[data-uia^="ads-info"], [data-uia="ad-break"]'),
    // On plans with ads the element's clock may count them; the player's doesn't.
    skew: (v) => {
      const ms = netflixPlayer()?.getCurrentTime?.();
      const d = Number.isFinite(ms) ? ms / 1000 - v.currentTime : 0;
      return Math.abs(d) > 0.75 ? d : 0;
    },
    title: () => {
      const el = document.querySelector('[data-uia="video-title"]');
      if (!el) return '';
      const parts = el.children.length ? [...el.children] : [el];
      return parts.map((c) => c.textContent.trim()).filter(Boolean).join(' · ');
    },
  };

  const youtube = {
    video: () => document.querySelector('#movie_player video'),
    seek: (v, s) => { v.currentTime = s; },
    // With nothing loaded yet, only YouTube's own player can begin.
    play: (v) => {
      if (v.readyState === 0) document.querySelector('#movie_player').playVideo?.();
      else v.play().catch(() => {});
    },
    pause: (v) => v.pause(),
    ad: () => !!document.querySelector('#movie_player.ad-showing, #movie_player.ad-interrupting'),
    skew: () => 0,
    title: () => document.querySelector('ytd-watch-metadata h1')?.textContent.trim() ?? '',
  };

  const site = /(^|\.)netflix\.com$/.test(location.hostname) ? netflix : youtube;
  let last = '';
  let length = { is: 0, since: 0 };

  // The title's length, once it has held still for a moment: an ad has a length
  // too, and can begin a little before the page says it's an ad.
  function lengthOf(v, ad) {
    const is = v && !ad && Number.isFinite(v.duration) ? Math.round(v.duration) : 0;
    if (Math.abs(is - length.is) > 2) length.since = Date.now(); // sites round it off as they load
    length.is = is;
    return Date.now() - length.since >= 250 ? is : 0;
  }

  function report() {
    const v = site.video();
    if (v) v.dataset.backrow = 'movie'; // how movie.js finds the same one
    const ad = site.ad();
    const now = JSON.stringify({ ad, skew: v ? site.skew(v) : 0, title: site.title(), length: lengthOf(v, ad) });
    if (now === last) return;
    last = now;
    document.dispatchEvent(new CustomEvent('backrow:player', { detail: now }));
  }

  document.addEventListener('backrow:command', (e) => {
    const { t, at } = JSON.parse(e.detail);
    if (t === 'report') {
      last = '';
      report();
      return;
    }
    if (t === 'look') return report();
    const v = site.video();
    if (!v) return;
    if (t === 'play' || t === 'pause') site[t](v);
    else if (t === 'seek' && Number.isFinite(at)) site.seek(v, at);
  });
  setInterval(report, 200);
  report();
})();
