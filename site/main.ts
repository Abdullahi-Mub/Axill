import { startBills } from './bills.ts';
import { startForge } from './forge.ts';
import { animateRosette } from './rosette.ts';
import { startStory } from './story.ts';

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

animateRosette(document.querySelector<HTMLCanvasElement>('#rosette')!, still);
startStory();
startBills();
startForge();

// The hero cheque leans towards the pointer.
const cheque = document.querySelector<HTMLElement>('#tilt')!;
if (!still && matchMedia('(hover: hover)').matches) {
  document.querySelector<HTMLElement>('.hero')!.addEventListener('pointermove', (event) => {
    cheque.style.setProperty('--x', String((event.clientX / innerWidth) * 2 - 1));
    cheque.style.setProperty('--y', String((event.clientY / innerHeight) * 2 - 1));
  });
}

for (const item of document.querySelectorAll('.attacks li')) {
  const line = document.createElement('span');
  line.append(...item.childNodes);
  item.append(line);
}

const copy = document.querySelector<HTMLButtonElement>('#copy')!;
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(document.querySelector('#commands')!.textContent!);
    copy.textContent = 'Copied';
  } catch {
    copy.textContent = 'Select the text to copy it';
  }
  setTimeout(() => (copy.textContent = 'Copy commands'), 2000);
});
