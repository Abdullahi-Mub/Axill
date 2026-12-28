/**
 * The banknote cut in two. Both halves are drawn from the same place, so their
 * lines join only when the two sides carry the same pattern, turned the same way.
 */
const TAU = Math.PI * 2;

/** The shape of a rosette. Different bytes give a different one. */
export interface Weave {
  petals: number;
  inner: number;
  depth: number;
  lean: number;
}

export const HOUSE: Weave = { petals: 12, inner: 7, depth: 0.2, lean: 1.4 };

export function weaveFrom(bytes: Uint8Array): Weave {
  const [a = 0, b = 0, c = 0, d = 0] = bytes;
  return { petals: 7 + (a % 11), inner: 4 + (b % 7), depth: 0.13 + (c / 255) * 0.13, lean: 0.6 + (d / 255) * 2 };
}

export interface Side {
  weave: Weave;
  /** How far this side's lines are out of step with the other. */
  slip: number;
}

interface Colours {
  waves: string;
  outer: string;
  inner: string;
}

const PAPER: Colours = { waves: '#cfdef9', outer: '#2f7af5', inner: '#0a0a0b' };

export class CutNote {
  #halves: HTMLElement[];
  #canvases: HTMLCanvasElement[];
  #sides: Side[] = [{ weave: HOUSE, slip: 0 }, { weave: HOUSE, slip: 0 }];
  #turn = 0;
  #root: HTMLElement;

  constructor(root: HTMLElement) {
    this.#root = root;
    this.#halves = [...root.querySelectorAll<HTMLElement>('.half')];
    this.#canvases = this.#halves.map((half) => {
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      half.prepend(canvas);
      return canvas;
    });
    new ResizeObserver(() => this.draw()).observe(root);
  }

  set(sides: [Side, Side], turn = this.#turn) {
    this.#sides = sides;
    this.#turn = turn;
    this.draw();
  }

  /** 0 is closed. 1 is as far apart as the layout allows. */
  apart(amount: number) {
    this.#root.style.setProperty('--apart', String(amount));
  }

  draw() {
    const { width, height } = this.#root.getBoundingClientRect();
    const [W, H] = [this.#root.offsetWidth, this.#root.offsetHeight];
    if (!width || !height) return;
    const style = getComputedStyle(this.#root);
    const radius = parseFloat(style.getPropertyValue('--radius')) * Math.min(W, H);
    const middle = parseFloat(style.getPropertyValue('--middle')) * H;
    const scale = Math.min(devicePixelRatio, 2);
    this.#halves.forEach((half, i) => {
      const canvas = this.#canvases[i]!;
      const [w, h] = [Math.round(half.offsetWidth * scale), Math.round(H * scale)];
      if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
      const context = canvas.getContext('2d')!;
      context.setTransform(scale, 0, 0, scale, -half.offsetLeft * scale, 0);
      context.clearRect(0, 0, W, H);
      const { weave, slip } = this.#sides[i]!;
      waves(context, W, H, this.#turn + slip * 9);
      rosette(context, weave, W / 2, middle, radius, this.#turn * 0.25 + slip);
    });
  }
}

function waves(context: CanvasRenderingContext2D, W: number, H: number, turn: number) {
  context.strokeStyle = PAPER.waves;
  context.lineWidth = 0.7;
  context.globalAlpha = 0.6;
  context.beginPath();
  for (let y = -20; y < H + 20; y += 9) {
    for (let x = 0; x <= W; x += 7) {
      const at = y + 9 * Math.sin(x / 42 + y / 26 + turn) + 5 * Math.sin(x / 19 - y / 40 - turn * 0.7);
      if (x) context.lineTo(x, at);
      else context.moveTo(x, at);
    }
  }
  context.stroke();
  context.globalAlpha = 1;
}

function rosette(context: CanvasRenderingContext2D, weave: Weave, x: number, y: number, size: number, turn: number) {
  const disc = context.createRadialGradient(x, y, size * 0.2, x, y, size * 1.12);
  disc.addColorStop(0, '#ffffff');
  disc.addColorStop(0.85, '#ffffff');
  disc.addColorStop(1, '#ffffff00');
  context.fillStyle = disc;
  context.beginPath();
  context.arc(x, y, size * 1.12, 0, TAU);
  context.fill();
  ring(context, x, y, size * 0.8, weave.depth, weave.petals, 18, weave.lean, turn, PAPER.outer);
  ring(context, x, y, size * 0.5, weave.depth * 0.8, weave.inner * 2, 12, -weave.lean, -turn, PAPER.inner);
  ring(context, x, y, size * 0.24, weave.depth * 0.75, weave.inner, 12, weave.lean, turn, PAPER.outer);
}

/** One band of the rosette: many copies of a wavy circle, each a step round from the last. */
function ring(
  context: CanvasRenderingContext2D, x: number, y: number, size: number, depth: number,
  petals: number, strands: number, lean: number, turn: number, colour: string,
) {
  context.strokeStyle = colour;
  context.lineWidth = Math.max(0.55, size / 420);
  context.beginPath();
  const steps = Math.max(180, petals * 22);
  for (let s = 0; s < strands; s++) {
    const step = (s / strands) * TAU;
    for (let i = 0; i <= steps; i++) {
      const angle = (i / steps) * TAU;
      const wave = Math.sin(petals * (angle + turn) + step) + 0.45 * Math.cos(2 * petals * (angle + turn) - step * lean);
      const r = size + size * depth * wave * (0.55 + 0.45 * Math.cos(step));
      const [px, py] = [x + r * Math.cos(angle), y + r * Math.sin(angle)];
      if (i) context.lineTo(px, py);
      else context.moveTo(px, py);
    }
  }
  context.stroke();
}
