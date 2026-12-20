// The verify command of scripts/autoskills.mjs: runs the verification commands of a task for a session, one call for
// the whole list, and keeps the evidence the contract asks for: the command, its exit code and where its log is.
//   verifyCommand(args, io) => exit code     args: <project dir> --task <id> | --name <name> --cmd <command>... [options]
// Each command runs as it is written, in ledger order, in its own process, in the root of the checkout; the first
// one that fails ends the pass and the rest is marked "not run". It reads the ledger and never writes it; the only
// files it writes are below <project>/.autoskills/runs/<task>/.
//
// A session's own tool calls pass the guard hook (hooks/guard.mjs); the commands started here would not. So before
// anything runs, every command is put to the guard's own reading (checkCommand): one that would push, publish or
// clean ignored files, or that the guard cannot read, stops the whole pass with exit 3, and the session runs that
// command through its tool, where the guard and the owner's consent dialog see it. The kit's own deploy stops the
// pass the same way (deploy-kit with --apply, --rollback or --neutral; in a checkout of the kit also install.mjs
// and bootstrap without --dry-run, restore.mjs --apply and set-pushurl.mjs --apply or --revert): the guard has no
// rule for it, and the owner runs it in a plain terminal.
// What stays as with any script a session starts: the session's permission rules and prompts do not see the
// commands one by one. They are the verification commands of the task, written when the task was planned.
//
// Evidence of a pass (label: a name the caller gives, else a time stamp):
//   <project>/.autoskills/runs/<task>/<label>/<n>.log     the full output of command n
//   <project>/.autoskills/runs/<task>/<label>/record.json {task, label, at, checkout, shell, commit, dirty, fingerprint,
//                                                          fingerprint_end, passed, reason,
//                                                          commands: [{command, status, exit_code, ms, log}]}
//   (a command has output_let_go: true when its output was let go before it closed: a process it left behind
//   still held it, or the shell did not end when it was killed at the timeout; see runOne)
//   <project>/.autoskills/runs/<task>/verification.log    the index: one block a pass, appended
// The fingerprint covers, by content, the files git tracks and the untracked files it does not ignore, so --check
// can say whether a pass still stands for the checkout as it is now: committing the verified changes keeps it,
// changing a file loses it. Files git ignores (dependencies, build output, local settings, private folders) are
// neither read nor compared: an ignored folder is where a project keeps what a tool must not open. --check says so.
// Two more things are not compared. File modes (the executable bit): a checkout on Windows does not have them. And
// what git lists as one changed or untracked entry without its content, such as a submodule, a folder with a
// repository of its own, a link or a file name with a line break: the record names those (unseen), and --check
// never says that such a pass stands.
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readLedger, hasLedger, LedgerReadError } from '../ledger-read.mjs';
import { runsDir, safeName, stampOf, readSettings, VERIFY_SHELLS } from '../run-paths.mjs';
import { git, shellSpec, runOne, CLEAN_EXEMPT } from '../run/verify.mjs';
import { checkCommand, ParseError } from '../../../hooks/guard.mjs';

const USAGE = `Usage: node scripts/autoskills.mjs verify <project dir> --task <id> [options]
       node scripts/autoskills.mjs verify <project dir> --name <name> --cmd <command> [--cmd <command>]... [options]
  Runs the verification commands of a task one after the other: each as it is written, in its own process, in the
  root of the checkout. The first one that fails ends the pass; the rest is marked "not run". Prints, for each
  command, the command, its exit code and its log. It reads the ledger and never writes it.
  The commands run like a script the session starts: its permission rules and prompts do not see them one by one.
Options:
  --task <id>          the task whose verification_commands are read from the project's ledger
  --name <name>        with --cmd: the name the evidence is kept under (letters, digits, . _ -; not a Windows
                       device name such as NUL or COM1, and no dot at the end; the same goes for --label)
  --cmd <command>      a command that is not in the ledger (repeatable), e.g. the default checks of the project contract
  --checkout <dir>     where the commands run (default: the project dir), e.g. a worktree of the project
  --shell <shell>      ${VERIFY_SHELLS.join(' or ')} (default: verify_shell of <project>/.autoskills/run.json, else powershell);
                       bash is Git for Windows' bash.exe, never the WSL launcher. The exit code is the shell's:
                       PowerShell reports 1 for a native command that failed, whatever its own code was
  --label <name>       the name of this pass (default: a time stamp); a label that was used is refused
  --timeout-min <n>    a command is ended after n minutes (default: 30, at most 35791)
  --check              run nothing: say whether the newest pass still stands. It does when it went through, the
                       commands are the same, and the checkout holds the same files with the same content (a commit
                       of the verified changes keeps it). Files git ignores are not compared: after a change to
                       dependencies, build output or local settings, run the commands again. File modes are not
                       compared either. When git lists changed, deleted or untracked files, it says how many: the
                       commit the checkout is on does not hold those changes yet. A pass taken while a
                       submodule, a nested repository or a link was listed as changed never stands: their
                       content is not read
  --help               this text
Evidence: <project>/.autoskills/runs/<task or name>/<label>/<n>.log, record.json next to them, and the index
  <project>/.autoskills/runs/<task or name>/verification.log.
Exit codes: 0 every command exited 0 (--check: the evidence still stands); 1 a command failed, was ended at the
  timeout or could not start, there is no command to run, the ledger cannot be read, or --check found the evidence
  missing or stale; 2 usage error; 3 the guard would stop or ask about a command, or a command is the kit's own
  deploy (deploy-kit --apply, --rollback, --neutral; in a checkout of the kit also install.mjs and bootstrap
  without --dry-run, restore.mjs --apply, set-pushurl.mjs --apply or --revert): nothing was run. A command the
  guard asks about goes through the session's own tool; a deploy is the owner's to run.
`;

const KIT_READ_HINT = '  A command that only reads a kit script (a lint, a diff, a syntax check) is stopped by its text as well: if that is the case, run the commands with the session\'s own tool. A call that really deploys is never the session\'s to run: it waits for the owner.';
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// Windows keeps these names for devices, with or without an extension, and does not keep a dot at the end of a name.
// The caller names the evidence folder, so both are refused, on every platform: the evidence can move between them.
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const nameOk = (name) => NAME_RE.test(name) && !WINDOWS_RESERVED.test(name) && !name.endsWith('.');
const NAME_RULE = 'letters, digits, . _ - (at most 64), not a Windows device name (CON, PRN, AUX, NUL, COM0-9, LPT0-9, with or without an extension) and no dot at the end';
const INDEX_NAME = 'verification.log';
const DEFAULT_TIMEOUT_MIN = 30;
const MAX_TIMEOUT_MIN = Math.floor((2 ** 31 - 1) / 60000);

class UsageError extends Error {}
/** The pass cannot start or the evidence cannot be judged: exit 1. */
class VerifyError extends Error {}

/** How many of the paths a snapshot could not read are kept by name in the record. */
const UNSEEN_KEPT = 20;
const exempt = (file) => CLEAN_EXEMPT.some((p) => file === p.slice(0, -1) || file.startsWith(p));

/**
 * What a checkout holds right now: {commit, dirty, fingerprint}. The fingerprint is taken over every file of the
 * checkout as git would store it: the blobs of HEAD, and for each file git lists as changed or untracked the blob its
 * content would make (git hash-object, which writes nothing). So it stays the same when those very changes are
 * committed, and differs as soon as a file differs. dirty counts the listed files. The ledger folder and
 * .autoskills/ are left out. All three are null outside a git repository, below its top folder, before the first
 * commit, or when git fails.
 * unseen (with unseen_count, and only when there is one): the listed paths whose content is not read, because git
 * lists them as one entry: a submodule, a folder that holds a repository of its own, a link, a file whose name has
 * a line break. Such a path stands in the fingerprint as a constant, so a change inside it does not show.
 */
export function snapshotOf(checkout) {
  const none = { commit: null, dirty: null, fingerprint: null };
  const unseen = [];
  const head = git(['--no-optional-locks', 'rev-parse', '--show-prefix', 'HEAD'], checkout);
  if (!head.ok) return none;
  const [prefix, commit] = head.out.split(/\r?\n/);
  if (prefix !== '' || !commit) return none;
  const tree = git(['--no-optional-locks', 'ls-tree', '-r', '-z', 'HEAD'], checkout);
  // --ignore-submodules=none: a project may tell git not to list a submodule with changes inside (submodule.<name>.ignore);
  // such a submodule must still be listed, so that it is named as unseen.
  const status = git(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'], checkout);
  if (!tree.ok || !status.ok) return none;
  const files = new Map();
  for (const entry of tree.out.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const file = entry.slice(tab + 1);
    if (!exempt(file)) files.set(file, entry.slice(0, tab).split(' ')[2]);
  }
  const touched = new Set();
  const parts = status.out.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    if (!parts[i]) continue;
    const listed = [parts[i].slice(3)];
    if (/[RC]/.test(parts[i].slice(0, 2))) { listed.push(parts[i + 1] || ''); i += 1; }
    for (const file of listed) if (file && !exempt(file)) touched.add(file);
  }
  const present = [];
  for (const file of touched) {
    let st = null;
    try { st = fs.lstatSync(path.join(checkout, file)); } catch { /* deleted */ }
    if (!st) files.delete(file);
    else if (st.isFile() && !/[\r\n]/.test(file)) present.push(file);
    else {
      // One entry of git for something with content of its own: nothing below reads it, so it is named.
      unseen.push(file);
      files.set(file, st.isDirectory() ? 'dir' : 'other');
    }
  }
  if (present.length) {
    const r = spawnSync('git', ['-c', 'core.quotepath=off', 'hash-object', '--stdin-paths'], {
      cwd: checkout, input: `${present.join('\n')}\n`, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    });
    const ids = r.status === 0 && !r.error ? String(r.stdout).split(/\r?\n/).filter(Boolean) : [];
    if (ids.length !== present.length) return none;
    present.forEach((file, i) => files.set(file, ids[i]));
  }
  const hash = crypto.createHash('sha256');
  for (const file of [...files.keys()].sort()) hash.update(`${file}\0${files.get(file)}\n`);
  return {
    commit, dirty: touched.size, fingerprint: hash.digest('hex'),
    ...(unseen.length ? { unseen: unseen.sort().slice(0, UNSEEN_KEPT), unseen_count: unseen.length } : {}),
  };
}

const flagRe = (names) => new RegExp(`(?<![A-Za-z0-9-])--(?:${names})(?![A-Za-z0-9-])`);
const KIT_DEPLOY_FLAGS = flagRe('apply|rollback|neutral');
const KIT_INSTALL_READS = flagRe('dry-run|help');
// Where one command ends and the next begins. The first is the separators of both shells; the second adds what
// groups commands: braces, parentheses (so $( ) too) and the backtick. A part is read both ways, so a --dry-run in
// one group does not count for a call in another group, and nothing the first reading stops gets through.
const PART_BREAKS = /[;&|\r\n]+/;
const GROUP_BREAKS = /[;&|\r\n{}()`]+/;
// What makes a call of bootstrap a read: --dry-run, --help, -DryRun, -Help. A PowerShell switch can carry a value
// (-DryRun:$false): it is a read only without one, or with $true or 1.
const BOOTSTRAP_READS = /(?<![A-Za-z0-9-])(?:--dry-run|--help|-DryRun|-Help)(?![A-Za-z0-9-]|:(?!(?:\$true|1)(?![\w.$])))/i;
const KIT_INSTALL = /(?<![A-Za-z0-9._-])install\.mjs(?![A-Za-z0-9._-])/i;
const KIT_FILES = ['scripts/deploy-kit.mjs', 'scripts/install.mjs', 'hooks/guard.mjs'];
const isKitCheckout = (dir) => KIT_FILES.every((f) => fs.existsSync(path.join(dir, ...f.split('/'))));
const scriptRe = (name) => new RegExp(`(?<![A-Za-z0-9._-])${name}(?![A-Za-z0-9._-])`, 'i');
// The other scripts of the kit that write the user level or other repositories: [what the finding names, the script,
// what makes a call of it a write]. bootstrap registers the ledger server for the user, restore.mjs writes a backup
// back over the user's files, set-pushurl.mjs rewrites the remotes of the repositories under a folder.
const KIT_WRITERS = [
  ['bootstrap without --dry-run', scriptRe('bootstrap\\.(?:sh|ps1)'), (part) => !BOOTSTRAP_READS.test(part)],
  ['restore.mjs --apply', scriptRe('restore\\.mjs'), (part) => flagRe('apply').test(part)],
  ['set-pushurl.mjs --apply or --revert', scriptRe('set-pushurl\\.mjs'), (part) => flagRe('apply').test(part) || (flagRe('revert').test(part) && !flagRe('dry-run').test(part))],
];

/**
 * Why a command is the kit's own deploy, or null. The guard has no rule for it, so it is read here, from the text
 * of the command and broadly on purpose: any command that names deploy-kit together with --apply, --rollback or
 * --neutral, quoted or inside another shell or not; and, when the commands run in a checkout of the kit, a part of
 * the command that names install.mjs without --dry-run or --help, or one of KIT_WRITERS in a call that writes. A
 * part is what stands between ; & | and line ends, and also what stands between those, braces, parentheses and
 * backticks: `if (x) { install --dry-run } else { install }` holds a call without --dry-run. Reading both ways
 * stops a read whose --dry-run comes after a group (install.mjs --root $(pwd) --dry-run); the session runs that one.
 * It keeps a mistake from running, not intent, and errs towards stopping: the text is read as it stands, so a name
 * or a flag split by quotes, an escape, a variable or a wildcard is not seen (the guard strips those for a push;
 * nothing does here), nor is a deploy that a script file starts, like a push a script file starts. And a command
 * that only names the files, such as a lint of install.mjs in a kit checkout, is stopped too: the session runs it.
 */
export function kitDeploy(command, checkout) {
  if (/deploy-kit/i.test(command) && KIT_DEPLOY_FLAGS.test(command)) {
    return 'it deploys the kit to the user level (deploy-kit --apply, --rollback or --neutral): the owner runs it in a plain terminal';
  }
  if (!checkout || !isKitCheckout(checkout)) return null;
  const parts = [...command.split(PART_BREAKS), ...command.split(GROUP_BREAKS)];
  if (parts.some((part) => KIT_INSTALL.test(part) && !KIT_INSTALL_READS.test(part))) {
    return 'it installs the kit to the user level (install.mjs without --dry-run): the owner runs it in a plain terminal';
  }
  for (const [what, script, writes] of KIT_WRITERS) {
    if (parts.some((part) => script.test(part) && writes(part))) {
      return `it writes the user level or other repositories (${what}): the owner runs it in a plain terminal`;
    }
  }
  return null;
}

/**
 * The commands that must not start here: [{n, command, why}]. Those the guard would stop, ask about or cannot read
 * (a finding in the dialect of the shell the command will run in counts; so does a command that shell's reading
 * cannot parse), and the kit's own deploy (kitDeploy; checkout: where the commands would run; kit: true marks those).
 */
export function guardFindings(commands, shell, checkout = null) {
  const dialect = shell === 'bash' ? 'bash' : 'ps';
  const found = [];
  commands.forEach((command, i) => {
    let why = null;
    try {
      const f = checkCommand(command, [dialect]);
      if (f.hits.length) why = `the guard stops or asks about it: ${f.hits.join(', ')}`;
      else if (f.cleans.length) why = 'the guard checks every git clean that removes ignored files against the read-only folders';
    } catch (err) {
      if (!(err instanceof ParseError)) throw err;
      why = `the guard cannot read it (${err.message})`;
    }
    const kit = why ? null : kitDeploy(command, checkout);
    if (why || kit) found.push({ n: i + 1, command, why: why ?? kit, kit: Boolean(kit) });
  });
  return found;
}

const linesOf = (command) => command.split(/\r\n|\r|\n/);
const oneLine = (command) => (/[\r\n]/.test(command) ? JSON.stringify(command) : command);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function outcome(c, timeoutMin) {
  if (c.status === 'not_run') return '[not run]';
  if (c.status === 'timed_out') return `[ended after ${timeoutMin} min, no exit code]`;
  if (c.status === 'not_started') return `[could not start: ${c.error}]`;
  if (c.exit_code === null) return '[ended without an exit code]';
  return `[exit ${c.exit_code}]`;
}

/**
 * The index lines of one command. The command stands on its line as it is written; one of several lines is written
 * out below its line instead, each line as it is after "    | " (record.json keeps the exact text, line ends too).
 */
function commandLines(n, c, timeoutMin) {
  const rows = linesOf(c.command);
  const shown = rows.length > 1 ? `(a command of ${rows.length} lines, written out below)` : c.command;
  const head = `  ${n} ${outcome(c, timeoutMin)}${c.status === 'not_run' ? '' : ` ${seconds(c.ms)}`}  ${shown}${c.log ? `  -> ${c.log}` : ''}${c.output_let_go ? '  (the output was let go before it closed: the log stops early and says why)' : ''}`;
  return rows.length > 1 ? [head, ...rows.map((row) => `    | ${row}`)] : [head];
}

function headLine(rec) {
  return `[${rec.at}] ${rec.label}  checkout ${rec.checkout}  shell ${rec.shell}  `
    + `commit ${rec.commit ?? '(not a git checkout)'}  changed files ${rec.dirty ?? '?'}  snapshot ${rec.fingerprint ? rec.fingerprint.slice(0, 12) : '(none)'}`;
}

/** Every record of a task's evidence folder, newest first. A file that cannot be read is skipped. */
export function readRecords(taskDir) {
  if (!fs.existsSync(taskDir)) return [];
  const out = [];
  for (const label of fs.readdirSync(taskDir)) {
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(taskDir, label, 'record.json'), 'utf8'));
      if (rec && typeof rec === 'object' && Array.isArray(rec.commands)) out.push(rec);
    } catch { /* not a pass folder */ }
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const samePath = (a, b) => {
  const [x, y] = [path.resolve(a), path.resolve(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function parse(args) {
  try {
    return parseArgs({
      args,
      options: {
        task: { type: 'string' }, name: { type: 'string' }, cmd: { type: 'string', multiple: true },
        checkout: { type: 'string' }, shell: { type: 'string' }, label: { type: 'string' },
        'timeout-min': { type: 'string' }, check: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      },
      strict: true,
      allowPositionals: true,
    });
  } catch (err) {
    throw new UsageError(err.message);
  }
}

/** What the command line asks for, checked: {project, checkout, key, taskId, commands, shell, label, timeoutMin, check}. */
function plan(args) {
  const { values: o, positionals } = parse(args);
  if (o.help) return { help: true };
  if (positionals.length !== 1) throw new UsageError(positionals.length ? 'more than one project dir' : 'no project dir');
  const project = path.resolve(positionals[0]);
  if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) throw new VerifyError(`${project} is not a folder`);
  if ((o.task === undefined) === (o.name === undefined)) throw new UsageError('give --task <id>, or --name <name> with --cmd');
  if (o.task !== undefined && o.cmd) throw new UsageError('--cmd goes with --name; the commands of --task come from the ledger');
  if (o.name !== undefined && !nameOk(o.name)) throw new UsageError(`--name takes ${NAME_RULE}, got ${JSON.stringify(o.name)}`);
  if (o.name !== undefined && !o.check && !o.cmd) throw new UsageError('--name needs at least one --cmd');
  if (o.label !== undefined && !nameOk(o.label)) throw new UsageError(`--label takes ${NAME_RULE}, got ${JSON.stringify(o.label)}`);
  if (o.label !== undefined && o.label.toLowerCase() === INDEX_NAME) throw new UsageError(`--label cannot be ${INDEX_NAME}: the index of the task has that name`);
  if (o.check && o.label !== undefined) throw new UsageError('--check runs nothing, so it takes no --label');
  const key = o.task ?? o.name;
  // safeName leaves dots alone: an id of dots only would name the runs folder itself, or the one above it. A name
  // Windows keeps for a device, or one that ends in a dot or a space, is not a folder that can be opened as written.
  if (/^\.*$/.test(safeName(key)) || /[.\s]$/.test(key) || WINDOWS_RESERVED.test(safeName(key))) throw new VerifyError(`the task id ${JSON.stringify(key)} cannot name an evidence folder`);
  let timeoutMin = DEFAULT_TIMEOUT_MIN;
  if (o['timeout-min'] !== undefined) {
    timeoutMin = Number(o['timeout-min']);
    // Node runs a timer of more than 2^31-1 ms at once: the command would be ended as it starts.
    if (!Number.isFinite(timeoutMin) || timeoutMin <= 0 || timeoutMin > MAX_TIMEOUT_MIN) throw new UsageError(`--timeout-min takes a number above 0 and at most ${MAX_TIMEOUT_MIN}, got ${JSON.stringify(o['timeout-min'])}`);
  }
  if (o.shell !== undefined && !VERIFY_SHELLS.includes(o.shell)) throw new UsageError(`--shell is ${VERIFY_SHELLS.join(' or ')}, got ${JSON.stringify(o.shell)}`);
  const checkout = path.resolve(o.checkout ?? project);
  if (!fs.existsSync(checkout) || !fs.statSync(checkout).isDirectory()) throw new VerifyError(`the checkout ${checkout} is not a folder`);

  let commands = o.cmd ?? null;
  if (o.task !== undefined) {
    if (!hasLedger(project)) throw new VerifyError(`no ledger in ${project} (expected .claude/state/tasks.json)`);
    const task = readLedger(project).tasks.find((t) => t.id === o.task);
    if (!task) throw new VerifyError(`no task ${o.task} in the ledger`);
    commands = task.verification_commands;
    if (!Array.isArray(commands) || !commands.length) throw new VerifyError(`task ${o.task} has no verification commands; nothing was verified`);
  }
  if (commands) {
    const bad = commands.findIndex((c) => typeof c !== 'string' || !c.trim());
    if (bad >= 0) throw new VerifyError(`command ${bad + 1} is empty or not text; nothing was run`);
  }
  let shell = o.shell;
  if (shell === undefined) {
    try { shell = readSettings(project).verify_shell; } catch (err) { throw new VerifyError(err.message); }
  }
  return {
    project, checkout, key, taskId: o.task ?? null, commands, shell, timeoutMin, check: Boolean(o.check),
    label: o.label ?? null, taskDir: path.join(runsDir(project), safeName(key)),
  };
}

const UNSEEN_WHAT = 'the checkout holds changed or untracked paths whose content is not read (a submodule, a folder with a repository of its own, a link or a name with a line break)';
const unseenOf = (snapshot) => (Array.isArray(snapshot.unseen) ? snapshot.unseen.filter((f) => typeof f === 'string') : []);

function check(p, io) {
  const now = snapshotOf(p.checkout);
  // The newest pass in this checkout decides: one that failed after an earlier one went through takes that one's place.
  const mine = readRecords(p.taskDir).filter((r) => typeof r.checkout === 'string' && samePath(r.checkout, p.checkout));
  if (!mine.some((r) => r.passed === true)) {
    io.stdout.write(`no evidence: no pass of ${p.key} went through in ${p.checkout}\n`);
    return 1;
  }
  const rec = mine[0];
  if (rec.passed !== true) {
    io.stdout.write(`stale: the newest pass ${rec.label} of ${rec.at} did not go through (${rec.reason ?? 'no reason recorded'}); the earlier ones do not count any more\n`);
    return 1;
  }
  const where = `the pass ${rec.label} of ${rec.at} (commit ${rec.commit ?? 'none'})`;
  const stale = (why) => { io.stdout.write(`stale: ${where} no longer stands: ${why}\n`); return 1; };
  if (p.commands && !sameList(rec.commands.map((c) => c.command), p.commands)) return stale('the commands are not the same any more');
  if (!now.fingerprint || !rec.fingerprint) return stale('the checkout cannot be compared (not a git checkout, or git failed)');
  if (now.fingerprint !== rec.fingerprint) return stale(`the files are not the same any more (commit ${now.commit} now, ${now.dirty} changed or untracked)`);
  // A path whose content was not read, then or now, could have changed without a trace in the fingerprint.
  const blind = [...new Set([...unseenOf(rec), ...unseenOf(now)])];
  if (blind.length) {
    io.stdout.write(`stale: ${where} cannot be said to stand: ${UNSEEN_WHAT} (${blind.slice(0, 5).join(', ')}${blind.length > 5 ? ', ...' : ''}); commit or remove them and run the commands again\n`);
    return 1;
  }
  // The fingerprint is the same whether the verified changes are committed or not: say how many paths git still
  // lists as changed, deleted or untracked, so that a commit of part of them is not taken for all of them.
  const open = now.dirty > 0 ? `; note: ${now.dirty} changed or untracked file(s) are not in commit ${now.commit}` : '';
  io.stdout.write(`stands: ${where} is for the checkout as it is now (files git ignores are not compared); ${rec.commands.length} command(s), index ${path.join(p.taskDir, INDEX_NAME)}${open}\n`);
  return 0;
}

async function pass(p, io, deps) {
  const flagged = guardFindings(p.commands, p.shell, p.checkout);
  if (flagged.length) {
    io.stderr.write(`autoskills verify: nothing was run. ${flagged.length} of ${p.commands.length} command(s) must not start here; what the guard asks about goes through the session's own tool, a deploy is the owner's:\n`);
    for (const f of flagged) io.stderr.write(`  ${f.n} ${oneLine(f.command)}\n    ${f.why}\n`);
    // A kit script is found by its name in the text, so a lint, a diff or a syntax check of it lands here too.
    if (flagged.some((f) => f.kit)) io.stderr.write(`${KIT_READ_HINT}\n`);
    return 3;
  }
  // The shell is found before anything is written: a missing bash is a failure of the pass, not of command 1.
  let specs;
  try {
    specs = p.commands.map((c) => deps.shellSpec(p.shell, c, deps.env));
  } catch (err) {
    throw new VerifyError(err.message);
  }
  const at = deps.now();
  const label = p.label ?? stampOf(at);
  const dir = path.join(p.taskDir, label);
  // The folder of the pass is taken by creating it, which fails when it is there: of two passes that choose the
  // same label only one gets it, and the other writes nothing.
  fs.mkdirSync(p.taskDir, { recursive: true });
  try {
    fs.mkdirSync(dir);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    throw new UsageError(`the label ${label} was used for ${p.key} already (${dir}); evidence is never written over, choose another`);
  }
  const rel = (file) => path.relative(p.project, file).split(path.sep).join('/');
  const rec = {
    task: p.key, label, at: at.toISOString(), checkout: p.checkout, shell: p.shell, ...snapshotOf(p.checkout),
    fingerprint_end: null, passed: false, reason: null, commands: [],
  };
  // A pass that is ended from outside (a tool's time limit, a closed window) leaves this record: --check then reads
  // the newest pass as one that did not go through, and does not fall back on an earlier one without a word.
  const recordFile = path.join(dir, 'record.json');
  fs.writeFileSync(recordFile, `${JSON.stringify({ ...rec, reason: 'the pass did not finish: it was ended before its last command' }, null, 2)}\n`);
  const index = [headLine(rec)];
  io.stdout.write(`${index[0]}\n`);
  let failed = null;
  for (const [i, command] of p.commands.entries()) {
    const n = i + 1;
    let c;
    if (failed) {
      c = { command, status: 'not_run', exit_code: null, ms: 0, log: null };
    } else {
      const logFile = path.join(dir, `${n}.log`);
      const r = await runOne({ spec: specs[i], cwd: p.checkout, env: deps.env, timeoutMs: p.timeoutMin * 60000, logFile, command, tag: 'verify' });
      const status = r.timed_out ? 'timed_out' : r.error ? 'not_started' : r.exit_code === 0 ? 'passed' : 'failed';
      c = { command, status, exit_code: r.exit_code, ms: r.ms, log: rel(logFile), ...(r.error ? { error: r.error } : {}), ...(r.output_let_go ? { output_let_go: true } : {}) };
      if (status !== 'passed') {
        failed = status === 'timed_out' ? `command ${n} did not finish in ${p.timeoutMin} min`
          : status === 'not_started' ? `command ${n} could not start`
            : c.exit_code === null ? `command ${n} ended without an exit code` : `command ${n} exited ${c.exit_code}`;
      }
    }
    rec.commands.push(c);
    const lines = commandLines(n, c, p.timeoutMin);
    index.push(...lines);
    io.stdout.write(`${lines.join('\n')}\n`);
  }
  const ran = rec.commands.filter((c) => c.status !== 'not_run').length;
  rec.passed = failed === null;
  rec.reason = failed;
  // The files a pass is evidence for are those it started with; say so when the commands, or anyone else, changed them.
  rec.fingerprint_end = snapshotOf(p.checkout).fingerprint;
  const tail = [];
  if (rec.fingerprint_end !== rec.fingerprint) {
    tail.push(`  note: the files of the checkout changed while the commands ran (snapshot ${rec.fingerprint_end ? rec.fingerprint_end.slice(0, 12) : '(none)'} at the end); --check compares with the snapshot at the start`);
  }
  if (rec.unseen) {
    tail.push(`  note: ${UNSEEN_WHAT}: ${rec.unseen.slice(0, 5).join(', ')}${rec.unseen_count > 5 ? ', ...' : ''}; --check will not say that this pass stands`);
  }
  tail.push(rec.passed
    ? `  result: passed, ${ran} of ${rec.commands.length} command(s) exited 0`
    : `  result: FAILED, ${failed}; ${rec.commands.length - ran} command(s) not run`);
  index.push(...tail);
  fs.writeFileSync(recordFile, `${JSON.stringify(rec, null, 2)}\n`);
  fs.appendFileSync(path.join(p.taskDir, INDEX_NAME), `${index.join('\n')}\n`);
  io.stdout.write(`${tail.join('\n')}\n  evidence: ${dir}\n`);
  return rec.passed ? 0 : 1;
}

/** verifyCommand with the clock, the environment of the commands and the way a shell is started open to tests. */
export async function verifyWith(args, io, deps = {}) {
  const d = { now: () => new Date(), env: process.env, shellSpec, ...deps };
  try {
    const p = plan(args);
    if (p.help) {
      io.stdout.write(USAGE);
      return 0;
    }
    return p.check ? check(p, io) : await pass(p, io, d);
  } catch (err) {
    if (err instanceof UsageError) {
      io.stderr.write(`autoskills verify: ${err.message}\n\n${USAGE}`);
      return 2;
    }
    if (err instanceof VerifyError || err instanceof LedgerReadError) {
      io.stderr.write(`autoskills verify: ${err.message}\n`);
      return 1;
    }
    throw err;
  }
}

export const verifyCommand = (args, io) => verifyWith(args, io);
