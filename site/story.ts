import QRCode from 'qrcode';
import { toFrames } from '../shared/frames.ts';
import { message, signature } from './proof.ts';
import { rosettePath } from './rosette.ts';

/** What the camera looks at in each step: left, top, width, height. */
const VIEWS = [
  [-30, -30, 780, 530],
  [-30, -30, 780, 530],
  [-20, 340, 760, 620],
  [-30, -60, 1260, 620],
  [910, -50, 312, 600],
  [-30, -60, 1262, 1020],
] as const;

const find = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;

function drawCode(canvas: HTMLCanvasElement, text: string) {
  const { data, size } = QRCode.create(text, { errorCorrectionLevel: 'L' }).modules;
  const edge = 3;
  canvas.width = canvas.height = size + edge * 2;
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.width);
  pen.fillStyle = '#0b1440';
  data.forEach((dark, i) => dark && pen.fillRect((i % size) + edge, Math.floor(i / size) + edge, 1, 1));
}

export function startStory() {
  const story = find<HTMLElement>('.story');
  const scene = find<HTMLElement>('.scene');
  const world = find<HTMLElement>('.world');
  const words = [...story.querySelectorAll<HTMLElement>('ol > li')];
  let step = -1;

  const look = () => {
    const [left, top, width, height] = VIEWS[Math.max(step, 0)]!;
    const scale = Math.min(scene.clientWidth / width, scene.clientHeight / height);
    const x = scene.clientWidth / 2 - (left + width / 2) * scale;
    const y = scene.clientHeight / 2 - (top + height / 2) * scale;
    world.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
  };

  const show = (next: number) => {
    if (next === step) return;
    step = next;
    words.forEach((item, i) => {
      item.classList.toggle('now', i === step);
      item.classList.toggle('past', i < step);
      item.inert = i !== step;
      story.classList.toggle(`at-${i + 1}`, i === step);
      story.classList.toggle(`from-${i + 1}`, i <= step);
    });
    look();
  };

  const stepLength = () => (story.offsetHeight - innerHeight) / words.length;
  const rail = words.map((item, i) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', `Step ${i + 1}: ${item.querySelector('h2')!.textContent}`);
    button.addEventListener('click', () => scrollTo({ top: story.offsetTop + (i + 0.35) * stepLength() }));
    return button;
  });
  find('.rail').append(...rail);

  const follow = () => {
    const passed = (scrollY - story.offsetTop) / stepLength();
    rail.forEach((button, i) => button.style.setProperty('--fill', String(Math.min(1, Math.max(0, passed - i)))));
    // The first step starts just before the section locks into place.
    if (passed < -0.35) return;
    show(Math.min(words.length - 1, Math.max(0, Math.floor(passed))));
  };
  addEventListener('scroll', follow, { passive: true });
  new ResizeObserver(() => {
    look();
    follow();
  }).observe(scene);

  // The request and the signature as the app really shows them: QR codes in a loop.
  for (const canvas of story.querySelectorAll<HTMLCanvasElement>('.request-code')) drawCode(canvas, toFrames('request', message)[0]!);
  const frames = toFrames('signature', signature);
  const code = find<HTMLCanvasElement>('#signature-code');
  let frame = 0;
  drawCode(code, frames[0]!);
  find('#frames').textContent = String(frames.length);
  setInterval(() => {
    if (step !== words.length - 1) return;
    frame = (frame + 1) % frames.length;
    drawCode(code, frames[frame]!);
    find('#frame').textContent = String(frame + 1);
  }, 260);

  find('.dial').innerHTML = `<path d="${rosettePath(26)}" />`;
  story.querySelectorAll<HTMLElement>('.checking li').forEach((item, i) => item.style.setProperty('--i', String(i)));
}
