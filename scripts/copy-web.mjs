// Copies the web app into www/, which Capacitor bundles into the iPhone app.
// The web app itself is served straight from the repo root by GitHub Pages;
// www/ is a build output and is not committed.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
const files = [
  'index.html', 'styles.css', 'blackjack.css',
  'roulette.css', 'baccarat.css', 'holdem.css', 'vpoker.css', 'ultimatex.css', 'uth.css',
  'save-config.js', 'save.js',
  'craps-engine.js', 'app.js', 'hub.js', 'blackjack-engine.js', 'blackjack.js',
  'roulette-engine.js', 'roulette.js', 'baccarat-engine.js', 'baccarat.js',
  'holdem-engine.js', 'holdem.js', 'vpoker-engine.js', 'vpoker.js', 'ultimatex.js',
  'uth-engine.js', 'uth.js',
  'manifest.json', 'service-worker.js', 'icons',
];

rmSync(out, { recursive: true, force: true });
mkdirSync(out);
for (const f of files) cpSync(join(root, f), join(out, f), { recursive: true });
console.log('Copied ' + files.length + ' entries to www/');
