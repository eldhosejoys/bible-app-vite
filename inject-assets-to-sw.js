import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const distDir = path.join(__dirname, 'dist');
const swSrcPath = path.join(__dirname, 'public', 'sw.js');
const swDistPath = path.join(distDir, 'sw.js');
const assetsDir = path.join(distDir, 'assets');

if (!fs.existsSync(distDir)) {
  console.error('❌ dist directory not found! Run `vite build` first.');
  process.exit(1);
}

if (!fs.existsSync(assetsDir)) {
  console.error('❌ dist/assets directory not found!');
  process.exit(1);
}

const files = fs.readdirSync(assetsDir).sort();
const assetFiles = files
  .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
  .map((f) => `/assets/${f}`);

const hasJs = assetFiles.some((f) => f.endsWith('.js'));
const hasCss = assetFiles.some((f) => f.endsWith('.css'));
if (!hasJs || !hasCss) {
  console.error(`❌ Expected JS and CSS chunks in dist/assets, found ${assetFiles.length} file(s).`);
  process.exit(1);
}

console.log('📦 Found build assets to pre-cache:');
assetFiles.forEach((f) => console.log(`   - ${f}`));

let swContent = fs.readFileSync(swSrcPath, 'utf-8');

// Bump CACHE_VERSION in dist/sw.js only (keeps public/sw.js clean in git)
const newVersion = `v${Date.now()}`;
const versionRegex = /const CACHE_VERSION = "[^"]+";/;
if (!versionRegex.test(swContent)) {
  console.error('❌ CACHE_VERSION declaration not found in public/sw.js');
  process.exit(1);
}
swContent = swContent.replace(versionRegex, `const CACHE_VERSION = "${newVersion}";`);

// Inject hashed build assets into BUILD_ASSET_URLS
const assetsListRegex = /const BUILD_ASSET_URLS = \[[\s\S]*?\];/;
if (!assetsListRegex.test(swContent)) {
  console.error('❌ BUILD_ASSET_URLS array not found in public/sw.js');
  process.exit(1);
}
const formattedAssets = assetFiles.map((f) => `  "${f}",`).join('\n');
swContent = swContent.replace(
  assetsListRegex,
  `const BUILD_ASSET_URLS = [\n${formattedAssets}\n];`
);

fs.writeFileSync(swDistPath, swContent, 'utf-8');

console.log(`✅ Built dist/sw.js with version ${newVersion} and ${assetFiles.length} assets`);
