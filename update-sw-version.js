import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const swDistPath = path.join(__dirname, 'dist', 'sw.js');

if (!fs.existsSync(swDistPath)) {
  console.log('ℹ️ dist/sw.js not found yet; inject-assets-to-sw.js will stamp CACHE_VERSION during build.');
  process.exit(0);
}

let swContent = fs.readFileSync(swDistPath, 'utf-8');
const newVersion = `v${Date.now()}`;
swContent = swContent.replace(
  /const CACHE_VERSION = "[^"]+";/,
  `const CACHE_VERSION = "${newVersion}";`
);

fs.writeFileSync(swDistPath, swContent, 'utf-8');
console.log(`✅ Updated dist/sw.js cache version to: ${newVersion}`);
