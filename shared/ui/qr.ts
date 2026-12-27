import jsqr from 'jsqr';
import QRCode from 'qrcode';
import { FrameCollector, toFrames, type FrameType } from '../frames.ts';
import { h } from './dom.ts';

const FRAME_MS = 220;

/** Shows bytes as a QR code, or as a loop of them when one isn't enough. */
export function qrPlayer(type: FrameType, bytes: Uint8Array): { element: HTMLElement; stop: () => void } {
  const frames = toFrames(type, bytes);
  const canvas = h('canvas', { class: 'qr', role: 'img', 'aria-label': 'Code to scan' });
  let at = 0;
  const draw = () => {
    void QRCode.toCanvas(canvas, frames[at % frames.length]!, { errorCorrectionLevel: 'L', margin: 3, scale: 6 });
    at++;
  };
  draw();
  const timer = frames.length > 1 ? setInterval(draw, FRAME_MS) : undefined;

  const copy = h('button', { type: 'button', class: 'quiet' }, 'Copy as text instead');
  copy.onclick = async () => {
    await navigator.clipboard.writeText(frames.join('\n'));
    copy.textContent = 'Copied';
  };
  return {
    element: h('div', { class: 'qr-box' }, canvas, copy),
    stop: () => clearInterval(timer),
  };
}

/** Watches the camera until every frame has been seen, or takes pasted text. */
export function qrScanner(
  type: FrameType,
  onBytes: (bytes: Uint8Array<ArrayBuffer>) => void,
): { element: HTMLElement; stop: () => void } {
  const collector = new FrameCollector(type);
  const video = h('video', { playsinline: true, muted: true });
  video.muted = true; // Browsers only start video by themselves when it is silent.
  const bar = h('div', { class: 'scan-bar' });
  const status = h('p', { class: 'scan-status', role: 'status' }, 'Starting the camera…');
  const paste = h('textarea', { rows: 3, 'aria-label': 'Paste the code as text', placeholder: 'Paste the copied text here' });
  let stream: MediaStream | undefined;
  let stopped = false;

  const stop = () => {
    stopped = true;
    for (const track of stream?.getTracks() ?? []) track.stop();
  };
  const finish = (bytes: Uint8Array<ArrayBuffer> | null) => {
    bar.style.width = `${collector.progress * 100}%`;
    if (!bytes || stopped) return;
    stop();
    onBytes(bytes);
  };
  paste.oninput = () => finish(collector.addAll(paste.value));

  const byText = h('details', {}, h('summary', {}, 'No camera?'), paste);
  const element = h(
    'div',
    { class: 'scanner' },
    h('div', { class: 'scan-view' }, video, h('div', { class: 'scan-track' }, bar)),
    status,
    byText,
  );

  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 } },
      });
      if (stopped) return stop();
      video.srcObject = stream;
      await video.play();
      status.textContent = 'Point the camera at the code and hold still.';
      watch(video, () => stopped, (text) => finish(collector.add(text)));
    } catch (error) {
      console.warn('Camera:', error);
      video.hidden = true;
      status.textContent = 'The camera isn’t available. Allow it in your browser settings, or paste the code as text.';
      byText.open = true;
    }
  })();
  return { element, stop };
}

function watch(video: HTMLVideoElement, isStopped: () => boolean, onText: (text: string) => void) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const look = () => {
    if (isStopped()) return;
    if (video.videoWidth > 0) {
      const scale = Math.min(1, 900 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = video.videoWidth * scale;
      canvas.height = video.videoHeight * scale;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
      const found = jsqr.default(data, width, height, { inversionAttempts: 'dontInvert' });
      if (found) onText(found.data);
    }
    setTimeout(look, 60);
  };
  look();
}
