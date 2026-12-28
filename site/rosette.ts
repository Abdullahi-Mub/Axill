/** The fine-line rosettes printed on banknotes: one curve, repeated and turned. */
const TAU = Math.PI * 2;

function radius(angle: number, line: number, lines: number, phase: number): number {
  const at = line / lines;
  return 0.26 + at * 0.62 + (0.05 + at * 0.09) * Math.sin(12 * angle + at * 9 + phase) * Math.cos(at * 5 - phase * 0.6);
}

/** As an SVG path, in a box from -100 to 100. */
export function rosettePath(lines: number): string {
  let path = '';
  for (let line = 0; line < lines; line++) {
    for (let i = 0; i < 180; i++) {
      const angle = (i / 180) * TAU;
      const r = radius(angle, line, lines, 1) * 100;
      path += `${i ? 'L' : 'M'}${(r * Math.cos(angle)).toFixed(1)} ${(r * Math.sin(angle)).toFixed(1)}`;
    }
    path += 'Z';
  }
  return path;
}

/** Draws it slowly turning, only while it is on screen. */
export function animateRosette(canvas: HTMLCanvasElement, still: boolean) {
  const LINES = 34;
  const POINTS = 288;
  const pen = canvas.getContext('2d')!;
  let visible = true;
  let last = 0;

  const draw = (time: number) => {
    const size = canvas.width;
    const phase = time / 5200 + 1;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, size, size);
    pen.translate(size / 2, size / 2);
    pen.rotate(time / 60000);
    pen.strokeStyle = '#8d9cff';
    pen.lineWidth = Math.max(1, size / 1100);
    for (let line = 0; line < LINES; line++) {
      pen.globalAlpha = 0.25 + 0.55 * (line / LINES);
      pen.beginPath();
      for (let i = 0; i < POINTS; i++) {
        const angle = (i / POINTS) * TAU;
        const r = radius(angle, line, LINES, phase) * size * 0.5;
        pen.lineTo(r * Math.cos(angle), r * Math.sin(angle));
      }
      pen.closePath();
      pen.stroke();
    }
  };
  const tick = (time: number) => {
    if (!visible) return;
    // Thirty frames a second is plenty for something this slow.
    if (time - last > 30) {
      last = time;
      draw(time);
    }
    requestAnimationFrame(tick);
  };

  new ResizeObserver(() => {
    canvas.width = canvas.height = Math.min(1600, canvas.clientWidth * Math.min(2, devicePixelRatio));
    draw(last);
  }).observe(canvas);
  if (still) return;
  new IntersectionObserver(([entry]) => {
    const was = visible;
    visible = entry!.isIntersecting;
    if (visible && !was) requestAnimationFrame(tick);
  }).observe(canvas);
  requestAnimationFrame(tick);
}
