// All Git and desktop calls are intercepted, including the read-only ones.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desiredFiles, KIT_REPO } from '../../scripts/lib/kit-targets.mjs';
import { main } from '../../skills/project-next/github-push.mjs';

const oid = 'a'.repeat(40);
const url = 'https://github.com/example/demo.git';
const ref = 'refs/heads/feature/a-b';
const ok = stdout => ({ status: 0, stdout });
const fail = { status: 1, stderr: 'secret' };

function simulate(options = {}) {
  const calls = [];
  const original = { argv: process.argv, env: process.env, platform: Object.getOwnPropertyDescriptor(process, 'platform') };
  const exec = childProcess.spawnSync;
  let prompted = false;
  try {
    process.env = { SystemRoot: path.resolve('Windows'), CODEX_THREAD_ID: 'test', ...options.env };
    process.argv = ['node', 'github-push.mjs', ...(options.args ?? [])];
    Object.defineProperty(process, 'platform', { value: options.platform ?? 'win32' });
    childProcess.spawnSync = (exe, args, settings) => {
      assert.equal(settings.shell, false);
      if (exe.endsWith('where.exe')) return ok(path.resolve('Git/bin/git.exe'));
      if (exe.endsWith('powershell.exe')) {
        calls.push({ kind: 'dialog', args, settings });
        prompted = true;
        return options.dialog ?? ok('confirmed');
      }
      assert.equal(exe, path.resolve('Git/bin/git.exe'));
      assert.deepEqual(args.slice(0, 4), ['-c', 'http.followRedirects=false', '-c', 'core.askPass=']);
      const cmd = args.slice(4);
      calls.push({ kind: cmd[0], args: cmd, settings });
      const values = {
        'rev-parse --show-toplevel': process.cwd(),
        'config --get-all remote.origin.url': url,
        'remote get-url --all origin': url,
        'symbolic-ref --quiet HEAD': ref,
        'rev-parse --verify HEAD^{commit}': oid,
        ['check-ref-format ' + ref]: '',
        'config --null --name-only --list': 'remote.origin.pushurl\0',
        ...options.before,
        ...(prompted ? options.after : {}),
      };
      if (cmd[0] === 'push') return options.push ?? ok('done');
      if (cmd[0] === 'ls-remote') return options.remote ?? ok(oid + '\t' + ref + '\n');
      const value = values[cmd.join(' ')];
      return typeof value === 'string' ? ok(value) : fail;
    };
    let result, error;
    try { result = main(); } catch (e) { error = e; }
    return { result, error, calls, pushes: calls.filter(c => c.kind === 'push'),
      prompts: calls.filter(c => c.kind === 'dialog') };
  } finally {
    childProcess.spawnSync = exec;
    process.env = original.env;
    process.argv = original.argv;
    Object.defineProperty(process, 'platform', original.platform);
  }
}

test('one Windows decision authorizes only the displayed commit, URL and ref, then verifies them', () => {
  const { calls, pushes, prompts, result, error } = simulate();
  assert.ifError(error);
  assert.equal(prompts.length, 1);
  assert.equal(pushes.length, 1);
  const prompt = prompts[0];
  const display = prompt.settings.env.AUTOSKILLS_PUSH_DISPLAY;
  for (const item of [url, oid, ref, process.cwd()]) assert.ok(display.includes(item));
  assert.equal(prompt.settings.timeout, 120000);
  assert.match(prompt.args.at(-1), /UserInteractive.*SessionId/);
  assert.match(prompt.args.at(-1), /MessageBoxDefaultButton\]::Button2/);
  assert.doesNotMatch(prompt.args.at(-1), /github\.com/);
  assert.equal(calls.filter(c => c.kind === 'symbolic-ref').length, 2);
  assert.deepEqual(pushes[0].args, ['push', '--porcelain', '--no-follow-tags',
    '--recurse-submodules=no', '--', url, oid + '^{commit}:' + ref]);
  assert.equal(pushes[0].settings.env.GIT_NO_REPLACE_OBJECTS, '1');
  assert.equal(pushes[0].settings.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(pushes[0].settings.env.GCM_INTERACTIVE, 'never');
  assert.equal(pushes[0].settings.env.GIT_ALLOW_PROTOCOL, 'https');
  assert.deepEqual(calls.at(-1).args, ['ls-remote', '--exit-code', '--refs', '--', url, ref]);
  assert.ok(result.includes(oid));
});

test('unattended markers, missing thread, unsupported platform and arguments stop before any command', () => {
  for (const options of [{ args: ['--yes'] }, { platform: 'linux' },
    ...['AUTOSKILLS_UNATTENDED', 'CI', 'SSH_CONNECTION', 'SSH_TTY', 'GITHUB_ACTIONS']
      .map(k => ({ env: { [k]: '1' } })), { env: { CODEX_THREAD_ID: '' } }]) {
    const run = simulate(options);
    assert.ok(run.error);
    assert.equal(run.calls.length, 0);
  }
});

test('no, timeout, malformed result or failed dialog cannot authorize a push', () => {
  for (const dialog of [fail, { status: 3 }, { status: null, error: Error('timeout') },
    { status: 1, stdout: 'confirmed' }, ok(''), ok('yes'), ok('confirmed\nconfirmed')]) {
    const run = simulate({ dialog, env: { AUTOSKILLS_PUSH_DISPLAY: 'confirmed' } });
    assert.match(run.error.message, /确认/);
    assert.equal(run.prompts.length, 1);
    assert.equal(run.pushes.length, 0);
  }
});

test('ambiguous origin, unsafe ref, redirects and detached HEAD fail before consent', () => {
  for (const before of [
    ...[url + '\n' + url, url.replace('://', '://token@'), url + '?a=1', url + ';echo',
      'https://github.com.example.com/a/b', 'https://github.com/a/..', 'file:///local']
      .map(value => ({ 'config --get-all remote.origin.url': value })),
    { 'symbolic-ref --quiet HEAD': null }, { 'symbolic-ref --quiet HEAD': 'refs/tags/main' },
    { 'remote get-url --all origin': url + '2' }, { 'rev-parse --show-toplevel': path.resolve('other') },
    { 'rev-parse --verify HEAD^{commit}': 'short' },
    ...['url.x.pushinsteadof', 'url.x.insteadof', 'remote.' + url + '.url', 'http.' + url + '.followredirects']
      .map(value => ({ 'config --null --name-only --list': value + '\0' })),
  ]) {
    const run = simulate({ before });
    assert.ok(run.error);
    assert.equal(run.prompts.length + run.pushes.length, 0);
  }
});

test('a change while waiting invalidates the specific approval', () => {
  for (const after of [
    { 'symbolic-ref --quiet HEAD': 'refs/heads/other', 'check-ref-format refs/heads/other': '' },
    { 'rev-parse --verify HEAD^{commit}': 'b'.repeat(40) },
    { 'config --get-all remote.origin.url': url + '2', 'remote get-url --all origin': url + '2' },
    { 'config --null --name-only --list': 'url.x.pushinsteadof\0' },
  ]) {
    const run = simulate({ after });
    assert.ok(run.error);
    assert.equal(run.prompts.length, 1);
    assert.equal(run.pushes.length, 0);
  }
});

test('push failure or uncertain remote result is reported once, never retried', () => {
  for (const options of [{ push: fail }, { remote: fail }, { remote: ok(oid + '\trefs/heads/other') },
    { remote: ok('b'.repeat(40) + '\t' + ref) }]) {
    const run = simulate(options);
    assert.match(run.error.message, /未核实/);
    assert.doesNotMatch(run.error.message, /secret/);
    assert.equal(run.pushes.length, 1);
    assert.equal(run.prompts.length, 1);
  }
});

test('direct push protection remains in place and the dedicated entry cannot be used as a retry', () => {
  const read = file => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');
  assert.match(read('config/codex/rules/autoskills.rules'), /\["git", "push"\],\s+decision = "forbidden"/);
  // Since AS3-406 the push steps are on their own page of the skill; the skill names the page and when to read it.
  assert.match(read('skills/project-next/codex-push.md'), /不在直接命令已被拒后改用此入口/);
  assert.match(read('skills/project-next/SKILL.md'), /^## Codex 推送\r?\n仅本人明确要求推送、本人在场、Windows 本地交互式 Codex 根线程时，读同目录的 `codex-push\.md` 并照它做。其他情况不读。$/m);
});

test('the page with the push steps is deployed next to the skill on both platforms', () => {
  const home = path.join(KIT_REPO, 'tests', 'kit', 'fixtures', 'deploy', 'home');
  const entries = desiredFiles({ home, runtime: path.join(home, 'runtime'), projectsRoot: path.dirname(home) });
  for (const base of [path.join(home, '.agents', 'skills'), path.join(home, '.claude', 'skills')]) {
    const files = entries.filter(entry => entry.path === path.join(base, 'project-next', 'codex-push.md'));
    assert.equal(files.length, 1, base);
    assert.equal(files[0].group, 'skills');
    assert.deepEqual(files[0].content, readFileSync(new URL('../../skills/project-next/codex-push.md', import.meta.url)));
  }
});

test('the normal skill manifest includes the exact script at the documented Codex path', () => {
  const home = path.join(KIT_REPO, 'tests', 'kit', 'fixtures', 'deploy', 'home');
  const entries = desiredFiles({ home, runtime: path.join(home, 'runtime'), projectsRoot: path.dirname(home) });
  const dest = path.join(home, '.agents', 'skills', 'project-next', 'github-push.mjs');
  const files = entries.filter(entry => entry.path === dest);
  assert.equal(files.length, 1);
  assert.equal(files[0].group, 'skills');
  assert.deepEqual(files[0].content, readFileSync(new URL('../../skills/project-next/github-push.mjs', import.meta.url)));
});
