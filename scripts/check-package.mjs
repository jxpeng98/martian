import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';

const root = resolve(import.meta.dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'martian-package-'));
try {
  // Lifecycle scripts can write to stdout even with npm pack --json.
  // Use the actual archive in this empty, per-run directory instead.
  execFileSync(
    'npm',
    [
      'pack',
      '--silent',
      '--ignore-scripts',
      '--pack-destination',
      temporary,
      '--cache',
      join(temporary, 'cache'),
    ],
    {cwd: root},
  );
  const archives = readdirSync(temporary).filter(file => file.endsWith('.tgz'));
  assert.equal(archives.length, 1);
  execFileSync('tar', ['-xzf', join(temporary, archives[0]), '-C', temporary]);
  const directory = join(temporary, 'package');
  const manifest = dir =>
    JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const packed = manifest(directory);
  const source = manifest(root);
  assert.equal(packed.name, source.name);
  assert.equal(packed.version, source.version);
  // Verify the packed runtime, using the already installed dependency graph.
  symlinkSync(
    join(root, 'node_modules'),
    join(directory, 'node_modules'),
    'dir',
  );
  const consumer = join(directory, 'check-consumer.mjs');
  copyFileSync(join(root, 'scripts/check-consumer.mjs'), consumer);
  execFileSync(process.execPath, [consumer], {
    cwd: directory,
    stdio: 'inherit',
  });
  const sourceMap = JSON.parse(
    readFileSync(join(directory, 'build/src/sync/build.js.map'), 'utf8'),
  );
  assert.ok(
    sourceMap.sourcesContent.every(
      source => typeof source === 'string' && source.length > 0,
    ),
  );
  assert.ok(
    readFileSync(join(directory, 'build/src/blocks.d.ts'), 'utf8').includes(
      'markdownToBlocksWithSync',
    ),
  );
  console.log(
    `Packed ${packed.name}@${packed.version}: ESM, declarations and embedded sources verified.`,
  );
} finally {
  rmSync(temporary, {recursive: true, force: true});
}
