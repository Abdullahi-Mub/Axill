import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const part = (name: string) => readFileSync(resolve('site/parts', `${name}.html`), 'utf8');

/** Puts the shared header and footer into every page. */
const parts: Plugin = {
  name: 'site-parts',
  transformIndexHtml: {
    order: 'pre',
    handler: (html, { path }) =>
      html
        .replace('<!-- header -->', () => part('header').replace(`href=".${path}"`, `href=".${path}" aria-current="page"`))
        .replace('<!-- footer -->', () => part('footer')),
  },
};

/** The public website: plain pages, and a script only for the demo on the first. */
export default defineConfig({
  root: 'site',
  base: './',
  build: {
    outDir: '../dist/site',
    emptyOutDir: true,
    rollupOptions: { input: ['site/index.html', 'site/security.html', 'site/start.html'] },
  },
  plugins: [parts],
});
