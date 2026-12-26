// The connection to the Backrow server: reconnects by itself, and keeps an
// estimate of the server's clock so everyone means the same moment.
export class Net {
  #ws = null;
  #samples = [];
  #retry = 0;
  #closed = false;
  offset = 0; // server clock minus ours, ms
  open = false;

  constructor({ onMessage, onOpen, onClose }) {
    Object.assign(this, { onMessage, onOpen, onClose });
    this.#connect();
    setInterval(() => this.#askTime(), 30000);
  }

  #connect() {
    const url = `${location.origin.replace(/^http/, 'ws')}${location.pathname.replace(/\/$/, '')}/ws`;
    const ws = new WebSocket(url);
    this.#ws = ws;
    ws.onopen = () => {
      this.#retry = 0;
      this.open = true;
      this.#samples = [];
      for (let i = 0; i < 5; i++) setTimeout(() => this.#askTime(), i * 150);
      this.onOpen();
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'time') this.#tellTime(m);
      else this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.open = false;
      this.onClose();
      if (!this.#closed) setTimeout(() => this.#connect(), Math.min(5000, 300 * 2 ** this.#retry++));
    };
  }

  #askTime() { this.send({ t: 'time', c: Date.now() }); }

  // The quickest round trip of the last few is the one least bent by the network.
  #tellTime({ c, s }) {
    const now = Date.now();
    this.#samples.push({ trip: now - c, offset: s - (c + now) / 2 });
    if (this.#samples.length > 8) this.#samples.shift();
    const best = this.#samples.reduce((a, b) => (b.trip < a.trip ? b : a)).offset;
    if (Math.abs(best - this.offset) > 5) {
      this.offset = best;
      this.onMessage({ t: 'clock' });
    }
  }

  send(m) {
    if (this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(JSON.stringify(m));
  }

  close() {
    this.#closed = true;
    this.#ws.close();
  }
}
