// Tests for scripts/bootstrap.ps1 and scripts/bootstrap.sh (node:test, zero dependencies). Use dry runs
// or isolated copies with stub CLIs. No build, registration or deploy uses a real user directory.
// bootstrap.ps1 runs under Windows PowerShell (5.1) on Windows; bootstrap.sh under bash (Git Bash on Windows,
// found next to git; never the WSL launcher). A shell that is not there skips its tests.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WIN = process.platform === 'win32';
const RETIRED = ['sync-skills', 'backup-global-workflow', 'restore-global-workflow'];

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bootstrap-test-'));
  temps.push(dir);
  return dir;
}
const slash = (p) => p.split(path.sep).join('/');

/** Git Bash on Windows (<git>/bin/bash.exe), bash elsewhere; null when there is none. */
function findBash() {
  if (!WIN) return spawnSync('bash', ['-c', 'exit 0']).status === 0 ? 'bash' : null;
  const r = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  // <git>/mingw64/libexec/git-core -> <git>/bin/bash.exe
  const bash = path.resolve(r.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe');
  return fs.existsSync(bash) ? bash : null;
}

const SHELLS = [
  {
    name: 'bootstrap.ps1 (Windows PowerShell)',
    skip: WIN ? false : 'Windows only',
    run: (localConfig) => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(REPO, 'scripts', 'bootstrap.ps1'), '-DryRun', '-LocalConfig', localConfig], { encoding: 'utf8', cwd: REPO }),
  },
  (() => {
    const bash = findBash();
    return {
      name: 'bootstrap.sh (bash)',
      skip: bash ? false : 'no bash found',
      run: (localConfig) => spawnSync(bash, [path.join(REPO, 'scripts', 'bootstrap.sh').split(path.sep).join('/'), '--dry-run',
        `--local-config=${slash(localConfig)}`], { encoding: 'utf8', cwd: REPO }),
    };
  })(),
];

// Exercise the real control flow, including the native exit status and stderr handling on PS 5.1.
// A missing local config stops the copy at step 4, before deploy-kit can run.
function registrationFixture(ps) {
  const dir = tempDir();
  const bin = path.join(dir, 'bin');
  const script = ps ? 'bootstrap.ps1' : 'bootstrap.sh';
  const file = path.join(dir, 'scripts', script);
  const dist = path.join(dir, 'mcp', 'project-manager', 'dist');
  for (const d of [bin, path.dirname(file), dist]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(REPO, 'scripts', script), file);
  fs.copyFileSync(path.join(REPO, 'mcp-manifest.json'), path.join(dir, 'mcp-manifest.json'));
  fs.writeFileSync(path.join(dist, 'index.js'), '');
  const bash = findBash();
  const paths = [bin, path.dirname(process.execPath)];
  if (!ps) paths.push(...(WIN ? [path.dirname(bash), path.resolve(bash, '../../usr/bin')] : ['/bin', '/usr/bin']));
  for (const name of ['npm', 'codex', 'claude']) {
    const stub = ps ? [
      '@echo off', `echo stub ${name} %*`, 'if "%2"=="remove" echo %* > %~n0-removed.txt',
      'if not "%2"=="get" exit /b 0',
      'if not "%4"=="" exit /b 9', 'echo diagnostic 1>&2',
      `if "%FAIL_GET%"=="${name}" exit /b 7`, 'exit /b 0',
    ].join('\r\n') : [
      '#!/bin/bash', `echo "stub ${name} $*"`, `if [[ "$2" == remove ]]; then echo "$*" > ${name}-removed.txt; fi`,
      '[[ "$2" == get ]] || exit 0',
      '[[ $# -eq 3 ]] || exit 9', 'echo diagnostic >&2',
      `[[ "$FAIL_GET" != ${name} ]] || exit 7`, 'exit 0',
    ].join('\n');
    fs.writeFileSync(path.join(bin, name + (ps ? '.cmd' : '')), stub, { mode: 0o755 });
  }
  // Keep shell startup files and exported functions from shadowing the stub executables.
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(?:PATH$|BASH_ENV$|BASH_FUNC_)/i.test(key)));
  Object.assign(env, { PATH: paths.join(path.delimiter), HOME: dir, USERPROFILE: dir });
  const run = (fail = '', dry = false) => spawnSync(ps ? path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe') : bash,
    ps ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...(dry ? ['-DryRun'] : [])]
      : [slash(file), ...(dry ? ['--dry-run'] : [])],
    { cwd: dir, env: { ...env, FAIL_GET: fail }, encoding: 'utf8', windowsHide: true });
  return { run, removed: path.join(dir, 'claude-removed.txt') };
}

for (const sh of SHELLS) {
  describe(sh.name, { skip: sh.skip }, () => {
    test('only writes use Claude user scope, get accepts warnings but fails closed on either CLI error', () => {
      const { run, removed } = registrationFixture(sh.name.includes('ps1'));
      const plan = run('', true);
      assert.equal(plan.status, 3, plan.stdout + plan.stderr);
      assert.match(plan.stdout, /^\[dry-run\] claude mcp get project-manager$/m);
      assert.doesNotMatch(plan.stdout, /stub /);
      assert.equal(fs.existsSync(removed), false);
      const ok = run();
      assert.equal(ok.status, 3, ok.stdout + ok.stderr);
      assert.equal(fs.readFileSync(removed, 'utf8').trim(), 'mcp remove project-manager -s user');
      assert.match(ok.stdout, /stub claude mcp add project-manager -s user -- node /);
      assert.match(ok.stdout, /^stub claude mcp get project-manager$/m);
      assert.match(ok.stdout, /^stub codex mcp get project-manager$/m);
      assert.match(ok.stdout + ok.stderr, /diagnostic/);
      assert.match(ok.stdout, /Step 4\/4/);
      for (const cli of ['claude', 'codex']) {
        const bad = run(cli);
        assert.equal(bad.status, 1, bad.stdout + bad.stderr);
        assert.match(bad.stdout + bad.stderr, new RegExp(cli + ' mcp get failed'));
        assert.doesNotMatch(bad.stdout, /Step 4\/4/);
      }
    });

    test('reads mcp-manifest.json and only prints the build and the registration', () => {
      const r = sh.run(path.join(tempDir(), 'missing', 'kit-local.json'));
      assert.match(r.stdout, /resolved command: node \S*mcp[\\/]project-manager[\\/]dist[\\/]index\.js/);
      assert.match(r.stdout, /\[dry-run\] npm run build/);
      assert.doesNotMatch(r.stdout, /\[action\]/);
    });

    test('a missing local config exits 3 with the --init-local remedy and does not run deploy-kit', () => {
      const cfg = path.join(tempDir(), 'missing', 'kit-local.json');
      const r = sh.run(cfg);
      assert.equal(r.status, 3, r.stdout + r.stderr);
      assert.match(r.stdout, /\[missing\] local config not found/);
      assert.match(r.stdout, /node scripts\/deploy-kit\.mjs --init-local/);
      assert.match(r.stdout, /deploy-kit was not run/);
      assert.doesNotMatch(r.stdout, /deploy-kit: dry-run/);
      assert.equal(fs.existsSync(cfg), false);
    });

    test('a portable Node that does not exist exits 3 with the download and verify steps', () => {
      const dir = tempDir();
      const runtime = path.join(dir, 'rt');
      const cfg = path.join(dir, 'kit-local.json');
      fs.writeFileSync(cfg, JSON.stringify({ runtime: slash(runtime), portable_node: slash(path.join(runtime, 'node-v24.22.2-win-x64', 'node.exe')) }));
      const r = sh.run(cfg);
      assert.equal(r.status, 3, r.stdout + r.stderr);
      assert.match(r.stdout, /\[missing\] portable Node: .*does not exist/);
      assert.match(r.stdout, /https:\/\/nodejs\.org\/dist\/v24\.22\.2\/\S+ and \S+\/SHASUMS256\.txt/);
      assert.match(r.stdout, /--init-local --runtime /);
      assert.doesNotMatch(r.stdout, /deploy-kit: dry-run/);
      assert.equal(fs.existsSync(runtime), false);
    });

    test('portable_node null and an invalid config also exit 3', () => {
      const dir = tempDir();
      const unset = path.join(dir, 'unset.json');
      fs.writeFileSync(unset, JSON.stringify({ runtime: null, portable_node: null }));
      const bad = path.join(dir, 'bad.json');
      fs.writeFileSync(bad, '{bad');
      const r1 = sh.run(unset);
      assert.equal(r1.status, 3, r1.stdout + r1.stderr);
      assert.match(r1.stdout, /portable_node is not set/);
      const r2 = sh.run(bad);
      assert.equal(r2.status, 3, r2.stdout + r2.stderr);
      assert.match(r2.stdout, /not a valid JSON object/);
      assert.match(r2.stdout, /Fix the JSON in /);
    });
  });
}

test('the manifest and both bootstraps name no retired script and no third platform', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'mcp-manifest.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest.servers['project-manager'].trust).sort(), ['claude', 'codex']);
  for (const f of ['bootstrap.ps1', 'bootstrap.sh']) {
    const text = fs.readFileSync(path.join(REPO, 'scripts', f), 'utf8');
    assert.doesNotMatch(text, /gemini/i, `${f} names Gemini`);
    for (const name of RETIRED) {
      assert.equal(text.includes(name), false, `${f} names ${name}`);
      assert.equal(fs.existsSync(path.join(REPO, 'scripts', `${name}.ps1`)), false);
      assert.equal(fs.existsSync(path.join(REPO, 'scripts', `${name}.sh`)), false);
    }
  }
});
