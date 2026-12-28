/** Everything on the first page that moves. Without it, or with motion turned off, the page is simply still. */
import QRCode from 'qrcode';
import { toFrames, type FrameType } from '../shared/frames.ts';
import { CutNote, HOUSE } from './engraving.ts';

export const still = matchMedia('(prefers-reduced-motion: reduce)');
const wide = matchMedia('(min-width: 60rem) and (min-height: 38rem)');
const clamp = (n: number) => Math.min(1, Math.max(0, n));
export const ease = (n: number) => 1 - (1 - n) ** 4;

/** Runs `step` with 0 to 1 over `ms`. */
export function animate(ms: number, step: (at: number) => void): Promise<void> {
  if (still.matches) {
    step(1);
    return Promise.resolve();
  }
  return new Promise((done) => {
    const start = performance.now();
    const next = (now: number) => {
      const at = clamp((now - start) / ms);
      step(at);
      if (at < 1) requestAnimationFrame(next);
      else done();
    };
    requestAnimationFrame(next);
  });
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The opening: two halves arrive out of step, meet, and are signed. They part again as you scroll away. */
export function hero() {
  const root = document.querySelector<HTMLElement>('.hero-note')!;
  const note = new CutNote(root);
  const [what, now] = document.querySelectorAll<HTMLElement>('#live b, #live span');
  /** Writes along the bottom of the card. Words that shimmer are still going on. */
  const say = (done: string, next: string, busy = false) => {
    what!.textContent = done;
    now!.textContent = next;
    now!.classList.toggle('busy', busy);
  };
  if (!still.matches) say('Read BD-2041', 'Waiting for your phone', true);
  let arrival = still.matches ? 0 : 1;
  let turn = 0;
  let seen = true;
  let last = 0;
  const paint = () => {
    const apart = still.matches ? 0 : Math.max(arrival, clamp(scrollY / (innerHeight * 0.9)));
    note.apart(apart);
    note.set([{ weave: HOUSE, slip: 0 }, { weave: HOUSE, slip: apart * 0.35 }], turn);
  };
  new IntersectionObserver(([entry]) => (seen = entry!.isIntersecting)).observe(root);
  paint();
  const drift = (now: number) => {
    // Thirty frames a second is plenty for something this slow.
    if (seen && now - last > 32) {
      turn += Math.min(now - last, 100) * 0.00009;
      last = now;
      paint();
    }
    if (!still.matches) requestAnimationFrame(drift);
  };
  requestAnimationFrame(drift);
  setTimeout(() => {
    void animate(1700, (at) => {
      arrival = 1 - ease(at);
    }).then(async () => {
      root.classList.add('signed');
      if (still.matches) return;
      await wait(1500);
      say('Paid 4.50 USDC', 'Settled on Stellar');
    });
  }, still.matches ? 0 : 500);
}

/** Scrolling down carries one bill sideways through the four places it visits. */
export function journey() {
  const section = document.querySelector<HTMLElement>('.journey')!;
  const track = section.querySelector<HTMLElement>('.track')!;
  const stops = [...track.children] as HTMLElement[];
  const steps = [...section.querySelectorAll<HTMLAnchorElement>('.rail a')];
  const go = (index: number) => {
    const room = section.offsetHeight - innerHeight;
    scrollTo({ top: section.offsetTop + (room * index) / (stops.length - 1), behavior: 'smooth' });
  };
  const paint = () => {
    const sideways = section.classList.contains('sideways');
    if (!sideways) return;
    const at = clamp((scrollY - section.offsetTop) / (section.offsetHeight - innerHeight)) * (stops.length - 1);
    // Each stop holds still for a while, so there is time to read it.
    const whole = Math.floor(at);
    const part = clamp((at - whole - 0.22) / 0.56);
    const place = whole + part * part * (3 - 2 * part);
    track.style.transform = `translate3d(${-place * innerWidth}px,0,0)`;
    section.style.setProperty('--at', String(place / (stops.length - 1)));
    const now = Math.round(place);
    steps.forEach((step, i) => (i === now ? step.setAttribute('aria-current', 'step') : step.removeAttribute('aria-current')));
    const arrived = scrollY > section.offsetTop - innerHeight * 0.3;
    stops.forEach((stop, i) => arrived && Math.abs(place - i) < 0.45 && stop.classList.add('seen'));
  };
  const arrange = () => {
    section.classList.toggle('sideways', wide.matches && !still.matches);
    track.style.transform = '';
    paint();
  };
  steps.forEach((step, i) =>
    step.addEventListener('click', (event) => {
      event.preventDefault();
      go(i);
    }),
  );
  // Tabbing to a link in another stop brings that stop into view.
  stops.forEach((stop, i) =>
    stop.addEventListener('focusin', () => {
      if (section.classList.contains('sideways') && Math.abs(stop.getBoundingClientRect().left) > innerWidth / 2) go(i);
    }),
  );
  addEventListener('scroll', paint, { passive: true });
  addEventListener('resize', arrange);
  wide.addEventListener('change', arrange);
  still.addEventListener('change', arrange);
  arrange();
}

/** Marks things as seen the first time they come into view. */
export function reveal() {
  const watch = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        // Going sideways, the journey decides for itself when a stop has been reached.
        if (!isIntersecting || target.closest('.sideways')) continue;
        target.classList.add('seen');
        watch.unobserve(target);
      }
    },
    { threshold: 0.35 },
  );
  document.querySelectorAll('.reveal').forEach((element) => watch.observe(element));
}

/** Shows bytes exactly as the desk and the phone show them to each other. */
export function code(canvas: HTMLCanvasElement, type: FrameType, bytes: Uint8Array) {
  const frames = toFrames(type, bytes);
  let at = 0;
  let seen = false;
  const draw = () => {
    void QRCode.toCanvas(canvas, frames[at++ % frames.length]!, { errorCorrectionLevel: 'L', margin: 3, scale: 6 });
  };
  draw();
  new IntersectionObserver(([entry]) => (seen = entry!.isIntersecting)).observe(canvas);
  if (frames.length > 1) setInterval(() => seen && !still.matches && draw(), 220);
  return frames.length;
}
