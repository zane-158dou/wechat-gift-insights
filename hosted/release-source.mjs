import {spawnSync} from 'node:child_process';

const canonicalOrigin = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)zane-158dou\/wechat-gift-insights(?:\.git)?\/?$/i;
const fullCommit = /^(?!0{40}$)[0-9a-f]{40}$/i;

function git(directory, ...args) {
  const result = spawnSync('git', args, {
    cwd: directory,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true
  });
  return result.status === 0 ? result.stdout.trimEnd() : undefined;
}

export function resolveSourceCommit(directory, {sourceCommit, development = false} = {}) {
  if (development) {
    if (sourceCommit !== undefined) throw new Error('Use --dev without SOURCE_COMMIT for a development build.');
    return null;
  }
  if (sourceCommit !== undefined && !fullCommit.test(sourceCommit)) {
    throw new Error('SOURCE_COMMIT must be a full, nonzero 40-hex GitHub commit.');
  }
  const supplied = sourceCommit?.toLowerCase();
  const origin = git(directory, 'config', '--get', 'remote.origin.url');
  if (!canonicalOrigin.test(origin ?? '')) {
    if (supplied) return supplied;
    throw new Error('Set SOURCE_COMMIT to the full GitHub commit copied into this build, or use --dev for a local preview.');
  }
  const head = git(directory, 'rev-parse', '--verify', 'HEAD^{commit}');
  if (!head || !fullCommit.test(head)) throw new Error('Cannot identify the GitHub checkout HEAD.');
  if (supplied && supplied !== head) throw new Error('SOURCE_COMMIT differs from the GitHub checkout HEAD.');
  if (git(directory, 'status', '--porcelain', '--untracked-files=normal', '--', '.') !== '') {
    throw new Error('The hosted sources have uncommitted changes or cannot be checked. Use --dev for a local preview.');
  }
  return head;
}
