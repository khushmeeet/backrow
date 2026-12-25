// The call: one direct, encrypted connection to each friend. The server only
// passes along the notes that set them up.
export class Call {
  #peers = new Map(); // member id -> { pc, audio, video, ... }
  #mic = null;
  #camera = null;
  #ice = [];
  #volume = 1;
  me = '';
  muted = false;

  // signal(to, data) sends a note to a friend. onChange runs when a picture
  // comes or goes. onVoice(id, stream) runs when a friend's sound arrives, and
  // with null when it's gone.
  constructor({ signal, onChange, onVoice }) {
    Object.assign(this, { signal, onChange, onVoice });
  }

  get hasMic() { return !!this.#mic; }
  get micStream() { return this.#mic && new MediaStream([this.#mic]); }
  get cameraTrack() { return this.#camera; }

  async openMic() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.#mic = s.getAudioTracks()[0];
      this.#mic.enabled = !this.muted;
      return true;
    } catch {
      this.muted = true; // they can still listen
      return false;
    }
  }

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
      this.#camera.onended = () => { this.setCamera(false).then(this.onChange); }; // unplugged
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
    const p = { id, pc, audio: new Audio(), video: null, sender: null, polite: this.me < id, offering: false, ignoring: false, begun: false };
    p.audio.autoplay = true;
    p.audio.volume = this.#volume;
    this.#peers.set(id, p);

    // Later on both ends may offer at once, and the polite one gives way. The
    // first offer always comes from the other one, though: Chrome never looks
    // for a route if its very first offer is withdrawn.
    pc.onnegotiationneeded = async () => {
      try {
        p.offering = true;
        await pc.setLocalDescription();
        this.signal(id, { description: pc.localDescription });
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
        p.video = track;
        track.onmute = track.onunmute = () => this.onChange();
      }
      this.onChange();
    };

    if (!p.polite) this.#begin(p);
    p.retry = setInterval(() => this.#retry(p), 8000);
  }

  #begin(p) {
    p.begun = true;
    if (this.#mic) p.pc.addTrack(this.#mic, new MediaStream([this.#mic]));
    else if (!p.polite) p.pc.addTransceiver('audio', { direction: 'recvonly' });
    this.#sendCamera(p);
  }

  // Notes can get lost while someone reconnects, and networks change under a
  // call. One end keeps trying until it's through.
  #retry({ id, pc, polite }) {
    if (polite || pc.connectionState === 'connected') return;
    if (pc.signalingState === 'have-local-offer') this.signal(id, { description: pc.localDescription });
    else pc.restartIce();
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

  async receive(from, { description, candidate }) {
    const p = this.#peers.get(from);
    if (!p) return;
    const { pc } = p;
    try {
      if (description) {
        const clash = description.type === 'offer' && (p.offering || pc.signalingState !== 'stable');
        p.ignoring = !p.polite && clash;
        if (p.ignoring) return;
        await pc.setRemoteDescription(description);
        if (description.type === 'offer') {
          if (!p.begun) this.#begin(p);
          await pc.setLocalDescription();
          this.signal(from, { description: pc.localDescription });
        }
      } else if (candidate) {
        await pc.addIceCandidate(candidate).catch((e) => { if (!p.ignoring) throw e; });
      }
    } catch (e) {
      console.warn('call: note from a friend failed', e);
    }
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
    this.#dropAll();
    this.#mic?.stop();
    this.#camera?.stop();
    this.#mic = this.#camera = null;
  }
}
