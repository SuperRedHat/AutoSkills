// Tests for scripts/install.mjs (node:test, zero dependencies). Nothing here touches the network or the real
// user directory: the command-line runs pass --skip-register (nothing is built or registered) and --home,
// --runtime, --projects-root and --local-config pointing into an OS temp dir; the portable Node is either a
// fake folder or a small zip made here and checked against its own hash through the exported function. Two
// tests read files in the main checkout's git-excluded _private/ (the step-0 restore tool, the real portable
// Node zip) and skip where they are missing.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PORTABLE_NODE, MIN_NODE_MAJOR, parseCli, preflight, ensurePortableNode, optionArgs, runtimeFor, runningAgentsNote,
  renameWithRetry, UsageError, StepError,
} from '../../scripts/install.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(REPO, 'scripts', 'install.mjs');
const DEPLOY_KIT = path.join(REPO, 'scripts', 'deploy-kit.mjs');
// The main checkout (a worktree shares its .git): its git-excluded _private/ holds the step-0 original of the
// restore tool and, on the owner's machine, the real portable Node zip. Both are only read.
const MAIN_CHECKOUT = (() => {
  const r = spawnSync('git', ['-C', REPO, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  return r.status === 0 ? path.dirname(r.stdout.trim()) : REPO;
})();
const STEP0_RESTORE = path.join(MAIN_CHECKOUT, '_private', 'redesign-2026-10', 'step0', 'restore.mjs');
const REAL_NODE_ZIP = path.join(MAIN_CHECKOUT, '_private', 'rt', 'downloads', PORTABLE_NODE.archive);
const WIN = process.platform === 'win32';
const WINDOWS_ONLY = WIN ? false : 'Windows only';
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true }); });
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-test-'));
  temps.push(dir);
  return dir;
}
const fwd = (p) => path.resolve(p).split(path.sep).join('/');
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Relative path -> sha256 (or 'dir') for every entry below dir; {} when dir does not exist. */
function treeHash(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      const rel = path.relative(dir, abs).split(path.sep).join('/');
      if (e.isDirectory()) { out[rel] = 'dir'; walk(abs); } else out[rel] = sha256(abs);
    }
  };
  walk(dir);
  return out;
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

/** A temp machine: empty home, a projects root with one repo, a private folder; the fake portable Node is optional. */
function sandbox({ node = true } = {}) {
  const root = tempDir();
  const sb = {
    root, home: path.join(root, 'home'), runtime: path.join(root, 'rt'), projects: path.join(root, 'projects'),
    privateDir: path.join(root, 'private'),
  };
  sb.localConfig = path.join(sb.privateDir, 'kit-local.json');
  fs.mkdirSync(sb.home, { recursive: true });
  fs.mkdirSync(sb.privateDir, { recursive: true });
  const repo = path.join(sb.projects, 'demo-app');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'remote', 'add', 'origin', 'https://example.invalid/owner/demo-app.git');
  if (node) {
    fs.mkdirSync(path.join(sb.runtime, PORTABLE_NODE.dir), { recursive: true });
    fs.writeFileSync(path.join(sb.runtime, PORTABLE_NODE.dir, 'node.exe'), 'fake');
  }
  sb.args = ['--skip-register', '--home', sb.home, '--runtime', sb.runtime, '--projects-root', sb.projects, '--local-config', sb.localConfig];
  return sb;
}

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** A small zip holding <PORTABLE_NODE.dir>/node.exe, made with Windows' own tar.exe. */
function fakeNodeZip(dir) {
  const src = path.join(dir, 'zip-src');
  fs.mkdirSync(path.join(src, PORTABLE_NODE.dir), { recursive: true });
  fs.writeFileSync(path.join(src, PORTABLE_NODE.dir, 'node.exe'), 'fake portable node');
  const zip = path.join(dir, 'fake-node.zip');
  const r = spawnSync(TAR, ['-a', '-c', '-f', zip, '-C', src, PORTABLE_NODE.dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return zip;
}

const leftovers = (runtime) => (fs.existsSync(runtime) ? fs.readdirSync(runtime).filter((n) => n.startsWith('.install-')) : []);

test('the pinned portable Node matches scripts/bootstrap.ps1', () => {
  const ps = fs.readFileSync(path.join(REPO, 'scripts', 'bootstrap.ps1'), 'utf8');
  assert.equal(/\$portableNodeVersion = '([^']+)'/.exec(ps)?.[1], PORTABLE_NODE.version);
  assert.equal(/\$portableNodeSha256 = '([0-9a-f]{64})'/.exec(ps)?.[1], PORTABLE_NODE.sha256);
  assert.equal(PORTABLE_NODE.dir, `node-v${PORTABLE_NODE.version}-win-x64`);
  assert.equal(PORTABLE_NODE.archive, `${PORTABLE_NODE.dir}.zip`);
  assert.equal(PORTABLE_NODE.url, `https://nodejs.org/dist/v${PORTABLE_NODE.version}/${PORTABLE_NODE.archive}`);
});

test('the restore tool in git is the step-0 original byte for byte', (t) => {
  if (!fs.existsSync(STEP0_RESTORE)) { t.skip('the step-0 original is only in the owner\'s main checkout'); return; }
  assert.equal(sha256(path.join(REPO, 'scripts', 'restore.mjs')), sha256(STEP0_RESTORE));
});

test('deploy-kit --init-local points a new config at the restore tool in git and keeps a set one', () => {
  const sb = sandbox({ node: false });
  const init = () => spawnSync(process.execPath, [DEPLOY_KIT, '--init-local', '--runtime', sb.runtime, '--projects-root', sb.projects,
    '--local-config', sb.localConfig], { encoding: 'utf8' });
  let r = init();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(sb.localConfig, 'utf8')).restore_tool, fwd(path.join(REPO, 'scripts', 'restore.mjs')));
  const other = fwd(path.join(sb.root, 'elsewhere', 'restore.mjs'));
  const cfg = JSON.parse(fs.readFileSync(sb.localConfig, 'utf8'));
  cfg.restore_tool = other;
  fs.writeFileSync(sb.localConfig, `${JSON.stringify(cfg, null, 2)}\n`);
  r = init();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(sb.localConfig, 'utf8')).restore_tool, other, 'a set restore_tool stays');
});

test('runningAgentsNote lists Claude Code and Codex processes, or says why it cannot', () => {
  const list = [
    { pid: 11, name: 'claude.exe', command_line: 'claude' },
    { pid: 12, name: 'notepad.exe', command_line: 'notepad' },
    { pid: 13, name: 'node.exe', command_line: 'node node_modules/@openai/codex/bin/codex.js' },
  ];
  const note = runningAgentsNote(() => list);
  assert.match(note, /2 Claude Code or Codex process\(es\) running/);
  assert.match(note, /claude\.exe \(pid 11\)/);
  assert.match(note, /node\.exe \(pid 13\)/);
  assert.doesNotMatch(note, /notepad/);
  assert.equal(runningAgentsNote(() => [list[1]]), null);
  assert.match(runningAgentsNote(() => { throw new Error('no CIM'); }), /cannot list the running processes \(no CIM\)/);
});

test('renameWithRetry waits out a short lock and gives up on other errors', () => {
  let calls = 0;
  const flaky = () => { calls += 1; if (calls < 3) throw Object.assign(new Error('busy'), { code: 'EPERM' }); };
  renameWithRetry('a', 'b', { rename: flaky, waitMs: 1 });
  assert.equal(calls, 3);
  calls = 0;
  const missing = () => { calls += 1; throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
  assert.throws(() => renameWithRetry('a', 'b', { rename: missing, waitMs: 1 }), StepError);
  assert.equal(calls, 1, 'no retry on ENOENT');
  calls = 0;
  const locked = () => { calls += 1; throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
  assert.throws(() => renameWithRetry('a', 'b', { rename: locked, tries: 4, waitMs: 1 }), StepError);
  assert.equal(calls, 4);
});

test('parseCli: defaults, paths and usage errors', () => {
  const d = parseCli([]);
  assert.equal(d.dryRun, false);
  assert.equal(d.skipRegister, false);
  assert.equal(d.localConfigGiven, false);
  assert.equal(d.localConfig, path.join(REPO, '_private', 'kit-local.json'));
  const p = parseCli(['--skip-register', '--home', 'h', '--node-zip', 'z.zip', '--dry-run']);
  assert.equal(p.home, path.resolve('h'));
  assert.equal(p.nodeZip, path.resolve('z.zip'));
  assert.equal(p.dryRun, true);
  for (const bad of [['--bogus'], ['--home', 'h'], ['--runtime', ' '], ['extra']]) {
    assert.throws(() => parseCli(bad), UsageError, bad.join(' '));
  }
});

test('preflight lists every missing prerequisite and nothing else', () => {
  const all = { git: 'g', npm: 'n', 'powershell.exe': 'p', claude: 'c', codex: 'x' };
  const finder = (have) => (cmd) => have[cmd] ?? null;
  assert.deepEqual(preflight({ platform: 'win32', nodeVersion: 'v22.1.0', find: finder(all) }).problems, []);
  const bad = preflight({ skipRegister: true, platform: 'linux', nodeVersion: `v${MIN_NODE_MAJOR - 2}.0.0`, find: finder({}) });
  assert.equal(bad.problems.length, 3);
  assert.match(bad.problems.join('\n'), /Windows only/);
  assert.match(bad.problems.join('\n'), new RegExp(`Node ${MIN_NODE_MAJOR} or newer`));
  assert.match(bad.problems.join('\n'), /git is not on PATH/);
  const noCli = preflight({ platform: 'win32', nodeVersion: 'v20.0.0', find: finder({ git: 'g', npm: 'n', 'powershell.exe': 'p' }) });
  assert.equal(noCli.problems.length, 1);
  assert.match(noCli.problems[0], /neither the claude nor the codex command/);
  const one = preflight({ platform: 'win32', nodeVersion: 'v24.0.0', find: finder({ git: 'g', npm: 'n', 'powershell.exe': 'p', codex: 'x' }) });
  assert.deepEqual(one.problems, []);
  assert.deepEqual(one.clis, { claude: null, codex: 'x' });
  // --skip-register needs neither npm, PowerShell nor a CLI.
  assert.deepEqual(preflight({ skipRegister: true, platform: 'win32', nodeVersion: 'v20.0.0', find: finder({ git: 'g' }) }).problems, []);
});

test('optionArgs carries the recorded deploy options; runtimeFor follows deploy-kit --init-local', () => {
  assert.deepEqual(optionArgs(null), []);
  assert.deepEqual(optionArgs({ deploy_options: { claude_contract: 'inline', retire_legacy_agents: true } }),
    ['--claude-contract', 'inline', '--retire-legacy-agents']);
  assert.deepEqual(optionArgs({ deploy_options: { claude_contract: 'bogus', retire_legacy_agents: 'yes' } }), []);
  const lc = path.join(os.tmpdir(), 'x', 'kit-local.json');
  assert.equal(runtimeFor({ runtime: path.resolve('r'), localConfig: lc }, null), path.resolve('r'));
  const elsewhere = path.join(os.tmpdir(), 'elsewhere', 'rt');
  assert.equal(runtimeFor({ localConfig: lc }, { runtime: elsewhere.split(path.sep).join('/') }), elsewhere);
  assert.equal(runtimeFor({ localConfig: lc }, null), path.join(path.dirname(lc), 'rt'));
});

test('ensurePortableNode: kept when configured or present, planned on a dry run', async () => {
  const dir = tempDir();
  const never = async () => { throw new Error('must not download'); };
  const exe = path.join(dir, 'custom', 'node.exe');
  fs.mkdirSync(path.dirname(exe), { recursive: true });
  fs.writeFileSync(exe, 'x');
  const runtime = path.join(dir, 'rt');
  assert.equal((await ensurePortableNode({ runtime, config: { portable_node: exe }, fetchFile: never })).status, 'configured');
  const dry = await ensurePortableNode({ runtime, config: { portable_node: path.join(dir, 'gone.exe') }, dryRun: true, fetchFile: never });
  assert.equal(dry.status, 'would-fetch');
  assert.equal(dry.source, PORTABLE_NODE.url);
  assert.equal(fs.existsSync(runtime), false, 'a dry run creates nothing');
  fs.mkdirSync(path.join(runtime, PORTABLE_NODE.dir), { recursive: true });
  await assert.rejects(ensurePortableNode({ runtime, fetchFile: never }), StepError, 'a folder without node.exe is not replaced');
  fs.writeFileSync(path.join(runtime, PORTABLE_NODE.dir, 'node.exe'), 'x');
  assert.equal((await ensurePortableNode({ runtime, fetchFile: never })).status, 'present');
});

test('ensurePortableNode: a download with the wrong hash is deleted and nothing is extracted', async () => {
  const runtime = path.join(tempDir(), 'rt');
  let fetched = null;
  const fetchFile = async (url, dest) => { fetched = dest; fs.writeFileSync(dest, 'not a node archive'); };
  await assert.rejects(ensurePortableNode({ runtime, fetchFile }), (e) => e instanceof StepError && /SHA-256 mismatch/.test(e.message));
  assert.ok(fetched, 'the download was attempted');
  assert.equal(fs.existsSync(fetched), false, 'the bad download is deleted');
  assert.equal(fs.existsSync(runtime), false, 'a runtime area the failed fetch created is removed again');
});

test('ensurePortableNode: a zip with the expected hash is unpacked into place, from a file or a download', { skip: WIN && fs.existsSync(TAR) ? false : 'needs Windows tar.exe' }, async () => {
  const dir = tempDir();
  const zip = fakeNodeZip(dir);
  const expected = { ...PORTABLE_NODE, sha256: sha256(zip) };
  const rt1 = path.join(dir, 'rt1');
  const a = await ensurePortableNode({ runtime: rt1, nodeZip: zip, expected });
  assert.equal(a.status, 'installed');
  assert.equal(fs.readFileSync(path.join(rt1, PORTABLE_NODE.dir, 'node.exe'), 'utf8'), 'fake portable node');
  assert.ok(fs.existsSync(zip), 'a --node-zip file is the user\'s and stays');
  assert.deepEqual(leftovers(rt1), []);
  const rt2 = path.join(dir, 'rt2');
  let fetched = null;
  const b = await ensurePortableNode({ runtime: rt2, expected, fetchFile: async (url, dest) => { fetched = dest; fs.copyFileSync(zip, dest); } });
  assert.equal(b.status, 'installed');
  assert.ok(fs.existsSync(path.join(rt2, PORTABLE_NODE.dir, 'node.exe')));
  assert.equal(fs.existsSync(fetched), false, 'the download is removed after unpacking');
  assert.deepEqual(leftovers(rt2), []);
});

test('usage errors exit 2', () => {
  for (const args of [['--bogus'], ['--home', 'x'], ['--node-zip', '']]) assert.equal(run(args).status, 2, args.join(' '));
});

test('a fresh install runs end to end, and a second run changes nothing', { skip: WINDOWS_ONLY }, () => {
  const sb = sandbox();
  const r1 = run(sb.args);
  assert.equal(r1.status, 0, `${r1.stdout}\n${r1.stderr}`);
  assert.match(r1.stdout, /is already there/);
  assert.match(r1.stdout, /deploy-kit: deploy id \S+/);
  assert.match(r1.stdout, /check-kit: \d+ PASS, \d+ WARN, \d+ FAIL/, 'check-kit ran');
  assert.match(r1.stdout, /AutoSkills is installed/);
  // The installer's own summary, not deploy-kit's lines.
  assert.match(r1.stdout, /^roll back with \(in .+\): node scripts\/deploy-kit\.mjs --rollback \S+/m);
  assert.match(r1.stdout, /^Left for you:$/m);
  assert.match(r1.stdout, /^ {2}2\. Codex: open \/hooks/m);
  const cfg = JSON.parse(fs.readFileSync(sb.localConfig, 'utf8'));
  assert.equal(cfg.restore_tool, fwd(path.join(REPO, 'scripts', 'restore.mjs')));
  assert.equal(cfg.portable_node, fwd(path.join(sb.runtime, PORTABLE_NODE.dir, 'node.exe')));
  for (const rel of [['.claude', 'AGENTS.md'], ['.codex', 'AGENTS.md'], ['.claude', 'skills', 'project-next', 'SKILL.md'], ['.claude', 'settings.json']]) {
    assert.ok(fs.existsSync(path.join(sb.home, ...rel)), rel.join('/'));
  }
  assert.ok(fs.existsSync(path.join(sb.runtime, 'hooks', 'guard.mjs')));
  const before = treeHash(sb.home);
  const r2 = run(sb.args);
  assert.equal(r2.status, 0, `${r2.stdout}\n${r2.stderr}`);
  assert.match(r2.stdout, /\[ok\] the local config names /);
  assert.match(r2.stdout, /the plan is empty/);
  assert.match(r2.stdout, /nothing new to deploy/);
  assert.deepEqual(treeHash(sb.home), before, 'the second run changes nothing in the home');
  // A dry run with a local config in place plans through deploy-kit and still writes nothing.
  const all = treeHash(sb.root);
  const r3 = run([...sb.args, '--dry-run']);
  assert.equal(r3.status, 0, `${r3.stdout}\n${r3.stderr}`);
  assert.match(r3.stdout, /deploy-kit: dry-run, nothing is written/);
  assert.match(r3.stdout, /dry run done: nothing was changed/);
  assert.deepEqual(treeHash(sb.root), all, 'the dry run wrote nothing');
});

test('a fresh install from the real portable Node zip checks, unpacks and deploys it', { skip: WIN && fs.existsSync(REAL_NODE_ZIP) ? false : 'needs Windows and the real zip in the main checkout\'s _private/rt/downloads/' }, () => {
  const sb = sandbox({ node: false });
  const zipBefore = sha256(REAL_NODE_ZIP);
  const r1 = run([...sb.args, '--node-zip', REAL_NODE_ZIP]);
  assert.equal(r1.status, 0, `${r1.stdout}\n${r1.stderr}`);
  assert.match(r1.stdout, new RegExp(`\\[done\\] .+ checked \\(SHA-256 ${PORTABLE_NODE.sha256}\\) and unpacked to `));
  const exe = path.join(sb.runtime, PORTABLE_NODE.dir, 'node.exe');
  const v = spawnSync(exe, ['-v'], { encoding: 'utf8' });
  assert.equal(v.stdout.trim(), `v${PORTABLE_NODE.version}`);
  assert.equal(JSON.parse(fs.readFileSync(sb.localConfig, 'utf8')).portable_node, fwd(exe));
  assert.deepEqual(leftovers(sb.runtime), []);
  assert.match(r1.stdout, /deploy-kit: deploy id \S+/);
  assert.match(r1.stdout, /check-kit: \d+ PASS, \d+ WARN, \d+ FAIL/);
  assert.match(r1.stdout, /^roll back with \(in .+\): node scripts\/deploy-kit\.mjs --rollback \S+/m);
  assert.equal(sha256(REAL_NODE_ZIP), zipBefore, 'the --node-zip file is only read');
  const r2 = run(sb.args);
  assert.equal(r2.status, 0, `${r2.stdout}\n${r2.stderr}`);
  assert.match(r2.stdout, /\[ok\] the local config names /);
  assert.match(r2.stdout, /the plan is empty/);
});

test('a portable Node zip with the wrong hash stops the install before anything is written', { skip: WINDOWS_ONLY }, () => {
  const sb = sandbox({ node: false });
  const bogus = path.join(sb.root, PORTABLE_NODE.archive);
  fs.writeFileSync(bogus, 'not a node archive');
  const r = run([...sb.args, '--node-zip', bogus]);
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /SHA-256 mismatch/);
  assert.equal(fs.existsSync(sb.runtime), false, 'no runtime area, no portable Node');
  assert.equal(fs.existsSync(sb.localConfig), false, 'no local config');
  assert.deepEqual(treeHash(sb.home), {}, 'nothing deployed');
  assert.ok(fs.existsSync(bogus), 'the --node-zip file stays');
});

test('--dry-run writes nothing', { skip: WINDOWS_ONLY }, () => {
  const sb = sandbox({ node: false });
  const before = treeHash(sb.root);
  const r = run([...sb.args, '--dry-run']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /would fetch https:\/\/nodejs\.org\//);
  assert.match(r.stdout, /dry run done: nothing was changed/);
  assert.deepEqual(treeHash(sb.root), before);
});
