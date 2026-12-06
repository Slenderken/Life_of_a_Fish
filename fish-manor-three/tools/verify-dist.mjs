import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');

const requiredFiles = [
  'index.html',
  'data/Layout.json',
  'data/Models.json',
  'data/Chores.json',
  'models/Estate.glb',
  'models/Details.glb',
  'models/Whale.glb',
  'models/Rocket.glb',
  'models/Swing.glb',
  'models/Fish.glb',
  'models/ChoreProps.glb',
];

for (const rel of requiredFiles) {
  const full = resolve(dist, rel);
  let stats;
  try {
    stats = statSync(full);
  } catch {
    throw new Error(`Missing required dist asset: ${rel} (${full})`);
  }
  if (!stats.isFile() || stats.size <= 0) {
    throw new Error(`Empty or invalid dist asset: ${rel}`);
  }
  if (rel.endsWith('.json')) {
    JSON.parse(readFileSync(full, 'utf8'));
  }
}

console.log(`verify-dist: OK (${requiredFiles.length} required build artifacts verified)`);
