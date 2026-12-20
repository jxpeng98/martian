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
  // Compare against the source tree so deleted modules left by an
  // incremental build cannot hitch a ride in the published archive.
  const expected = ['LICENSE', 'package.json', 'README.md'];
  for (const entry of readdirSync(join(root, 'src'), {recursive: true})) {
    const sourcePath = join(root, 'src', entry);
    const dest = join('build', 'src', entry);
    if (entry.endsWith('.json')) {
      expected.push(dest);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      const stem = dest.slice(0, -3);
      expected.push(stem + '.js', stem + '.d.ts', stem + '.js.map');
      const map = JSON.parse(
        readFileSync(join(directory, stem + '.js.map'), 'utf8'),
      );
      assert.deepEqual(
        map.sourcesContent,
        [readFileSync(sourcePath, 'utf8')],
        'Stale source map for ' + entry,
      );
    }
  }
  const actual = readdirSync(directory, {recursive: true, withFileTypes: true})
    .filter(entry => !entry.isDirectory())
    .map(entry =>
      join(entry.parentPath, entry.name).slice(directory.length + 1),
    );
  assert.deepEqual(
    actual.sort(),
    expected.sort(),
    'Unexpected or missing package files',
  );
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
  // Compile against the declarations exposed by the archive, independently
  // of the source project's bundler resolution and skipLibCheck setting.
  const types = join(directory, 'check-consumer.mts');
  copyFileSync(join(root, 'scripts/check-consumer.mts'), types);
  execFileSync(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--types',
      'unist',
      '--module',
      'NodeNext',
      '--target',
      'ES2022',
      types,
    ],
    {cwd: directory, stdio: 'inherit'},
  );
  console.log(
    `Packed ${packed.name}@${packed.version}: ESM, strict NodeNext declarations and embedded sources verified.`,
  );
} finally {
  rmSync(temporary, {recursive: true, force: true});
}
