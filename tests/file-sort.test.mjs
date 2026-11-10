import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/presentation/components/file-sort.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
const { sortFiles, nextFileSort } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('sort direction toggles, directories stay first, and missing values stay last', () => {
  const files = [
    { name: 'file2', kind: 'file', size: 2, modifiedAt: null },
    { name: 'folder', kind: 'directory', size: 0, modifiedAt: 5 },
    { name: 'file10', kind: 'file', size: 10, modifiedAt: 20 },
    { name: 'file1', kind: 'file', size: 1, modifiedAt: 10 }
  ];
  const desc = nextFileSort(null, 'size');
  assert.equal(desc.direction, 'descending');
  assert.deepEqual(sortFiles(files, desc).map((f) => f.name), ['folder', 'file10', 'file2', 'file1']);
  const asc = nextFileSort(desc, 'size');
  assert.deepEqual(sortFiles(files, asc).map((f) => f.name), ['folder', 'file1', 'file2', 'file10']);
  assert.deepEqual(sortFiles(files, nextFileSort(asc, 'modified')).map((f) => f.name), ['folder', 'file10', 'file1', 'file2']);
  assert.deepEqual(files.map((f) => f.name), ['file2', 'folder', 'file10', 'file1']);
});
