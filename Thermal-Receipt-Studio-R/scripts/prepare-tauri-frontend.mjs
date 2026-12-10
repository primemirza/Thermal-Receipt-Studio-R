import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'dist-frontend');

const FOLDERS_TO_COPY = ['renderer', 'layout', 'encoder'];

const TAURI_CONNECT_SRC = "connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost";
const TAURI_IMG_SRC = "img-src 'self' data: asset: http://asset.localhost https://asset.localhost";

export function rewriteCspForTauri(html) {
  return html
    .replace("connect-src 'none'", TAURI_CONNECT_SRC)
    .replace("img-src 'self' data:", TAURI_IMG_SRC);
}

export function prepareTauriFrontend(projectRoot = root) {
  const sourceRoot = path.join(projectRoot, 'src');
  const targetRoot = path.join(projectRoot, 'dist-frontend');

  fs.rmSync(targetRoot, { recursive: true, force: true });
  fs.mkdirSync(targetRoot, { recursive: true });

  for (const folder of FOLDERS_TO_COPY) {
    const from = path.join(sourceRoot, folder);
    const to = path.join(targetRoot, folder);
    if (!fs.existsSync(from)) {
      throw new Error(`Direktori frontend tidak ditemukan: ${from}`);
    }
    fs.cpSync(from, to, { recursive: true });
  }

  const indexPath = path.join(targetRoot, 'renderer', 'index.html');
  const rawHtml = fs.readFileSync(indexPath, 'utf8');
  fs.writeFileSync(indexPath, rewriteCspForTauri(rawHtml), 'utf8');

  return targetRoot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = prepareTauriFrontend(root);
  console.log('Prepared Tauri frontend assets in:', path.relative(root, out) || outDir);
}
