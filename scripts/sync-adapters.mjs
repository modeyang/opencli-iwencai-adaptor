#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, 'src', 'adapters.json'), 'utf8'));
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const dryRun = args.includes('--dry-run');
const targetIndex = args.indexOf('--target');
const targetRoot = targetIndex >= 0 && args[targetIndex + 1] ? args[targetIndex + 1] : join(homedir(), '.opencli', 'clis');
function sha256(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function filesToSync() {
  const shared = manifest.shared.map((source) => ({ source, destination: source.replace(/^src\//, '') }));
  const adapters = manifest.adapters.flatMap((adapter) => adapter.files.map((file) => ({ site: adapter.site, source: file.source, commands: file.commands, destination: join(adapter.site, file.source.replace(/^src\/[^/]+\//, '')) })));
  return shared.concat(adapters);
}
const results = [];
for (const entry of filesToSync()) {
  const source = join(PROJECT_ROOT, entry.source);
  const destination = join(targetRoot, entry.destination);
  if (!existsSync(source)) { results.push({ ...entry, status: 'missing-source', source, destination }); continue; }
  const sourceHash = sha256(source);
  const destinationHash = existsSync(destination) ? sha256(destination) : null;
  const same = sourceHash === destinationHash;
  if (!checkOnly && !dryRun && !same) { mkdirSync(dirname(destination), { recursive: true }); writeFileSync(destination, readFileSync(source)); }
  results.push({ ...entry, status: same ? 'unchanged' : (checkOnly || dryRun ? 'out-of-sync' : 'copied'), source: relative(PROJECT_ROOT, source), destination, sourceHash, destinationHash });
}
const missing = results.filter((r) => r.status === 'missing-source');
const outOfSync = results.filter((r) => r.status === 'out-of-sync');
console.log(JSON.stringify({ targetRoot, mode: checkOnly ? 'check' : (dryRun ? 'dry-run' : 'sync'), total: results.length, copied: results.filter((r) => r.status === 'copied').length, unchanged: results.filter((r) => r.status === 'unchanged').length, outOfSync: outOfSync.length, missing: missing.length, results }, null, 2));
process.exitCode = missing.length > 0 || (checkOnly && outOfSync.length > 0) ? 1 : 0;
