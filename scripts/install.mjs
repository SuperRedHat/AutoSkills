#!/usr/bin/env node
// One command that installs the AutoSkills kit on a Windows machine from a fresh clone (AS3-392). It chains
// the existing pieces and adds only what a new machine lacks:
//   1. prerequisites: Windows, Node 20 or newer (this process), git; unless --skip-register also npm,
//      PowerShell and at least one of the claude and codex CLIs on PATH. Nothing is installed here.
//   2. portable Node (the hooks run on it, ADR-006): kept when the local config already names one that
//      exists or <runtime>/node-v24.22.2-win-x64/node.exe is there; otherwise the zip is downloaded from
//      nodejs.org (or taken from --node-zip), its SHA-256 checked against the hash pinned below (the same as
//      scripts/bootstrap.ps1) before anything is extracted, and unpacked with Windows' own tar.exe
//      (Expand-Archive when tar fails). A mismatch deletes the download and stops with exit 1. A network
//      error or an HTTP 5xx, 408 or 429 answer is tried again (3 tries in all, 3 s and 8 s apart); any other
//      4xx answer stops at once and the message does not say to run again; the hash check is the same.
//      Before any of that the place the portable Node would get is checked: deploy-kit writes that path as
//      the first word of the Codex hook command, so a path with a space, a quote or a character outside ASCII
//      stops here with exit 2 and nothing downloaded (the plan of step 5 would refuse it as a conflict). A
//      .install-<pid> work folder that a killed install left in the runtime area is removed.
//   3. node scripts/deploy-kit.mjs --init-local: the local config and the read-only canary under _private/. A
//      new config points restore_tool at scripts/restore.mjs.
//   4. scripts/bootstrap.ps1 (Windows PowerShell, -ExecutionPolicy Bypass for that process only): build and
//      register the project-manager MCP server with the CLIs found. Skipped with --skip-register. The
//      registration (~/.claude.json, ~/.codex/config.toml, through the CLIs) is outside deploy-kit's backup;
//      a rollback leaves it, claude mcp remove project-manager -s user and codex mcp remove project-manager
//      undo it.
//   5. node scripts/deploy-kit.mjs --dry-run, then --apply --allow-running, both with the deploy_options the
//      local config records. The owner chose to let running Claude Code and Codex sessions through
//      (2026-11-27): they are listed before the apply and need a restart afterwards. deploy-kit keeps its
//      backup, journal and automatic rollback.
//   6. node scripts/check-kit.mjs --report-only, then what is left for the user: restart both platforms,
//      trust the hook in Codex /hooks, the rollback command.
// Running it again changes nothing that is already in place: the portable Node is not fetched again and the
// deploy plan is empty.
//
// Usage:
//   node scripts/install.mjs [--dry-run] [--skip-register] [--node-zip <file>]
//                            [--home <dir>] [--runtime <dir>] [--projects-root <dir>] [--local-config <file>]
//   --dry-run        prints what would happen; downloads, writes and registers nothing (deploy-kit plans only
//                    when the local config exists).
//   --skip-register  no build and no MCP registration (tests, or a machine where it is done already).
//   --node-zip       use this node-v24.22.2-win-x64.zip instead of downloading it; the hash check still applies.
//   --home, --runtime, --projects-root, --local-config: the deploy-kit roots, for tests. --home needs
//                    --skip-register, because the registration always goes to the real user.
//
// Exit codes: 0 = installed (with --dry-run: the plan printed). 1 = a step failed (download, hash check,
// extraction, bootstrap, deploy-kit; a failed apply is rolled back by deploy-kit). 2 = usage error, a
// missing prerequisite or a kit folder whose path the hooks cannot use (the remedy is printed).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { KIT_REPO, DEFAULT_LOCAL_CONFIG, PLAIN_COMMAND_WORD, slash } from './lib/kit-targets.mjs';
import { listProcesses, isAgentProcess } from './deploy-kit.mjs';

const SELF = fileURLToPath(import.meta.url);
const WIN = process.platform === 'win32';
const DEPLOY_KIT = path.join(KIT_REPO, 'scripts', 'deploy-kit.mjs');
const CHECK_KIT = path.join(KIT_REPO, 'scripts', 'check-kit.mjs');
const BOOTSTRAP = path.join(KIT_REPO, 'scripts', 'bootstrap.ps1');

/** The portable Node the hooks run on; version and hash must match scripts/bootstrap.ps1 (a test checks). */
export const PORTABLE_NODE = Object.freeze({
  version: '24.22.2',
  dir: 'node-v24.22.2-win-x64',
  archive: 'node-v24.22.2-win-x64.zip',
  sha256: 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2',
  url: 'https://nodejs.org/dist/v24.22.2/node-v24.22.2-win-x64.zip',
});
export const MIN_NODE_MAJOR = 20;

export class UsageError extends Error {}
export class StepError extends Error {}

const USAGE = 'usage: node scripts/install.mjs [--dry-run] [--skip-register] [--node-zip <file>] '
  + '[--home <dir>] [--runtime <dir>] [--projects-root <dir>] [--local-config <file>]';

/**
 * Parse the command line.
 * @param {string[]} argv
 * @returns {{dryRun: boolean, skipRegister: boolean, nodeZip?: string, home?: string, runtime?: string,
 *   projectsRoot?: string, localConfig: string, localConfigGiven: boolean}}
 * @throws {UsageError}
 */
export function parseCli(argv) {
  let a;
  try {
    ({ values: a } = parseArgs({
      args: argv, allowPositionals: false, strict: true,
      options: {
        'dry-run': { type: 'boolean' }, 'skip-register': { type: 'boolean' }, 'node-zip': { type: 'string' },
        home: { type: 'string' }, runtime: { type: 'string' }, 'projects-root': { type: 'string' }, 'local-config': { type: 'string' },
        help: { type: 'boolean' },
      },
    }));
  } catch (e) {
    throw new UsageError(e.message);
  }
  for (const k of ['node-zip', 'home', 'runtime', 'projects-root', 'local-config']) {
    if (a[k] !== undefined && !a[k].trim()) throw new UsageError(`--${k} needs a path`);
  }
  if (a.home !== undefined && !a['skip-register']) {
    throw new UsageError('--home goes with --skip-register: the MCP registration always writes to the real user');
  }
  const abs = (p) => (p === undefined ? undefined : path.resolve(p));
  return {
    help: !!a.help,
    dryRun: !!a['dry-run'],
    skipRegister: !!a['skip-register'],
    nodeZip: abs(a['node-zip']),
    home: abs(a.home),
    runtime: abs(a.runtime),
    projectsRoot: abs(a['projects-root']),
    localConfig: path.resolve(a['local-config'] ?? DEFAULT_LOCAL_CONFIG),
    localConfigGiven: a['local-config'] !== undefined,
  };
}

/** First match of a command on PATH (where.exe on Windows), or null. */
export function which(cmd) {
  const r = WIN
    ? spawnSync('where.exe', [cmd], { encoding: 'utf8', windowsHide: true })
    : spawnSync('sh', ['-c', `command -v "${cmd}"`], { encoding: 'utf8' });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || null;
}

/**
 * Check the prerequisites. Reads only.
 * @param {{skipRegister?: boolean, platform?: string, nodeVersion?: string, find?: (cmd: string) => string|null}} [o]
 * @returns {{problems: string[], clis: {claude: string|null, codex: string|null}}}
 */
export function preflight({ skipRegister = false, platform = process.platform, nodeVersion = process.version, find = which } = {}) {
  const problems = [];
  if (platform !== 'win32') {
    problems.push(`AutoSkills installs on Windows only (this is ${platform}); on macOS or Linux only scripts/bootstrap.sh (the ledger server) exists`);
  }
  const major = Number(/^v?(\d+)\./.exec(nodeVersion)?.[1]);
  if (!(major >= MIN_NODE_MAJOR)) {
    problems.push(`Node ${MIN_NODE_MAJOR} or newer is needed (this is ${nodeVersion}): install Node.js LTS, e.g. winget install OpenJS.NodeJS.LTS`);
  }
  if (!find('git')) problems.push('git is not on PATH: install Git for Windows, e.g. winget install Git.Git');
  const clis = { claude: null, codex: null };
  if (!skipRegister) {
    if (!find('npm')) problems.push('npm is not on PATH (it comes with Node.js): reinstall Node.js LTS');
    if (!find('powershell.exe') && !find('powershell')) problems.push('Windows PowerShell (powershell.exe) is not on PATH');
    clis.claude = find('claude');
    clis.codex = find('codex');
    if (!clis.claude && !clis.codex) {
      problems.push('neither the claude nor the codex command is on PATH: install Claude Code or Codex first, then run this again');
    }
  }
  return { problems, clis };
}

const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Read a local config, or null when it does not exist. */
function readConfig(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new StepError(`the local config ${file} cannot be read (${e.message}); fix it or move it aside and run this again`);
  }
}

/** The runtime area deploy-kit --init-local will use: --runtime, then the config's, then <config folder>/rt. */
export function runtimeFor({ runtime, localConfig }, config = readConfig(localConfig)) {
  if (runtime) return runtime;
  if (config?.runtime) return path.resolve(config.runtime);
  return path.join(path.dirname(localConfig), 'rt');
}

const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
/** The pauses before the second and the third try; the number of tries is one more than the length. */
export const DOWNLOAD_RETRY_WAITS_MS = Object.freeze([3000, 8000]);
/** The 4xx answers that ask for another try later (Request Timeout, Too Many Requests). */
const RETRY_STATUSES = new Set([408, 429]);
const MANUAL_DOWNLOAD = `download ${PORTABLE_NODE.url} yourself (curl.exe -L -o <file> <url>, or a browser) and run this again with --node-zip <the file>; the SHA-256 check still applies`;
/** The closing hint after a failure that another run may cure: a network error, a busy server, a slow line. */
const RUN_AGAIN_FIRST = `run this same command again first (a dropped connection usually works the second time); if it fails again, ${MANUAL_DOWNLOAD}`;
/** The closing hint after an answer that another run will get again: 404 and the other 4xx answers not tried again. */
const RUN_AGAIN_IS_NO_USE = `running this same command again will get the same answer: ${MANUAL_DOWNLOAD}`;

/**
 * Fetch url into dest. A network error (a dropped connection, and also a name that does not resolve, a refused
 * connection or a TLS failure: this function does not tell them apart) and an HTTP 5xx, 408 or 429 answer are
 * tried again after a pause (a Retry-After header is not read); any other 4xx answer and a try that used up the
 * whole time limit are not. The closing hint says to run again first, except after a 4xx answer that was not
 * tried again: there it says that another run will get the same answer. The file is
 * written only after the whole body has arrived, so a failed try leaves nothing behind. The caller checks the
 * hash: a retry cannot get around it.
 * @param {string} url
 * @param {string} dest
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number, waitsMs?: readonly number[],
 *   sleep?: (ms: number) => Promise<unknown>, log?: (line: string) => void}} [o] replaced by the tests
 * @throws {StepError} every try failed, or the failure is not worth another try
 */
export async function downloadWithRetry(url, dest, {
  fetchImpl = fetch, timeoutMs = DOWNLOAD_TIMEOUT_MS, waitsMs = DOWNLOAD_RETRY_WAITS_MS,
  sleep = delay, log = (line) => console.error(line),
} = {}) {
  const part = `${dest}.part`;
  const tries = waitsMs.length + 1;
  for (let n = 1; ; n++) {
    const signal = AbortSignal.timeout(timeoutMs);
    let body = null;
    let failed = null;
    try {
      const res = await fetchImpl(url, { signal });
      if (res.ok) {
        body = Buffer.from(await res.arrayBuffer());
      } else {
        await res.body?.cancel().catch(() => {});
        const why = `answered ${res.status} ${res.statusText}`;
        const again = res.status >= 500 || RETRY_STATUSES.has(res.status);
        failed = { why, said: `download failed: ${url} ${why}`, again, hint: again ? RUN_AGAIN_FIRST : RUN_AGAIN_IS_NO_USE };
      }
    } catch (e) {
      // Network errors, DNS, proxies (fetch does not read HTTPS_PROXY) and the time limit end here.
      const why = `${e.cause?.code || e.cause?.message || e.name}: ${e.message}`;
      failed = { why, said: `cannot download ${url} (${why})`, again: !signal.aborted, hint: RUN_AGAIN_FIRST };
    }
    if (!failed) {
      fs.rmSync(part, { force: true });
      try {
        fs.writeFileSync(part, body);
        renameWithRetry(part, dest);
      } finally {
        fs.rmSync(part, { force: true });
      }
      return;
    }
    if (!failed.again || n >= tries) {
      throw new StepError(`${failed.said}${n > 1 ? `, ${n} tries` : ''}; ${failed.hint}`);
    }
    log(`install: download try ${n}/${tries} failed (${failed.why}); trying again in ${waitsMs[n - 1] / 1000} s`);
    await sleep(waitsMs[n - 1]);
  }
}

const download = (url, dest) => downloadWithRetry(url, dest);

/** renameSync that waits out a short lock (a virus scanner reading the fresh files: EPERM, EBUSY, EACCES). */
export function renameWithRetry(from, to, { tries = 10, waitMs = 500, rename = fs.renameSync } = {}) {
  for (let i = 1; ; i++) {
    try {
      rename(from, to);
      return;
    } catch (e) {
      if (i >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
        throw new StepError(`cannot move ${from} to ${to} (${e.code || e.message}); close programs that may hold it (a virus scan) and run this again`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
}

function extractZip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  // Windows' own bsdtar reads zip files; the tar of Git for Windows does not, so call it by full path.
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) {
    const r = spawnSync(tar, ['-xf', zip, '-C', dest], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0) return;
  }
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
    'Expand-Archive -LiteralPath $env:AS_ZIP -DestinationPath $env:AS_DEST -Force'],
  { encoding: 'utf8', windowsHide: true, env: { ...process.env, AS_ZIP: zip, AS_DEST: dest } });
  if (ps.error || ps.status !== 0) {
    throw new StepError(`cannot extract ${zip}: ${ps.error?.message || (ps.stderr || '').trim().split(/\r?\n/)[0] || `exit ${ps.status}`}`);
  }
}

/** The work folder of one install: <runtime>/.install-<its process id>. */
const WORK_DIR = /^\.install-([1-9]\d{0,9})$/;

/** True when a process with this id exists (EPERM: it exists and belongs to another account). */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * Remove the work folders that a killed install left in the runtime area. An install removes its own folder
 * when it ends, also on an error; a kill (a tool's time limit, a closed terminal) skips that. Only a real
 * folder named exactly .install-<process id> whose process is gone is removed. A link or junction, a file,
 * any other name and the folder of a process that exists stay: an id can belong to a second install that is
 * running, or to another program that got the id later, and the two cannot be told apart from here, so the
 * line says to delete the folder by hand. A folder that cannot be removed is reported and the install goes on.
 * @param {string} runtime
 * @param {{dryRun?: boolean, alive?: (pid: number) => boolean, log?: (line: string) => void,
 *   remove?: (dir: string) => void}} [o] dryRun: report, remove nothing
 * @returns {{removed: string[], kept: string[], failed: string[]}} full paths; with dryRun, removed lists what would go
 */
export function sweepStaleWork(runtime, {
  dryRun = false, alive = pidAlive, log = (line) => console.log(line),
  remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
} = {}) {
  const out = { removed: [], kept: [], failed: [] };
  let names;
  try { names = fs.readdirSync(runtime); } catch { return out; }
  for (const name of names) {
    const pid = Number(WORK_DIR.exec(name)?.[1]);
    if (!(pid >= 1 && pid <= 0x7fffffff)) continue;
    const dir = path.join(runtime, name);
    let st;
    try { st = fs.lstatSync(dir); } catch { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    if (alive(pid)) {
      out.kept.push(dir);
      log(`[note] ${dir} stays: a process with id ${pid} is running (a second install, or another program that got the same id); if no install is running, delete this folder by hand`);
    } else if (dryRun) {
      out.removed.push(dir);
      log(`[plan] would remove ${dir}: an install that was stopped left it (process ${pid} is gone)`);
    } else {
      try {
        remove(dir);
        out.removed.push(dir);
        log(`[done] removed ${dir}: an install that was stopped left it (process ${pid} is gone)`);
      } catch (e) {
        out.failed.push(dir);
        log(`[note] could not remove ${dir} (${e.code || e.message}); delete it by hand`);
      }
    }
  }
  return out;
}

/** The characters a path may hold and still be one plain word: see PLAIN_COMMAND_WORD in lib/kit-targets.mjs. */
const PLAIN_CHAR = /[A-Za-z0-9_.:/+~-]/;

/** A clone folder on this machine's system drive whose path is one plain word: <system drive>\projects\AutoSkills. */
export function plainCloneExample(systemDrive = process.env.SystemDrive) {
  const drive = /^[A-Za-z]:$/.test(systemDrive || '') ? systemDrive : 'C:';
  return [drive, 'projects', 'AutoSkills'].join('\\');
}

/**
 * Why the hooks cannot use this place for the portable Node, or null when they can. deploy-kit writes the
 * path unquoted as the first word of the Codex hook command, and its plan reports a conflict for anything but
 * one plain word (lib/kit-targets.mjs). That is step 5, after the download and the build; asking here stops
 * the install before either.
 * @param {string} exe where node.exe is or would be
 * @param {{configuredIn?: string|null}} [o] the local config that names this path, when one does
 * @returns {string|null}
 */
export function nodePathProblem(exe, { configuredIn = null } = {}) {
  const word = slash(exe);
  if (PLAIN_COMMAND_WORD.test(word)) return null;
  const odd = [...new Set([...word].filter((c) => !PLAIN_CHAR.test(c)))].map((c) => (c === ' ' ? 'a space' : `"${c}"`));
  const found = odd.length ? `it has ${odd.join(', ')}` : 'it does not start with a letter, a digit or one of _ . : / + -';
  const rule = 'the Codex hook command starts with this path unquoted, so it may hold only ASCII letters, digits and the characters _ . - + ~';
  if (configuredIn) {
    return `the local config ${configuredIn} names the portable Node ${word}, and the hooks cannot use that path: ${found}; ${rule}. `
      + 'Move the portable Node to a folder with such a path and update portable_node in the config';
  }
  return `the portable Node would go to ${word}, and the hooks cannot use that path: ${found}; ${rule}. `
    + `Clone the kit into a folder whose whole path is like that (for example ${plainCloneExample()}, not a folder under a user name with a space or a non-English letter) and run this command there`;
}

/**
 * Make sure the portable Node is in the runtime area.
 * @param {{runtime: string, config?: object|null, nodeZip?: string, dryRun?: boolean,
 *   expected?: {dir: string, archive: string, sha256: string, url: string}, fetchFile?: (url: string, dest: string) => Promise<void>}} o
 * @returns {Promise<{status: 'configured'|'present'|'would-fetch'|'installed', exe: string, source?: string}>}
 * @throws {StepError} the download, the hash check or the extraction failed; nothing was extracted into place
 */
export async function ensurePortableNode({ runtime, config = null, nodeZip, dryRun = false, expected = PORTABLE_NODE, fetchFile = download }) {
  if (config?.portable_node && fs.existsSync(config.portable_node)) return { status: 'configured', exe: path.resolve(config.portable_node) };
  const target = path.join(runtime, expected.dir);
  const exe = path.join(target, 'node.exe');
  if (fs.existsSync(exe)) return { status: 'present', exe };
  if (fs.existsSync(target)) throw new StepError(`${target} exists but has no node.exe; move it aside and run this again`);
  const source = nodeZip || expected.url;
  if (dryRun) return { status: 'would-fetch', exe, source };
  if (nodeZip && !fs.existsSync(nodeZip)) throw new StepError(`--node-zip ${nodeZip} does not exist`);

  const runtimeIsNew = !fs.existsSync(runtime);
  fs.mkdirSync(runtime, { recursive: true });
  const work = path.join(runtime, `.install-${process.pid}`);
  fs.mkdirSync(work, { recursive: true });
  let done = false;
  try {
    let zip = nodeZip;
    if (!zip) {
      zip = path.join(work, expected.archive);
      await fetchFile(expected.url, zip);
    }
    const hash = sha256File(zip);
    if (hash !== expected.sha256) {
      throw new StepError(`SHA-256 mismatch for ${nodeZip ? zip : expected.url}: got ${hash}, expected ${expected.sha256}; nothing was extracted`);
    }
    const unpacked = path.join(work, 'unpacked');
    extractZip(zip, unpacked);
    const got = path.join(unpacked, expected.dir, 'node.exe');
    if (!fs.existsSync(got)) throw new StepError(`the archive has no ${expected.dir}/node.exe`);
    renameWithRetry(path.join(unpacked, expected.dir), target);
    done = true;
  } finally {
    // Retries, so a virus scanner still reading fresh files does not replace the real error with EBUSY.
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch (e) {
      console.error(`install: could not remove ${work} (${e.code || e.message}); delete it by hand`);
    }
    // A failed first fetch leaves no empty runtime area behind.
    if (!done && runtimeIsNew && fs.existsSync(runtime) && fs.readdirSync(runtime).length === 0) fs.rmdirSync(runtime);
  }
  return { status: 'installed', exe, source };
}

/** The deploy_options flags the local config records, so a re-run does not reset them (deploy-kit --apply records what it is given). */
export function optionArgs(config) {
  const o = config?.deploy_options || {};
  const out = [];
  if (o.claude_contract === 'import' || o.claude_contract === 'inline') out.push('--claude-contract', o.claude_contract);
  if (o.retire_legacy_agents === true) out.push('--retire-legacy-agents');
  return out;
}

/**
 * The note printed before the apply: which Claude Code and Codex processes run (the owner let them through,
 * 2026-11-27), or why the list is missing. Reads only.
 * @param {() => {pid: number, name: string, command_line?: string}[]} [lister]
 * @returns {string|null} null when none runs
 */
export function runningAgentsNote(lister = listProcesses) {
  let agents;
  try { agents = lister().filter(isAgentProcess); } catch (e) { return `[note] cannot list the running processes (${e.message}); the deploy goes ahead (--allow-running)`; }
  if (!agents.length) return null;
  return `[note] ${agents.length} Claude Code or Codex process(es) running, this session included: ${agents.map((p) => `${p.name} (pid ${p.pid})`).join(', ')}\n`
    + '       the deploy goes ahead (--allow-running); they read the new kit only after a restart.';
}

function rootArgs(opts, { home = true } = {}) {
  const out = [];
  if (home && opts.home) out.push('--home', opts.home);
  if (opts.runtime) out.push('--runtime', opts.runtime);
  if (opts.projectsRoot) out.push('--projects-root', opts.projectsRoot);
  if (opts.localConfigGiven) out.push('--local-config', opts.localConfig);
  return out;
}

/** Run a node script; its output goes to ours and is returned too. */
function runNode(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.error) throw new StepError(`${path.basename(script)} did not start: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const say = (s = '') => console.log(s);
const step = (n, s) => say(`\n--- install ${n}/6: ${s} ---`);

/**
 * The install. Prints as it goes.
 * @returns {Promise<number>} the exit code
 */
export async function install(opts) {
  say(`AutoSkills install${opts.dryRun ? ' (dry run: nothing is downloaded, written or registered)' : ''}`);
  say(`kit repo     ${KIT_REPO}`);
  say(`local config ${opts.localConfig}`);

  step(1, 'prerequisites');
  const pre = preflight({ skipRegister: opts.skipRegister });
  if (pre.problems.length) {
    for (const p of pre.problems) say(`[missing] ${p}`);
    say('\ninstall stopped: a prerequisite is missing; nothing was changed.');
    return 2;
  }
  say(`[ok] Windows, Node ${process.version}, git`);
  if (!opts.skipRegister) {
    say(`[ok] claude ${pre.clis.claude ? `found (${pre.clis.claude})` : 'not found: Claude Code gets no ledger registration'}`);
    say(`[ok] codex  ${pre.clis.codex ? `found (${pre.clis.codex})` : 'not found: Codex gets no ledger registration'}`);
  }

  step(2, 'portable Node');
  let config = readConfig(opts.localConfig);
  const runtime = runtimeFor(opts, config);
  const configured = Boolean(config?.portable_node && fs.existsSync(config.portable_node));
  const place = configured ? config.portable_node : path.join(runtime, PORTABLE_NODE.dir, 'node.exe');
  const pathProblem = nodePathProblem(place, { configuredIn: configured ? opts.localConfig : null });
  if (pathProblem) {
    say(`[path] ${pathProblem}`);
    say('\ninstall stopped: the hooks cannot use the portable Node at that path; nothing was downloaded or changed.');
    return 2;
  }
  sweepStaleWork(runtime, { dryRun: opts.dryRun, log: say });
  const node = await ensurePortableNode({ runtime, config, nodeZip: opts.nodeZip, dryRun: opts.dryRun });
  if (node.status === 'configured') say(`[ok] the local config names ${node.exe}`);
  else if (node.status === 'present') say(`[ok] ${node.exe} is already there`);
  else if (node.status === 'would-fetch') say(`[plan] would fetch ${node.source}, check SHA-256 ${PORTABLE_NODE.sha256} and unpack it to ${path.dirname(node.exe)}`);
  else say(`[done] ${node.source} checked (SHA-256 ${PORTABLE_NODE.sha256}) and unpacked to ${path.dirname(node.exe)}`);

  step(3, 'local config');
  if (opts.dryRun) {
    say(config ? `[ok] ${opts.localConfig} exists; init-local would keep its values` : `[plan] would write ${opts.localConfig} with deploy-kit --init-local`);
  } else {
    const initArgs = ['--init-local'];
    if (opts.runtime) initArgs.push('--runtime', opts.runtime);
    if (opts.projectsRoot) initArgs.push('--projects-root', opts.projectsRoot);
    if (opts.localConfigGiven) initArgs.push('--local-config', opts.localConfig);
    const r = runNode(DEPLOY_KIT, initArgs);
    if (r.status !== 0) throw new StepError(`deploy-kit --init-local exited ${r.status}`);
    config = readConfig(opts.localConfig);
    if (!config?.portable_node || !fs.existsSync(config.portable_node)) {
      throw new StepError(`the local config names no portable Node that exists (portable_node ${config?.portable_node ?? 'null'})`);
    }
    if (!config.restore_tool || !fs.existsSync(config.restore_tool)) {
      throw new StepError(`the restore tool ${config.restore_tool ?? '(not set)'} does not exist; deploy-kit --apply needs it`);
    }
  }

  step(4, 'build and register the project-manager MCP server');
  if (opts.skipRegister) {
    say('[skip] --skip-register');
  } else if (opts.dryRun) {
    say(`[plan] would run Windows PowerShell -ExecutionPolicy Bypass -File ${BOOTSTRAP} (npm install, npm run build, register with ${[pre.clis.claude && 'claude', pre.clis.codex && 'codex'].filter(Boolean).join(' and ')})`);
  } else {
    const psArgs = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', BOOTSTRAP];
    if (opts.localConfigGiven) psArgs.push('-LocalConfig', opts.localConfig);
    const r = spawnSync('powershell.exe', psArgs, { stdio: 'inherit', windowsHide: true });
    if (r.error) throw new StepError(`bootstrap.ps1 did not start: ${r.error.message}`);
    if (r.status !== 0) throw new StepError(`bootstrap.ps1 exited ${r.status} (see above)`);
  }

  step(5, 'deploy the kit');
  const options = optionArgs(config);
  if (opts.dryRun && !config) {
    say('[plan] would plan and apply the deploy once the local config exists (deploy-kit --dry-run, then --apply)');
  } else {
    const plan = runNode(DEPLOY_KIT, ['--dry-run', ...rootArgs(opts), ...options]);
    if (plan.status !== 0) throw new StepError(`deploy-kit --dry-run exited ${plan.status}: the plan has conflicts or a setup error (see above); nothing was deployed`);
  }
  let deployId = null;
  let rollback = null;
  if (opts.dryRun) {
    say('[plan] would run deploy-kit --apply --allow-running');
  } else {
    if (!opts.home) {
      // The owner let running sessions through (2026-11-27); list them so the user knows what to restart.
      const note = runningAgentsNote();
      if (note) say(note);
    }
    const r = runNode(DEPLOY_KIT, ['--apply', '--allow-running', ...rootArgs(opts), ...options]);
    if (r.status !== 0) throw new StepError(`deploy-kit --apply exited ${r.status} (see above; a failed apply rolls itself back)`);
    deployId = /deploy-kit: deploy id (\S+)/.exec(r.stdout)?.[1] ?? null;
    rollback = /deploy-kit: roll back with: (.+)/.exec(r.stdout)?.[1]?.trim() ?? null;
  }

  step(6, 'check');
  if (opts.dryRun) {
    say('[plan] would run check-kit --report-only');
    say('\ndry run done: nothing was changed.');
    return 0;
  }
  const check = runNode(CHECK_KIT, ['--report-only', ...rootArgs(opts)]);
  if (check.status !== 0) say(`[note] check-kit exited ${check.status}`);

  say('\n==========================================');
  say('  AutoSkills is installed.');
  say('==========================================');
  say(deployId ? `deploy id: ${deployId}` : 'nothing new to deploy: the kit was already in place.');
  if (rollback) say(`roll back with (in ${KIT_REPO}): ${rollback}`);
  say('The heartbeat FAIL rows above are expected right after an install: the hooks have not run yet.');
  say('Left for you:');
  say('  1. Quit and reopen Claude Code and Codex (quit the apps, not only their windows): sessions started before the install do not have the skills, hooks and ledger tools.');
  say('  2. Codex: open /hooks and trust the AutoSkills hook; until then the guard does not run on Codex.');
  say('  3. In a project folder say "规划" (plan) to start; README.md lists the skills.');
  say('  4. To push to GitHub from Codex (an interactive session on Windows): sign in to GitHub yourself once in a normal terminal, keep origin an https://github.com/<owner>/<repo> address, then say "把当前分支推到 GitHub" in the repository and answer the confirmation window yourself. README.md has the rest under "怎么推送和发布".');
  if (!opts.home) say(`  5. After a tool call on each platform, check again with: node "${CHECK_KIT}"`);
  return 0;
}

async function main(argv) {
  let opts;
  try {
    opts = parseCli(argv);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`install: ${e.message}\n${USAGE}`); return 2; }
    throw e;
  }
  if (opts.help) { console.log(USAGE); return 0; }
  try {
    return await install(opts);
  } catch (e) {
    if (e instanceof StepError) { console.error(`\ninstall stopped: ${e.message}`); return 1; }
    throw e;
  }
}

const invokedDirectly = (() => {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(path.resolve(process.argv[1]));
    const b = fs.realpathSync(SELF);
    return WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch { return false; }
})();
if (invokedDirectly) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
    console.error(`install: unexpected error: ${e?.stack || e}`);
    process.exitCode = 1;
  });
}
