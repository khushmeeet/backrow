// Decides when someone is speaking. It runs on the audio thread because the
// room is usually a background tab during a movie, where ordinary timers are
// slowed to once a second, far too late for the volume dip.
class Voice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.power = 0;
    this.count = 0;
    this.floor = 0.004; // the room's own hum, learned as we go
    this.loud = 0;
    this.quiet = 0;
    this.on = false;
  }

  process([input]) {
    const samples = input[0];
    const n = samples?.length ?? 128;
    if (samples) for (let i = 0; i < n; i++) this.power += samples[i] * samples[i];
    this.count += n;
    if (this.count < sampleRate / 50) return true; // look 50 times a second

    const level = Math.sqrt(this.power / this.count);
    this.power = this.count = 0;
    this.floor = level < this.floor ? level * 0.3 + this.floor * 0.7 : Math.min(0.02, this.floor * 1.002 + 1e-7);

    if (level > Math.max(0.012, this.floor * 3)) {
      this.loud++;
      this.quiet = 0;
    } else {
      this.loud = 0;
      this.quiet++;
    }
    // 60 ms of sound to begin, so a click doesn't count; 700 ms of quiet to
    // end, so the gaps between words don't.
    const on = this.on ? this.quiet < 35 : this.loud >= 3;
    if (on !== this.on) {
      this.on = on;
      this.port.postMessage(on);
    }
    return true;
  }
}
registerProcessor('voice', Voice);
