// Small helpers for drawing the page. Each leaves alone what's already right,
// so drawing everything again is cheap.
export const $ = (id) => document.getElementById(id);

export function show(el, on) { el.toggleAttribute('hidden', !on); }

export function text(el, s) { if (el.textContent !== s) el.textContent = s; }

// The buttons with an icon keep their words in a span.
export function label(button, icon, s) {
  button.querySelector('use').setAttribute('href', `#icon-${icon}`);
  text(button.querySelector('span'), s);
}

// A slider's filled part has to follow its knob, whoever moves it.
export function slide(input, value) {
  input.value = value;
  fill(input);
}
function fill(input) {
  const { min, max, value } = input;
  input.style.setProperty('--at', `${((value - min) / (max - min || 1)) * 100}%`);
}
document.addEventListener('input', (e) => { if (e.target.matches('.slide')) fill(e.target); });

// Says something in a button's place for a moment.
export function flash(el, s) {
  el.dataset.words ??= el.textContent;
  el.textContent = s;
  clearTimeout(el.timer);
  el.timer = setTimeout(() => { el.textContent = el.dataset.words; }, 2000);
}

// A title's artwork, or its service's icon when there's none to show.
export function picture(img, src, icon) {
  const want = src || icon;
  if (img.dataset.want === want) return;
  img.dataset.want = want;
  const plain = () => { img.classList.add('plain'); img.onerror = null; img.src = icon; };
  if (!src) return plain();
  img.classList.remove('plain');
  img.onerror = plain;
  img.src = src;
}
