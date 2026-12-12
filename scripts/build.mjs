// Construit le dossier www/ : regroupe src/app.js dans www/app.js et copie les polices en local
// (l'appli fonctionne ainsi sans internet).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const www = join(root, 'www');

await build({
  entryPoints: [join(root, 'src/app.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['chrome111'],
  outfile: join(www, 'app.js'),
  legalComments: 'none',
  logLevel: 'info',
  // AGENDA_EMU=1 : version de test reliée à l'émulateur Firestore local (jamais dans l'APK)
  define: { __EMU__: process.env.AGENDA_EMU ? 'true' : 'false' },
});

const fontsOut = join(www, 'fonts');
mkdirSync(fontsOut, { recursive: true });
const wanted = [
  ['red-hat-display', ['700', '800']],
  ['red-hat-text', ['400', '500', '600']],
];
let css = '';
for (const [pkg, weights] of wanted) {
  const dir = join(root, 'node_modules/@fontsource', pkg);
  for (const w of weights) {
    // les sous-ensembles latin et latin-ext suffisent pour le français
    let part = readFileSync(join(dir, `${w}.css`), 'utf8')
      .split(/(?=\/\* )/).filter(b => /-(latin|latin-ext)-\d+-normal \*\//.test(b)).join('');
    // garder seulement le woff2 et copier les fichiers utilisés
    part = part.replace(/,\s*url\(\.\/files\/[^)]+\.woff\)\s*format\('woff'\)/g, '');
    part = part.replace(/url\(\.\/files\/([^)]+\.woff2)\)/g, (_, f) => {
      copyFileSync(join(dir, 'files', f), join(fontsOut, f));
      return `url(${f})`;
    });
    css += part;
  }
}
writeFileSync(join(fontsOut, 'fonts.css'), css);
console.log('Polices copiées dans www/fonts');
