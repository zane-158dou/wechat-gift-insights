import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {resolveSourceCommit} from '../hosted/release-source.mjs';

const github = 'https://github.com/zane-158dou/wechat-gift-insights.git';
const supplied = '0123456789abcdef0123456789abcdef01234567';

async function checkout(t, origin) {
  const repo = await mkdtemp(path.join(tmpdir(), 'gift-release-'));
  t.after(() => rm(repo, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: repo, encoding: 'utf8', windowsHide: true}).trim();
  git('init', '--quiet');
  git('remote', 'add', 'origin', origin);
  const hosted = path.join(repo, 'hosted');
  await mkdir(hosted);
  await writeFile(path.join(hosted, 'app.js'), 'export default 1;\n');
  git('add', 'hosted');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + path.join(repo, 'no-hooks'),
    'commit', '--quiet', '-m', 'fixture');
  return {hosted, head: git('rev-parse', 'HEAD')};
}

test('release uses the canonical GitHub checkout and rejects an unrelated supplied commit', async t => {
  const {hosted, head} = await checkout(t, github);
  assert.equal(resolveSourceCommit(hosted), head);
  assert.equal(resolveSourceCommit(hosted, {sourceCommit: head.toUpperCase()}), head);
  assert.throws(() => resolveSourceCommit(hosted, {sourceCommit: supplied}), /HEAD/);
});

test('uncommitted hosted inputs can only be built as a development snapshot', async t => {
  const {hosted, head} = await checkout(t, github);
  const asset = path.join(hosted, 'new.js');
  await writeFile(asset, 'export default 2;\n');
  assert.throws(() => resolveSourceCommit(hosted), /uncommitted/);
  await rm(asset);
  await writeFile(path.join(hosted, 'app.js'), 'export default 3;\n');
  assert.throws(() => resolveSourceCommit(hosted, {sourceCommit: head}), /uncommitted/);
  assert.equal(resolveSourceCommit(hosted, {development: true}), null);
});

test('a separate Sites repository requires the supplied full GitHub commit', async t => {
  const {hosted, head} = await checkout(t, 'https://sites.example.invalid/source.git');
  assert.notEqual(head, supplied);
  assert.throws(() => resolveSourceCommit(hosted), /SOURCE_COMMIT/);
  assert.equal(resolveSourceCommit(hosted, {sourceCommit: supplied}), supplied);
  assert.equal(resolveSourceCommit(hosted, {development: true}), null);
  for (const value of ['', 'main', 'unknown', supplied.slice(1), supplied + '0', 'x'.repeat(40), '0'.repeat(40)]) {
    assert.throws(() => resolveSourceCommit(hosted, {sourceCommit: value}), /40/);
  }
});
