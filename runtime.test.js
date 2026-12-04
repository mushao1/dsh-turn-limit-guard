import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findHarnessManifest, harnessRequire, SUPPORTED_DSH_VERSION } from './runtime.js';

function temporary(t) {
  // Electron treats every .asar path as an archive; layout fixtures are ordinary directories.
  const previousNoAsar = process.noAsar;
  if (process.versions.electron) process.noAsar = true;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-turn-guard-test-'));
  t.after(() => {
    try { fs.rmSync(root, { recursive: true, force: true }); }
    finally { if (process.versions.electron) process.noAsar = previousNoAsar; }
  });
  return root;
}
function manifest(directory, name = '@deepseek-ai/dsh', version = SUPPORTED_DSH_VERSION) {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'package.json');
  fs.writeFileSync(file, JSON.stringify({ name, version }));
  return file;
}
const parts = ['app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'];
const isolated = { env: {}, resourcesPath: '', executablePath: '', launchScript: '', resolutionAnchors: [] };

test('explicit DSH_INSTALL_DIR selects the verified CLI package', t => {
  const root = temporary(t);
  const expected = manifest(path.join(root, 'cli'));
  assert.equal(findHarnessManifest({ ...isolated, env: { DSH_INSTALL_DIR: path.dirname(expected) } }), expected);
});

test('Desktop discovery works from resourcesPath without a user directory', t => {
  const root = temporary(t);
  const expected = manifest(path.join(root, ...parts));
  assert.equal(findHarnessManifest({ ...isolated, resourcesPath: root }), expected);
});

test('Windows/Linux Desktop discovery works from the executable directory', t => {
  const root = temporary(t);
  const expected = manifest(path.join(root, 'resources', ...parts));
  assert.equal(findHarnessManifest({ ...isolated, executablePath: path.join(root, 'dsh-app') }), expected);
});

test('macOS Desktop discovery uses the adjacent Resources directory', t => {
  const root = temporary(t);
  const expected = manifest(path.join(root, 'Contents', 'Resources', ...parts));
  assert.equal(findHarnessManifest({ ...isolated, executablePath: path.join(root, 'Contents', 'MacOS', 'DSH') }), expected);
});

test('CLI discovery can resolve the package from its launch script', t => {
  const root = temporary(t);
  const expected = manifest(path.join(root, 'node_modules', '@deepseek-ai', 'dsh'));
  assert.equal(findHarnessManifest({ ...isolated, launchScript: path.join(root, 'bin', 'dsh.cjs'), resolutionAnchors: undefined }), expected);
});

test('a different package cannot masquerade as the DSH manifest', t => {
  const root = temporary(t);
  manifest(path.join(root, 'wrong'), 'unrelated-package');
  assert.throws(() => findHarnessManifest({ ...isolated, env: { DSH_INSTALL_DIR: path.join(root, 'wrong') } }), error => error.code === 'DSH_RUNTIME_NOT_FOUND');
});

test('an unsupported DSH version fails explicitly', t => {
  const root = temporary(t);
  manifest(root, '@deepseek-ai/dsh', '0.0.0');
  assert.throws(() => findHarnessManifest({ ...isolated, env: { DSH_INSTALL_DIR: root } }), error => {
    assert.equal(error.code, 'DSH_RUNTIME_VERSION_UNSUPPORTED');
    assert.ok(error.message.includes(SUPPORTED_DSH_VERSION));
    return true;
  });
});

test('missing shipped modules produce actionable dependency diagnostics', t => {
  const root = temporary(t);
  manifest(root);
  assert.throws(() => harnessRequire({ ...isolated, env: { DSH_INSTALL_DIR: root } }), error => {
    assert.equal(error.code, 'DSH_DEPENDENCY_NOT_FOUND');
    assert.ok(error.message.includes('@deepseek-ai/dsh-compaction-basic'));
    return true;
  });
});

test('shipped modules resolve relative to the selected Harness installation', t => {
  const root = temporary(t);
  const install = path.join(root, 'node_modules', '@deepseek-ai', 'dsh');
  manifest(install);
  for (const name of ['dsh-compaction-basic', 'dsh-llm', 'schemastery']) {
    const directory = path.join(root, 'node_modules', '@deepseek-ai', name);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, main: 'index.cjs' }));
    fs.writeFileSync(path.join(directory, 'index.cjs'), 'module.exports = { source: "fixture" };\n');
  }
  const requireDsh = harnessRequire({ ...isolated, env: { DSH_INSTALL_DIR: install } });
  assert.deepEqual(requireDsh('@deepseek-ai/dsh-compaction-basic'), { source: 'fixture' });
});
