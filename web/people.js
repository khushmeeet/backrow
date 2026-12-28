// Everyone in the room, one bubble each.
import { $, show, text } from './ui.js';

export class People {
  #bubbles = new Map(); // member id -> its elements

  constructor(call) { this.call = call; }

  draw({ members, media }, me) {
    for (const [id, b] of this.#bubbles) {
      if (!members.some((p) => p.id === id)) { b.li.remove(); this.#bubbles.delete(id); }
    }
    for (const p of members) this.#drawOne(p, p.id === me, media);
    show($('empty-seat'), members.length === 1);
  }

  #drawOne(p, mine, media) {
    const b = this.#bubbles.get(p.id) ?? this.#add(p.id);
    const track = mine || p.camera ? this.call.pictureOf(p.id) : null;
    if ((b.video.srcObject?.getVideoTracks()[0] ?? null) !== track) {
      b.video.srcObject = track && new MediaStream([track]);
      if (track) b.video.play().catch(() => {});
    }
    show(b.video, !!track);
    show(b.off, !track);
    show(b.muted, p.muted);
    text(b.name, mine ? `${p.name} (you)` : p.name);
    b.name.title = p.name; // long ones are cut short
    text(b.note, !p.here ? 'Reconnecting…'
      : !this.call.connected(p.id) ? 'Connecting…'
        : media && !p.watching ? 'Not watching' : '');
    b.li.classList.toggle('me', mine);
    b.li.classList.toggle('away', !p.here);
  }

  #add(id) {
    const li = $('person').content.firstElementChild.cloneNode(true);
    const [off, video, name, speaks, muted, note] = ['.cam .icon', 'video', '.name', '.speaks', '.muted', '.note'].map((s) => li.querySelector(s));
    video.muted = true;
    show(speaks, false);
    const b = { li, off, video, name, speaks, muted, note };
    this.#bubbles.set(id, b);
    $('empty-seat').before(li);
    return b;
  }

  // ids: a Set of who is speaking right now
  speaking(ids) {
    for (const [id, b] of this.#bubbles) {
      b.li.classList.toggle('speaking', ids.has(id));
      show(b.speaks, ids.has(id));
    }
  }
}
