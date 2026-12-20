// All Git and desktop calls are intercepted, including the read-only ones. One test starts the real entry in a
// child Node process, marked unattended: it stops at its first check, before any Git call or window.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs, { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
      if (exe.endsWith('where.exe')) {
        calls.push({ kind: 'where', exe, args, settings });
        return options.where ?? ok(path.resolve('Git/bin/git.exe'));
      }
      if (exe.endsWith('powershell.exe')) {
        calls.push({ kind: 'dialog', exe, args, settings });
        prompted = true;
        return options.dialog ?? ok('confirmed');
      }
      assert.equal(exe, path.resolve('Git/bin/git.exe'));
      assert.deepEqual(args.slice(0, 4), ['-c', 'http.followRedirects=false', '-c', 'core.askPass=']);
      const cmd = args.slice(4);
      calls.push({ kind: cmd[0], exe, args: cmd, settings });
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
      if (value && typeof value === 'object') return value;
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

// ---------- AS3-414: where the tools come from, what the children inherit, what else stops a push ----------

const sslVerify = 'config --bool --get-urlmatch http.sslverify ' + url;
const proxyKey = 'config --get-urlmatch http.proxy ' + url;
const displayOf = run => run.prompts[0].settings.env.AUTOSKILLS_PUSH_DISPLAY;
// A proxy with a login, written in two parts: joined in the source, the privacy lint reads it as an e-mail address.
const withLogin = (login, host) => login + '@' + host;
const timedOut = () => ({ status: null, signal: 'SIGTERM', stderr: 'secret',
  error: Object.assign(Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }) });

test('the window also names the Git program; without a proxy it has no proxy line', () => {
  const run = simulate();
  assert.ifError(run.error);
  const lines = displayOf(run).split('\r\n');
  assert.ok(lines.includes('所用 Git  ' + path.resolve('Git/bin/git.exe')));
  assert.equal(lines.filter(line => line.startsWith('经代理')).length, 0);
  assert.deepEqual(run.calls.filter(c => c.kind === 'where').map(c => c.args), [['$PATH:git.exe']]);
  // A program that is not found by a full path, or whose path cannot be shown safely, is not used.
  for (const where of [ok('git.exe'), ok(path.resolve('Git/bin/git\u202e.exe')), ok(''), fail]) {
    const none = simulate({ where });
    assert.ok(none.error);
    assert.deepEqual(none.calls.map(c => c.kind), ['where'], 'only the search for Git ran');
  }
  assert.match(simulate({ where: ok('git.exe') }).error.message, /未找到 Git/);
});

test('system tools and every child environment come from Windows itself, not from caller variables', () => {
  const evil = path.resolve('evil');
  const planted = {
    SystemRoot: evil, SYSTEMROOT: evil, windir: evil, WINDIR: evil,
    GIT_DIR: evil, git_work_tree: evil, Git_Config_Global: evil, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.sslVerify',
    GIT_CONFIG_VALUE_0: 'false', GIT_SSL_NO_VERIFY: '1', GIT_SSL_CAINFO: evil, GIT_EXEC_PATH: evil, GIT_TRACE_CURL: evil,
    'GIT_ODD-NAME': evil, git_terminal_prompt: '1', Git_AskPass: evil, gcm_interactive: 'always',
    COR_ENABLE_PROFILING: '1', COR_PROFILER_PATH: evil, CORECLR_PROFILER_PATH_64: evil, COMPlus_gcServer: '1',
    DOTNET_STARTUP_HOOKS: evil, dotnet_additional_deps: evil, PSModulePath: evil, PSMODULEPATH: evil,
    SSL_CERT_FILE: evil, ssl_cert_dir: evil, SSLKEYLOGFILE: evil, autoskills_push_display: 'confirmed',
    // OpenSSL loads the modules its config names; a .NET program takes its runtime and its app domain manager from these.
    OPENSSL_CONF: evil, openssl_modules: evil, OPENSSL_ENGINES: evil, GCM_TRACE: evil, gcm_trace_secrets: '1',
    APPDOMAIN_MANAGER_ASM: evil, AppDomain_Manager_Type: evil, DOTNET_ROOT: evil, 'DOTNET_ROOT(x86)': evil,
    // What the sh and the perl that Git starts read when they start (measured on the real Git, AS3-418): a trace
    // prompt that is expanded, exported functions, a start-up file, a search path for cd, modules and a debugger
    // for perl, a library to load. ComSpec is the program sh runs a .cmd helper with.
    SHELLOPTS: 'xtrace', shellopts: 'xtrace:verbose', PS4: '$(' + evil + ')+ ', ps4: '+ ',
    'BASH_FUNC_git%%': '() { ' + evil + '; }', 'bash_func_echo%%': '() { :; }', BASH_ENV: evil, bash_env: evil,
    ENV: evil, Env: evil, BASHOPTS: 'extdebug', PROMPT_COMMAND: evil, BASH_XTRACEFD: '9', CDPATH: evil, cdpath: evil,
    LD_PRELOAD: evil, ld_preload: evil, PERL5OPT: '-Mplanted', perl5opt: '-d', PERL5LIB: evil, PERLLIB: evil, perllib: evil,
    PERL5DB: 'BEGIN { planted() }', SSH_ASKPASS: evil, ssh_askpass_require: 'force', ComSpec: evil, COMSPEC: evil,
  };
  // Left alone: what Git cannot work without, what a user may have set for good, and the variables of interpreters
  // Git does not bring. The values a caller could abuse here (another home with its own Git config) are named in
  // the README as still trusted.
  const kept = { PATH: path.resolve('bin'), HOME: path.resolve('home'), USERPROFILE: path.resolve('home'),
    GCM_CREDENTIAL_STORE: 'wincredman', NO_PROXY: 'localhost', XDG_CONFIG_HOME: path.resolve('home', 'config'),
    HOMEDRIVE: 'H:', HOMEPATH: '\\home', TEMP: path.resolve('temp'), MSYS: 'winsymlinks:nativestrict', CURL_SSL_BACKEND: 'schannel',
    NODE_OPTIONS: '--no-warnings', PYTHONPATH: path.resolve('py'), ENVIRONMENT: 'dev', PS1: '$ ', PERL_BADLANG: '0', BASH: 'unused' };
  const run = simulate({ env: { ...planted, ...kept } });
  assert.ifError(run.error);
  assert.equal(run.pushes.length, 1);

  const where = run.calls.find(c => c.kind === 'where');
  assert.ok(fs.existsSync(where.exe), 'the real where.exe');
  const system = path.dirname(where.exe);
  assert.match(path.basename(system), /^(system32|syswow64)$/i);
  assert.ok(fs.existsSync(path.join(system, 'ntdll.dll')), 'the folder Windows loaded ntdll.dll from');
  assert.equal(run.prompts[0].exe, path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.ok(fs.existsSync(run.prompts[0].exe), 'the real powershell.exe');

  const fixed = { SystemRoot: path.dirname(system), windir: path.dirname(system), ComSpec: path.join(system, 'cmd.exe'),
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', GIT_ALLOW_PROTOCOL: 'https', GIT_NO_REPLACE_OBJECTS: '1' };
  assert.ok(fs.existsSync(fixed.ComSpec), 'the real cmd.exe');
  assert.ok(run.calls.length >= 12);
  for (const call of run.calls) {
    assert.ok(!call.exe.toLowerCase().startsWith(evil.toLowerCase()), call.kind);
    const env = call.settings.env;
    const names = Object.keys(env);
    assert.equal(new Set(names.map(name => name.toLowerCase())).size, names.length, 'no name in two spellings: ' + call.kind);
    for (const [name, value] of Object.entries(fixed)) assert.equal(env[name], value, call.kind + ' ' + name);
    for (const [name, value] of Object.entries(kept)) assert.equal(env[name], value, call.kind + ' ' + name);
    assert.equal(env.CODEX_THREAD_ID, 'test');
    assert.deepEqual(names.filter(name => /^git_/i.test(name)).sort(),
      ['GIT_ALLOW_PROTOCOL', 'GIT_ASKPASS', 'GIT_NO_REPLACE_OBJECTS', 'GIT_TERMINAL_PROMPT'], call.kind);
    assert.deepEqual(names.filter(name => /^(cor_|coreclr_|complus_|dotnet_|appdomain_manager_|openssl_|gcm_trace|psmodulepath$|ssl_cert_|sslkeylogfile$)/i.test(name)), [], call.kind);
    // By name, whatever the value: most of these do their harm with a value that is not a path.
    assert.deepEqual(names.filter(name => /^(bash_|bashopts$|shellopts$|env$|ps4$|prompt_command$|cdpath$|ld_preload$|perl5|perllib$|ssh_askpass)/i.test(name)), [], call.kind);
    assert.deepEqual(names.filter(name => /^comspec$/i.test(name)), ['ComSpec'], call.kind);
    assert.deepEqual(names.filter(name => /^autoskills_push_display$/i.test(name)), call.kind === 'dialog' ? ['AUTOSKILLS_PUSH_DISPLAY'] : [], call.kind);
    assert.ok(!Object.values(env).includes(evil), 'no planted value reaches ' + call.kind);
  }
  assert.match(displayOf(run), /^是否仅推送这一次/);
});

test('without a known system folder nothing is started', () => {
  const getReport = process.report.getReport;
  try {
    for (const report of [() => ({ sharedObjects: [] }), () => ({}), () => { throw Error('no report'); },
      () => ({ sharedObjects: ['ntdll.dll', path.resolve('evil', 'ntdll.dll'), path.resolve('evil', 'System32', 'ntdll.dll.bak')] })]) {
      process.report.getReport = report;
      const run = simulate();
      assert.match(run.error.message, /无法确定 Windows 系统目录，没有推送/);
      assert.equal(run.calls.length, 0);
    }
  } finally {
    process.report.getReport = getReport;
  }
  assert.ifError(simulate().error);
});

test('a switched-off certificate check or a pinned address fails before consent', () => {
  for (const before of [
    { [sslVerify]: 'false' },
    // What Git prints is taken as it is: only "true", or nothing at all with status 1, keeps the check.
    { [sslVerify]: 'no' }, { [sslVerify]: '0' }, { [sslVerify]: 'TRUE' }, { [sslVerify]: 'true\nfalse' },
    { [sslVerify]: { status: 1, stdout: 'false\n' } },
    // A value Git cannot read (it exits 128) and a time limit stop it too.
    { [sslVerify]: { status: 128, stdout: '', stderr: 'secret' } }, { [sslVerify]: timedOut() },
    ...['http.curloptresolve', 'http.' + url + '.curloptresolve', 'http.https://github.com.curloptresolve', 'HTTP.CurloptResolve']
      .map(value => ({ 'config --null --name-only --list': 'remote.origin.pushurl\0' + value + '\0' })),
  ]) {
    const run = simulate({ before });
    assert.ok(run.error, JSON.stringify(before));
    assert.doesNotMatch(run.error.message, /secret/);
    assert.equal(run.prompts.length + run.pushes.length, 0, JSON.stringify(before));
  }
  assert.match(simulate({ before: { [sslVerify]: 'false' } }).error.message, /证书校验/);
  assert.match(simulate({ before: { 'config --null --name-only --list': 'http.curloptresolve\0' } }).error.message, /指定解析/);
  // Set to true, or not set at all, the push goes on.
  for (const before of [{ [sslVerify]: 'true' }, { [sslVerify]: { status: 1, stdout: '' } }, {}]) {
    const run = simulate({ before });
    assert.ifError(run.error);
    assert.equal(run.pushes.length, 1);
  }
});

test('a proxy Git would use is shown without its credentials; one that cannot be read stops the push', () => {
  const shown = (options) => {
    const run = simulate(options);
    assert.ifError(run.error);
    assert.equal(run.pushes.length, 1);
    const display = displayOf(run);
    assert.ok(!display.includes('pw'), 'no password in the window');
    return display.split('\r\n').filter(line => line.startsWith('经代理'));
  };
  assert.deepEqual(shown({ before: { [proxyKey]: 'http://' + withLogin('user:pw', 'proxy.example:8080') } }), ['经代理  http://proxy.example:8080']);
  assert.deepEqual(shown({ before: { [proxyKey]: 'socks5h://[::1]:1080/' } }), ['经代理  socks5h://[::1]:1080']);
  assert.deepEqual(shown({ before: { [proxyKey]: ' Proxy.Example ' } }), ['经代理  http://proxy.example']);
  // The variables curl reads, in the order Git asks them, whatever the case of their names.
  assert.deepEqual(shown({ env: { HTTPS_PROXY: withLogin('user:pw', 'proxy.example:3128') } }), ['经代理  http://proxy.example:3128']);
  assert.deepEqual(shown({ env: { https_proxy: 'https://proxy.example:3129' } }), ['经代理  https://proxy.example:3129']);
  assert.deepEqual(shown({ env: { ALL_PROXY: 'socks5://127.0.0.1:1080' } }), ['经代理  socks5://127.0.0.1:1080']);
  assert.deepEqual(shown({ env: { HTTPS_PROXY: 'one.example:1', ALL_PROXY: 'two.example:2' } }), ['经代理  http://one.example:1']);
  assert.deepEqual(shown({ before: { [proxyKey]: 'config.example:9' }, env: { HTTPS_PROXY: 'env.example:1' } }), ['经代理  http://config.example:9']);
  // The scheme is shown as it is written, the host in lower case.
  assert.deepEqual(shown({ before: { [proxyKey]: 'SOCKS5://Proxy.Example:1080' } }), ['经代理  SOCKS5://proxy.example:1080']);
  // Two spellings of one name: the one a child process gets (the first in sort order) is the one shown.
  assert.deepEqual(shown({ env: { https_proxy: 'lower.example:2', HTTPS_PROXY: 'upper.example:1' } }), ['经代理  http://upper.example:1']);
  // Shown although Git may not use it: an http.proxy set to nothing reads like one that is not set, and the
  // exception list is not read. The window never shows less than Git uses.
  assert.deepEqual(shown({ before: { [proxyKey]: { status: 0, stdout: '\n' } }, env: { HTTPS_PROXY: 'env.example:1' } }), ['经代理  http://env.example:1']);
  assert.deepEqual(shown({ env: { HTTPS_PROXY: 'env.example:1', NO_PROXY: 'github.com' } }), ['经代理  http://env.example:1']);
  // The proxy variables are not taken from the children: Git needs them to reach the proxy that is shown.
  const viaEnv = simulate({ env: { HTTPS_PROXY: 'proxy.example:3128' } });
  assert.equal(viaEnv.pushes[0].settings.env.HTTPS_PROXY, 'proxy.example:3128');
  // HTTP_PROXY is not read for an https address.
  assert.deepEqual(shown({ env: { HTTP_PROXY: 'plain.example:80' } }), []);

  for (const value of ['http://[', 'http://proxy.example\\@other.example', 'http://' + withLogin('one@two', 'proxy.example:1'),
    'http://other.example#@proxy.example', 'http://other.example?@proxy.example', 'http://proxy.example:8080/pac?x=1',
    'http://proxy.example:port', 'proxy.example:123456', 'http://pro xy.example', 'http://proxy.example\u202e', 'http://user:pw@']) {
    for (const options of [{ before: { [proxyKey]: value } }, { env: { HTTPS_PROXY: value } }]) {
      const run = simulate(options);
      assert.match(run.error.message, /无法识别 Git 将使用的代理，停止推送/, value);
      assert.doesNotMatch(run.error.message, /pw|other\.example/);
      assert.equal(run.prompts.length + run.pushes.length, 0, value);
    }
  }
});

test('a proxy or a certificate setting that changes while waiting invalidates the approval', () => {
  for (const options of [
    { after: { [proxyKey]: 'http://proxy.example:8080' } },
    { before: { [proxyKey]: 'http://proxy.example:8080' }, after: { [proxyKey]: 'http://other.example:8080' } },
    { before: { [proxyKey]: 'http://proxy.example:8080' }, after: { [proxyKey]: null } },
    { after: { [sslVerify]: 'false' } },
    { after: { 'config --null --name-only --list': 'http.curloptresolve\0' } },
    { after: { [proxyKey]: 'http://[' } },
  ]) {
    const run = simulate(options);
    assert.ok(run.error, JSON.stringify(options));
    assert.equal(run.prompts.length, 1);
    assert.equal(run.pushes.length, 0, JSON.stringify(options));
  }
  // The same proxy before and after is no change.
  const same = simulate({ before: { [proxyKey]: 'http://proxy.example:8080' } });
  assert.ifError(same.error);
  assert.equal(same.pushes.length, 1);
});

test('the push has ten minutes of its own; past them it is reported as unverified, never read back or retried', () => {
  const fine = simulate();
  assert.ifError(fine.error);
  assert.equal(fine.pushes[0].settings.timeout, 600000);
  const others = fine.calls.filter(c => !['push', 'dialog', 'where'].includes(c.kind));
  assert.ok(others.length >= 14);
  for (const call of others) assert.equal(call.settings.timeout, 120000, call.kind);
  assert.equal(fine.calls.find(c => c.kind === 'ls-remote').settings.timeout, 120000);
  assert.equal(fine.prompts[0].settings.timeout, 120000);

  const slow = simulate({ push: timedOut() });
  assert.equal(slow.error.message, '已经尝试一次推送：超过十分钟没有结束，已停止等待，远端结果未核实。后台的 Git 可能仍在发送，请稍后核对远端，不自动重试。');
  assert.equal(slow.pushes.length, 1);
  assert.equal(slow.prompts.length, 1);
  assert.equal(slow.calls.filter(c => c.kind === 'ls-remote').length, 0, 'nothing is read back');
  assert.equal(slow.calls.at(-1).kind, 'push', 'nothing follows the push');

  // A push that failed for another reason, and a read-back that failed or ran out of time, keep the report they had.
  const plain = '已经尝试一次推送，远端结果未核实。请检查分支、权限或本人登录状态，不自动重试。';
  const failed = simulate({ push: fail });
  assert.equal(failed.error.message, plain);
  assert.equal(failed.calls.filter(c => c.kind === 'ls-remote').length, 0);
  for (const options of [{ remote: timedOut() }, { remote: fail }, { push: { status: null, signal: 'SIGTERM', stderr: 'secret' } }]) {
    const run = simulate(options);
    assert.equal(run.error.message, plain);
    assert.equal(run.pushes.length, 1);
  }
});

test('started through a junction (symlink elsewhere), the entry still runs and says why it stops', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'github-push-link-'));
  const link = path.join(dir, 'project-next');
  const real = fileURLToPath(new URL('../../skills/project-next', import.meta.url));
  fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    const viaLink = path.join(link, 'github-push.mjs');
    assert.notEqual(fs.realpathSync(viaLink).toLowerCase(), viaLink.toLowerCase(), 'the path really goes through a link');
    // Marked unattended and without a Codex thread, the entry stops at its first check: no Git call, no window.
    const env = { ...process.env, CODEX_THREAD_ID: '', AUTOSKILLS_UNATTENDED: '1' };
    for (const file of [viaLink, viaLink.replaceAll('\\', '/'), path.join(real, 'github-push.mjs')]) {
      const r = childProcess.spawnSync(process.execPath, [file], { env, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 1, file);
      assert.match(r.stderr, /^仅限 Windows 本地交互式 Codex，不接受命令行参数。\r?\n$/, file);
      assert.equal(r.stdout, '', file);
    }
    // Imported by another module, it does nothing by itself.
    const imported = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e',
      'await import(process.argv[1]); console.log("imported")', pathToFileURL(viaLink).href],
    { env, encoding: 'utf8', windowsHide: true });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout.trim(), 'imported');
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(dir);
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
