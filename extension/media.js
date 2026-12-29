// What a title is, read from an address and turned back into one. Shared by the
// background and the movie tab. The server has the same rules in media.go.
globalThis.BackrowMedia = {
  parse(href) {
    let u;
    try { u = new URL(href); } catch { return null; }
    const on = (site) => u.hostname === site || u.hostname.endsWith('.' + site);
    let service, id;
    if (on('youtube.com')) {
      service = 'youtube';
      id = u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:live|shorts)\/([\w-]+)/)?.[1];
    } else if (on('netflix.com')) {
      service = 'netflix';
      id = u.pathname.match(/^(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?\/(?:watch|title)\/(\d+)/)?.[1] || u.searchParams.get('jbv');
    }
    return this.valid({ service, id }) ? { service, id } : null;
  },
  valid(m) {
    return (m?.service === 'youtube' && /^[\w-]{11}$/.test(m.id)) || (m?.service === 'netflix' && /^\d{5,12}$/.test(m.id));
  },
  url(m) {
    if (!this.valid(m)) throw new Error('not a title');
    return m.service === 'youtube' ? `https://www.youtube.com/watch?v=${m.id}` : `https://www.netflix.com/watch/${m.id}`;
  },
  // Is this the player's own page, and not a title's details?
  isPlayer(href) {
    const p = new URL(href).pathname;
    return p === '/watch' || /\/watch\/\d+/.test(p);
  },
  // Netflix's own way in, which leads on to the title.
  isSignIn(href) {
    const u = new URL(href);
    return u.hostname.endsWith('.netflix.com') && /^(?:\/[a-z]{2}(?:-[a-z]{2,4})?)?\/(?:login|signup)/i.test(u.pathname);
  },
  same(a, b) { return !!a && !!b && a.service === b.service && a.id === b.id; },
  key(m) { return m ? `${m.service}:${m.id}` : ''; },
};
