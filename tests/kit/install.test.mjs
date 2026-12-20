// Tests for scripts/install.mjs (node:test, zero dependencies). Nothing here leaves this machine (one download
// test talks to a server on the loopback address; the others replace fetch) or touches the real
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
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  PORTABLE_NODE, MIN_NODE_MAJOR, parseCli, preflight, ensurePortableNode, optionArgs, runtimeFor, runningAgentsNote,
  renameWithRetry, downloadWithRetry, DOWNLOAD_RETRY_WAITS_MS, sweepStaleWork, nodePathProblem, plainCloneExample, UsageError, StepError,
} from '../../scripts/install.mjs';
import { PLAIN_COMMAND_WORD, slash } from '../../scripts/lib/kit-targets.mjs';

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

/** A stand-in for fetch: each step is an Error to throw or a function that returns a Response; the last repeats. */
function scriptedFetch(...steps) {
  const f = async () => {
    const step = steps[Math.min(f.calls++, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step();
  };
  f.calls = 0;
  return f;
}
/** What fetch throws when the server closes the connection half way (seen on a real install, AS3-394). */
const dropped = () => Object.assign(new TypeError('terminated'), { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) });
const whole = (text) => () => new Response(Buffer.from(text));
const FAKE_URL = 'https://example.invalid/node.zip';

test('downloadWithRetry: a dropped connection is tried again and the file arrives whole', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  const sleeps = [];
  const lines = [];
  const fetchImpl = scriptedFetch(dropped(), whole('payload'));
  await downloadWithRetry(FAKE_URL, dest, { fetchImpl, sleep: async (ms) => { sleeps.push(ms); }, log: (line) => lines.push(line) });
  assert.equal(fetchImpl.calls, 2);
  assert.deepEqual(sleeps, [DOWNLOAD_RETRY_WAITS_MS[0]]);
  assert.deepEqual(lines, [`install: download try 1/3 failed (UND_ERR_SOCKET: terminated); trying again in ${DOWNLOAD_RETRY_WAITS_MS[0] / 1000} s`]);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'payload');
  assert.deepEqual(fs.readdirSync(dir), ['node.zip'], 'no .part file stays');
});

test('downloadWithRetry: a body that breaks half way is tried again and no partial file stays', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  const broken = () => new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array([1, 2])); },
    pull(c) { c.error(new TypeError('terminated')); },
  }));
  const fetchImpl = scriptedFetch(broken, whole('the whole file'));
  await downloadWithRetry(FAKE_URL, dest, { fetchImpl, sleep: async () => {}, log: () => {} });
  assert.equal(fetchImpl.calls, 2);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'the whole file');
  assert.deepEqual(fs.readdirSync(dir), ['node.zip']);
});

test('downloadWithRetry: when every try fails it stops after three, says to run again first, and leaves nothing', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  const sleeps = [];
  const fetchImpl = scriptedFetch(dropped());
  await assert.rejects(
    downloadWithRetry(FAKE_URL, dest, { fetchImpl, sleep: async (ms) => { sleeps.push(ms); }, log: () => {} }),
    (e) => e instanceof StepError
      && e.message.startsWith(`cannot download ${FAKE_URL} (UND_ERR_SOCKET: terminated), 3 tries; run this same command again first`)
      && /--node-zip <the file>; the SHA-256 check still applies$/.test(e.message),
  );
  assert.equal(fetchImpl.calls, DOWNLOAD_RETRY_WAITS_MS.length + 1);
  assert.deepEqual(sleeps, [...DOWNLOAD_RETRY_WAITS_MS]);
  assert.deepEqual(fs.readdirSync(dir), [], 'neither the file nor a .part');
});

test('downloadWithRetry: a 5xx answer is tried again; a 4xx answer and a used-up time limit are not', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  const quiet = { sleep: async () => {}, log: () => {} };
  const busy = scriptedFetch(() => new Response('busy', { status: 503, statusText: 'Service Unavailable' }), whole('ok'));
  await downloadWithRetry(FAKE_URL, dest, { fetchImpl: busy, ...quiet });
  assert.equal(busy.calls, 2);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'ok');
  fs.rmSync(dest);

  // An answer that another run gets again: one try, and the hint does not send the user round the same loop.
  for (const [status, statusText] of [[404, 'Not Found'], [400, 'Bad Request'], [401, 'Unauthorized'], [403, 'Forbidden'], [410, 'Gone']]) {
    const final = scriptedFetch(() => new Response(null, { status, statusText }));
    await assert.rejects(downloadWithRetry(FAKE_URL, dest, { fetchImpl: final, ...quiet }),
      (e) => e instanceof StepError
        && e.message.startsWith(`download failed: ${FAKE_URL} answered ${status} ${statusText}; running this same command again will get the same answer: download ${PORTABLE_NODE.url} yourself`)
        && !e.message.includes('run this same command again first')
        && /--node-zip <the file>; the SHA-256 check still applies$/.test(e.message),
      `HTTP ${status}`);
    assert.equal(final.calls, 1, `HTTP ${status} is final`);
  }

  // The stand-in waits for the real time-limit signal, as fetch does, then throws its reason. The signal's
  // timer does not keep the event loop alive (a real fetch holds a socket open), so an interval does it here.
  let slowCalls = 0;
  const slow = async (url, { signal }) => {
    slowCalls++;
    const alive = setInterval(() => {}, 1000);
    try {
      await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); });
    } finally {
      clearInterval(alive);
    }
    throw signal.reason;
  };
  await assert.rejects(downloadWithRetry(FAKE_URL, dest, { fetchImpl: slow, timeoutMs: 20, ...quiet }),
    (e) => e instanceof StepError && /^cannot download .*TimeoutError/.test(e.message) && !/tries/.test(e.message)
      && e.message.includes('; run this same command again first'));
  assert.equal(slowCalls, 1, 'a try that used the whole time limit is not repeated');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('downloadWithRetry: 408 and 429 are tried again like a 5xx answer, with the same waits and the same hint', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  for (const [status, statusText] of [[408, 'Request Timeout'], [429, 'Too Many Requests']]) {
    const sleeps = [];
    const lines = [];
    const once = scriptedFetch(() => new Response(null, { status, statusText }), whole(`after ${status}`));
    await downloadWithRetry(FAKE_URL, dest, { fetchImpl: once, sleep: async (ms) => { sleeps.push(ms); }, log: (line) => lines.push(line) });
    assert.equal(once.calls, 2, `HTTP ${status} gets a second try`);
    assert.deepEqual(sleeps, [DOWNLOAD_RETRY_WAITS_MS[0]]);
    assert.deepEqual(lines, [`install: download try 1/3 failed (answered ${status} ${statusText}); trying again in ${DOWNLOAD_RETRY_WAITS_MS[0] / 1000} s`]);
    assert.equal(fs.readFileSync(dest, 'utf8'), `after ${status}`);
    fs.rmSync(dest);

    const always = scriptedFetch(() => new Response(null, { status, statusText }));
    const waits = [];
    await assert.rejects(downloadWithRetry(FAKE_URL, dest, { fetchImpl: always, sleep: async (ms) => { waits.push(ms); }, log: () => {} }),
      (e) => e instanceof StepError
        && e.message.startsWith(`download failed: ${FAKE_URL} answered ${status} ${statusText}, 3 tries; run this same command again first`)
        && !e.message.includes('will get the same answer'),
      `HTTP ${status} every time`);
    assert.equal(always.calls, DOWNLOAD_RETRY_WAITS_MS.length + 1);
    assert.deepEqual(waits, [...DOWNLOAD_RETRY_WAITS_MS]);
    assert.deepEqual(fs.readdirSync(dir), [], 'neither the file nor a .part');
  }
  // A busy server that never recovers keeps the hint it had: another run may find it free.
  const down = scriptedFetch(() => new Response(null, { status: 503, statusText: 'Service Unavailable' }));
  await assert.rejects(downloadWithRetry(FAKE_URL, dest, { fetchImpl: down, sleep: async () => {}, log: () => {} }),
    (e) => e instanceof StepError && e.message.startsWith(`download failed: ${FAKE_URL} answered 503 Service Unavailable, 3 tries; run this same command again first`));
});

/** The id of a process that has ended (a child that ran and exited). */
function deadPid() {
  const r = spawnSync(process.execPath, ['-e', ''], { windowsHide: true });
  assert.equal(r.status, 0);
  return r.pid;
}

test('sweepStaleWork removes only real .install-<pid> folders whose process is gone', (t) => {
  const root = tempDir();
  const runtime = path.join(root, 'rt');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(outside, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'deep', 'keep.txt'), 'must stay');
  const make = (name) => {
    fs.mkdirSync(path.join(runtime, name, 'unpacked', 'x'), { recursive: true });
    fs.writeFileSync(path.join(runtime, name, 'unpacked', 'x', 'f.bin'), 'half a download');
  };
  // 111 and 112 are gone, 222 runs; the rest are not work folders of an install.
  const untouched = ['.install-abc', '.install-0', '.install-012', '.install-99999999999', '.install-3000000000', '.install-555.bak', 'install-444', '.install-', PORTABLE_NODE.dir, 'hooks'];
  for (const name of ['.install-111', '.install-112', '.install-222', ...untouched]) make(name);
  fs.writeFileSync(path.join(runtime, '.install-333'), 'a file, not a folder');
  let junction = true;
  try { fs.symlinkSync(outside, path.join(runtime, '.install-666'), 'junction'); } catch (e) { junction = false; t.diagnostic(`no junction could be made (${e.code}): the link case did not run`); }
  const alive = (pid) => pid === 222;
  const before = fs.readdirSync(runtime).sort();

  const planLines = [];
  const plan = sweepStaleWork(runtime, { dryRun: true, alive, log: (l) => planLines.push(l) });
  assert.deepEqual(plan.removed.map((p) => path.basename(p)).sort(), ['.install-111', '.install-112']);
  assert.deepEqual(fs.readdirSync(runtime).sort(), before, 'a dry run removes nothing');
  assert.ok(planLines.some((l) => l.startsWith('[plan] would remove ') && l.includes('.install-111')), planLines.join('\n'));

  const lines = [];
  const got = sweepStaleWork(runtime, { alive, log: (l) => lines.push(l) });
  assert.deepEqual(got.removed.map((p) => path.basename(p)).sort(), ['.install-111', '.install-112']);
  assert.deepEqual(got.kept.map((p) => path.basename(p)), ['.install-222']);
  assert.deepEqual(got.failed, []);
  assert.deepEqual(fs.readdirSync(runtime).sort(), before.filter((n) => n !== '.install-111' && n !== '.install-112'));
  for (const name of ['.install-222', ...untouched]) assert.ok(fs.existsSync(path.join(runtime, name, 'unpacked', 'x', 'f.bin')), `${name} keeps its files`);
  assert.equal(fs.readFileSync(path.join(runtime, '.install-333'), 'utf8'), 'a file, not a folder');
  assert.equal(fs.readFileSync(path.join(outside, 'deep', 'keep.txt'), 'utf8'), 'must stay', 'nothing behind a link is removed');
  if (junction) assert.ok(fs.lstatSync(path.join(runtime, '.install-666')).isSymbolicLink(), 'the junction itself stays');
  assert.equal(lines.filter((l) => l.startsWith('[done] removed ')).length, 2, lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('[note] ') && l.includes('.install-222') && l.includes('a process with id 222 is running') && l.includes('delete this folder by hand')), lines.join('\n'));
  assert.equal(lines.length, 3, 'one line for each folder it looked at, none for the others');

  // A folder that cannot be removed is reported; the caller goes on.
  make('.install-777');
  const failLines = [];
  const failed = sweepStaleWork(runtime, { alive, log: (l) => failLines.push(l), remove: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
  assert.deepEqual(failed.failed.map((p) => path.basename(p)), ['.install-777']);
  assert.ok(failLines.some((l) => l.startsWith('[note] could not remove ') && l.includes('(EBUSY); delete it by hand')), failLines.join('\n'));
  assert.ok(fs.existsSync(path.join(runtime, '.install-777')));

  assert.deepEqual(sweepStaleWork(path.join(root, 'no-such-folder'), { log: () => assert.fail('nothing to say') }), { removed: [], kept: [], failed: [] });
});

test('sweepStaleWork: by default a folder is kept for a process that exists and removed for one that ended', () => {
  const runtime = path.join(tempDir(), 'rt');
  const gone = deadPid();
  fs.mkdirSync(path.join(runtime, `.install-${gone}`), { recursive: true });
  fs.mkdirSync(path.join(runtime, `.install-${process.pid}`), { recursive: true });
  const got = sweepStaleWork(runtime, { log: () => {} });
  assert.deepEqual(got.removed.map((p) => path.basename(p)), [`.install-${gone}`]);
  assert.deepEqual(got.kept.map((p) => path.basename(p)), [`.install-${process.pid}`]);
  assert.deepEqual(fs.readdirSync(runtime), [`.install-${process.pid}`]);
});

test('a killed install leaves its work folder behind, and the next sweep removes it', async () => {
  const runtime = path.join(tempDir(), 'rt');
  // A child that gets as far as the download and hangs there, as an install does when its tool's time limit ends it.
  const code = `import { ensurePortableNode } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};
    const hold = setInterval(() => {}, 1000);
    await ensurePortableNode({ runtime: process.argv[1], fetchFile: () => new Promise(() => {}) });
    clearInterval(hold);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, runtime], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    const work = path.join(runtime, `.install-${child.pid}`);
    for (let i = 0; i < 300 && !fs.existsSync(work); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(work), 'the child made its work folder');
    assert.deepEqual(sweepStaleWork(runtime, { log: () => {} }).kept, [work], 'while the install runs its folder is kept');
    child.kill('SIGKILL');
    await exited;
    assert.ok(fs.existsSync(work), 'a kill skips the cleanup: the folder stays');
    const lines = [];
    const got = sweepStaleWork(runtime, { log: (l) => lines.push(l) });
    assert.deepEqual(got.removed, [work]);
    assert.equal(fs.existsSync(work), false);
    assert.deepEqual(lines, [`[done] removed ${work}: an install that was stopped left it (process ${child.pid} is gone)`]);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
});

test('nodePathProblem agrees with the rule deploy-kit applies to the Codex hook command', () => {
  // Made-up folders; the short name with a tilde is how Windows writes a two-word user name without its space.
  const plain = ['C:\\dir\\projects\\AutoSkills\\_private\\rt\\node-v24.22.2-win-x64\\node.exe', 'D:\\dir\\a-b_c.d\\node.exe', 'C:\\dir\\ADALOV~1\\projects\\AutoSkills\\_private\\rt\\x\\node.exe', 'C:\\dir\\c++\\node.exe'];
  const odd = [
    ['C:\\dir\\Ada Lovelace\\projects\\AutoSkills\\_private\\rt\\x\\node.exe', 'a space'],
    ['C:\\dir\\\u5f20\u4e09\\projects\\AutoSkills\\_private\\rt\\x\\node.exe', '"\u5f20", "\u4e09"'],
    ['C:\\dir\\work (old)\\AutoSkills\\_private\\rt\\x\\node.exe', 'a space, "(", ")"'],
    ['C:\\dir\\it\'s\\node.exe', '"\'"'],
    ['C:\\dir\\R&D\\node.exe', '"&"'],
    ['C:\\dir\\caf\u00e9\\node.exe', '"\u00e9"'],
  ];
  for (const p of plain) {
    assert.equal(PLAIN_COMMAND_WORD.test(slash(p)), true, p);
    assert.equal(nodePathProblem(p), null, p);
  }
  for (const [p, found] of odd) {
    assert.equal(PLAIN_COMMAND_WORD.test(slash(p)), false, p);
    const said = nodePathProblem(p);
    assert.ok(said.startsWith(`the portable Node would go to ${slash(p)}, and the hooks cannot use that path: it has ${found}; `), said);
    assert.ok(said.includes(`Clone the kit into a folder whose whole path is like that (for example ${plainCloneExample()}, not a folder under a user name`), said);
  }
  // The example is on this machine's system drive and is itself a path the hooks can use.
  assert.equal(plainCloneExample('E:'), ['E:', 'projects', 'AutoSkills'].join('\\'));
  for (const odd of [undefined, '', 'C', 'C:\\', 'my drive:']) assert.equal(plainCloneExample(odd), ['C:', 'projects', 'AutoSkills'].join('\\'), String(odd));
  assert.equal(nodePathProblem(path.win32.join(plainCloneExample(), '_private', 'rt', PORTABLE_NODE.dir, 'node.exe')), null);
  const configured = nodePathProblem('C:\\dir\\my tools\\node.exe', { configuredIn: 'C:\\dir\\_private\\kit-local.json' });
  assert.ok(configured.startsWith('the local config C:\\dir\\_private\\kit-local.json names the portable Node C:/dir/my tools/node.exe, and the hooks cannot use that path: it has a space; '), configured);
  assert.match(configured, /update portable_node in the config$/);
});

test('downloadWithRetry: the real fetch survives a server that drops the first connection', async () => {
  const dir = tempDir();
  const dest = path.join(dir, 'node.zip');
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (requests === 1) {
      res.writeHead(200, { 'content-length': '1000' });
      res.write('abc');
      setTimeout(() => res.destroy(), 20);
    } else {
      res.end('the whole file');
    }
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const lines = [];
  try {
    await downloadWithRetry(`http://127.0.0.1:${server.address().port}/node.zip`, dest, { sleep: async () => {}, log: (line) => lines.push(line) });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => { server.close(resolve); });
  }
  assert.equal(requests, 2);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^install: download try 1\/3 failed \(/);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'the whole file');
  assert.deepEqual(fs.readdirSync(dir), ['node.zip']);
});

test('ensurePortableNode: a download that only works on the second try still goes through the hash check', async () => {
  const runtime = path.join(tempDir(), 'rt');
  const fetchImpl = scriptedFetch(dropped(), whole('not a node archive'));
  const fetchFile = (url, dest) => downloadWithRetry(url, dest, { fetchImpl, sleep: async () => {}, log: () => {} });
  await assert.rejects(ensurePortableNode({ runtime, fetchFile }), (e) => e instanceof StepError && /SHA-256 mismatch/.test(e.message));
  assert.equal(fetchImpl.calls, 2, 'the second try delivered the file');
  assert.equal(fs.existsSync(runtime), false, 'nothing was extracted and the runtime area is removed again');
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
  assert.match(r1.stdout, /^ {2}1\. Quit and reopen Claude Code and Codex \(quit the apps, not only their windows\)/m);
  assert.match(r1.stdout, /^ {2}2\. Codex: open \/hooks/m);
  // What pushing from Codex needs from the user: his own sign-in, an HTTPS origin, the words to say, his own click.
  assert.match(r1.stdout, /^ {2}4\. To push to GitHub from Codex \(an interactive session on Windows\): sign in to GitHub yourself once in a normal terminal, keep origin an https:\/\/github\.com\/<owner>\/<repo> address, then say "把当前分支推到 GitHub" in the repository and answer the confirmation window yourself\./m);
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

test('a place for the portable Node that the hooks cannot use stops the install before the download', { skip: WINDOWS_ONLY }, () => {
  const sb = sandbox({ node: false });
  // A stand-in zip: were the check missing, the run would end at the hash check (exit 1), not at nodejs.org.
  const bogus = path.join(sb.root, PORTABLE_NODE.archive);
  fs.writeFileSync(bogus, 'not a node archive');
  const spaced = path.join(sb.root, 'my rt');
  const args = sb.args.map((a) => (a === sb.runtime ? spaced : a));
  const before = treeHash(sb.root);
  for (const extra of [[], ['--dry-run']]) {
    const r = run([...args, '--node-zip', bogus, ...extra]);
    assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /^\[path\] the portable Node would go to .*\/my rt\/node-v[\d.]+-win-x64\/node\.exe, and the hooks cannot use that path: it has a space; /m);
    assert.ok(r.stdout.includes(`Clone the kit into a folder whose whole path is like that (for example ${plainCloneExample()}, `), r.stdout);
    assert.match(r.stdout, /^install stopped: the hooks cannot use the portable Node at that path; nothing was downloaded or changed\.$/m);
    assert.doesNotMatch(r.stdout, /install 3\/6/);
    assert.doesNotMatch(r.stdout + r.stderr, /SHA-256 mismatch/);
    assert.deepEqual(treeHash(sb.root), before, 'nothing was written: no runtime area, no local config, nothing deployed');
  }
  // The same for a local config that already names a portable Node at such a path.
  const odd = path.join(sb.root, 'odd place', 'node.exe');
  fs.mkdirSync(path.dirname(odd), { recursive: true });
  fs.writeFileSync(odd, 'fake');
  fs.writeFileSync(sb.localConfig, JSON.stringify({ portable_node: fwd(odd) }));
  const all = treeHash(sb.root);
  const r = run(sb.args);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /^\[path\] the local config .*kit-local\.json names the portable Node .*\/odd place\/node\.exe, and the hooks cannot use that path: it has a space; /m);
  assert.match(r.stdout, /update portable_node in the config$/m);
  assert.deepEqual(treeHash(sb.root), all);
});

test('an install removes the work folder a killed install left and keeps the one of a running process', { skip: WINDOWS_ONLY }, () => {
  const sb = sandbox();
  const gone = path.join(sb.runtime, `.install-${deadPid()}`);
  const running = path.join(sb.runtime, `.install-${process.pid}`);
  for (const dir of [gone, running]) {
    fs.mkdirSync(path.join(dir, 'unpacked'), { recursive: true });
    fs.writeFileSync(path.join(dir, PORTABLE_NODE.archive), 'half a download');
  }
  const before = treeHash(sb.root);
  const dry = run([...sb.args, '--dry-run']);
  assert.equal(dry.status, 0, `${dry.stdout}\n${dry.stderr}`);
  assert.ok(dry.stdout.includes(`[plan] would remove ${gone}: an install that was stopped left it`), dry.stdout);
  assert.deepEqual(treeHash(sb.root), before, 'the dry run removes nothing');

  const r = run(sb.args);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.ok(r.stdout.includes(`[done] removed ${gone}: an install that was stopped left it`), r.stdout);
  assert.ok(r.stdout.includes(`[note] ${running} stays: a process with id ${process.pid} is running`), r.stdout);
  assert.match(r.stdout, /AutoSkills is installed/);
  assert.deepEqual(leftovers(sb.runtime), [path.basename(running)]);
  assert.ok(fs.existsSync(path.join(running, PORTABLE_NODE.archive)), 'the kept folder keeps its files');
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
