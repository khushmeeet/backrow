// Who is speaking right now.
export class Voices {
  #ctx = null;
  #ready = null;
  #nodes = new Map(); // id -> { source, node }
  speaking = new Set();

  constructor(onChange) { this.onChange = onChange; }

  // start has to come from a click, or browsers keep the audio clock stopped.
  start() {
    const ctx = this.#ctx = new AudioContext();
    this.#ready = ctx.audioWorklet.addModule('/static/voice-worklet.js');
    ctx.resume();
    // Closing it is a change too, and arrives after stop() has let go of it.
    ctx.onstatechange = () => { if (ctx === this.#ctx && ctx.state !== 'running') ctx.resume(); };
    return this.#ready;
  }

  async listen(id, stream) {
    this.forget(id);
    if (!stream || !this.#ctx) return;
    const entry = {};
    this.#nodes.set(id, entry);
    try { await this.#ready; } catch { return; } // it never loaded; start() said so
    if (this.#nodes.get(id) !== entry) return; // they left meanwhile
    entry.source = this.#ctx.createMediaStreamSource(stream);
    entry.node = new AudioWorkletNode(this.#ctx, 'voice', { outputChannelCount: [1] });
    entry.node.port.onmessage = ({ data: on }) => {
      if (on) this.speaking.add(id);
      else this.speaking.delete(id);
      this.onChange();
    };
    // It outputs silence; being connected is what keeps it running.
    entry.source.connect(entry.node).connect(this.#ctx.destination);
  }

  forget(id) {
    const e = this.#nodes.get(id);
    this.#nodes.delete(id);
    if (e?.node) e.node.port.onmessage = null;
    e?.source?.disconnect();
    e?.node?.disconnect();
    if (this.speaking.delete(id)) this.onChange();
  }

  stop() {
    for (const id of [...this.#nodes.keys()]) this.forget(id);
    this.#ctx?.close();
    this.#ctx = null;
  }
}
