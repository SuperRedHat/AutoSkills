// Tests for the verify command of scripts/autoskills.mjs (scripts/lib/verify/cli.mjs; node:test, zero dependencies).
// Every project is a fresh git repository with a synthetic ledger in an OS temp dir. The commands under test are
// small node scripts of that repository; nothing here reads a real project, pushes or publishes.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from '../../scripts/autoskills.mjs';
import { stateDir } from '../../scripts/lib/ledger-read.mjs';
import { runsDir, settingsFile } from '../../scripts/lib/run-paths.mjs';
import { shellSpec } from '../../scripts/lib/run/verify.mjs';
import { verifyWith, snapshotOf, guardFindings, kitDeploy, readRecords } from '../../scripts/lib/verify/cli.mjs';

const WIN = process.platform === 'win32';
const temps = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

const T = (id, verification_commands, extra = {}) => ({
  id, title: `task ${id}`, description: '', dependencies: [], complexity: 'S', acceptance_criteria: [], files: [],
  module: 'm', needs_manual_review: false, acceptance_mode: 'auto', status: 'in_progress',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', commit_hash: '', notes: '',
  verification_commands, priority: 0, ...extra,
});

const gitIn = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/**
 * A temp project: a git repo with one commit, a ledger and the scripts the commands run. trace.mjs adds its argument
 * to a file next to the project, so a test can see which commands ran, in which order, without a change in the repo.
 */
function project(tasks, { settings = { verify_shell: 'bash' }, git = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autoskills-verify-'));
  temps.push(dir);
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, '.gitignore'), '.claude/state/\n.autoskills/\n');
  fs.writeFileSync(path.join(proj, 'pass.mjs'), 'console.log("fine"); process.exit(0);\n');
  fs.writeFileSync(path.join(proj, 'fail.mjs'), 'console.log("failing on purpose"); process.exit(3);\n');
  fs.writeFileSync(path.join(proj, 'sleep.mjs'), 'setTimeout(() => {}, 60000);\n');
  fs.writeFileSync(path.join(proj, 'trace.mjs'),
    "import fs from 'node:fs';\nfs.appendFileSync('../trace.txt', `${process.argv[2]} ${process.pid} ${process.cwd()}\\n`);\nconsole.log('traced', process.argv[2]);\n");
  fs.writeFileSync(path.join(proj, 'make.mjs'), "import fs from 'node:fs';\nfs.writeFileSync('made.txt', 'made by a command\\n');\n");
  fs.writeFileSync(path.join(proj, 'peek.mjs'), "import fs from 'node:fs';\nfs.copyFileSync(process.argv[2], '../peek.json');\n");
  fs.writeFileSync(path.join(proj, 'data.txt'), 'one\n');
  if (git) {
    gitIn(proj, 'init', '-q');
    gitIn(proj, 'config', 'user.name', 'test');
    gitIn(proj, 'config', 'user.email', 'noreply@example.invalid');
    gitIn(proj, 'config', 'commit.gpgsign', 'false');
    gitIn(proj, 'add', '-A');
    gitIn(proj, 'commit', '-q', '-m', 'init');
  }
  if (tasks) {
    fs.mkdirSync(stateDir(proj), { recursive: true });
    fs.writeFileSync(path.join(stateDir(proj), 'tasks.json'), JSON.stringify({ tasks }, null, 2));
    fs.writeFileSync(path.join(stateDir(proj), 'logs.json'), JSON.stringify({ logs: [] }, null, 2));
  }
  if (settings) {
    fs.mkdirSync(path.join(proj, '.autoskills'), { recursive: true });
    fs.writeFileSync(settingsFile(proj), JSON.stringify(settings));
  }
  const traceFile = path.join(dir, 'trace.txt');
  return {
    dir, proj,
    trace: () => (fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').split('\n').filter(Boolean).map((l) => l.split(' ')) : []),
    taskDir: (key) => path.join(runsDir(proj), key),
    record: (key, label) => JSON.parse(fs.readFileSync(path.join(runsDir(proj), key, label, 'record.json'), 'utf8')),
    index: (key) => fs.readFileSync(path.join(runsDir(proj), key, 'verification.log'), 'utf8'),
    setCommands: (id, commands) => {
      const file = path.join(stateDir(proj), 'tasks.json');
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      data.tasks.find((t) => t.id === id).verification_commands = commands;
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    },
  };
}

const sink = () => {
  const chunks = [];
  return { write: (s) => { chunks.push(String(s)); return true; }, text: () => chunks.join('') };
};
async function verify(args, deps) {
  const io = { stdout: sink(), stderr: sink() };
  const code = await verifyWith(args, io, deps);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

/** Every file below a folder (not .git) with its sha256. */
function files(dir) {
  const out = {};
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      if (name === '.git') continue;
      const p = path.join(d, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(dir, p).split(path.sep).join('/')] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const READ_HINT = "A command that only reads a kit script (a lint, a diff, a syntax check) is stopped by its text as well: if that is the case, run the commands with the session's own tool. A call that really deploys is never the session's to run: it waits for the owner.";
const AT = new Date('2026-12-14T08:00:00.000Z');
const clock = { now: () => AT };

describe('a pass', () => {
  test('every command runs as written, in order, each in its own process; the evidence names command, exit code and log', async () => {
    const commands = ['node trace.mjs one', 'node pass.mjs', 'node trace.mjs "two words"'];
    const p = project([T('T1', commands), T('T2', ['node fail.mjs'])]);
    const before = files(p.proj);
    const r = await verify([p.proj, '--task', 'T1', '--label', 'dev1'], clock);
    assert.equal(r.code, 0, r.out + r.err);
    assert.equal(r.err, '');

    const ran = p.trace();
    assert.deepEqual(ran.map((l) => l[0]), ['one', 'two']);
    assert.notEqual(ran[0][1], ran[1][1], 'two processes');

    const rec = p.record('T1', 'dev1');
    const head = gitIn(p.proj, 'rev-parse', 'HEAD');
    assert.equal(rec.fingerprint_end, rec.fingerprint, 'the files are the same after the commands');
    assert.deepEqual({ ...rec, fingerprint: typeof rec.fingerprint, fingerprint_end: typeof rec.fingerprint_end, commands: rec.commands.map(({ ms, ...c }) => ({ ...c, ms: typeof ms })) }, {
      task: 'T1', label: 'dev1', at: AT.toISOString(), checkout: p.proj, shell: 'bash', commit: head, dirty: 0, fingerprint: 'string',
      fingerprint_end: 'string', passed: true, reason: null,
      commands: commands.map((command, i) => ({ command, status: 'passed', exit_code: 0, ms: 'number', log: `.autoskills/runs/T1/dev1/${i + 1}.log` })),
    });
    assert.deepEqual(rec.commands.map((c) => c.command), commands, 'the commands are the ledger text, character for character');

    const logs = commands.map((_, i) => fs.readFileSync(path.join(p.proj, rec.commands[i].log), 'utf8'));
    assert.match(logs[0], /^\$ node trace\.mjs one\ntraced one\r?\n\n\[verify\] exit 0\n$/);
    assert.match(logs[1], /^\$ node pass\.mjs\nfine\r?\n\n\[verify\] exit 0\n$/);
    assert.match(logs[2], /^\$ node trace\.mjs "two words"\ntraced two words\r?\n/);

    const lines = r.out.trimEnd().split('\n');
    assert.equal(lines[0], `[${AT.toISOString()}] dev1  checkout ${p.proj}  shell bash  commit ${head}  changed files 0  snapshot ${rec.fingerprint.slice(0, 12)}`);
    assert.match(lines[1], /^ {2}1 \[exit 0\] \d+\.\d s {2}node trace\.mjs one {2}-> \.autoskills\/runs\/T1\/dev1\/1\.log$/);
    assert.match(lines[2], /^ {2}2 \[exit 0\] \d+\.\d s {2}node pass\.mjs {2}-> \.autoskills\/runs\/T1\/dev1\/2\.log$/);
    assert.match(lines[3], /^ {2}3 \[exit 0\] \d+\.\d s {2}node trace\.mjs "two words" {2}-> \.autoskills\/runs\/T1\/dev1\/3\.log$/);
    assert.equal(lines[4], '  result: passed, 3 of 3 command(s) exited 0');
    assert.equal(lines[5], `  evidence: ${path.join(p.taskDir('T1'), 'dev1')}`);
    assert.equal(p.index('T1'), `${lines.slice(0, 5).join('\n')}\n`, 'the index holds what was printed');

    const after = files(p.proj);
    const added = Object.keys(after).filter((f) => !(f in before)).sort();
    assert.deepEqual(added, ['1.log', '2.log', '3.log', 'record.json'].map((f) => `.autoskills/runs/T1/dev1/${f}`).concat('.autoskills/runs/T1/verification.log').sort());
    for (const f of Object.keys(before)) assert.equal(after[f], before[f], `${f} is unchanged`);
  });

  test('the first failure ends the pass: its exit code is kept and the rest is marked not run', async () => {
    const commands = ['node trace.mjs first', 'node fail.mjs', 'node trace.mjs never', 'node pass.mjs'];
    const p = project([T('T1', commands)]);
    const r = await verify([p.proj, '--task', 'T1', '--label', 'dev1'], clock);
    assert.equal(r.code, 1);
    assert.deepEqual(p.trace().map((l) => l[0]), ['first']);
    const rec = p.record('T1', 'dev1');
    assert.equal(rec.passed, false);
    assert.equal(rec.reason, 'command 2 exited 3');
    assert.deepEqual(rec.commands.map((c) => [c.status, c.exit_code, c.log]), [
      ['passed', 0, '.autoskills/runs/T1/dev1/1.log'], ['failed', 3, '.autoskills/runs/T1/dev1/2.log'], ['not_run', null, null], ['not_run', null, null],
    ]);
    assert.match(fs.readFileSync(path.join(p.proj, rec.commands[1].log), 'utf8'), /failing on purpose\r?\n\n\[verify\] exit 3\n$/);
    assert.deepEqual(fs.readdirSync(path.join(p.taskDir('T1'), 'dev1')).sort(), ['1.log', '2.log', 'record.json']);
    const lines = r.out.trimEnd().split('\n');
    assert.match(lines[2], /^ {2}2 \[exit 3\] \d+\.\d s {2}node fail\.mjs {2}-> /);
    assert.equal(lines[3], '  3 [not run]  node trace.mjs never');
    assert.equal(lines[4], '  4 [not run]  node pass.mjs');
    assert.equal(lines[5], '  result: FAILED, command 2 exited 3; 2 command(s) not run');
    assert.equal(p.index('T1'), `${lines.slice(0, 6).join('\n')}\n`);
  });

  test('a command that does not end in time has no exit code and does not pass', async () => {
    const p = project([T('T1', ['node sleep.mjs', 'node trace.mjs never'])]);
    const r = await verify([p.proj, '--task', 'T1', '--label', 'slow', '--timeout-min', '0.03'], clock);
    assert.equal(r.code, 1);
    const rec = p.record('T1', 'slow');
    assert.deepEqual(rec.commands.map((c) => [c.status, c.exit_code]), [['timed_out', null], ['not_run', null]]);
    assert.equal(rec.reason, 'command 1 did not finish in 0.03 min');
    assert.match(r.out, /^ {2}1 \[ended after 0\.03 min, no exit code\] \d+\.\d s {2}node sleep\.mjs {2}-> /m);
    assert.match(r.out, /^ {2}result: FAILED, command 1 did not finish in 0\.03 min; 1 command\(s\) not run$/m);
    assert.deepEqual(p.trace(), []);
  });

  test('a command that cannot be started does not pass; a shell that is not there fails before anything is written', async () => {
    const p = project([T('T1', ['node pass.mjs', 'node trace.mjs never'])]);
    const nowhere = { ...clock, shellSpec: () => ({ cmd: path.join(p.dir, 'no-such-shell.exe'), argv: [] }) };
    const r = await verify([p.proj, '--task', 'T1', '--label', 'broken'], nowhere);
    assert.equal(r.code, 1);
    const rec = p.record('T1', 'broken');
    assert.deepEqual(rec.commands.map((c) => [c.status, c.exit_code]), [['not_started', null], ['not_run', null]]);
    assert.equal(rec.reason, 'command 1 could not start');
    assert.match(r.out, /^ {2}1 \[could not start: .+\] /m);

    const missing = { ...clock, shellSpec: () => { throw new Error('verify_shell is bash, but Git for Windows bash.exe was not found'); } };
    const none = await verify([p.proj, '--task', 'T1', '--label', 'noshell'], missing);
    assert.equal(none.code, 1);
    assert.equal(none.out, '');
    assert.match(none.err, /bash\.exe was not found/);
    assert.equal(fs.existsSync(path.join(p.taskDir('T1'), 'noshell')), false);
  });

  test('PowerShell is the default shell; with it a failed native command counts as exit 1', { skip: !WIN }, async () => {
    const p = project([T('T1', ['node trace.mjs ps', 'node fail.mjs'])], { settings: null });
    const r = await verify([p.proj, '--task', 'T1', '--label', 'ps'], clock);
    assert.equal(r.code, 1);
    const rec = p.record('T1', 'ps');
    assert.equal(rec.shell, 'powershell');
    assert.deepEqual(rec.commands.map((c) => [c.status, c.exit_code]), [['passed', 0], ['failed', 1]]);
    assert.deepEqual(p.trace().map((l) => l[0]), ['ps']);
    const bash = await verify([p.proj, '--task', 'T1', '--label', 'bash', '--shell', 'bash'], clock);
    assert.equal(bash.code, 1);
    assert.equal(p.record('T1', 'bash').commands[1].exit_code, 3, '--shell goes before the project setting; bash keeps the exit code');
  });

  test('bash is Git for Windows bash, never the WSL launcher', { skip: !WIN }, () => {
    const spec = shellSpec('bash', 'x');
    assert.match(spec.cmd, /bash\.exe$/i);
    assert.doesNotMatch(spec.cmd, /system32|windowsapps/i);
  });

  test('--checkout: the commands run in that folder, the evidence stays with the project', async () => {
    const p = project([T('T1', ['node trace.mjs there'])]);
    const tree = path.join(p.dir, 'tree');
    gitIn(p.proj, 'worktree', 'add', '-q', tree, '-b', 'side');
    const r = await verify([p.proj, '--task', 'T1', '--checkout', tree, '--label', 'wt'], clock);
    assert.equal(r.code, 0, r.out + r.err);
    const [, , cwd] = fs.readFileSync(path.join(p.dir, 'trace.txt'), 'utf8').trim().split(' ');
    assert.equal(fs.realpathSync(cwd), fs.realpathSync(tree));
    assert.equal(p.record('T1', 'wt').checkout, tree);
    assert.equal(fs.existsSync(path.join(tree, '.autoskills')), false);
    assert.ok(fs.existsSync(path.join(p.taskDir('T1'), 'wt', '1.log')));
  });

  test('--name with --cmd runs commands that are not in the ledger and needs no ledger', async () => {
    const p = project(null, { settings: null });
    const r = await verify([p.proj, '--name', 'defaults', '--cmd', 'node trace.mjs a', '--cmd', 'node trace.mjs b', '--shell', 'bash', '--label', 'q1'], clock);
    assert.equal(r.code, 0, r.out + r.err);
    assert.deepEqual(p.trace().map((l) => l[0]), ['a', 'b']);
    assert.equal(p.record('defaults', 'q1').task, 'defaults');
    assert.equal(fs.existsSync(stateDir(p.proj)), false);
  });

  test('a command of several lines runs as one command and is written out in the index line by line', async () => {
    const command = 'node trace.mjs one\nnode trace.mjs two &&\n  node fail.mjs';
    const p = project([T('T1', [command, 'node pass.mjs'])]);
    const r = await verify([p.proj, '--task', 'T1', '--label', 'm'], clock);
    assert.equal(r.code, 1);
    assert.deepEqual(p.trace().map((l) => l[0]), ['one', 'two']);
    const rec = p.record('T1', 'm');
    assert.equal(rec.commands[0].command, command);
    assert.equal(rec.commands[0].exit_code, 3);
    const lines = p.index('T1').split('\n');
    assert.match(lines[1], /^ {2}1 \[exit 3\] \d+\.\d s {2}\(a command of 3 lines, written out below\) {2}-> \.autoskills\/runs\/T1\/m\/1\.log$/);
    assert.deepEqual(lines.slice(2, 5), ['    | node trace.mjs one', '    | node trace.mjs two &&', '    |   node fail.mjs']);
    assert.equal(lines.slice(2, 5).map((l) => l.slice(6)).join('\n'), command, 'the text after the bar is the command, character for character');
    assert.equal(lines[5], '  2 [not run]  node pass.mjs');
    assert.ok(r.out.startsWith(lines.slice(0, 7).join('\n')), 'the same lines on stdout');
  });

  test('a label is used once; without one the pass is named by the time', async () => {
    const p = project([T('T1', ['node pass.mjs'])]);
    assert.equal((await verify([p.proj, '--task', 'T1'], clock)).code, 0);
    assert.deepEqual(fs.readdirSync(p.taskDir('T1')).sort(), ['2026-12-14T08-00-00Z', 'verification.log']);
    const first = files(p.proj);
    const again = await verify([p.proj, '--task', 'T1', '--label', '2026-12-14T08-00-00Z'], clock);
    assert.equal(again.code, 2);
    assert.match(again.err, /was used for T1 already .* evidence is never written over/);
    assert.deepEqual(files(p.proj), first);
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'main'], clock)).code, 0);
    assert.equal(p.index('T1').split('\n').filter((l) => l.startsWith('[')).length, 2, 'the index is appended to');
  });
});

describe('nothing to verify is not a pass', () => {
  test('no commands, an empty command, a task or a ledger that is not there: exit 1, nothing runs, nothing is written', async () => {
    const p = project([T('none', []), T('blank', ['node trace.mjs x', '   ']), T('odd', ['node trace.mjs x', 7])]);
    for (const [args, why] of [
      [['--task', 'none'], /task none has no verification commands; nothing was verified/],
      [['--task', 'blank'], /command 2 is empty or not text; nothing was run/],
      [['--task', 'odd'], /command 2 is empty or not text; nothing was run/],
      [['--task', 'T404'], /no task T404 in the ledger/],
    ]) {
      const r = await verify([p.proj, ...args], clock);
      assert.equal(r.code, 1, args.join(' '));
      assert.equal(r.out, '');
      assert.match(r.err, why);
    }
    assert.deepEqual(p.trace(), []);
    assert.equal(fs.existsSync(runsDir(p.proj)), false);

    const bare = project(null);
    const none = await verify([bare.proj, '--task', 'T1'], clock);
    assert.equal(none.code, 1);
    assert.match(none.err, /no ledger in /);
    fs.mkdirSync(stateDir(bare.proj), { recursive: true });
    fs.writeFileSync(path.join(stateDir(bare.proj), 'tasks.json'), '{ "tasks": [');
    const broken = await verify([bare.proj, '--task', 'T1'], clock);
    assert.equal(broken.code, 1);
    assert.match(broken.err, /tasks\.json/);
    assert.equal((await verify([path.join(bare.dir, 'gone'), '--task', 'T1'], clock)).code, 1);

    const dots = project([T('..', ['node trace.mjs x']), T('.', ['node trace.mjs x'])]);
    for (const id of ['..', '.', '']) {
      const r = await verify([dots.proj, '--task', id, '--label', 'l'], clock);
      assert.equal(r.code, 1, JSON.stringify(id));
      assert.match(r.err, /cannot name an evidence folder/);
    }
    assert.deepEqual(dots.trace(), []);
    assert.equal(fs.existsSync(runsDir(dots.proj)), false);
    assert.equal(fs.existsSync(path.join(dots.proj, '.autoskills', 'l')), false);
    assert.equal((await verify([p.proj, '--task', 'T1', '--checkout', path.join(p.dir, 'gone')], clock)).code, 1);
  });
});

describe('the guard reads every command before any of them runs', () => {
  const stopped = [
    'git push origin main',
    'git -C . push https://github.com/example/demo.git HEAD:main',
    'gh release create v9.9.9',
    'gh pr create --fill',
    'npm publish',
    'bash -c "git push"',
    'node pass.mjs && git push',
    'git clean -fdx',
    'echo "an open quote',
    'node scripts/deploy-kit.mjs --apply',
    'node ./scripts/deploy-kit.mjs --rollback --yes',
    'bash -c "node scripts/deploy-kit.mjs --neutral"',
  ];

  test('what the guard stops, asks about or cannot read is found in either shell', () => {
    for (const shell of ['bash', 'powershell']) {
      for (const command of stopped) {
        if (shell === 'powershell' && command.includes('&&')) continue; // not PowerShell 5.1 syntax: reported as unreadable below
        assert.deepEqual(guardFindings(['node pass.mjs', command], shell).map((f) => f.n), [2], `${shell}: ${command}`);
      }
      assert.deepEqual(guardFindings(['node pass.mjs', 'git status --short', 'git log --oneline -n 3', 'node --test tests/a.test.mjs', 'git diff --check main'], shell), [], shell);
    }
    assert.match(guardFindings(['git push'], 'bash')[0].why, /the guard stops or asks about it: git push/);
    assert.match(guardFindings(['git clean -fdx'], 'bash')[0].why, /git clean that removes ignored files/);
    assert.match(guardFindings(['echo "an open quote'], 'bash')[0].why, /the guard cannot read it/);
    assert.deepEqual(guardFindings(['git push; echo done'], 'powershell').map((f) => f.n), [1]);
    assert.match(guardFindings(['node scripts/deploy-kit.mjs --apply'], 'bash')[0].why, /deploys the kit to the user level .* the owner runs it in a plain terminal/);
  });

  test('the kit\'s own deploy is read from the text of the command, in any checkout; install.mjs only in a checkout of the kit', () => {
    const yes = ['node scripts/deploy-kit.mjs --apply', 'node deploy-kit.mjs --rollback', 'node scripts/DEPLOY-KIT.mjs --neutral --allow-running',
      'node scripts/deploy-kit.mjs --dry-run; node scripts/deploy-kit.mjs --apply', 'pwsh -c "node scripts/deploy-kit.mjs --apply"',
      "node 'scripts/deploy-kit.mjs' '--apply'", 'node scripts/deploy-kit.mjs --apply=now'];
    const no = ['node scripts/deploy-kit.mjs --dry-run --expect-clean', 'node scripts/deploy-kit.mjs --init-local', 'node --test tests/kit/deploy-kit.test.mjs',
      'node scripts/check-kit.mjs --apply-later', 'node tool.mjs --apply', 'node scripts/deploy-kit.mjs --applying', 'node scripts/install.mjs'];
    for (const c of yes) assert.match(kitDeploy(c, null) ?? '', /deploys the kit/, c);
    for (const c of no) assert.equal(kitDeploy(c, null), null, c);

    const kit = project(null);
    const other = project(null);
    for (const f of ['scripts/deploy-kit.mjs', 'scripts/install.mjs', 'hooks/guard.mjs']) {
      fs.mkdirSync(path.dirname(path.join(kit.proj, f)), { recursive: true });
      fs.writeFileSync(path.join(kit.proj, f), '// synthetic\n');
    }
    fs.mkdirSync(path.join(other.proj, 'scripts'));
    fs.writeFileSync(path.join(other.proj, 'scripts', 'install.mjs'), '// a script of another project\n');
    for (const c of ['node scripts/install.mjs', 'node ./scripts/install.mjs --allow-running', 'node "scripts/install.mjs"']) {
      assert.match(kitDeploy(c, kit.proj) ?? '', /installs the kit/, c);
      assert.equal(kitDeploy(c, other.proj), null, c);
    }
    for (const c of ['node scripts/install.mjs --dry-run', 'node scripts/install.mjs --help', 'node --test tests/kit/install.test.mjs', 'node scripts/reinstall.mjs',
      'node scripts/install.mjs --dry-run; node scripts/check-kit.mjs --report-only']) {
      assert.equal(kitDeploy(c, kit.proj), null, c);
    }
    // --dry-run counts for the part of the command it stands in, not for a second start after it.
    for (const c of ['node scripts/install.mjs --dry-run && node scripts/install.mjs', 'node scripts/install.mjs; node scripts/install.mjs --dry-run',
      'node scripts/install.mjs --dry-run\nnode scripts/install.mjs', 'node scripts/install.mjs --dry-run | node scripts/install.mjs --allow-running']) {
      assert.match(kitDeploy(c, kit.proj) ?? '', /installs the kit/, c);
    }
    // The other scripts of the kit that write the user level or other repositories, in the calls that write.
    const writes = [
      ['bash scripts/bootstrap.sh', /bootstrap without --dry-run/], ['bash ./scripts/bootstrap.sh --force', /bootstrap without --dry-run/],
      ['powershell -NoProfile -File scripts/bootstrap.ps1', /bootstrap without --dry-run/], ['powershell -File scripts\\bootstrap.ps1 -Force -Dry', /bootstrap without --dry-run/],
      ['node scripts/restore.mjs --backup b --apply', /restore\.mjs --apply/], ['node scripts/restore.mjs --backup b --only claude --apply', /restore\.mjs --apply/],
      ['node scripts/set-pushurl.mjs --root r --apply', /set-pushurl\.mjs --apply or --revert/], ['node scripts/set-pushurl.mjs --revert log.json', /set-pushurl\.mjs --apply or --revert/],
      ['bash scripts/bootstrap.sh --dry-run && bash scripts/bootstrap.sh', /bootstrap without --dry-run/],
    ];
    const reads = ['bash scripts/bootstrap.sh --dry-run', 'bash scripts/bootstrap.sh --help', 'powershell -File scripts/bootstrap.ps1 -DryRun', 'powershell -File scripts/bootstrap.ps1 -dryrun',
      'node scripts/restore.mjs --backup b', 'node scripts/restore.mjs --backup b --target-root t', 'node scripts/set-pushurl.mjs --root r --dry-run',
      'node scripts/set-pushurl.mjs --revert log.json --dry-run', 'node --test tests/kit/set-pushurl.test.mjs', 'node --test tests/kit/bootstrap.test.mjs', 'node scripts/restore-notes.mjs --apply'];
    for (const [c, why] of writes) {
      assert.match(kitDeploy(c, kit.proj) ?? '', why, c);
      assert.match(kitDeploy(c, kit.proj), /^it writes the user level or other repositories \(.*\): the owner runs it in a plain terminal$/, c);
      assert.equal(kitDeploy(c, other.proj), null, c);
      assert.equal(kitDeploy(c, null), null, c);
    }
    for (const c of reads) assert.equal(kitDeploy(c, kit.proj), null, c);
    // It errs towards stopping: a command that only names the file is stopped too, and the session runs it itself.
    assert.match(kitDeploy('node scripts/lint-kit.mjs --check privacy --path scripts/install.mjs', kit.proj) ?? '', /installs the kit/);
    assert.deepEqual(guardFindings(['node pass.mjs', 'node scripts/install.mjs'], 'bash', kit.proj).map((f) => [f.n, f.kit]), [[2, true]]);
    assert.deepEqual(guardFindings(['git push', 'node scripts/deploy-kit.mjs --apply', 'git push && node scripts/deploy-kit.mjs --apply'], 'bash').map((f) => [f.n, f.kit]), [[1, false], [2, true], [3, false]]);
    assert.deepEqual(guardFindings(['node pass.mjs', 'node scripts/install.mjs'], 'bash', other.proj), []);
    assert.deepEqual(guardFindings(['node pass.mjs', 'node scripts/install.mjs'], 'bash'), []);
  });

  test('install.mjs is stopped when the commands would run in a checkout of the kit, wherever the ledger is', async () => {
    const p = project([T('T1', ['node trace.mjs early', 'node scripts/install.mjs'])]);
    const kit = path.join(p.dir, 'kit');
    for (const f of ['scripts/deploy-kit.mjs', 'scripts/install.mjs', 'hooks/guard.mjs']) {
      fs.mkdirSync(path.dirname(path.join(kit, f)), { recursive: true });
      fs.writeFileSync(path.join(kit, f), '// synthetic\n');
    }
    const r = await verify([p.proj, '--task', 'T1', '--checkout', kit, '--label', 'dev1'], clock);
    assert.equal(r.code, 3);
    assert.match(r.err, /\n  2 node scripts\/install\.mjs\n    it installs the kit to the user level/);
    assert.ok(r.err.endsWith(`\n  ${READ_HINT}\n`), r.err);

    // A syntax check of a kit script is stopped by its text too; the message says what to do with it.
    const lint = project([T('T1', ['node trace.mjs early', 'bash -n scripts/bootstrap.sh'])]);
    const read = await verify([lint.proj, '--task', 'T1', '--checkout', kit, '--label', 'dev1'], clock);
    assert.equal(read.code, 3);
    assert.ok(read.err.endsWith(`\n    it writes the user level or other repositories (bootstrap without --dry-run): the owner runs it in a plain terminal\n  ${READ_HINT}\n`), read.err);
    assert.deepEqual(lint.trace(), []);
    assert.deepEqual(p.trace(), []);
    assert.equal(fs.existsSync(runsDir(p.proj)), false);
  });

  for (const command of stopped) {
    test(`nothing runs and nothing is written when a later command is: ${command}`, async () => {
      const p = project([T('T1', ['node trace.mjs early', command, 'node trace.mjs late'])]);
      const before = files(p.proj);
      const r = await verify([p.proj, '--task', 'T1', '--label', 'dev1'], clock);
      assert.equal(r.code, 3);
      assert.equal(r.out, '');
      assert.match(r.err, /^autoskills verify: nothing was run\. 1 of 3 command\(s\) must not start here; what the guard asks about goes through the session's own tool, a deploy is the owner's:\n/);
      assert.ok(r.err.includes(`\n  2 ${command}\n`), r.err);
      assert.equal(r.err.includes(READ_HINT), /deploy-kit/.test(command), 'the note on commands that only read is for kit scripts');
      assert.deepEqual(p.trace(), []);
      assert.deepEqual(files(p.proj), before);
    });
  }

  test('--cmd is read the same way', async () => {
    const p = project(null);
    const r = await verify([p.proj, '--name', 'q', '--cmd', 'node trace.mjs early', '--cmd', 'git push'], clock);
    assert.equal(r.code, 3);
    assert.deepEqual(p.trace(), []);
    assert.equal(fs.existsSync(runsDir(p.proj)), false);
  });
});

describe('whether a pass still stands', () => {
  test('the fingerprint follows the content of the files, not the commit', () => {
    const p = project([T('T1', ['node pass.mjs'])]);
    const clean = snapshotOf(p.proj);
    assert.equal(clean.commit, gitIn(p.proj, 'rev-parse', 'HEAD'));
    assert.equal(clean.dirty, 0);
    assert.match(clean.fingerprint, /^[0-9a-f]{64}$/);

    fs.writeFileSync(path.join(p.proj, 'data.txt'), 'two\n');
    fs.writeFileSync(path.join(p.proj, 'new.txt'), 'new\n');
    fs.rmSync(path.join(p.proj, 'sleep.mjs'));
    const edited = snapshotOf(p.proj);
    assert.equal(edited.dirty, 3);
    assert.notEqual(edited.fingerprint, clean.fingerprint);

    gitIn(p.proj, 'add', '-A');
    const staged = snapshotOf(p.proj);
    gitIn(p.proj, 'commit', '-q', '-m', 'the same content, committed');
    const committed = snapshotOf(p.proj);
    assert.equal(staged.fingerprint, edited.fingerprint);
    assert.equal(committed.fingerprint, edited.fingerprint, 'committing the verified changes keeps the fingerprint');
    assert.notEqual(committed.commit, clean.commit);
    assert.equal(committed.dirty, 0);

    fs.writeFileSync(path.join(p.proj, 'data.txt'), 'three\n');
    assert.notEqual(snapshotOf(p.proj).fingerprint, committed.fingerprint);
    fs.writeFileSync(path.join(p.proj, 'data.txt'), 'two\n');
    assert.equal(snapshotOf(p.proj).fingerprint, committed.fingerprint, 'the same content again');

    fs.writeFileSync(path.join(stateDir(p.proj), 'tasks.json'), '{"tasks":[]}');
    fs.mkdirSync(path.join(p.proj, '.autoskills', 'runs', 'x'), { recursive: true });
    fs.writeFileSync(path.join(p.proj, '.autoskills', 'runs', 'x', 'a.log'), 'log');
    assert.equal(snapshotOf(p.proj).fingerprint, committed.fingerprint, 'the ledger and the evidence folder do not count');
  });

  test('the ledger folder and .autoskills do not count even when git does not ignore them', () => {
    const p = project([T('T1', ['node pass.mjs'])]);
    fs.writeFileSync(path.join(p.proj, '.gitignore'), '');
    gitIn(p.proj, 'commit', '-q', '-am', 'ignore nothing');
    const a = snapshotOf(p.proj);
    assert.equal(a.dirty, 0, 'state files and run.json are listed by git, and left out here');
    fs.writeFileSync(path.join(stateDir(p.proj), 'logs.json'), '{"logs":[1]}');
    assert.deepEqual(snapshotOf(p.proj), a);
  });

  test('outside a git checkout, below its top folder and before the first commit there is no fingerprint', () => {
    const none = { commit: null, dirty: null, fingerprint: null };
    const plain = project(null, { git: false });
    assert.deepEqual(snapshotOf(plain.proj), none);
    const p = project(null);
    fs.mkdirSync(path.join(p.proj, 'sub'));
    assert.deepEqual(snapshotOf(path.join(p.proj, 'sub')), none);
    const unborn = path.join(p.dir, 'unborn');
    fs.mkdirSync(unborn);
    gitIn(unborn, 'init', '-q');
    assert.deepEqual(snapshotOf(unborn), none);
  });

  test('--check: stands after a commit of the verified changes; stale after an edit, a new file or changed commands', async () => {
    const p = project([T('T1', ['node pass.mjs', 'node trace.mjs x']), T('T2', ['node fail.mjs'])]);
    const check = (...more) => verify([p.proj, '--task', 'T1', '--check', ...more], clock);
    const none = await check();
    assert.equal(none.code, 1);
    assert.match(none.out, /^no evidence: no pass of T1 went through in /);

    fs.writeFileSync(path.join(p.proj, 'data.txt'), 'verified change\n');
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'dev1'], clock)).code, 0);
    const traced = p.trace().length;
    const stands = await check();
    assert.equal(stands.code, 0, stands.out);
    assert.match(stands.out, /^stands: the pass dev1 of 2026-12-14T08:00:00\.000Z \(commit [0-9a-f]{40}\) is for the checkout as it is now \(files git ignores are not compared\); 2 command\(s\), index /);
    assert.equal(p.trace().length, traced, '--check runs nothing');

    gitIn(p.proj, 'commit', '-q', '-am', 'feat: the verified change');
    assert.equal((await check()).code, 0, 'a commit of the same content keeps the evidence');

    fs.writeFileSync(path.join(p.proj, 'data.txt'), 'another change\n');
    const edited = await check();
    assert.equal(edited.code, 1);
    assert.match(edited.out, /^stale: the pass dev1 .* no longer stands: the files are not the same any more \(commit [0-9a-f]{40} now, 1 changed or untracked\)/);
    gitIn(p.proj, 'checkout', '-q', '--', 'data.txt');
    assert.equal((await check()).code, 0);

    fs.writeFileSync(path.join(p.proj, 'extra.txt'), 'x');
    assert.equal((await check()).code, 1, 'an untracked file counts');
    fs.rmSync(path.join(p.proj, 'extra.txt'));
    assert.equal((await check()).code, 0);

    p.setCommands('T1', ['node pass.mjs']);
    const changed = await check();
    assert.equal(changed.code, 1);
    assert.match(changed.out, /the commands are not the same any more/);
    p.setCommands('T1', ['node pass.mjs', 'node trace.mjs x']);
    assert.equal((await check()).code, 0);

    const elsewhere = await check('--checkout', p.dir);
    assert.equal(elsewhere.code, 1);
    assert.match(elsewhere.out, /^no evidence/);
  });

  test('--check: a pass that failed is no evidence; the newest pass that went through is the one compared', async () => {
    const p = project([T('T1', ['node check.mjs'])]);
    fs.writeFileSync(path.join(p.proj, 'check.mjs'), "import fs from 'node:fs'; process.exit(fs.existsSync('fixed.txt') ? 0 : 1);\n");
    gitIn(p.proj, 'add', '-A');
    gitIn(p.proj, 'commit', '-q', '-m', 'check');
    const at = (iso) => ({ now: () => new Date(iso) });
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'r1'], at('2026-12-14T08:00:00Z'))).code, 1);
    assert.equal((await verify([p.proj, '--task', 'T1', '--check'], clock)).code, 1);
    fs.writeFileSync(path.join(p.proj, 'fixed.txt'), 'fixed');
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'r2'], at('2026-12-14T09:00:00Z'))).code, 0);
    fs.writeFileSync(path.join(p.proj, 'fixed.txt'), 'fixed again');
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'r3'], at('2026-12-14T10:00:00Z'))).code, 0);
    assert.deepEqual(readRecords(p.taskDir('T1')).map((r) => [r.label, r.passed]), [['r3', true], ['r2', true], ['r1', false]]);
    const r = await verify([p.proj, '--task', 'T1', '--check'], clock);
    assert.equal(r.code, 0);
    assert.match(r.out, /^stands: the pass r3 /);
    fs.writeFileSync(path.join(p.taskDir('T1'), 'r3', 'record.json'), '{ broken');
    assert.deepEqual(readRecords(p.taskDir('T1')).map((x) => x.label), ['r2', 'r1'], 'a record that cannot be read is skipped');
    const old = await verify([p.proj, '--task', 'T1', '--check'], clock);
    assert.equal(old.code, 1, 'r2 was for other content');
    assert.match(old.out, /^stale: the pass r2 .* the files are not the same any more/);
  });

  test('--check: a pass that fails after one went through takes its place, on the same files too', async () => {
    const p = project(null);
    const at = (iso) => ({ now: () => new Date(iso) });
    const run = (label, command, iso) => verify([p.proj, '--name', 'flaky', '--cmd', command, '--shell', 'bash', '--label', label], at(iso));
    const check = (...more) => verify([p.proj, '--name', 'flaky', '--check', ...more], clock);
    assert.equal((await run('a', 'node pass.mjs', '2026-12-14T08:00:00Z')).code, 0);
    assert.equal((await check()).code, 0);
    assert.equal((await check('--cmd', 'node pass.mjs')).code, 0);
    assert.equal((await run('b', 'node fail.mjs', '2026-12-14T09:00:00Z')).code, 1);
    for (const r of [await check(), await check('--cmd', 'node pass.mjs')]) {
      assert.equal(r.code, 1);
      assert.equal(r.out, 'stale: the newest pass b of 2026-12-14T09:00:00.000Z did not go through (command 1 exited 3); the earlier ones do not count any more\n');
    }
    assert.equal((await run('c', 'node pass.mjs', '2026-12-14T10:00:00Z')).code, 0);
    assert.match((await check()).out, /^stands: the pass c /);
  });

  test('--check does not see a file git ignores, and says so; the same change to a file git lists is seen', async () => {
    const p = project([T('T1', ['node pass.mjs'])]);
    fs.appendFileSync(path.join(p.proj, '.gitignore'), 'local/\n');
    gitIn(p.proj, 'commit', '-q', '-am', 'ignore local/');
    fs.mkdirSync(path.join(p.proj, 'local'));
    fs.writeFileSync(path.join(p.proj, 'local', 'settings.json'), '{"a":1}');
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'a'], clock)).code, 0);
    const before = snapshotOf(p.proj);
    fs.writeFileSync(path.join(p.proj, 'local', 'settings.json'), '{"a":2}');
    assert.deepEqual(snapshotOf(p.proj), before, 'an ignored file is not in the fingerprint');
    const r = await verify([p.proj, '--task', 'T1', '--check'], clock);
    assert.equal(r.code, 0);
    assert.match(r.out, /is for the checkout as it is now \(files git ignores are not compared\)/);
    fs.writeFileSync(path.join(p.proj, 'settings.json'), '{"a":2}');
    assert.equal((await verify([p.proj, '--task', 'T1', '--check'], clock)).code, 1);
  });

  test('a pass that is ended before its last command leaves a record that says so, and --check reads it', async () => {
    const p = project(null);
    const at = (iso) => ({ now: () => new Date(iso) });
    const args = (label, ...commands) => [p.proj, '--name', 'cut', '--shell', 'bash', '--label', label, ...commands.flatMap((c) => ['--cmd', c])];
    assert.equal((await verify(args('a', 'node pass.mjs'), at('2026-12-14T08:00:00Z'))).code, 0);
    assert.equal((await verify(args('b', 'node peek.mjs .autoskills/runs/cut/b/record.json', 'node pass.mjs'), at('2026-12-14T09:00:00Z'))).code, 0);
    const during = JSON.parse(fs.readFileSync(path.join(p.dir, 'peek.json'), 'utf8'));
    const done = p.record('cut', 'b');
    assert.deepEqual({ ...during, reason: null }, { ...done, fingerprint_end: null, passed: false, commands: [] }, 'the record while the commands run');
    assert.equal(during.reason, 'the pass did not finish: it was ended before its last command');
    assert.equal(done.passed, true);
    assert.equal((await verify([p.proj, '--name', 'cut', '--check'], clock)).code, 0);

    // What a pass leaves when it is ended from outside: its folder, a log and the record as it was at the start.
    const cut = path.join(p.taskDir('cut'), 'c');
    fs.mkdirSync(cut);
    fs.writeFileSync(path.join(cut, 'record.json'), JSON.stringify({ ...during, label: 'c', at: '2026-12-14T10:00:00.000Z' }));
    const r = await verify([p.proj, '--name', 'cut', '--check'], clock);
    assert.equal(r.code, 1);
    assert.equal(r.out, 'stale: the newest pass c of 2026-12-14T10:00:00.000Z did not go through (the pass did not finish: it was ended before its last command); the earlier ones do not count any more\n');
  });

  test('files that change while the commands run: the pass says so and stands for the files it started with', async () => {
    const p = project([T('T1', ['node make.mjs', 'node pass.mjs'])]);
    const r = await verify([p.proj, '--task', 'T1', '--label', 'a'], clock);
    assert.equal(r.code, 0, r.out + r.err);
    const rec = p.record('T1', 'a');
    assert.match(rec.fingerprint_end, /^[0-9a-f]{64}$/);
    assert.notEqual(rec.fingerprint_end, rec.fingerprint);
    assert.equal(rec.fingerprint_end, snapshotOf(p.proj).fingerprint);
    const lines = r.out.trimEnd().split('\n');
    assert.equal(lines[3], `  note: the files of the checkout changed while the commands ran (snapshot ${rec.fingerprint_end.slice(0, 12)} at the end); --check compares with the snapshot at the start`);
    assert.equal(lines[4], '  result: passed, 2 of 2 command(s) exited 0');
    assert.equal(p.index('T1'), `${lines.slice(0, 5).join('\n')}\n`);
    const stale = await verify([p.proj, '--task', 'T1', '--check'], clock);
    assert.equal(stale.code, 1);
    assert.match(stale.out, /^stale: the pass a .* the files are not the same any more \(commit [0-9a-f]{40} now, 1 changed or untracked\)/);
    fs.rmSync(path.join(p.proj, 'made.txt'));
    assert.equal((await verify([p.proj, '--task', 'T1', '--check'], clock)).code, 0, 'the files it started with are back');
  });

  test('--check: a checkout git cannot compare never stands', async () => {
    const p = project([T('T1', ['node pass.mjs'])], { git: false });
    assert.equal((await verify([p.proj, '--task', 'T1', '--label', 'a'], clock)).code, 0);
    assert.equal(p.record('T1', 'a').commit, null);
    assert.match(p.index('T1'), /commit \(not a git checkout\) {2}changed files \? {2}snapshot \(none\)/);
    const r = await verify([p.proj, '--task', 'T1', '--check'], clock);
    assert.equal(r.code, 1);
    assert.match(r.out, /the checkout cannot be compared/);
  });
});

describe('the command line', () => {
  test('help exits 0 through the entry; a usage error exits 2 with the usage on stderr and runs nothing', async () => {
    const io = { stdout: sink(), stderr: sink() };
    assert.equal(await main(['verify', '--help'], io), 0);
    assert.match(io.stdout.text(), /^Usage: node scripts\/autoskills\.mjs verify <project dir> --task <id>/);
    assert.match(io.stdout.text(), /Exit codes: 0 every command exited 0 .*; 1 a command failed/s);

    const p = project([T('T1', ['node trace.mjs x'])]);
    for (const [args, why] of [
      [[], /no project dir/], [[p.proj, p.proj, '--task', 'T1'], /more than one project dir/],
      [[p.proj], /give --task <id>, or --name <name> with --cmd/],
      [[p.proj, '--task', 'T1', '--name', 'n', '--cmd', 'x'], /give --task <id>, or --name <name> with --cmd/],
      [[p.proj, '--task', 'T1', '--cmd', 'node pass.mjs'], /--cmd goes with --name/],
      [[p.proj, '--name', 'n'], /--name needs at least one --cmd/],
      [[p.proj, '--name', '../up', '--cmd', 'x'], /--name takes letters, digits/],
      [[p.proj, '--task', 'T1', '--label', 'a/b'], /--label takes letters, digits/],
      [[p.proj, '--task', 'T1', '--label', '..'], /--label takes letters, digits/],
      [[p.proj, '--task', 'T1', '--label', 'verification.log'], /--label cannot be verification\.log: the index of the task has that name/],
      [[p.proj, '--task', 'T1', '--label', 'Verification.LOG'], /--label cannot be verification\.log/],
      [[p.proj, '--task', 'T1', '--shell', 'zsh'], /--shell is powershell or bash/],
      [[p.proj, '--task', 'T1', '--timeout-min', '0'], /--timeout-min takes a number above 0/],
      [[p.proj, '--task', 'T1', '--timeout-min', 'soon'], /--timeout-min takes a number above 0/],
      [[p.proj, '--task', 'T1', '--check', '--label', 'x'], /--check runs nothing/],
      [[p.proj, '--task', 'T1', '--frobnicate'], /frobnicate/],
    ]) {
      const r = await verify(args, clock);
      assert.equal(r.code, 2, args.slice(1).join(' '));
      assert.equal(r.out, '');
      assert.match(r.err, why);
      assert.match(r.err, /Usage: node scripts\/autoskills\.mjs verify/);
    }
    assert.deepEqual(p.trace(), []);
    assert.equal(fs.existsSync(runsDir(p.proj)), false);
  });

  test('a task id that is no file name is kept under a safe name; a project setting that is not allowed is an error', async () => {
    const p = project([T('a/b:c', ['node pass.mjs'])]);
    assert.equal((await verify([p.proj, '--task', 'a/b:c', '--label', 'l'], clock)).code, 0);
    assert.ok(fs.existsSync(path.join(runsDir(p.proj), 'a_b_c', 'l', 'record.json')));
    fs.writeFileSync(settingsFile(p.proj), JSON.stringify({ verify_shell: 'zsh' }));
    const r = await verify([p.proj, '--task', 'a/b:c'], clock);
    assert.equal(r.code, 1);
    assert.match(r.err, /verify_shell must be one of powershell, bash/);
  });
});
