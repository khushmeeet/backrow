// What this browser remembers: a name, and how its person likes the sound.
// Remembering is a nicety: some browsers don't let a site keep anything.
export const memory = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* next time they type it again */ } },
};

// movie is null until we know how loud their player is.
export const settings = { friends: 1, movie: null, dip: true, faces: true };
try { Object.assign(settings, JSON.parse(memory.get('backrow-settings'))); } catch { /* not ours */ }

// Takes in the settings among these values, and remembers them.
export function change(values) {
  for (const k of Object.keys(settings)) if (k in values) settings[k] = values[k];
  memory.set('backrow-settings', JSON.stringify(settings));
}
