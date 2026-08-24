#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const PROJECT_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, 'src', 'adapters.json'), 'utf8'));
const sources = manifest.shared.concat(manifest.adapters.flatMap((adapter) => adapter.files.map((file) => file.source)));
const failures = [];
for (const source of sources) {
  const file = join(PROJECT_ROOT, source);
  if (!existsSync(file)) { failures.push({ file: source, error: 'missing source file' }); continue; }
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) failures.push({ file: source, error: (result.stderr || result.stdout || 'syntax check failed').trim() });
}
const commandCount = manifest.adapters.reduce((n, adapter) => n + adapter.files.reduce((m, file) => m + file.commands.length, 0), 0);
console.log(JSON.stringify({ files: sources.length, commands: commandCount, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
