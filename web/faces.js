// Hands everyone's picture to the movie tab, over a connection between the two
// tabs that never leaves this computer. This end always makes the offer.
export class Faces {
  #pc = null;
  #gen = 0;
  #senders = new Map(); // member id -> RTCRtpSender
  #busy = false;
  #again = false;
  #pictures = new Map();

  constructor(send) { this.send = send; }

  // The movie tab opened or reloaded: start over with it.
  open(pictures) {
    this.close();
    this.#gen = Date.now();
    const pc = new RTCPeerConnection();
    const gen = this.#gen;
    pc.onicecandidate = ({ candidate }) => { if (candidate) this.send({ t: 'faces', gen, candidate: candidate.toJSON() }); };
    // Changing networks can take away the address the two tabs were using.
    pc.onconnectionstatechange = () => { if (pc === this.#pc && pc.connectionState === 'failed') this.open(this.#pictures); };
    pc.onsignalingstatechange = () => { if (pc.signalingState === 'stable' && this.#again) this.#offer(); };
    this.#pc = pc;
    this.update(pictures);
  }

  // pictures: member id -> camera track
  update(pictures) {
    this.#pictures = pictures;
    if (!this.#pc) return;
    let changed = false;
    for (const [id, sender] of this.#senders) {
      if (pictures.get(id) === sender.track) continue;
      this.#pc.removeTrack(sender);
      this.#senders.delete(id);
      changed = true;
    }
    for (const [id, track] of pictures) {
      if (this.#senders.has(id)) continue;
      this.#senders.set(id, this.#pc.addTrack(track));
      changed = true;
    }
    if (changed) this.#offer();
  }

  async #offer() {
    const pc = this.#pc;
    if (this.#busy || pc.signalingState !== 'stable') {
      this.#again = true;
      return;
    }
    this.#busy = true;
    this.#again = false;
    try {
      await pc.setLocalDescription();
      const who = {};
      for (const [id, sender] of this.#senders) {
        const mid = pc.getTransceivers().find((t) => t.sender === sender)?.mid;
        if (mid != null) who[id] = mid;
      }
      this.send({ t: 'faces', gen: this.#gen, offer: { type: 'offer', sdp: pc.localDescription.sdp }, who });
    } catch (e) {
      console.warn('faces: offer failed', e);
    } finally {
      this.#busy = false;
    }
  }

  async receive(m) {
    if (!this.#pc || m.gen !== this.#gen) return;
    try {
      if (m.answer) await this.#pc.setRemoteDescription(m.answer);
      else if (m.candidate) await this.#pc.addIceCandidate(m.candidate);
    } catch (e) {
      console.warn('faces: the movie tab’s answer failed', e);
    }
  }

  close() {
    this.#pc?.close();
    this.#pc = null;
    this.#senders.clear();
    this.#busy = this.#again = false;
  }
}
