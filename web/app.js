// The room's page. It holds the microphone, the camera and the call, and sits
// between the server and the movie tab.
import { Net } from './net.js';
import { Call } from './call.js';
import { Voices } from './voices.js';
import { Faces } from './faces.js';
import { People } from './people.js';
import { prepareSetup } from './setup.js';
import { memory, settings, change } from './settings.js';
import { $, show, text, label, slide, flash, picture } from './ui.js';
import * as words from './words.js';

const base = location.pathname.replace(/\/$/, '');

let state = null; // the room, as the server last described it
let me = null; // our member id, once in
let token = ''; // gets our seat back after a dropped connection
let entering = false;
let ready = false; // the microphone step is done, so we can ask to come in

let hasExtension = false;
let leads = false; // this tab is the one that leads the movie tab
let watching = false; // the movie tab is open
let invited = false; // the movie should open by itself, as soon as it can
let playerStatus = null; // what our player last said about itself
let waitingPut = null; // from the toolbar button, before we've come in
let asked = ''; // the link we last tried to put on

// ---- The parts ----

const net = new Net({
  onOpen() {
    show($('offline'), false);
    if (me || ready) net.send({ t: 'enter', name: $('name').value, token });
  },
  onClose() { show($('offline'), !!me); },
  onMessage: fromServer,
});

const call = new Call({
  signal: (to, data) => net.send({ t: 'signal', to, data }),
  onChange: () => drawPeople(),
  onVoice: (id, stream) => voices.listen(id, stream),
  // A microphone or camera was unplugged, or a microphone came back.
  onDevice() {
    if (!me) return;
    noMic('Your microphone was disconnected. Plug one in and friends will hear you again.');
    voices.listen(me, call.micStream);
    sendAV();
    draw();
  },
});
call.setVolume(settings.friends);

const voices = new Voices(() => {
  people.speaking(voices.speaking);
  sendVoices();
});
const faces = new Faces((m) => toMovie(m));
const people = new People(call);

// ---- Server ----

function fromServer(m) {
  switch (m.t) {
    case 'state': {
      if (m.media?.id !== state?.media?.id) clearLink();
      if (m.putAt > state?.putAt) invited = true; // even if we were away when it was put on
      state = m;
      openIfInvited();
      // Not from a seat that's gone, as after a restart: a new one is on its way.
      if (m.members.some((p) => p.id === me)) call.sync(m.members.map((p) => p.id));
      draw();
      break;
    }
    case 'clock':
      draw();
      break;
    case 'welcome':
      welcome(m);
      break;
    case 'signal':
      call.receive(m.from, m.data);
      break;
    case 'note':
      if (m.by !== me) toast(words.whatHappened(m, me));
      break;
    case 'error':
      refused(m.code);
      break;
  }
}

function welcome({ you, token: mine, ice }) {
  if (me && me !== you) voices.forget(me); // our old seat was gone
  me = you;
  token = mine;
  ready = false;
  call.begin(me, ice);
  voices.listen(me, call.micStream);
  sendAV();
  if (watching) {
    net.send({ t: 'watch', on: true });
    // It may have changed while we were away, and it isn't said twice.
    if (playerStatus) net.send(playerStatus);
  }
  if (entering) comeIn();
}

function refused(code) {
  if (code === 'link') return linkError('That isn’t a Netflix or YouTube video link.');
  if (code === 'already-on') {
    if (watching || !hasExtension) return linkError('That’s already on.');
    clearLink();
    return openMovie();
  }
  backToTheDoor(code === 'full' ? 'The room is full. Six people is the most it can hold.' : 'Type a name so friends know who you are.');
}

// ---- Coming in and leaving ----

$('name').value = memory.get('backrow-name') ?? '';

$('enter').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (entering || me) return;
  entering = true;
  show($('door-problem'), false);
  $('come-in').disabled = true;
  text($('come-in'), 'Connecting your microphone…');
  try {
    await voices.start(); // needs this click
  } catch (err) {
    console.warn('voices: can’t tell who is speaking', err);
  }
  await call.openMic();
  noMic('Your browser didn’t allow the microphone. Allow it for this site, then come in again.');
  // Asked for here: once the movie opens, this tab is behind it.
  if ($('with-camera').checked) await setCamera(true);
  memory.set('backrow-name', $('name').value.trim());
  text($('come-in'), 'Coming in…');
  ready = true; // if the connection is down, we ask as soon as it's back
  net.send({ t: 'enter', name: $('name').value });
});

function comeIn() {
  entering = false;
  show($('door'), false);
  show($('room'), true);
  greet();
  setTimeout(drawSetup, 1200); // time for the extension to answer
  invited = !waitingPut; // that one opens once it's on
  if (waitingPut) net.send({ t: 'put', ...waitingPut });
  waitingPut = null;
  draw();
}

// With the reason. It can happen to someone who was in: their connection
// dropped, and the room filled up before it was back.
function backToTheDoor(why) {
  if (me) {
    toExtension({ t: 'close' });
    faces.close();
    me = null;
    token = '';
    watching = leads = false;
    greet();
    show($('room'), false);
    show($('door'), true);
  }
  entering = ready = false;
  call.end();
  voices.stop();
  $('come-in').disabled = false;
  text($('come-in'), 'Come in');
  text($('door-problem'), why);
  show($('door-problem'), true);
  draw();
}

$('leave').addEventListener('click', () => {
  net.send({ t: 'leave' });
  toExtension({ t: 'close' });
  location.reload();
});
addEventListener('pagehide', () => { if (me) net.send({ t: 'leave' }); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); });

// ---- The extension and the movie tab ----

const toExtension = (m) => window.postMessage({ backrow: 'page', m }, location.origin);
const toMovie = (m) => { if (watching) toExtension(m); };
const toast = (s) => toMovie({ t: 'note', text: s });
// Tells the extension this is a room, and whether we've come in: only then does
// this tab lead the movie.
const greet = () => toExtension({ t: 'hello', in: !!me, watching });

window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || e.data?.backrow !== 'ext') return;
  fromExtension(e.data.m);
});

function fromExtension(m) {
  switch (m.t) {
    case 'installed':
      greet();
      break;
    case 'gone': // removed, turned off or updated; a new one will answer
      hasExtension = leads = false;
      watch(false);
      greet();
      draw();
      if (me) setTimeout(drawSetup, 1200);
      break;
    case 'ext':
      hasExtension = true;
      leads = !!me && m.leads !== false;
      drawSetup();
      if (me && m.movie) watch(true); // we reloaded; the movie didn't
      else if (me && m.was) watch(false); // the extension did, and let go of it
      openIfInvited();
      draw();
      break;
    case 'elsewhere': // they came in from another tab, which leads now
      leads = false;
      watch(false);
      break;
    case 'left':
      watch(false);
      break;
    case 'put':
      if (me && !net.open) {
        problem('The connection to the room is down, so that wasn’t put on. Try again once it’s back.');
        toExtension({ t: 'front' }); // they pressed the button in another tab
      } else if (me) net.send(m);
      else waitingPut = { link: m.link, title: m.title };
      break;
    case 'no-access':
      watch(false);
      problem(`Backrow isn’t allowed on ${words.SERVICES[m.service].name} yet. Open your browser’s extension settings and allow it there.`);
      break;
    case 'movie': // the movie tab is ready to be told what to do
      if (!me || !watching) return;
      sendView();
      sendVoices();
      faces.open(pictures());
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
      changeSettings(m);
      break;
    // What the person did in the player itself goes straight to the room.
    case 'play': case 'pause': case 'jump': case 'ended': case 'moved': case 'status': case 'title': case 'keep':
      if (m.t === 'status') playerStatus = m;
      net.send(m);
      break;
  }
}

function watch(on) {
  if (watching === on) return;
  watching = on;
  playerStatus = null;
  if (!on) faces.close();
  net.send({ t: 'watch', on });
  draw();
}

// Opens the movie tab, or brings it forward.
function openMovie() {
  if (!state?.media) return;
  invited = false;
  if (!leads) greet(); // another of our tabs had the movie; now it's this one's
  toExtension({ t: 'open', service: state.media.service, id: state.media.id });
  watch(true);
}

// The movie opens by itself when we come in, and when a friend puts something
// on. Someone who has closed it since isn't dragged back by the next episode.
function openIfInvited() {
  if (!invited || !leads || !state?.media) return;
  invited = false;
  if (!watching) openMovie();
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
    holdText: words.whoWeWaitFor(state, me),
    settings,
  });
}

function sendVoices() {
  const ids = [...voices.speaking];
  toMovie({ t: 'voice', ids, friend: ids.some((id) => id !== me) });
}

function pictures() {
  const p = new Map();
  for (const m of state?.members ?? []) {
    const track = call.pictureOf(m.id);
    if (track && (m.id === me || m.camera)) p.set(m.id, track);
  }
  return p;
}

// ---- Microphone, camera and sound ----

function sendAV() { net.send({ t: 'av', muted: call.muted, camera: !!call.cameraTrack }); }

function noMic(why) {
  show($('no-mic'), !call.hasMic);
  text($('no-mic-why'), why);
}

function toggleMic() {
  call.setMuted(!call.muted);
  sendAV();
  draw();
}

async function setCamera(on) {
  try {
    await call.setCamera(on);
    problem('');
  } catch {
    problem('Your browser didn’t allow the camera. Allow it for this site, then try again.');
    toast('The camera isn’t allowed. Check the room’s page.');
  }
}

let cameraBusy = false;
async function toggleCamera() {
  if (cameraBusy) return;
  cameraBusy = true;
  await setCamera(!call.cameraTrack);
  cameraBusy = false;
  sendAV();
  draw();
}

function changeSettings(values) {
  change(values);
  call.setVolume(settings.friends);
  drawSettings();
  sendView();
  if ('dip' in values) sendVoices(); // someone may be speaking now
}

$('mic').addEventListener('click', toggleMic);
$('camera').addEventListener('click', toggleCamera);
$('friends-volume').addEventListener('input', (e) => changeSettings({ friends: Number(e.target.value) }));
$('movie-volume').addEventListener('input', (e) => changeSettings({ movie: Number(e.target.value) }));
$('dip').addEventListener('change', (e) => changeSettings({ dip: e.target.checked }));

addEventListener('keydown', (e) => {
  if (!me || e.code !== 'KeyV' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input:not([type=range]):not([type=checkbox])')) return;
  e.preventDefault();
  if (e.shiftKey) toggleCamera();
  else toggleMic();
});

// ---- The movie's controls ----

$('go').addEventListener('click', () => {
  problem('');
  openMovie();
});
$('play').addEventListener('click', () => net.send({ t: state.playing ? 'pause' : 'play' }));
$('keep').addEventListener('click', () => net.send({ t: 'keep' }));

let dragging = false;
$('seek').addEventListener('input', (e) => {
  dragging = true;
  text($('time-now'), words.clock(Number(e.target.value)));
});
$('seek').addEventListener('change', (e) => {
  dragging = false;
  net.send({ t: 'jump', at: Number(e.target.value) });
});

// There are two places for a link: one while nothing is on, one below the movie.
const linkForms = [$('put-first'), $('put-next')];
for (const form of linkForms) {
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    linkError('');
    asked = form.elements.link.value.trim();
    if (asked) net.send({ t: 'put', link: asked });
  });
  form.elements.link.addEventListener('input', () => linkError(''));
}
function linkError(s) {
  for (const form of linkForms) text(form.querySelector('.link-error'), s);
}
// The link has done its job once its title is on. Anything typed since stays.
function clearLink() {
  linkError('');
  for (const form of linkForms) if (form.elements.link.value.trim() === asked) form.reset();
  asked = '';
}

// ---- The room's link and name ----

const roomLink = location.origin + base;

async function copyLink(says) {
  try {
    await navigator.clipboard.writeText(roomLink);
    flash(says, 'Link copied');
  } catch {
    problem('Your browser didn’t allow copying. Copy this page’s address instead.');
  }
}

$('copy-link').addEventListener('click', () => copyLink($('copy-link').querySelector('span')));
$('send-link').addEventListener('click', async () => {
  if (!navigator.share) return copyLink($('send-link'));
  try {
    await navigator.share({ title: state.name || 'Backrow', url: roomLink });
  } catch (e) {
    if (e.name !== 'AbortError') copyLink($('send-link')); // they didn't just close it
  }
});

function editName(on) {
  show($('rename-form'), on);
  show($('room-name'), !on);
  show($('rename'), !on);
  if (!on) return $('rename').focus();
  $('new-name').value = state.name;
  $('new-name').select();
}
$('rename').addEventListener('click', () => editName(true));
$('new-name').addEventListener('keydown', (e) => { if (e.key === 'Escape') editName(false); });
$('rename-form').addEventListener('submit', (e) => {
  e.preventDefault();
  net.send({ t: 'rename', name: $('new-name').value });
  editName(false);
});

// ---- Drawing ----

function position() {
  const p = state.running ? state.position + Math.max(0, Date.now() + net.offset - state.at) / 1000 : state.position;
  return state.media?.duration ? Math.min(p, state.media.duration) : p;
}

function draw() {
  if (!state) return;
  if (me) drawRoom();
  else drawDoor();
  drawTime();
}

function drawDoor() {
  const { media, name } = state;
  text($('who-is-here'), words.whoIsHere(state));
  show($('door-movie'), !!media);
  if (media) {
    text($('door-title'), words.titleOf(media));
    drawPicture($('door-picture'), media);
  }
  show($('door-name-label'), !!name);
  show($('door-name'), !!name);
  text($('door-name'), name);
  text($('door-people'), words.howMany(state));
}

function drawRoom() {
  const { media, name } = state;
  document.title = media?.title ? `${media.title} · Backrow` : 'Backrow';
  show($('nothing-on'), !media);
  show($('on'), !!media);
  show($('put-next'), !!media);
  if (media) drawMovie(media);

  label($('mic'), call.muted ? 'mic-off' : 'mic', call.muted ? 'Unmute' : 'Mute');
  $('mic').disabled = !call.hasMic;
  label($('camera'), call.cameraTrack ? 'camera-off' : 'camera', call.cameraTrack ? 'Turn camera off' : 'Turn camera on');
  text($('room-name'), name);
  text($('rename'), name ? 'Rename' : 'Name this room');
  text($('room-people'), words.howMany(state));
  drawPeople();
  sendView();
}

function drawMovie(media) {
  const { name, icon } = words.SERVICES[media.service];
  text($('title'), words.titleOf(media));
  if ($('service').alt !== name) Object.assign($('service'), { src: icon, alt: name });
  drawPicture($('picture'), media);

  show($('seek-bar'), !!media.duration);
  $('seek').max = media.duration || 1;
  text($('time-end'), words.clock(media.duration));

  // What most likely comes next stands out.
  const canOpen = hasExtension && !watching;
  $('go').disabled = !hasExtension;
  $('go').classList.toggle('btn-primary', canOpen);
  text($('play'), state.playing ? 'Pause' : 'Play');
  $('play').disabled = !state.members.some((p) => p.watching);
  $('play').classList.toggle('btn-primary', !canOpen);

  const waiting = words.whoWeWaitFor(state, me);
  text($('hold-text'), waiting);
  show($('hold'), !!waiting);
}

function drawPicture(img, media) {
  picture(img, media.picture ? `${base}/picture/${media.id}` : '', words.SERVICES[media.service].icon);
}

function drawTime() {
  if (!state?.media) return;
  const at = position();
  if (!me) return text($('door-status'), words.whereItIs(state, at));
  text($('status'), words.status(state, at, me));
  if (dragging) return;
  slide($('seek'), at);
  $('seek').setAttribute('aria-valuetext', words.clock(at));
  text($('time-now'), words.clock(at));
}
setInterval(drawTime, 500);

function drawPeople() {
  if (!me || !state) return;
  people.draw(state, me);
  people.speaking(voices.speaking);
  faces.update(pictures());
}

function drawSettings() {
  slide($('friends-volume'), settings.friends);
  slide($('movie-volume'), settings.movie ?? 1);
  $('dip').checked = settings.dip;
}

function drawSetup() { show($('setup'), !hasExtension); }

function problem(s) {
  text($('problem'), s);
  show($('problem'), !!s);
}

prepareSetup(base);
drawSettings();
greet();
