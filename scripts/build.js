// Genera dist/tejo-fc.html: un único archivo sin dependencias, para jugar sin servidor.
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const js = (await build({ entryPoints: ['src/ui/main.js'], bundle: true, format: 'esm', target: 'es2022', write: false, charset: 'utf8' })).outputFiles[0].text;
const font = (await readFile('fonts/archivo.woff2')).toString('base64');
const css = (await readFile('style.css', 'utf8')).replace('url(fonts/archivo.woff2)', `url(data:font/woff2;base64,${font})`);
const html = (await readFile('index.html', 'utf8'))
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${css}</style>`)
  .replace('<script type="module" src="src/ui/main.js"></script>', () => `<script>globalThis.TEJO_SIN_RED=true</script>\n<script type="module">\n${js.replaceAll('</script', '<\\/script')}</script>`);
await mkdir('dist', { recursive: true });
await writeFile('dist/tejo-fc.html', html);
console.log(`dist/tejo-fc.html: ${(html.length / 1024).toFixed(0)} KB`);
