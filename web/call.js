// The routes a description has in it: those found by the time it was sent.
function routesIn({ sdp }) {
  return sdp.split(/^(?=m=)/m).slice(1).flatMap((part) => {
    const sdpMid = /^a=mid:(\S+)/m.exec(part)?.[1];
    return [...part.matchAll(/^a=(candidate:.*?)\r?$/gm)].map(([, candidate]) => ({ candidate, sdpMid }));
  });
}

// The call: one direct, encrypted connection to each friend. The server only
// passes along the notes that set them up.
export class Call {
  #peers = new Map(); // member id -> { pc, audio, video, ... }
  #mic = null;
  #camera = null;
  #ice = [];
  #volume = 1;
  #lost = false; // the microphone was unplugged, and nothing has taken its place
  #over = true; // not on a call
  me = '';
  muted = false;

  // signal(to, data) sends a note to a friend. onChange runs when a picture
  // comes or goes. onVoice(id, stream) runs when a friend's sound arrives, and
  // with null when it's gone. onDevice runs when a microphone or camera goes, or
  // comes back, by itself.
  constructor({ signal, onChange, onVoice, onDevice }) {
    Object.assign(this, { signal, onChange, onVoice, onDevice });
    navigator.mediaDevices?.addEventListener('devicechange', () => { if (this.#lost) this.#replaceMic(); });
  }

  get hasMic() { return !!this.#mic; }
  get micStream() { return this.#mic && new MediaStream([this.#mic]); }
  get cameraTrack() { return this.#camera; }

  async openMic() {
    this.#over = false;
    if (!(await this.#findMic())) this.muted = true; // they can still listen
    return this.hasMic;
  }

  async #findMic() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const mic = s.getAudioTracks()[0];
      if (this.#over) { mic.stop(); return false; } // left while the browser was asking
      mic.enabled = !this.muted;
      mic.onended = () => this.#replaceMic(); // unplugged
      this.#mic = mic;
      return true;
    } catch {
      return false;
    }
  }

  // Goes on with another microphone if there is one, and otherwise when there is.
  #replacing = false;
  async #replaceMic() {
    if (this.#over || this.#replacing) return;
    this.#replacing = true;
    this.#mic = null;
    const found = await this.#findMic();
    this.#replacing = false;
    if (this.#over || (!found && this.#lost)) return;
    if (found) {
      if (this.#lost) this.setMuted(this.#wasMuted);
      for (const p of this.#peers.values()) p.mic?.replaceTrack(this.#mic).catch(() => {});
    } else {
      this.#wasMuted = this.muted;
      this.muted = true;
    }
    this.#lost = !found;
    this.onDevice();
  }
  #wasMuted = false;

  setMuted(on) {
    this.muted = on || !this.#mic;
    if (this.#mic) this.#mic.enabled = !this.muted;
  }

  async setCamera(on) {
    if (on === !!this.#camera) return;
    if (on) {
      const s = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 24, max: 30 }, facingMode: 'user' },
      });
      this.#camera = s.getVideoTracks()[0];
      this.#camera.onended = () => { this.setCamera(false).then(() => this.onDevice()); }; // unplugged
    } else {
      this.#camera.stop();
      this.#camera = null;
    }
    for (const p of this.#peers.values()) this.#sendCamera(p);
    this.onChange();
  }

  setVolume(v) {
    this.#volume = v;
    for (const p of this.#peers.values()) p.audio.volume = v;
  }

  begin(me, ice) {
    if (this.me !== me) this.#dropAll(); // a new seat: friends see us as new too
    this.me = me;
    this.#ice = ice;
  }

  // sync makes sure there's a connection to each of these friends and no others.
  sync(ids) {
    for (const id of this.#peers.keys()) if (!ids.includes(id)) this.#drop(id);
    for (const id of ids) if (id !== this.me && !this.#peers.has(id)) this.#add(id);
  }

  #add(id) {
    const pc = new RTCPeerConnection({ iceServers: this.#ice });
    const p = { id, pc, audio: new Audio(), video: null, mic: null, sender: null, polite: this.me < id, offering: false, answered: false, ignoring: false, begun: false, asked: '', heard: '', replied: false };
    p.audio.autoplay = true;
    p.audio.volume = this.#volume;
    this.#peers.set(id, p);

    // Later on both ends may offer at once, and the polite one gives way. The
    // first offer always comes from the other one, though: Chrome never looks
    // for a route if its very first offer is withdrawn.
    pc.onnegotiationneeded = async () => {
      try {
        p.offering = true;
        const n = p.asked = crypto.randomUUID();
        await pc.setLocalDescription();
        this.signal(id, { description: pc.localDescription, n });
      } catch (e) {
        console.warn('call: offer failed', e);
      } finally {
        p.offering = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => { if (candidate) this.signal(id, { candidate }); };
    pc.onconnectionstatechange = () => {
      this.onChange();
    };
    pc.ontrack = ({ track }) => {
      if (track.kind === 'audio') {
        const s = new MediaStream([track]);
        p.audio.srcObject = s;
        p.audio.play().catch(() => {});
        this.onVoice(id, s);
      } else {
        this.#picture(p, track);
      }
      this.onChange();
    };

    if (!p.polite) this.#begin(p);
    p.retry = setInterval(() => this.#retry(p), 8000);
  }

  #begin(p) {
    p.begun = true;
    // With no microphone there's still a place for one, in case it turns up.
    if (this.#mic) p.mic = p.pc.addTrack(this.#mic, new MediaStream([this.#mic]));
    else if (!p.polite) p.mic = p.pc.addTransceiver('audio', { direction: this.#lost ? 'sendrecv' : 'recvonly' }).sender;
    else if (this.#lost) p.mic = this.#place(p.pc);
    this.#sendCamera(p);
  }

  // Notes can get lost while someone reconnects, and networks change under a
  // call. An offer nobody answered goes out again even when the call is up:
  // until it's settled, no camera gets through from either end.
  #retry({ id, pc, polite, asked }) {
    if (pc.signalingState === 'have-local-offer') this.signal(id, { description: pc.localDescription, n: asked });
    else if (!polite && pc.connectionState !== 'connected') pc.restartIce();
  }

  // The answering end's side of the audio the other end offered.
  #place(pc) {
    const t = pc.getTransceivers().find((x) => x.receiver.track.kind === 'audio');
    if (t) t.direction = 'sendrecv';
    return t?.sender ?? null;
  }

  #sendCamera(p) {
    if (!p.begun) return; // it goes along with the first answer
    if (this.#camera) {
      p.sender = p.pc.addTrack(this.#camera);
      const params = p.sender.getParameters();
      if (params.encodings?.length) {
        params.encodings[0].maxBitrate = 350_000; // faces are small, the movie needs the bandwidth
        p.sender.setParameters(params).catch(() => {});
      }
    } else if (p.sender) {
      p.pc.removeTrack(p.sender);
      p.sender = null;
    }
  }

  // Every offer has a name of its own, and its answer carries it. One that was
  // only slow to be answered may arrive twice, and must get the same answer: a
  // new one could hold a camera the other end, already settled, would never see.
  async receive(from, { description, candidate, n }) {
    const p = this.#peers.get(from);
    if (!p) return;
    const { pc } = p;
    try {
      if (description) {
        // An answer still being taken in is as good as settled.
        const clash = description.type === 'offer' && (p.offering || (pc.signalingState !== 'stable' && !p.answered));
        p.ignoring = !p.polite && clash;
        if (p.ignoring) return;
        if (description.type === 'offer') {
          if (n && n === p.heard) {
            // The routes sent since, theirs and ours, may be what got lost.
            if (p.replied) this.signal(from, { description: pc.currentLocalDescription, n });
            for (const c of routesIn(description)) await pc.addIceCandidate(c);
            return;
          }
          p.heard = n;
          p.replied = false;
        } else if (n && (n !== p.asked || p.answered || pc.signalingState !== 'have-local-offer')) {
          return;
        }
        p.answered = description.type === 'answer';
        try {
          await pc.setRemoteDescription(description);
        } finally {
          p.answered = false;
        }
        if (description.type === 'offer') {
          if (!p.begun) this.#begin(p);
          await pc.setLocalDescription();
          p.replied = true;
          this.signal(from, { description: pc.localDescription, n });
        }
        // Chrome doesn't announce their camera if ours was added while their
        // offer was being taken in, so look for it as well.
        const t = pc.getTransceivers().find((x) => x.receiver.track.kind === 'video' && /recv/.test(x.currentDirection));
        if (t && t.receiver.track !== p.video) {
          this.#picture(p, t.receiver.track);
          this.onChange();
        }
      } else if (candidate) {
        await pc.addIceCandidate(candidate).catch((e) => { if (!p.ignoring) throw e; });
      }
    } catch (e) {
      if (description?.type === 'offer') p.heard = ''; // take it in when it comes again
      console.warn('call: note from a friend failed', e);
    }
  }

  #picture(p, track) {
    p.video = track;
    track.onmute = track.onunmute = () => this.onChange();
  }

  // pictureOf is the camera track to show for someone, ours included.
  pictureOf(id) {
    if (id === this.me) return this.#camera;
    const t = this.#peers.get(id)?.video;
    return t && t.readyState === 'live' ? t : null;
  }

  connected(id) {
    return id === this.me || this.#peers.get(id)?.pc.connectionState === 'connected';
  }

  #drop(id) {
    const p = this.#peers.get(id);
    this.#peers.delete(id);
    clearInterval(p.retry);
    p.pc.close();
    p.audio.srcObject = null;
    this.onVoice(id, null);
  }
  #dropAll() { for (const id of [...this.#peers.keys()]) this.#drop(id); }

  end() {
    this.#over = true;
    this.#lost = false;
    this.#dropAll();
    this.#mic?.stop();
    this.#camera?.stop();
    this.#mic = this.#camera = null;
  }
}
