// Builds the server, a relay and the media the stand-ins play. Needs Go, ffmpeg
// and openssl.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

export default function setup() {
  mkdirSync('test/.tmp', { recursive: true });
  execFileSync('go', ['build', '-o', 'test/.tmp/backrow', '.'], { stdio: 'inherit' });
  execFileSync('go', ['build', '-o', '../.tmp/relay', '.'], { cwd: 'test/relay', stdio: 'inherit' });
  if (!existsSync('test/.tmp/audio.webm')) {
    // Ten minutes with a keyframe every second, small enough to load at once.
    // Sound and picture are apart, as both sites keep them.
    const make = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', ...args], { stdio: 'inherit' });
    make('testsrc=size=320x180:rate=5:duration=600', '-c:v', 'libvpx', '-b:v', '20k', '-g', '5',
      '-deadline', 'realtime', '-cpu-used', '8', 'test/.tmp/video.webm');
    make('sine=frequency=220:duration=600', '-c:a', 'libopus', '-b:a', '8k', 'test/.tmp/audio.webm');
  }
  if (!existsSync('test/.tmp/cert.pem')) {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650', '-subj', '/CN=standin',
      '-keyout', 'test/.tmp/key.pem', '-out', 'test/.tmp/cert.pem'], { stdio: 'ignore' });
  }
  writeFileSync('test/.tmp/silence.wav', wav(() => 0));
  // Speech-shaped noise: syllables four times a second, two seconds in eight.
  let v = 0;
  writeFileSync('test/.tmp/talking.wav', wav((t) => {
    if (t % 8 > 2) return 0;
    const buzz = [1, 2, 3, 4, 5, 6, 8, 10].reduce((s, h) => s + Math.sin(2 * Math.PI * 140 * h * t + Math.sin(t * 9) * h) / h, 0);
    v = v * 0.7 + (Math.random() - 0.5) * 0.3;
    return (buzz * 0.25 + v) * Math.max(0, Math.sin(2 * Math.PI * 4 * t)) * 0.7;
  }));
}

function wav(f, seconds = 16, rate = 48000) {
  const n = seconds * rate;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, f(i / rate))) * 32000), 44 + i * 2);
  return b;
}
