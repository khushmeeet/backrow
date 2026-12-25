// The room's page. It holds the microphone, the camera and the call, and sits
// between the server and the movie tab.
import { Net } from './net.js';
import { Call } from './call.js';
import { Voices } from './voices.js';
import { Faces } from './faces.js';

const $ = (id) => document.getElementById(id);
const show = (id, on) => { $(id).hidden = !on; };
const text = (id, s) => { if ($(id).textContent !== s) $(id).textContent = s; };

let state = null; // the room, as the server last described it
let me = null; // our member id, once in
let token = ''; // gets our seat back after a dropped connection
let entering = false;
let hasExtension = false;
let watching = false; // pressed I'm in, and haven't left the movie
let waitingPut = null; // from the toolbar button, before we've come in

// Only this browser needs to know these.
const settings = { friends: 1, movie: null, dip: true, faces: true };
try { Object.assign(settings, JSON.parse(localStorage.getItem('backrow-settings'))); } catch { /* first visit */ }
const saveSettings = () => localStorage.setItem('backrow-settings', JSON.stringify(settings));

// ---- The parts ----

const net = new Net({
  onOpen() {
    show('offline', false);
    if (me) net.send({ t: 'enter', name: $('name').value, token });
  },
  onClose() { show('offline', !!me); },
  onMessage: fromServer,
});

const call = new Call({
  signal: (to, data) => net.send({ t: 'signal', to, data }),
  onChange: () => drawPeople(),
  onVoice: (id, stream) => voices.listen(id, stream),
});

const voices = new Voices(() => {
  drawSpeaking();
  toMovie({ t: 'voice', ids: [...voices.speaking], friend: friendSpeaking() });
});
const friendSpeaking = () => [...voices.speaking].some((id) => id !== me);

const faces = new Faces((m) => toMovie(m));

// ---- Server ----

function fromServer(m) {
  switch (m.t) {
    case 'state':
      state = m;
      if (me) call.sync(m.members.map((p) => p.id));
      draw();
      break;
    case 'clock':
      draw();
      break;
    case 'welcome': {
      const again = me && me !== m.you; // our old seat was gone
      if (again) voices.forget(me);
      me = m.you;
      token = m.token;
      call.begin(me, m.ice);
      voices.listen(me, call.micStream);
      sendAV();
      if (watching) net.send({ t: 'watch', on: true });
      if (entering) comeIn();
      break;
    }
    case 'signal':
      call.receive(m.from, m.data);
      break;
    case 'note':
      if (m.by !== me) toMovie({ t: 'note', text: noteText(m) });
      break;
    case 'error':
      if (m.code === 'link') {
        text('link-error', 'That isn’t a Netflix or YouTube video link.');
      } else {
        lobbyError(m.code === 'full' ? 'The room is full. Six people is the most it can hold.' : 'Type a name so friends know who you are.');
      }
      break;
  }
}

function noteText({ name, what, at }) {
  return {
    play: `${name} pressed play`,
    pause: `${name} paused`,
    jump: `${name} went to ${clock(at)}`,
    put: `${name} put something else on`,
    next: 'Next episode',
  }[what] ?? '';
}

// ---- Coming in and leaving ----

$('name').value = localStorage.getItem('backrow-name') ?? '';

$('enter').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (entering || me) return;
  entering = true;
  show('lobby-error', false);
  $('come-in').disabled = true;
  text('come-in', 'Connecting your microphone…');
  try {
    await voices.start(); // needs this click
    show('no-mic', !(await call.openMic()));
  } catch (err) {
    console.warn('voices: can’t tell who is speaking', err);
  }
  localStorage.setItem('backrow-name', $('name').value.trim());
  net.send({ t: 'enter', name: $('name').value });
});

function comeIn() {
  entering = false;
  show('lobby', false);
  show('room', true);
  document.body.classList.add('grid-paper');
  toExtension({ t: 'hello' });
  setTimeout(drawSetup, 1200); // time for the extension to answer
  if (waitingPut) {
    net.send({ t: 'put', ...waitingPut });
    waitingPut = null;
  }
  draw();
}

function lobbyError(s) {
  entering = false;
  call.end();
  voices.stop();
  $('come-in').disabled = false;
  text('come-in', 'Come in');
  text('lobby-error', s);
  show('lobby-error', true);
}

$('leave-room').addEventListener('click', () => {
  net.send({ t: 'leave' });
  toExtension({ t: 'close' });
  location.reload();
});
addEventListener('pagehide', () => { if (me) net.send({ t: 'leave' }); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

// ---- The extension and the movie tab ----

const toExtension = (m) => window.postMessage({ backrow: 'page', m }, location.origin);
const toMovie = (m) => { if (watching) toExtension(m); };

window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || e.data?.backrow !== 'ext') return;
  fromExtension(e.data.m);
});

function fromExtension(m) {
  switch (m.t) {
    case 'installed':
      toExtension({ t: 'hello' });
      break;
    case 'ext':
      hasExtension = true;
      drawSetup();
      if (m.movie && me && !watching) watch(true); // we reloaded; the movie didn't
      draw();
      break;
    case 'put':
      if (me) net.send(m);
      else waitingPut = { link: m.link, title: m.title };
      break;
    case 'no-access': {
      const site = m.service === 'netflix' ? 'Netflix' : 'YouTube';
      problem(`Backrow isn’t allowed on ${site} yet. Open your browser’s extension settings and allow it there.`);
      break;
    }
    case 'movie': // the movie tab is ready to be told what to do
      if (!me || !watching) return;
      sendView();
      toMovie({ t: 'voice', ids: [...voices.speaking], friend: friendSpeaking() });
      faces.open(pictures());
      break;
    case 'left':
      watch(false);
      break;
    case 'faces':
      faces.receive(m);
      break;
    case 'mic':
      toggleMic();
      break;
    case 'camera':
      toggleCamera();
      break;
    case 'set':
      for (const k of Object.keys(settings)) if (k in m) settings[k] = m[k];
      settingsChanged();
      break;
    // What the person did in the player itself goes straight to the room.
    case 'play': case 'pause': case 'jump': case 'ended': case 'moved': case 'status': case 'title': case 'keep':
      net.send(m);
      break;
  }
}

function watch(on) {
  if (watching === on) return;
  watching = on;
  if (!on) faces.close();
  net.send({ t: 'watch', on });
  draw();
}

// Everything the movie tab needs, with times in this computer's clock.
function sendView() {
  if (!watching || !state) return;
  toMovie({
    t: 'view',
    media: state.media,
    playing: state.playing,
    running: state.running,
    position: state.position,
    at: state.at - net.offset,
    members: state.members.filter((p) => p.here).map(({ id, name, camera }) => ({ id, name, camera: id === me ? !!call.cameraTrack : camera })),
    you: me,
    muted: call.muted,
    hasMic: call.hasMic,
    camera: !!call.cameraTrack,
    holdText: holdText(),
    settings,
  });
}

function pictures() {
  const p = new Map();
  for (const m of state?.members ?? []) {
    const track = call.pictureOf(m.id);
    if (track && (m.id === me || m.camera)) p.set(m.id, track);
  }
  return p;
}

// ---- Controls ----

function sendAV() { net.send({ t: 'av', muted: call.muted, camera: !!call.cameraTrack }); }

function toggleMic() {
  call.setMuted(!call.muted);
  sendAV();
  draw();
}

let cameraBusy = false;
async function toggleCamera() {
  if (cameraBusy) return;
  cameraBusy = true;
  try {
    await call.setCamera(!call.cameraTrack);
    problem('');
  } catch {
    problem('Your browser didn’t allow the camera. Allow it for this site, then try again.');
    toMovie({ t: 'note', text: 'The camera isn’t allowed. Check the room’s page.' });
  }
  cameraBusy = false;
  sendAV();
  draw();
}

$('mic').addEventListener('click', toggleMic);
$('camera').addEventListener('click', toggleCamera);
addEventListener('keydown', (e) => {
  if (!me || e.code !== 'KeyV' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input:not([type=range]):not([type=checkbox])')) return;
  e.preventDefault();
  if (e.shiftKey) toggleCamera();
  else toggleMic();
});

$('im-in').addEventListener('click', () => {
  if (!state?.media) return;
  toExtension({ t: 'open', service: state.media.service, id: state.media.id });
  problem('');
  watch(true);
});
$('leave-movie').addEventListener('click', () => {
  toExtension({ t: 'close' });
  watch(false);
});
$('play').addEventListener('click', () => net.send({ t: state.playing ? 'pause' : 'play' }));
$('keep').addEventListener('click', () => net.send({ t: 'keep' }));

$('put').addEventListener('submit', (e) => {
  e.preventDefault();
  text('link-error', '');
  const link = $('link').value.trim();
  if (link) net.send({ t: 'put', link });
});
$('link').addEventListener('input', () => text('link-error', ''));

let dragging = false;
$('seek').addEventListener('input', () => { dragging = true; text('time-now', clock(Number($('seek').value))); });
$('seek').addEventListener('change', () => {
  dragging = false;
  net.send({ t: 'jump', at: Number($('seek').value) });
});

function settingsChanged() {
  saveSettings();
  call.setVolume(settings.friends);
  drawSettings();
  sendView();
}
$('friends-volume').addEventListener('input', (e) => { settings.friends = Number(e.target.value); settingsChanged(); });
$('movie-volume').addEventListener('input', (e) => { settings.movie = Number(e.target.value); settingsChanged(); });
$('dip').addEventListener('change', (e) => {
  settings.dip = e.target.checked;
  settingsChanged();
  toMovie({ t: 'voice', ids: [...voices.speaking], friend: friendSpeaking() });
});

// ---- Drawing ----

function clock(s) {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

function position() {
  if (!state) return 0;
  const p = state.running ? state.position + Math.max(0, Date.now() + net.offset - state.at) / 1000 : state.position;
  return state.media?.duration ? Math.min(p, state.media.duration) : p;
}

function names(list) {
  return new Intl.ListFormat('en', { type: 'conjunction' }).format(list);
}

function holdText() {
  if (!state?.holds.length) return '';
  const mine = state.holds.find((h) => h.id === me);
  if (mine) return mine.why === 'ad' ? 'Everyone’s waiting for your ad to finish' : 'Everyone’s waiting while yours loads';
  const why = state.holds.every((h) => h.why === 'ad') ? ', who got an ad' : ' to load';
  return `Waiting for ${names(state.holds.map((h) => h.name))}${why}`;
}

function draw() {
  if (!me) { drawLobby(); return; }
  const { media } = state ?? {};
  text('on-title', media ? media.title || (media.service === 'netflix' ? 'A Netflix title' : 'A YouTube video') : 'Nothing on yet');
  text('on-service', media ? { netflix: 'Netflix', youtube: 'YouTube' }[media.service] : '');
  document.title = media?.title ? `${media.title} · Backrow` : 'Backrow';

  const hold = holdText();
  text('hold-text', hold);
  show('hold', !!hold);

  show('on-actions', !!media);
  show('im-in', !watching);
  $('im-in').disabled = !hasExtension;
  show('leave-movie', watching);
  text('play', state?.playing ? 'Pause' : 'Play');
  const audience = state?.members.filter((p) => p.watching).length ?? 0;
  $('play').disabled = !audience;
  show('scrub', !!media?.duration);
  if (media?.duration) {
    $('seek').max = media.duration;
    text('time-end', clock(media.duration));
  }

  text('mic', call.muted ? 'Unmute' : 'Mute');
  $('mic').disabled = !call.hasMic;
  text('camera', call.cameraTrack ? 'Turn camera off' : 'Turn camera on');
  drawTime();
  drawSettings();
  drawPeople();
  sendView();
}

function drawTime() {
  if (!me || !state?.media) {
    text('on-status', 'Paste a link below, or press the Backrow button on a video’s page.');
    return;
  }
  const t = clock(position());
  const others = state.members.filter((p) => p.watching && p.id !== me).map((p) => p.name);
  let s;
  if (state.holds.length) s = `Holding at ${t}`;
  else if (state.playing) s = `Playing · ${t}`;
  else s = position() > 0 ? `Paused at ${t}` : 'Ready to start';
  if (!watching && others.length) s += ` · ${names(others)} ${others.length > 1 ? 'are' : 'is'} watching`;
  text('on-status', s);
  if (!dragging && state.media.duration) {
    $('seek').value = position();
    $('seek').setAttribute('aria-valuetext', t);
    text('time-now', t);
  }
}
setInterval(drawTime, 500);

function drawSettings() {
  $('friends-volume').value = settings.friends;
  $('movie-volume').value = settings.movie ?? 1;
  $('dip').checked = settings.dip;
}
call.setVolume(settings.friends);

function drawLobby() {
  const here = state?.members.map((p) => p.name) ?? [];
  if (!state) return;
  text('who-is-here', state.full ? 'The room is full right now.'
    : here.length ? `${names(here)} ${here.length > 1 ? 'are' : 'is'} here.`
      : 'Nobody’s here yet. Come in and get comfortable.');
}

const tiles = new Map(); // member id -> elements

function drawPeople() {
  if (!me || !state) return;
  for (const [id, t] of tiles) {
    if (!state.members.some((p) => p.id === id)) { t.li.remove(); tiles.delete(id); }
  }
  for (const p of state.members) {
    let t = tiles.get(p.id);
    if (!t) {
      const li = document.createElement('li');
      const picture = document.createElement('div');
      const initial = document.createElement('span');
      const video = Object.assign(document.createElement('video'), { muted: true, autoplay: true, playsInline: true });
      const name = document.createElement('strong');
      const note = document.createElement('small');
      picture.className = 'picture';
      picture.append(initial, video);
      li.className = 'person';
      li.append(picture, name, note);
      t = { li, initial, video, name, note };
      tiles.set(p.id, t);
      $('people').append(li);
    }
    const mine = p.id === me;
    const track = mine || p.camera ? call.pictureOf(p.id) : null;
    if ((t.video.srcObject?.getVideoTracks()[0] ?? null) !== track) {
      t.video.srcObject = track && new MediaStream([track]);
      if (track) t.video.play().catch(() => {});
    }
    t.video.hidden = !track;
    t.initial.textContent = [...p.name][0].toUpperCase();
    t.name.textContent = mine ? `${p.name} (you)` : p.name;
    t.note.textContent = !p.here ? 'Reconnecting…'
      : !call.connected(p.id) ? 'Connecting…'
        : [p.muted && 'Muted', p.watching && 'Watching'].filter(Boolean).join(' · ');
    t.li.classList.toggle('me', mine);
    t.li.classList.toggle('away', !p.here);
  }
  drawSpeaking();
  faces.update(pictures());
}

function drawSpeaking() {
  for (const [id, t] of tiles) t.li.classList.toggle('speaking', voices.speaking.has(id));
}

function problem(s) {
  text('problem', s);
  show('problem', !!s);
}

// ---- Setting up the extension ----

const ua = navigator.userAgent;
const phone = /Android|iPhone|iPad|Mobile/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const chrome = !phone && /Chrome\/(\d+)/.test(ua) && Number(RegExp.$1) >= 116;
const safari = !phone && !/Chrome\//.test(ua) && /Version\/(\d+).*Safari\//.test(ua) && Number(RegExp.$1) >= 18;
for (const a of document.querySelectorAll('.download')) {
  a.href = `${location.pathname.replace(/\/$/, '')}/backrow-${a.dataset.browser}.zip`;
}

function drawSetup() {
  show('setup', !hasExtension);
  show('setup-chrome', chrome);
  show('setup-safari', safari);
  show('setup-other', !chrome && !safari);
}

toExtension({ t: 'hello' });
