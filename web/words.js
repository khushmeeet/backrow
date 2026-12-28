// How the page puts things: who's here, what's on, and who did what.
const list = new Intl.ListFormat('en', { type: 'conjunction' });
const are = (names) => `${list.format(names)} ${names.length > 1 ? 'are' : 'is'}`;

export const SERVICES = {
  netflix: { name: 'Netflix', icon: '/static/netflix.svg', untitled: 'A Netflix title' },
  youtube: { name: 'YouTube', icon: '/static/youtube.svg', untitled: 'A YouTube video' },
};

export const titleOf = (media) => media.title || SERVICES[media.service].untitled;

export function clock(s) {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

export function whoIsHere({ members, space }) {
  if (!space) return 'The room is full right now.';
  if (!members.length) return 'Nobody’s here yet. Come in and get comfortable.';
  return `${are(members.map((p) => p.name))} here.`;
}

export const howMany = ({ members, space }) => `${members.length} here, ${space ? `space for ${space} more` : 'no space for more'}`;

// Where the movie is, for someone at the door.
export function whereItIs({ playing }, position) {
  if (!playing && position < 1) return 'Ready to start';
  return `${playing ? 'Playing' : 'Paused'} at ${clock(position)}`;
}

// What someone did to the movie. `me` is the reader, who is "you".
export function whatHappened({ by, name, what, at }, me) {
  const who = by === me ? 'You' : name;
  return {
    play: `${who} pressed play`,
    pause: `${who} paused it`,
    jump: `${who} went to ${clock(at)}`,
    put: `${who} put this on`,
    pick: `${who} put this on`,
    next: 'The next episode is on',
  }[what] ?? '';
}

// The line under the title: why the movie is as it is, and who's watching if
// the reader isn't.
export function status({ playing, last, members }, position, me) {
  const still = position < 1 ? 'Ready to start' : 'Paused';
  const why = `${last ? whatHappened(last, me) : playing ? 'Playing' : still}.`;
  const watching = members.filter((p) => p.watching).map((p) => p.name);
  if (!watching.length || members.some((p) => p.id === me && p.watching)) return why;
  return `${why} ${are(watching)} watching.`;
}

export function whoWeWaitFor({ holds }, me) {
  if (!holds.length) return '';
  const mine = holds.find((h) => h.id === me);
  if (mine) return mine.why === 'ad' ? 'Everyone’s waiting for your ad to finish' : 'Everyone’s waiting while yours loads';
  const why = holds.every((h) => h.why === 'ad') ? ', who got an ad' : ' to load';
  return `Waiting for ${list.format(holds.map((h) => h.name))}${why}`;
}
