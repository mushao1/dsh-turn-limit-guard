import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const PACKAGE_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'];
export const SUPPORTED_DSH_VERSION = '0.2.2-rc.5';

/** Resolve modules from the running DSH installation instead of installing a second Cordis. */
export function findHarnessManifest({
  env = process.env,
  resourcesPath = process.resourcesPath,
  executablePath = process.execPath,
  launchScript = process.argv[1],
  resolutionAnchors = [import.meta.url, launchScript && path.resolve(launchScript)].filter(Boolean),
} = {}) {
  const candidates = [];
  if (env.DSH_INSTALL_DIR) candidates.push(path.resolve(env.DSH_INSTALL_DIR, 'package.json'));
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'app.asar', ...PACKAGE_PARTS));
  if (executablePath) {
    const executableDirectory = path.dirname(executablePath);
    candidates.push(path.join(executableDirectory, 'resources', 'app.asar', ...PACKAGE_PARTS));
    candidates.push(path.join(executableDirectory, '..', 'Resources', 'app.asar', ...PACKAGE_PARTS));
  }
  for (const anchor of resolutionAnchors) {
    try { candidates.push(createRequire(anchor).resolve('@deepseek-ai/dsh/package.json')); } catch { /* optional layout */ }
  }
  const unsupported = [];
  for (const candidate of new Set(candidates)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (manifest.name !== '@deepseek-ai/dsh') continue;
      if (manifest.version === SUPPORTED_DSH_VERSION) return candidate;
      unsupported.push(manifest.version ?? 'unknown');
    } catch { /* Try the next supported installation layout. */ }
  }
  if (unsupported.length) {
    const error = new Error(`Unsupported DSH version: ${unsupported.join(', ')}. This plugin is verified for ${SUPPORTED_DSH_VERSION}.`);
    error.code = 'DSH_RUNTIME_VERSION_UNSUPPORTED';
    throw error;
  }
  const error = new Error('Cannot locate the DSH installation. Run this plugin inside DSH, or set DSH_INSTALL_DIR to the directory containing @deepseek-ai/dsh/package.json.');
  error.code = 'DSH_RUNTIME_NOT_FOUND';
  throw error;
}

export function harnessRequire(options) {
  const requireDsh = createRequire(findHarnessManifest(options));
  for (const name of ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-llm', '@deepseek-ai/schemastery']) {
    try { requireDsh.resolve(name); } catch (cause) {
      const error = new Error(`The selected DSH installation does not provide ${name}. Check the installation and DSH_INSTALL_DIR.`, { cause });
      error.code = 'DSH_DEPENDENCY_NOT_FOUND';
      throw error;
    }
  }
  return requireDsh;
}
