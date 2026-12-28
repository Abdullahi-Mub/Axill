import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';

/**
 * Folds the script and styles into the one HTML file, then forbids the page
 * from opening any connection. Only that exact script may run.
 */
function singleFile(): Plugin {
  return {
    name: 'single-file',
    enforce: 'post',
    generateBundle(_, bundle) {
      const html = bundle['index.html'];
      if (html?.type !== 'asset') throw new Error('index.html was not built');
      let page = String(html.source).replace(/\s*<(script|link)[^>]+(\.js|\.css)"[^>]*>(<\/script>)?/g, '');
      let script = '';
      let style = '';
      for (const [name, file] of Object.entries(bundle)) {
        if (file.type === 'chunk') script += file.code.replaceAll('</script', '<\\/script');
        else if (name.endsWith('.css')) style += String(file.source);
        else continue;
        delete bundle[name];
      }
      const hash = createHash('sha256').update(script).digest('base64');
      const policy = [
        "default-src 'none'",
        `script-src 'sha256-${hash}'`,
        "style-src 'unsafe-inline'",
        "img-src 'self' data:",
        'font-src data:',
        "manifest-src 'self'",
        "worker-src 'self'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
      page = page
        .replace('<meta charset="utf-8" />', (tag) => `${tag}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`)
        .replace('</head>', () => `<style>${style}</style>\n  </head>`)
        .replace('</body>', () => `<script type="module">${script}</script>\n  </body>`);
      html.source = page;
    },
  };
}

export default defineConfig({
  root: 'phone',
  base: './',
  build: {
    outDir: '../dist/phone',
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    modulePreload: false,
  },
  plugins: [singleFile()],
});
