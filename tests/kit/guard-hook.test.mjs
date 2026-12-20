// Tests for hooks/guard.mjs, rules 1-4 and the skeleton (node:test, zero dependencies). Every input is
// hand-written and synthetic (acme/demo repositories, example.com remotes); heartbeat runtimes, configs,
// the read-only folders with their junctions and the fake AutoSkills checkouts of rule 4 live in OS temp
// dirs that the tests remove (links first). The rule matrix calls the exported decide() in process; the
// hook contract (stdout JSON, exit codes, heartbeat, --selftest) is checked by spawning the guard with the
// Node that runs the tests, so running this file under both Node versions covers both.
//
// Known gaps (ADR-006 §4 residual risks: "间接执行能绕过守卫：写进脚本文件再运行、Invoke-Expression、
// 编码过的命令，守卫都看不到原命令"). The guard does not pretend to catch them; the "known gaps" suite
// pins that they are allowed, so a change that starts catching one must update this list, the guard
// header and ADR-006 together:
//   - a push written into a script file and then run: bash push.sh, ./push.ps1, pwsh -File push.ps1;
//   - Invoke-Expression / iex with the command as a string;
//   - powershell -EncodedCommand <base64>;
//   - commands built at run time: $g = 'git'; & $g push, git $(echo push), eval "$cmd" and eval "$(make-cmd)"
//     (eval of text that is written out is read), aliases defined outside the command (git config alias.p push,
//     then git p); the words after a pwsh -CommandWithArgs text when the text takes them in any way other than a
//     bare $args, @args, ${args} or $args[n] word: param(), a variable, $($args), ($args), $args[0..1];
//   - powershell (5.1) starting its command text at a word of letters it does not know (-foo) when the statement
//     sits in the value of a later parameter or after -File or -EncodedCommand: powershell -foo -File "x; git push";
//   - programs that start another program and are not among the guard's wrappers: stdbuf, setsid, script -c,
//     busybox sh -c, cmd /c call;
//   - typographic quotes in PowerShell text (U+2018, U+2019, U+201A, U+201B, U+201C, U+201D, U+201E), which
//     Windows PowerShell 5.1 and PowerShell 7 read as quote characters and the guard as ordinary ones;
//   - $( ) and backtick substitutions inside an unquoted bash here-doc (<<EOF), and $( ) inside a
//     PowerShell @"..."@ here-string (a backtick there is only PowerShell's escape character): the shell
//     runs them, the guard reads the body as data (pushurl = no_push is the backstop);
//   - writes into a read-only folder through a shell command (rule 2 sees only the write tools);
//   - a subagent call without agent_id would look like the main session to rule 3; C0 E2 found every
//     workflow-agent input carrying agent_id, so this stays a pinned gap, not an observed one.
// On one Windows account the guard only prevents mistakes; a deliberate bypass is out of its reach.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, SELFTEST, patchPaths, ERROR_DENY_MARK, ASK_MODES, UNATTENDED_ENV } from '../../hooks/guard.mjs';
import { shellForms } from '../../scripts/check-kit.mjs';
import { RETIRED_PUSH_DENY, RETIRED_PUBLISH_DENY } from '../../scripts/lib/kit-targets.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const GUARD = path.join(REPO, 'hooks', 'guard.mjs');
const REASON_HINT = '用户本人可以在普通终端推送';
// AS3-424: the deny reason also names the way the Codex main session pushes when the owner asks for it.
const REASON_ENTRY = 'project-next 技能的“Codex 推送”专用入口，由用户在它弹出的确认窗里点同意；子代理不推送';

const temps = [];
const links = [];
function tempDir(name = 'guard-hook-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  temps.push(dir);
  return dir;
}
// Links go first, so removing the temp dirs never walks into a link target.
after(() => {
  for (const l of links) { try { fs.unlinkSync(l); } catch { fs.rmSync(l, { force: true }); } }
  for (const t of temps) fs.rmSync(t, { recursive: true, force: true });
});

/** A directory link: a junction on Windows (no admin right needed), a symlink elsewhere. */
function dirLink(target, at) {
  fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');
  links.push(at);
  return at;
}

const fwd = (p) => p.replace(/\\/g, '/');

let nodeWordPath = null;
/**
 * The Node that runs the tests under a path that is one plain word, as the first word of the Codex hook
 * command must be: a junction (a dir symlink off Windows) to its folder in an OS temp dir, since this Node
 * may sit under a folder with a space (Program Files).
 */
function nodeWord() {
  if (!nodeWordPath) {
    const link = dirLink(path.dirname(process.execPath), path.join(tempDir('guard-hook-nodebin-'), 'nodebin'));
    nodeWordPath = fwd(path.join(link, path.basename(process.execPath)));
  }
  return nodeWordPath;
}

/** All files under dir, relative, sorted. */
function listFiles(dir) {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)))
    .sort();
}

const claudeInput = (tool, command, mode = 'default') => ({
  session_id: 'synthetic-session', transcript_path: '~/.claude/projects/demo/synthetic-session.jsonl', cwd: '~/demo',
  permission_mode: mode, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, tool_use_id: 'toolu_synthetic',
});
const codexInput = (command, tool = 'shell', field = 'command') => ({
  session_id: 'synthetic-session', turn_id: 'synthetic-turn', cwd: '~/demo', model: 'synthetic-model',
  hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { [field]: command },
});

const decision = (tool, command) => decide(claudeInput(tool, command), 'claude').decision;
/** A Claude input in a permission mode the guard does not know, where a push or a publish is still a plain deny. */
const claudeNoDialog = (tool, command) => claudeInput(tool, command, 'modeNobodyKnows');
/**
 * A push or a publish (every rule-1 hit since AS3-385) on Claude, both ways: asked where the dialog can
 * appear (mode default) and denied where it cannot (a mode the guard does not know). PUSH is the one good
 * answer; anything else shows both decisions.
 */
const PUSH = 'ask, and deny without a dialog';
const pushDecision = (tool, command) => {
  const asked = decide(claudeInput(tool, command), 'claude').decision;
  const refused = decide(claudeNoDialog(tool, command), 'claude').decision;
  return asked === 'ask' && refused === 'deny' ? PUSH : `${asked} in mode default, ${refused} in an unknown mode`;
};
const codexDecision = (command, tool, field) => decide(codexInput(command, tool, field), 'codex').decision;

/** Run the guard on one input; returns exit code, stdout, stderr and the elapsed milliseconds. */
/** The environment without the unattended mark: this file may itself run inside a session the long-run driver started. */
const ATTENDED_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== UNATTENDED_ENV));
function runGuard(input, args = [], env = ATTENDED_ENV) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync(process.execPath, [GUARD, ...args], {
    input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env,
  });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { code: r.status, out: r.stdout, err: r.stderr, ms };
}

/** A temp runtime with a config pointing at it. */
function tempRuntime() {
  const root = tempDir();
  const runtime = path.join(root, 'rt');
  const config = path.join(root, 'hook-config.json');
  fs.writeFileSync(config, JSON.stringify({ runtime }));
  return { root, runtime, config, heartbeat: path.join(runtime, 'hooks', 'heartbeat', 'guard.jsonl') };
}

/** Assert every command gets the expected decision (one assertion message per command). */
function expectAll(fn, commands, expected) {
  for (const c of commands) assert.equal(fn(c), expected, `${expected} expected for: ${JSON.stringify(c)}`);
}

describe('rule 1, Bash form', () => {
  test('git push in every spelling: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('Bash', c), [
      'git push',
      'git push origin main',
      '  git push --force-with-lease origin HEAD',
      'git -C ../demo push',
      'git -C "D:/example/demo repo" push origin main',
      'git -c credential.helper= -c core.quotepath=off push',
      'git --git-dir=.git --work-tree=. push',
      'git --git-dir .git --work-tree . push',
      'git --no-pager push',
      'git.exe push',
      '/usr/bin/git push',
      '"C:/Program Files/Git/cmd/git.exe" push',
      'git push https://example.com/acme/demo.git main',
      'git push git@example.com:acme/demo.git HEAD:main',
      'git -c alias.p=push p origin main',
      "git -c 'alias.ship=!git push' ship",
      'git send-pack https://example.com/acme/demo.git main',
      'git subtree push --prefix dist origin gh-pages',
      'git lfs push origin main',
      'GIT_TRACE=1 git push',
      'env GIT_TRACE=1 git push',
      'command git push',
      'nohup git push &',
      'timeout 60 git push',
      'echo origin | xargs git push',
      '\\git push',
      "g'i't push",
      // winpty starts the program it is given, like nohup.
      'winpty git push',
      'winpty -Xallow-non-tty git push origin main',
      'winpty -- git.exe push',
    ], PUSH);
  });

  test('git push behind ; && || | & groups, substitutions and wrapped shells: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('Bash', c), [
      'git status; git push',
      'git add -A && git commit -m "wip" && git push',
      'git fetch || git push',
      'echo done | git push',
      'npm test & git push',
      '(git push)',
      '{ git push; }',
      'if true; then git push; fi',
      'echo "$(git push)"',
      'echo `git push`',
      'x=$(git push 2>&1)',
      'git status\ngit push',
      'git status \\\n  && git push',
      'git push > push.log 2>&1',
      'bash -c "git push"',
      "bash -lc 'cd demo && git push origin main'",
      'sh -c "git status; git push"',
      'cmd /c "git push"',
      'cmd.exe /C git push origin main',
      'powershell -NoProfile -Command "git push"',
      "pwsh -c '& git push'",
      // Git Bash writes the switch of cmd with two slashes.
      'cmd //c "git push"',
      'cmd.exe //C git push origin main',
      'cmd //s //c "git push"',
      'cmd //k "git push"',
      // eval joins its words and reads them as a command line once more.
      'eval "git push"',
      "eval 'cd demo && git push origin main'",
      'eval git push',
      'eval -- "git push"',
      'command eval "git push"',
      'bash -c \'eval "git push"\'',
      'eval "eval \\"git push\\""',
      'eval git commit -m "docs: a; git push"',
      'winpty bash -c "git push"',
    ], PUSH);
  });

  test('gh repo, release, pr and workflow writes: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('Bash', c), [
      'gh repo create acme/demo --public',
      'gh repo delete acme/demo --yes',
      'gh repo edit --visibility public',
      'gh repo fork acme/demo',
      'gh repo rename demo2',
      'gh repo archive acme/demo',
      'gh repo sync',
      'gh repo deploy-key add key.pub',
      'gh release create v1.0.0 --notes x',
      'gh release upload v1.0.0 dist/demo.zip',
      'gh release edit v1.0.0 --draft=false',
      'gh release delete v1.0.0 --yes',
      'gh pr create --fill',
      'gh pr merge 12 --squash',
      'gh pr comment 12 --body "looks good"',
      'gh pr review 12 --approve',
      'gh pr close 12',
      'gh pr edit 12 --title x',
      'gh pr ready 12',
      'gh -R acme/demo pr create --fill',
      'gh pr create -R acme/demo --fill',
      'gh workflow run ci.yml',
      'gh workflow enable ci.yml',
      'gh workflow disable ci.yml',
      'gh.exe pr merge 12',
    ], PUSH);
  });

  test('gh api with a write method or a body: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('Bash', c), [
      'gh api -X POST repos/acme/demo/issues',
      'gh api -XPOST repos/acme/demo/issues',
      'gh api --method PUT repos/acme/demo/topics',
      'gh api --method=patch repos/acme/demo',
      'gh api -X DELETE repos/acme/demo',
      'gh api repos/acme/demo/issues -f title=x',
      'gh api repos/acme/demo/issues -F number=1',
      'gh api repos/acme/demo/issues -ftitle=x',
      'gh api repos/acme/demo/issues --field title=x',
      'gh api repos/acme/demo/issues --raw-field title=x',
      'gh api repos/acme/demo/issues --input body.json',
      "gh api graphql -f query='mutation { addStar(input: {}) { clientMutationId } }'",
    ], PUSH);
  });

  test('npm publish: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('Bash', c), [
      'npm publish',
      'npm publish --access public',
      'npm --registry https://registry.example.com publish',
      'npm.cmd publish --tag next',
      'npm run build && npm publish',
      'cmd //c "npm publish"',
      'eval "npm publish"',
      'winpty npm publish',
      'eval "gh release create v9"',
      'cmd //c "gh pr create --fill"',
      'winpty gh release create v9',
    ], PUSH);
  });

  test('allow: reads, local git and text that only mentions a push', () => {
    expectAll((c) => decision('Bash', c), [
      'git status',
      'git log --oneline -5',
      'git diff --stat HEAD~1',
      'git fetch origin',
      'git pull --ff-only',
      'git remote -v',
      'git config --get remote.origin.pushurl',
      'git help push',
      'git commit -m "docs: explain why git push is blocked"',
      "git log --grep 'push'",
      'echo "git push"',
      "echo 'git push origin main'",
      'grep -rn "git push" docs',
      'git status # git push comes later, from the owner',
      'git status 2>&1 | head -5',
      'gh pr view 12',
      'gh pr list --state open',
      'gh pr status',
      'gh pr diff 12',
      'gh pr checks 12',
      'gh pr checkout 12',
      'gh pr create --help',
      'gh repo view acme/demo',
      'gh repo clone acme/demo',
      'gh repo deploy-key list',
      'gh release list',
      'gh release view v1.0.0',
      'gh release download v1.0.0',
      'gh workflow list',
      'gh workflow view ci.yml',
      'gh run list',
      'gh api repos/acme/demo/pulls',
      'gh api -X GET repos/acme/demo',
      'gh api --method get repos/acme/demo',
      'gh api -X GET search/issues -f q=repo:acme/demo',
      'gh api --paginate repos/acme/demo/issues --jq ".[].title"',
      'npm install',
      'npm run build',
      'npm view demo-package version',
      'npm pack',
      'npm run publish-docs',
      '',
      // The same wrappers around something else.
      'cmd //c "git status"',
      'cmd //c "echo git push"',
      'cmd //c dir',
      'cmd //c "npm run build"',
      'cmd //c "git commit -m \\"docs: git push\\""',
      'eval "$(ssh-agent -s)"',
      'eval "$(ssh-agent -s)" && ssh-add ~/.ssh/id_ed25519',
      'eval `ssh-agent -s`',
      'eval "$(conda shell.bash hook)" && conda activate demo',
      'eval "$(pyenv init -)"',
      'eval "echo git push"',
      'eval "git status"',
      'eval "git commit -m \\"docs: why git push is blocked\\""',
      'eval',
      'winpty python',
      'winpty docker run -it demo bash',
      'winpty git status',
      'winpty --version',
      // A no-break space is part of the word in bash: this is no git push there (the command is not found).
      'git\u00a0push',
      'git\u3000push',
    ], 'allow');
  });

  test("ANSI-C quotes $'...': \\' and other escapes are read as bash does; an open quote is still an error", () => {
    expectAll((c) => decision('Bash', c), [
      "echo $'it\\'s done'",
      "git commit -m $'fix: don\\'t drop notes\\n\\nsecond line'",
      "printf $'a\\tb\\\\' && git status",
      "echo $'git push is left to the owner\\''",
    ], 'allow');
    expectAll((c) => pushDecision('Bash', c), [
      "git $'push' origin main",
      "git $'\\x70ush'",
      "git $'\\160ush' origin",
      "$'git' push",
      "git commit -m $'it\\'s' && git push",
    ], PUSH);
    const cfg = ['--config', path.join(tempDir(), 'missing.json')];
    const ok = runGuard(claudeInput('Bash', "git commit -m $'it\\'s done'"), cfg);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(ok.out, '');
    for (const open of ["echo $'it\\'s", "echo $'abc", "git commit -m 'it\\'s'"]) {
      const r = runGuard(claudeInput('Bash', open), cfg);
      assert.equal(r.code, 2, `${open}: exit code`);
      assert.match(r.err, /单引号没有结束/, open);
    }
  });

  test('allow: the heredoc commit message pattern, even with push lines, quotes and parentheses in the body', () => {
    const cmd = [
      'git add hooks/guard.mjs && git commit -m "$(cat <<\'EOF\'',
      'feat(hooks): add the guard (rule 1)',
      '',
      "git push is left to the owner; it's done from a normal terminal.",
      'git push origin main',
      'EOF',
      ')"',
    ].join('\n');
    assert.equal(decision('Bash', cmd), 'allow');
    assert.equal(decision('Bash', 'cat <<-EOF > notes.txt\n\tgit push\n\tEOF\ngit status'), 'allow');
    assert.equal(pushDecision('Bash', 'cat <<EOF\ngit push\nEOF\ngit push'), PUSH, 'the command after the body is still checked');
  });
});

describe('rule 1, PowerShell form', () => {
  test('git push in every spelling, with the & call: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('PowerShell', c), [
      'git push',
      'git push origin main',
      '& git push origin main',
      '& git.exe push',
      '& "C:\\Program Files\\Git\\cmd\\git.exe" push',
      "& 'C:\\Program Files\\Git\\bin\\git.exe' -C 'D:\\example\\demo' push",
      'git -C D:\\example\\demo -c core.sshCommand=ssh push',
      'git --git-dir=.git push',
      'git push https://example.com/acme/demo.git main',
      'Set-Location D:\\example\\demo; git push',
      'git status; if ($LASTEXITCODE -eq 0) { git push }',
      'git fetch && git push',
      'git fetch || git push',
      'git push origin main 2>&1 | Out-Null',
      'git push *> push.log',
      'git push `\n  origin main',
      'Invoke-Command -ScriptBlock { git push }',
      'Write-Output "$(git push)"',
      '$out = $(git push)',
      '$out = @(git push)',
      '$out = (git push)',
      "Start-Process git -ArgumentList 'push','origin' -Wait",
      'Start-Process -FilePath git.exe -ArgumentList "push origin main" -NoNewWindow',
      'saps git push',
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "git push"',
      "pwsh -nop -c 'git push'",
      'powershell git push',
      'cmd /c git push',
      'bash -lc "git push"',
      // PowerShell ends a word at a no-break space and the other Unicode blanks, as at a space.
      'git\u00a0push',
      'git push\u00a0origin main',
      'git\u00a0-C\u00a0../demo\u00a0push',
      '&\u00a0git push',
      'git\u3000push',
      'git\u2028push',
      'git\u2029push',
      'git\u0085push',
      'git\u2003push',
      'git\u202fpush\u205forigin',
      'git\u1680push',
      'cmd //c git push',
    ], PUSH);
  });

  test('the spellings only PowerShell 7 has are read as it parses them: && and ||, a trailing &, ?: and ??', () => {
    // Parsed with PowerShell 7.7.1 (AS3-420): each of these holds the command git push. Windows PowerShell 5.1
    // reports a parse error for them and runs nothing; reading them as a push there costs one question.
    expectAll((c) => pushDecision('PowerShell', c), [
      'git status && git push',
      'git status || git push',
      'git status&&git push',
      'git push &',
      'git status & git push',
      '$true ? (git push) : (git status)',
      '$null ?? (git push)',
      '$x ??= (git push)',
      '(git status) && (git push)',
      '& git status && & git push',
      'pwsh -NoProfile -Command "git status && git push"',
    ], PUSH);
    expectAll((c) => decision('PowerShell', c), ['git status && git diff --stat', '$true ? (git status) : (git log -1)', 'git fetch &'], 'allow');
  });

  test('a parameter of powershell/pwsh is read as the shell reads it: typographic dashes, blanks around the word, pwsh --Command', () => {
    // Each spelling was run with a harmless command on Windows PowerShell 5.1.26100 and PowerShell 7.7.1 (AS3-423):
    // U+2013, U+2014 and U+2015 start a parameter like "-" in both, blanks around the parameter word are dropped
    // in both, and pwsh (not 5.1) also takes a doubled dash. The same holds whichever shell starts the program.
    for (const tool of ['PowerShell', 'Bash']) {
      for (const d of ['\u2013', '\u2014', '\u2015']) {
        expectAll((c) => pushDecision(tool, c), [
          `powershell ${d}Command "git push"`,
          `pwsh ${d}Command "git push"`,
          `powershell ${d}c "git push"`,
          `pwsh ${d}NoProfile ${d}c "git push"`,
          `powershell.exe ${d}NoProfile ${d}ExecutionPolicy Bypass ${d}Command "git push origin main"`,
          `powershell ${d}NoProfile "git push"`,
          `pwsh ${d}${d}Command "git push"`,
        ], PUSH);
      }
      expectAll((c) => pushDecision(tool, c), [
        'pwsh --Command "git push"',
        'pwsh --c "git push"',
        'pwsh --NoProfile --command "git push origin main"',
        'pwsh --ExecutionPolicy Bypass --Command "git push"',
        'powershell " -Command" "git push"',
        'powershell "-Command " "git push"',
        'pwsh "\u00a0-c" "git push"',
        'powershell /Command "git push"',
        'pwsh \u2013c "git push"',
        // Asked once too often: Windows PowerShell 5.1 runs nothing after a doubled dash (probe J), and the doubled
        // dash is dropped for both names.
        'powershell \u2013\u2013Command "git push"',
        // The blanks dropped are the 25 characters String.Trim drops in both runtimes (probe K: every BMP code
        // point in each runtime, 29 candidates on the real command line).
        'pwsh "\u0085-c" "git push"',
        'powershell "-Command\u2028" "git push"',
        'pwsh "\u3000-Command\u1680" "git push"',
        'powershell "\t-Command\r\n" "git push"',
      ], PUSH);
      expectAll((c) => decision(tool, c), [
        'powershell \u2013Command "git status"',
        'pwsh \u2014NoProfile \u2014c "gh pr view 12"',
        'pwsh --Command "git log -1"',
        'powershell " -Command" "git status"',
        // Not parameters to pwsh, which stops with a usage error: a hyphen and an en dash mixed, a dash after
        // the slash, two slashes, three hyphens.
        'pwsh -\u2013Command "git push"',
        'pwsh \u2013-Command "git push"',
        'pwsh /-Command "git push"',
        'pwsh //Command "git push"',
        'pwsh ---Command "git push"',
        // git takes no option from a typographic dash: the word stays as written and "is not a git command".
        'git \u2013C ../demo push',
        // Not dropped by either program (probe K): the word is then no parameter and pwsh takes it for a file.
        'pwsh "\ufeff-c" "git push"',
        'pwsh "\u180e-Command" "git push"',
        'pwsh "\u200b-c" "git push"',
        'pwsh "\u2060-Command" "git push"',
      ], 'allow');
    }
  });

  test('powershell (5.1) starts its command text at a word that looks like a parameter and cannot be one', () => {
    // Windows PowerShell 5.1.26100 (AS3-423): the first word it does not know for a parameter starts the command
    // text, the word included; after the error about that word the next statement runs. PowerShell 7.7.1 stops
    // with a usage error instead and runs nothing.
    for (const tool of ['PowerShell', 'Bash']) {
      expectAll((c) => pushDecision(tool, c), [
        'powershell "-x; git push"',
        'powershell -NoProfile "-x; git push"',
        'powershell "/x; git push"',
        'powershell "\u2013x; git push"',
        'powershell -NoProfile "-x; git" push',
        'powershell "-NoProfile; git push"',
        'powershell.exe -NoLogo "-x;git push origin main"',
        // A parameter name with a colon is such a word to 5.1 as well (-Command:x and -ExecutionPolicy:Bypass
        // were run there: the statement after the ; ran).
        'powershell -Command:"x; git push"',
        'powershell -NoProfile -ExecutionPolicy:Bypass "-x; git push"',
      ], PUSH);
      expectAll((c) => decision(tool, c), [
        'pwsh "-x; git push"',
        'pwsh -NoProfile "/x; git push"',
        'pwsh -Command:"x; git push"',
        'powershell "-x; git status"',
        // -File comes first here: what follows it belongs to the script (a known gap), not to a command text.
        'powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1 "-x; git push"',
        'powershell -NoProfile -?',
        // -? is the help switch (run on 5.1: nothing after it ran), so the text does not start there.
        'powershell -? -File "x; git push"',
      ], 'allow');
    }
  });

  test('the reading before AS3-423 is kept beside the new one: what it stopped is still stopped', () => {
    // Each of these was stopped only because the old reading skipped or misplaced a word the new one reads as the
    // shell does (a blank-padded -c, -cwa, a typographic -FilePath). The new reading alone finds nothing in them.
    for (const tool of ['PowerShell', 'Bash']) {
      expectAll((c) => pushDecision(tool, c), [
        'powershell "-c " -x "npm publish"',
        'pwsh -cwa -Command "git push"',
        'Start-Process powershell.exe "npm publish" \u2013FilePath notepad.exe',
      ], PUSH);
    }
  });

  test('text only the added reading tries and cannot parse: the line is read to its end, and the call is blocked when no dialect parses it', () => {
    const NB = '\u00a0';
    // Codex reads a line in both dialects and one that parses is enough. The text after -cwa, the 5.1 command text
    // and the Start-Process line with typographic dashes were not parsed before AS3-423. Here each of them does
    // not parse in the PowerShell reading, and a push follows that only the PowerShell reading sees (a no-break
    // space, or backticks). It was stopped before AS3-423 and still is.
    expectAll((c) => codexDecision(c), [
      `pwsh -cwa 'x''y'; git${NB}push`,
      `powershell '-x''y'; git${NB}push`,
      'p`w`sh -cwa \'"\'; git p`u`sh',
      `Start-Process \u2013FilePath powershell \u2013ArgumentList '-Command x''y'; git${NB}push`,
    ], 'deny');
    // Rule 4 the same way: the Set-Location after the text is still recorded.
    const f = kitFixture();
    const clean = `pwsh -cwa 'x''y'; Set-Location${NB}${fwd(f.kit)}; git clean -fdx`;
    assert.equal(decide({ ...codexInput(clean), cwd: f.root }, 'codex').decision, 'deny');
    assert.equal(decide({ ...codexInput(clean.replace(fwd(f.kit), fwd(f.other))), cwd: f.root }, 'codex').decision, 'allow');
    // Where no dialect parses the line the call is blocked, as for any text the guard cannot read.
    for (const c of ['pwsh -cwa "Write-Output it\'s"', 'powershell -NoProfile "-x\'"', 'pwsh \u2013Command "Write-Output it\'s"',
      'Start-Process \u2013FilePath powershell \u2013ArgumentList "-Command it\'s"']) {
      for (const tool of ['PowerShell', 'Bash']) assert.throws(() => decide(claudeInput(tool, c), 'claude'), /单引号没有结束/, `${tool}: ${c}`);
      assert.throws(() => decide(codexInput(c), 'codex'), /单引号没有结束/, `codex: ${c}`);
    }
    // A push found on such a line does not turn the block into a question either.
    assert.throws(() => decide(claudeInput('PowerShell', 'git push; pwsh -cwa "Write-Output it\'s"'), 'claude'), /单引号没有结束/);
    // The same for a command given as words.
    assert.throws(() => decide(codexInput(['pwsh', '-cwa', "Write-Output it's"]), 'codex'), /单引号没有结束/);
    // Typographic quotes are ordinary characters to the guard (a known gap), so a straight quote inside them is a
    // lone quote: PowerShell 7.7.1 runs this text (probe L), the guard cannot read it. The same text after
    // -Command was blocked this way before AS3-423.
    assert.throws(() => decide(claudeInput('PowerShell', "pwsh -cwa 'Write-Output \u201cit''s\u201d'"), 'claude'), /单引号没有结束/);
    assert.throws(() => decide(claudeInput('PowerShell', "pwsh -Command 'Write-Output \u201cit''s\u201d'"), 'claude'), /单引号没有结束/);
    // What one dialect could not read does not count against the other: Bash reads \' as a quote character, so
    // the -cwa text is a lone quote there; PowerShell reads the two as one quoted blank, and that reading parses.
    assert.equal(codexDecision("pwsh -cwa \\' \\'"), 'allow');
  });

  test('cmdlet parameters written with a typographic dash: Start-Process starts the program all the same', () => {
    // Run on both PowerShell versions with a harmless program (AS3-423).
    for (const d of ['\u2013', '\u2014', '\u2015']) {
      expectAll((c) => pushDecision('PowerShell', c), [
        `Start-Process ${d}FilePath git ${d}ArgumentList push`,
        `Start-Process ${d}FilePath git.exe ${d}ArgumentList "push origin main" ${d}NoNewWindow`,
        `Start-Process git ${d}ArgumentList 'push','origin' ${d}Wait`,
        `saps ${d}FilePath git ${d}Args push`,
        `start ${d}FilePath git ${d}ArgumentList push`,
        `Start-Process ${d}WorkingDirectory D:\\example\\demo ${d}FilePath git ${d}ArgumentList push`,
        `powershell -Command "Start-Process ${d}FilePath git ${d}ArgumentList push"`,
      ], PUSH);
      expectAll((c) => decision('PowerShell', c), [
        `Start-Process ${d}FilePath git ${d}ArgumentList status`,
        `Start-Process ${d}FilePath notepad.exe ${d}ArgumentList push.txt`,
      ], 'allow');
    }
  });

  test('pwsh -CommandWithArgs (-cwa): its text is read, and the words after the text where the text names $args', () => {
    // PowerShell 7.7.1 (AS3-423): the first word after the parameter is the command text, the words after it are
    // its $args; only the full name or cwa is the parameter, with any of the parameter spellings above.
    for (const tool of ['PowerShell', 'Bash']) {
      expectAll((c) => pushDecision(tool, c), [
        'pwsh -CommandWithArgs "git push"',
        'pwsh -NoProfile -cwa "git push" one two',
        'pwsh -CWA "git push origin main"',
        'pwsh /cwa "git push"',
        'pwsh --cwa "git push"',
        'pwsh \u2013cwa "git push"',
        'pwsh \u2014CommandWithArgs "git status; git push"',
        'pwsh -NoProfile -ExecutionPolicy Bypass -cwa "gh release create v1"',
        "pwsh -cwa 'git $args' push",
        "pwsh -cwa 'git @args' push origin main",
        "pwsh -cwa 'git ${args}' push",
        "pwsh -cwa '& $args[0] $args[1]' git push",
        "pwsh -cwa 'git $args[-1]' status push",
        // An index beyond the words gives nothing, and PowerShell hands nothing to the program for it (probe K:
        // git $args[5] --version printed the version).
        "pwsh -cwa 'git $args[5] push' x",
        'pwsh -cwa "git push"',
        // Read a little too much: $args alone as a statement only prints the words (probe K printed git and
        // --version); the guard reads them as a command.
        "pwsh -cwa '$args' git push",
        "pwsh -cwa 'git $ARGS' push",
        "pwsh -cwa 'if ($true) { git $args }' push",
        "pwsh -cwa 'gh $args' release create v1",
        "pwsh -cwa 'npm $args' publish",
        "pwsh -cwa 'cmd /c git $args' push",
        // Windows PowerShell 5.1 does not know -cwa: its command text starts at that word, and after the error
        // about it the statement in the second text runs.
        'powershell -cwa "git status;" "git push"',
        // The same on 5.1 with switches after -cwa: the text still starts at -cwa (run on 5.1.26100, where the
        // second statement ran). Reading -cwa for powershell as pwsh does would take -NoProfile for the text.
        'powershell -cwa -NoProfile "-x; git push"',
        'powershell -NoProfile -cwa -NoLogo "-x; git push"',
      ], PUSH);
      expectAll((c) => decision(tool, c), [
        'pwsh -cwa "git status"',
        "pwsh -cwa 'git $args' status",
        // The words are only printed, or not used at all.
        "pwsh -cwa 'Write-Output $args' git push",
        "pwsh -cwa 'git status' push",
        // pwsh runs only the first text: the second one is a word for $args.
        'pwsh -cwa "git status;" "git push"',
        // $args[n] is one word: the first one here, and none where there is no such word.
        "pwsh -cwa 'git $args[0]' status push",
        "pwsh -cwa 'git $args[5]' push",
        // "-" in place of the text reads standard input.
        'pwsh -cwa -',
        // Shortened names are not the parameter: pwsh stops with a usage error.
        'pwsh -commandwitha "git push"',
        'pwsh -cw "git push"',
      ], 'allow');
    }
  });

  test('gh writes, gh api writes and npm publish: asked, and denied without a dialog', () => {
    expectAll((c) => pushDecision('PowerShell', c), [
      'gh repo create acme/demo --private',
      'gh release create v1.0.0',
      'gh pr create --fill',
      'gh pr merge 12 --squash',
      '& gh.exe workflow run ci.yml',
      'gh api -X POST repos/acme/demo/issues',
      'gh api --method DELETE repos/acme/demo',
      'gh api repos/acme/demo/issues -f title=x',
      'gh api repos/acme/demo/issues --input body.json',
      'npm publish',
      '& npm.cmd publish --tag next',
      'npm run build; npm publish',
      'npm\u00a0publish',
      'gh\u00a0release\u00a0create v9',
    ], PUSH);
  });

  test('allow: reads, local git, here-strings and text that only mentions a push', () => {
    expectAll((c) => decision('PowerShell', c), [
      'git status',
      'git log -5 --oneline',
      'git status; git diff --stat',
      'git commit -m "docs: why git push is blocked"',
      "git commit -m 'it''s not a git push'",
      'git commit -m @"\nfeat(hooks): add the guard\ngit push origin main\n"@',
      "git commit -m @'\ngit push is the owner's job\n'@",
      "Write-Output 'git push'",
      'Select-String -Path docs\\*.md -Pattern "git push"',
      'git status # then git push, by the owner',
      '<# git push #> git status',
      // After a no-break space, as after a space: a # starts a comment, --web is an option of its own, -X GET is a read.
      'Write-Output a\u00a0#; git push',
      'gh pr view\u00a0--web',
      'gh api -X\u00a0GET repos/acme/demo',
      'gh pr view 12',
      'gh pr list',
      'gh release view v1.0.0',
      'gh workflow view ci.yml',
      'gh api repos/acme/demo/pulls',
      'gh api -X GET repos/acme/demo',
      'npm install',
      'npm run build',
      'Get-ChildItem -Recurse | Where-Object { $_.Name -like "*push*" }',
      '$h = @{ name = "push" }; $h.name',
      // Blanks that end a word do not make a push out of something else; inside quotes they are text.
      'git\u00a0status',
      "Write-Output 'git\u00a0push'",
      'git commit -m "a\u00a0b: git push"',
      'Write-Output git\u00a0push',
      'Get-ChildItem\u00a0-Recurse',
      "@'\ngit\u00a0push\n'@ | Set-Content x.txt",
      // These do not end a word in PowerShell either: one word, no git push.
      'git\u200bpush',
      'git\u180epush',
      'git\u00adpush',
    ], 'allow');
  });
});

describe('rule 1, Codex input', () => {
  test('a string command is read as both Bash and PowerShell', () => {
    expectAll((c) => codexDecision(c), [
      'git push',
      "& 'C:\\Program Files\\Git\\cmd\\git.exe' push",
      'git -C ../demo push',
      'powershell -NoProfile -Command "git push origin main"',
      'gh pr create --fill',
      'npm publish',
      'cmd //c "git push"',
      'eval "git push"',
      'winpty git push',
      'git\u00a0push',
      'cmd //c "gh pr create --fill"',
      'eval "gh release create v9"',
      'winpty gh release create v9',
      'gh\u00a0release\u00a0create v9',
      'winpty npm publish',
      // A comment to PowerShell, a push to Bash: a string command is stopped when either reading finds one.
      'Write-Output a\u00a0#; git push',
    ], 'deny');
    expectAll((c) => codexDecision(c), ['git status', 'gh pr view 12', 'gh api repos/acme/demo/pulls', "Write-Output 'git push'",
      'cmd //c "git status"', 'eval "$(ssh-agent -s)"', 'winpty python', 'git\u00a0status'], 'allow');
  });

  test('an argv command is one command; wrapped shells are unwrapped', () => {
    expectAll((c) => codexDecision(c), [
      ['git', 'push'],
      ['git.exe', '-C', 'D:\\example\\demo', 'push', 'origin', 'main'],
      ['powershell.exe', '-NoProfile', '-Command', 'git status; git push'],
      ['bash', '-lc', 'git push'],
      ['gh', 'release', 'create', 'v1.0.0'],
      ['npm', 'publish'],
    ], 'deny');
    expectAll((c) => codexDecision(c), [['git', 'status'], ['gh', 'pr', 'view', '12'], ['echo', 'git push']], 'allow');
  });

  test('other shell tool names and the cmd field are read too', () => {
    assert.equal(codexDecision('git push', 'exec_command', 'cmd'), 'deny');
    assert.equal(codexDecision('git push', 'local_shell'), 'deny');
    assert.equal(codexDecision('git push', 'Bash'), 'deny');
    assert.equal(codexDecision('git status', 'unified_exec', 'cmd'), 'allow');
  });
});

// Field sets as C0 T-meta recorded them for codex-cli 0.166 (2026-10-31); every value here is synthetic.
const C0_ROOT = {
  session_id: '00000000-0000-7000-8000-000000000001', turn_id: '00000000-0000-7000-8000-0000000000a1',
  transcript_path: '~/.codex/sessions/2026/10/31/rollout-synthetic.jsonl', cwd: '~/demo', hook_event_name: 'PreToolUse',
  model: 'synthetic-model', permission_mode: 'bypassPermissions', tool_use_id: 'call_synthetic',
};
const C0_CHILD = { ...C0_ROOT, agent_id: '00000000-0000-7000-8000-000000000002', agent_type: 'default' };
const c0 = (base, tool, toolInput) => decide({ ...base, tool_name: tool, tool_input: toolInput }, 'codex').decision;

describe('Codex input in the shape C0 recorded (T-meta)', () => {
  test('shell calls are Bash with the raw string, PowerShell included; git -C reads stay allowed', () => {
    assert.equal(c0(C0_ROOT, 'Bash', { command: 'node tools/print-env.mjs CODEX_THREAD_ID --label root' }), 'allow');
    assert.equal(c0(C0_CHILD, 'Bash', { command: 'git -C ~/demo rev-parse --show-toplevel --abbrev-ref HEAD' }), 'allow');
    assert.equal(c0(C0_CHILD, 'Bash', { command: "Get-Content -LiteralPath '~/demo/AGENTS.md'" }), 'allow');
    assert.equal(c0(C0_CHILD, 'Bash', { command: 'git -C ~/demo push' }), 'deny');
    assert.equal(c0(C0_ROOT, 'Bash', { command: "Set-Location '~/demo'; & git.exe push origin HEAD" }), 'deny');
  });

  test('the platform is detected as codex from these inputs, though they carry permission_mode', () => {
    const r = spawnSync(process.execPath, [GUARD, '--config', path.join(tempDir(), 'missing.json')],
      { input: JSON.stringify({ ...C0_CHILD, tool_name: 'Bash', tool_input: { command: 'git push' } }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
  });

  test('rule 3 on Codex names: a child thread writing the ledger is denied, the root and reads are allowed', () => {
    assert.equal(c0(C0_CHILD, 'mcp__project_manager__update_task_status', { id: 'T1', status: 'done' }), 'deny');
    assert.equal(c0(C0_CHILD, 'mcp__project_manager__set_project_dir', { project_dir: '~/demo' }), 'deny');
    assert.equal(c0(C0_CHILD, 'mcp__project_manager__get_server_info', {}), 'allow');
    assert.equal(c0(C0_ROOT, 'mcp__project_manager__update_task_status', { id: 'T1', status: 'done' }), 'allow');
  });

  test('spawn, wait and other MCP tools are allowed', () => {
    assert.equal(c0(C0_ROOT, 'collaborationspawn_agent', { agent_type: 'default', fork_turns: 'none', task_name: 'demo' }), 'allow');
    assert.equal(c0(C0_ROOT, 'collaborationwait_agent', { timeout_ms: 60000 }), 'allow');
    assert.equal(c0(C0_CHILD, 'mcp__meta_logger__log_meta', { label: 'child' }), 'allow');
  });
});

describe('scope', () => {
  test('other tools and other events are allowed', () => {
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'notes.md' } }, 'claude').decision, 'allow');
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'mcp__demo__run', tool_input: { command: 'git push' } }, 'claude').decision, 'allow');
    assert.equal(decide({ ...claudeInput('Bash', 'git push'), hook_event_name: 'PostToolUse' }, 'claude').decision, 'allow');
  });
});

const WIN = process.platform === 'win32';

/**
 * Rule 2 fixture in a temp dir: the read-only folder vault/ (with a file and a sub folder), a sibling
 * vault-copy/ whose name starts the same, and work/vault-link, a junction to vault/.
 */
function readonlyFixture() {
  const root = tempDir('guard-readonly-');
  const vault = path.join(root, 'vault');
  fs.mkdirSync(path.join(vault, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(vault, 'a.txt'), 'synthetic\n');
  fs.mkdirSync(path.join(root, 'vault-copy'));
  const work = path.join(root, 'work');
  fs.mkdirSync(work);
  const link = dirLink(vault, path.join(work, 'vault-link'));
  return { root, vault, work, link };
}

/** One rule-2 decision: tool, tool_input, cwd and the registered read-only folders. */
function writeDecision(tool, toolInput, cwd, readonlyDirs, platform = 'claude') {
  const input = { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, cwd };
  return decide(input, platform, { readonlyDirs }).decision;
}

/** Git Bash spelling of a Windows path: C:\x\y -> /c/x/y. */
const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');

describe('rule 2, read-only folders', () => {
  test('deny: Edit, Write, MultiEdit and NotebookEdit into the folder, by absolute and relative path', () => {
    const f = readonlyFixture();
    const ro = [f.vault];
    const d = (tool, ti, cwd = f.root) => writeDecision(tool, ti, cwd, ro);
    assert.equal(d('Write', { file_path: path.join(f.vault, 'new.md'), content: 'x' }), 'deny');
    assert.equal(d('Edit', { file_path: path.join(f.vault, 'a.txt'), old_string: 'a', new_string: 'b' }), 'deny');
    assert.equal(d('MultiEdit', { file_path: path.join(f.vault, 'a.txt'), edits: [] }), 'deny');
    assert.equal(d('NotebookEdit', { notebook_path: path.join(f.vault, 'sub', 'n.ipynb'), new_source: 'x' }), 'deny');
    assert.equal(d('Write', { file_path: path.join(f.vault, 'sub', 'deeper', 'new.md'), content: 'x' }), 'deny', 'a path that does not exist yet');
    assert.equal(d('Write', { file_path: f.vault, content: 'x' }), 'deny', 'the folder itself');
    assert.equal(d('Write', { file_path: 'vault/new.md', content: 'x' }), 'deny', 'relative to cwd');
    assert.equal(d('Edit', { file_path: '../vault/a.txt', old_string: 'a', new_string: 'b' }, f.work), 'deny', 'with ..');
  });

  test('deny: case and slash spellings of the same path (Windows)', { skip: !WIN && 'Windows paths only' }, () => {
    const f = readonlyFixture();
    const target = path.join(f.vault, 'a.txt');
    for (const p of [target.toUpperCase(), target.toLowerCase(), target.replace(/\\/g, '/'), target.replace(/\\/g, '/').toUpperCase(),
      `${path.join(f.vault, 'sub')}/new.md`, msys(target)]) {
      assert.equal(writeDecision('Edit', { file_path: p, old_string: 'a', new_string: 'b' }, f.root, [f.vault]), 'deny', p);
    }
    for (const dir of [f.vault.toUpperCase(), f.vault.replace(/\\/g, '/'), `${f.vault}\\`, `${f.vault.replace(/\\/g, '/')}/`]) {
      assert.equal(writeDecision('Write', { file_path: target, content: 'x' }, f.root, [dir]), 'deny', `registered as ${dir}`);
    }
  });

  test('deny: through a junction, both ways', () => {
    const f = readonlyFixture();
    assert.equal(fs.readFileSync(path.join(f.link, 'a.txt'), 'utf8'), 'synthetic\n', 'the junction reaches the folder');
    assert.equal(writeDecision('Edit', { file_path: path.join(f.link, 'a.txt'), old_string: 'a', new_string: 'b' }, f.root, [f.vault]), 'deny');
    assert.equal(writeDecision('Write', { file_path: path.join(f.link, 'sub', 'new.md'), content: 'x' }, f.root, [f.vault]), 'deny', 'new file under the link');
    assert.equal(writeDecision('Write', { file_path: 'vault-link/new.md', content: 'x' }, f.work, [f.vault]), 'deny', 'relative, through the link');
    assert.equal(writeDecision('Write', { file_path: path.join(f.vault, 'new.md'), content: 'x' }, f.root, [f.link]), 'deny', 'registered by the link path');
  });

  test('allow: siblings, other tools, the main checkout and no registered folder', () => {
    const f = readonlyFixture();
    const ro = [f.vault];
    assert.equal(writeDecision('Write', { file_path: path.join(f.root, 'vault-copy', 'x.md'), content: 'x' }, f.root, ro), 'allow', 'same name prefix');
    assert.equal(writeDecision('Write', { file_path: path.join(f.root, 'vault.md'), content: 'x' }, f.root, ro), 'allow');
    assert.equal(writeDecision('Edit', { file_path: path.join(f.work, 'notes.md'), old_string: 'a', new_string: 'b' }, f.root, ro), 'allow');
    assert.equal(writeDecision('Read', { file_path: path.join(f.vault, 'a.txt') }, f.root, ro), 'allow', 'reads are not rule 2');
    assert.equal(writeDecision('Grep', { pattern: 'x', path: f.vault }, f.root, ro), 'allow');
    assert.equal(writeDecision('Write', { file_path: path.join(f.vault, 'new.md'), content: 'x' }, f.root, []), 'allow', 'nothing registered');
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(f.vault, 'n.md') } }, 'claude').decision,
      'allow', 'no policy');
  });

  test('Codex apply_patch: every Add, Update, Delete and Move to path is checked', () => {
    const f = readonlyFixture();
    const ro = [f.vault];
    const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
    const inVault = patch(`*** Update File: ${path.join(f.vault, 'a.txt')}`, '@@', '-synthetic', '+changed');
    const d = (ti, cwd = f.root) => writeDecision('apply_patch', ti, cwd, ro, 'codex');
    assert.equal(d({ command: inVault }), 'deny');
    assert.equal(d({ input: inVault }), 'deny');
    assert.equal(d(inVault), 'deny', 'tool_input as the patch string');
    assert.equal(d({ command: ['apply_patch', inVault] }), 'deny', 'argv form');
    assert.equal(d({ command: patch('*** Add File: vault/new.md', '+x') }), 'deny', 'relative Add File');
    assert.equal(d({ command: patch(`*** Delete File: ${path.join(f.link, 'a.txt')}`) }), 'deny', 'Delete File through the junction');
    assert.equal(d({ command: patch(`*** Update File: ${path.join(f.work, 'x.md')}`, `*** Move to: ${path.join(f.vault, 'x.md')}`, '@@', '-a', '+b') }), 'deny',
      'Move to into the folder');
    assert.equal(d({ command: patch(`*** Update File: ${path.join(f.work, 'x.md')}`, '@@', '-a', '+b', `*** Add File: ${path.join(f.root, 'vault-copy', 'y.md')}`, '+y') }),
      'allow');
    assert.deepEqual(patchPaths(patch('*** Add File: a.md', '+x', '*** Update File: b.md', '*** Move to: c.md', '*** Delete File: d.md')),
      ['a.md', 'b.md', 'c.md', 'd.md']);
    assert.throws(() => d({ command: 'not a patch' }), /读不出要改的文件路径/, 'no path: error, so Claude-side onFailure blocks');
    assert.throws(() => writeDecision('Write', { content: 'x' }, f.root, ro), /没有可读的目标路径/);
  });

  test('Edit or Write without file_path is read as a patch (command, input or patch); neither is still an error', () => {
    const f = readonlyFixture();
    const ro = [f.vault];
    const patch = (target) => ['*** Begin Patch', `*** Add File: ${target}`, '+x', '*** End Patch'].join('\n');
    for (const tool of ['Edit', 'Write']) {
      for (const field of ['command', 'input', 'patch']) {
        assert.equal(writeDecision(tool, { [field]: patch(path.join(f.vault, 'n.md')) }, f.root, ro, 'codex'), 'deny', `${tool} ${field}`);
        assert.equal(writeDecision(tool, { [field]: patch(path.join(f.work, 'n.md')) }, f.root, ro, 'codex'), 'allow', `${tool} ${field}`);
      }
      assert.throws(() => writeDecision(tool, { command: 'not a patch' }, f.root, ro, 'codex'), /没有可读的目标路径，也没有可读的补丁/, tool);
    }
    // file_path still wins when it is there.
    assert.equal(writeDecision('Write', { file_path: path.join(f.work, 'n.md'), command: patch(path.join(f.vault, 'n.md')) }, f.root, ro), 'allow');
  });

  test('the guard never touches the fixture', () => {
    const f = readonlyFixture();
    const before = listFiles(f.vault);
    writeDecision('Write', { file_path: path.join(f.vault, 'new.md'), content: 'x' }, f.root, [f.vault]);
    writeDecision('apply_patch', { command: `*** Add File: ${path.join(f.vault, 'p.md')}\n+x` }, f.root, [f.vault], 'codex');
    assert.deepEqual(listFiles(f.vault), before);
  });
});

const SUBAGENT = { agent_id: 'agent-synthetic-1', agent_type: 'general-purpose' };
const LEDGER_WRITES = ['set_project_dir', 'update_task_status', 'update_tasks', 'create_tasks', 'edit_task', 'edit_tasks', 'add_log',
  'add_subtask', 'close_task', 'close_tasks', 'reopen_task', 'rename_task', 'set_task_priority', 'save_prd', 'save_architecture',
  'update_project_info', 'set_current_focus', 'archive_module', 'migrate_tasks_schema', 'reconcile', 'some_future_tool'];
const LEDGER_READ_TOOLS = ['get_all_tasks', 'get_task_by_id', 'get_logs', 'get_next_task', 'get_project_context', 'get_project_info',
  'get_prd', 'get_architecture', 'get_current_focus', 'get_portfolio', 'get_server_info', 'get_verification_profiles', 'lint_state'];

/** One rule-3 decision. */
function ledgerDecision(tool, extra = {}, toolInput = {}, platform = 'claude') {
  return decide({ session_id: 'synthetic-session', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput, ...extra }, platform);
}

describe('rule 3, subagents do not write the ledger', () => {
  test('deny: a subagent calling a write tool, set_project_dir or an unknown project-manager tool', () => {
    for (const t of LEDGER_WRITES) {
      const r = ledgerDecision(`mcp__project-manager__${t}`, SUBAGENT);
      assert.equal(r.decision, 'deny', t);
      assert.match(r.reason, /子代理/);
      assert.match(r.reason, new RegExp(t));
    }
    assert.match(ledgerDecision('mcp__project-manager__set_project_dir', SUBAGENT).reason, /账本目标/);
  });

  test('allow: a subagent reading the ledger', () => {
    for (const t of LEDGER_READ_TOOLS) assert.equal(ledgerDecision(`mcp__project-manager__${t}`, SUBAGENT).decision, 'allow', t);
  });

  test('allow: the main session (no agent_id) writes and switches the ledger', () => {
    for (const t of [...LEDGER_WRITES, ...LEDGER_READ_TOOLS]) assert.equal(ledgerDecision(`mcp__project-manager__${t}`).decision, 'allow', t);
    assert.equal(ledgerDecision('mcp__project-manager__update_task_status', { agent_id: '' }).decision, 'allow', 'empty agent_id');
    assert.equal(ledgerDecision('mcp__project-manager__update_task_status', { agent_id: null }).decision, 'allow', 'null agent_id');
  });

  test('other spellings of the server and tool name (C0 saw mcp__project_manager__<tool> on Codex)', () => {
    for (const tool of ['mcp__project_manager__add_log', 'project-manager.add_log', 'project-manager/add_log', 'project_manager:add_log',
      'mcp__plugin_kit_project-manager__add_log', 'MCP__Project-Manager__Add_Log']) {
      assert.equal(ledgerDecision(tool, SUBAGENT).decision, 'deny', tool);
    }
    assert.equal(ledgerDecision('add_log', SUBAGENT, { server: 'project-manager' }).decision, 'deny', 'server in tool_input');
    assert.equal(ledgerDecision('call', SUBAGENT, { server_name: 'project_manager', tool: 'get_logs' }).decision, 'allow', 'read named in tool_input');
    const codexSub = { turn_id: 'synthetic-turn', ...SUBAGENT };
    assert.equal(ledgerDecision('mcp__project-manager__update_tasks', codexSub, {}, 'codex').decision, 'deny');
    assert.equal(ledgerDecision('mcp__project-manager__update_tasks', { turn_id: 'synthetic-turn' }, {}, 'codex').decision, 'allow', 'Codex root thread');
  });

  test('allow: tools of other servers, even with ledger-like names', () => {
    assert.equal(ledgerDecision('mcp__demo__update_task_status', SUBAGENT).decision, 'allow');
    assert.equal(ledgerDecision('mcp__project-manager-viewer-x__noop', SUBAGENT).decision, 'allow');
    assert.equal(ledgerDecision('Read', SUBAGENT, { file_path: 'notes.md' }).decision, 'allow');
  });
});

/**
 * Rule 4 fixture in a temp dir: kit/ is a fake AutoSkills checkout (.git, hooks/guard.mjs,
 * scripts/lint-kit.mjs, _private/) with a nested repo kit/nested; other/ is an unrelated repo and
 * plain/ a repo without the markers (for kit_repo from the config).
 */
function kitFixture() {
  const root = tempDir('guard-kit-');
  const kit = path.join(root, 'kit');
  for (const d of ['.git', 'hooks', 'scripts', 'tests', '_private', path.join('nested', '.git')]) fs.mkdirSync(path.join(kit, d), { recursive: true });
  fs.writeFileSync(path.join(kit, 'hooks', 'guard.mjs'), '// synthetic marker\n');
  fs.writeFileSync(path.join(kit, 'scripts', 'lint-kit.mjs'), '// synthetic marker\n');
  for (const d of [path.join('other', '.git'), path.join('plain', '.git'), path.join('plain', 'src')]) fs.mkdirSync(path.join(root, d), { recursive: true });
  return { root, kit, other: path.join(root, 'other'), plain: path.join(root, 'plain') };
}

const shellDecision = (tool, command, cwd, kitRepos = []) => decide(
  { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command }, cwd, permission_mode: 'default' }, 'claude', { kitRepos },
).decision;

describe('rule 4, git clean -x/-X in the AutoSkills repo', () => {
  test('deny: in the checkout, in Bash form', () => {
    const f = kitFixture();
    expectAll((c) => shellDecision('Bash', c, f.kit), [
      'git clean -fdx',
      'git clean -xfd',
      'git clean -ffdx',
      'git clean -fX',
      'git clean -d -f -x',
      'git clean -x -f -- _private',
      'git clean -fdx -e node_modules',
      'git -c core.quotepath=off clean -fdx',
      'git -c "alias.wipe=clean -fdx" wipe',
      'git.exe clean -fdx',
      'git status && git clean -fdx',
      'bash -lc "git clean -fdx"',
      'cd tests && git clean -fdx',
    ], 'deny');
    const r = decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git clean -fdx' }, cwd: f.kit }, 'claude');
    assert.match(r.reason, /_private\//);
    assert.match(r.reason, /git clean -n/);
  });

  test('deny: in the checkout, in PowerShell form', () => {
    const f = kitFixture();
    expectAll((c) => shellDecision('PowerShell', c, f.kit), [
      'git clean -fdx',
      '& git clean -fX',
      'Set-Location tests; git clean -xdf',
      'powershell -NoProfile -Command "git clean -fdx"',
    ], 'deny');
  });

  test('allow: -n, -fd and the like in the checkout', () => {
    const f = kitFixture();
    for (const tool of ['Bash', 'PowerShell']) {
      expectAll((c) => shellDecision(tool, c, f.kit), [
        'git clean -n',
        'git clean -fd',
        'git clean -f',
        'git clean -nd',
        'git clean -n -x',
        'git clean --dry-run -X',
        'git clean -ndX',
        'git clean -fd -e x',
        'git clean -fdex',
        'git clean -fd -- -x',
        'git status',
        'echo "git clean -fdx"',
      ], 'allow');
    }
  });

  test('deny: the checkout reached from elsewhere (-C, cd, --git-dir, Git Bash paths)', () => {
    const f = kitFixture();
    expectAll((c) => shellDecision('Bash', c, f.other), [
      `git -C "${f.kit}" clean -fdx`,
      `git -C "${f.root}" -C kit clean -fdx`,
      `cd "${f.kit}" && git clean -fdx`,
      `cd "${path.join(f.kit, 'tests')}"; git clean -fX`,
      `pushd "${f.kit}" && git clean -fdx`,
      `git --git-dir="${path.join(f.kit, '.git')}" --work-tree="${f.kit}" clean -fdx`,
      `git --work-tree "${f.kit}" clean -xdf`,
    ], 'deny');
    expectAll((c) => shellDecision('PowerShell', c, f.other), [
      `Set-Location -Path '${f.kit}'; git clean -fdx`,
      `cd '${f.kit}'; git clean -fdx`,
      `git -C '${f.kit}' clean -fX`,
      // PowerShell takes a typographic dash for the "-" of these parameters (run on 5.1 and 7.7.1, AS3-423).
      `Set-Location \u2013Path '${f.kit}'; git clean -fdx`,
      `Set-Location \u2014LiteralPath '${f.kit}'; git clean -fdx`,
      `Push-Location \u2015Path '${f.kit}'; git clean -fX`,
      `Set-Location \u2013PassThru '${f.kit}'; git clean -fdx`,
    ], 'deny');
    assert.equal(shellDecision('PowerShell', `Set-Location \u2013Path '${f.other}'; git clean -fdx`, f.other), 'allow', 'another repository');
    // To Bash such a word is the directory itself: a checkout whose folder name starts with an en dash.
    const dashed = path.join(f.root, '\u2013kit');
    for (const d of ['.git', 'hooks', 'scripts']) fs.mkdirSync(path.join(dashed, d), { recursive: true });
    fs.writeFileSync(path.join(dashed, 'hooks', 'guard.mjs'), '// synthetic marker\n');
    fs.writeFileSync(path.join(dashed, 'scripts', 'lint-kit.mjs'), '// synthetic marker\n');
    assert.equal(shellDecision('Bash', 'cd \u2013kit && git clean -fdx', f.root), 'deny', 'a folder named with a leading en dash');
    if (WIN) {
      assert.equal(shellDecision('Bash', `cd ${msys(f.kit)} && git clean -fdx`, f.other), 'deny', 'Git Bash drive path');
      assert.equal(shellDecision('Bash', 'git clean -fdx', f.kit.toUpperCase()), 'deny', 'upper-case cwd');
    }
  });

  test('allow: other repositories, a nested repo inside the checkout', () => {
    const f = kitFixture();
    assert.equal(shellDecision('Bash', 'git clean -fdx', f.other), 'allow');
    assert.equal(shellDecision('PowerShell', 'git clean -fdX', f.other), 'allow');
    assert.equal(shellDecision('Bash', 'git clean -fdx', path.join(f.kit, 'nested')), 'allow', 'nested repo: only it is cleaned');
    assert.equal(shellDecision('Bash', `git -C "${f.other}" clean -fdx`, f.root), 'allow');
  });

  test('kit_repo from the config marks a checkout without the markers', () => {
    const f = kitFixture();
    assert.equal(shellDecision('Bash', 'git clean -fdx', f.plain), 'allow', 'no markers, not configured');
    assert.equal(shellDecision('Bash', 'git clean -fdx', f.plain, [f.plain]), 'deny');
    assert.equal(shellDecision('Bash', 'git clean -fdx', path.join(f.plain, 'src'), [f.plain]), 'deny', 'sub folder');
    assert.equal(shellDecision('Bash', 'git clean -fd', f.plain, [f.plain]), 'allow');
    assert.equal(shellDecision('Bash', 'git clean -fdx', path.join(f.kit, 'nested'), [f.kit]), 'allow', 'nested repo below the configured one');
    if (WIN) assert.equal(shellDecision('Bash', 'git clean -fdx', f.plain, [f.plain.toUpperCase().replace(/\\/g, '/')]), 'deny', 'case and slashes');
  });

  test('this repository counts as an AutoSkills checkout (read only)', () => {
    assert.equal(shellDecision('Bash', 'git clean -fdx', REPO), 'deny');
    assert.equal(shellDecision('PowerShell', 'git clean -fd', REPO), 'allow');
    assert.equal(shellDecision('Bash', 'git clean -n -x', REPO), 'allow');
  });

  test('rules 1 and 4 together: both reasons', () => {
    const f = kitFixture();
    const r = decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git clean -fdx && git push' }, cwd: f.kit }, 'claude');
    assert.equal(r.decision, 'deny');
    assert.match(r.reason, /git push/);
    assert.match(r.reason, /_private\//);
  });
});

// Documented, not desired: see the gap list at the top of this file and ADR-006 §4.
describe('known gaps (ADR-006 §4 residual risks, allowed on purpose)', () => {
  test('shell writes into a read-only folder and subagent calls without agent_id', () => {
    const f = readonlyFixture();
    const target = path.join(f.vault, 'a.txt');
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo x > "${target}"` }, cwd: f.root },
      'claude', { readonlyDirs: [f.vault] }).decision, 'allow');
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'PowerShell', tool_input: { command: `Set-Content -Path '${target}' -Value x` },
      cwd: f.root }, 'claude', { readonlyDirs: [f.vault] }).decision, 'allow');
    assert.equal(ledgerDecision('mcp__project-manager__update_task_status').decision, 'allow', 'no agent_id: treated as the main session');
  });

  test('indirect execution and commands built at run time are not seen', () => {
    const encoded = Buffer.from('git push', 'utf16le').toString('base64');
    expectAll((c) => decision('Bash', c), [
      'bash push.sh',
      './push.sh',
      'git $(echo push)',
      'g=git; $g push',
      // eval is read when its text is written out; text that exists only at run time is not.
      'c="git push"; eval "$c"',
      'eval "$(echo git push)"',
      'eval "$cmd"',
    ], 'allow');
    expectAll((c) => decision('PowerShell', c), [
      './push.ps1',
      'pwsh -File push.ps1',
      'Invoke-Expression "git push"',
      "iex 'git push origin main'",
      `powershell -EncodedCommand ${encoded}`,
      "$g = 'git'; & $g push",
      'git p',
      // Windows PowerShell 5.1 and PowerShell 7 read typographic quotes as quotes; the guard reads them as ordinary characters.
      'git \u2018push\u2019',
      'git \u201cpush\u201d origin main',
      '& \u2018git\u2019 push',
      'git \u201bpush\u2019',
      'git \u201apush\u2019',
      'git \u201epush\u201d',
      // pwsh -CommandWithArgs: the words after the text reach the command through param() or a variable, at run time.
      "pwsh -cwa 'param($a) git $a' push",
      "pwsh -cwa '$x = $args; git $x' push",
      // The same with $args inside a subexpression, in parentheses or with a range (probes K and L: each ran git).
      "pwsh -cwa 'git $($args)' push",
      "pwsh -cwa 'git ($args)' push",
      "pwsh -cwa 'git $args[0..1]' push origin",
      // powershell (5.1) starts its command text at -foo, a word of letters it does not know; the guard reads on as
      // if -foo were a switch and skips the value, the script name or the encoded text after the next parameter.
      'powershell -foo -ExecutionPolicy "; git push"',
      'powershell -foo -WindowStyle "Hidden; git push"',
      'powershell -foo -File "x; git push"',
      'powershell -foo -EncodedCommand "x; git push"',
      'cmd /c "call git push"',
    ], 'allow');
    // Programs that start another program and are not among the wrappers the guard knows.
    expectAll((c) => decision('Bash', c), ['stdbuf -oL git push', 'setsid git push', 'busybox sh -c "git push"', 'script -qc "git push" /dev/null', 'cmd //c "call git push"'], 'allow');
    // The same PowerShell spellings handed over from Bash.
    expectAll((c) => decision('Bash', c), ["pwsh -cwa 'param($a) git $a' push", "pwsh -cwa '$x = $args; git $x' push",
      'powershell -foo -ExecutionPolicy "; git push"', 'powershell -foo -File "x; git push"'], 'allow');
  });

  test('substitutions in unquoted here-doc and @"..."@ here-string bodies are not seen', () => {
    assert.equal(decision('Bash', 'cat <<EOF\n$(git push)\nEOF'), 'allow');
    assert.equal(decision('Bash', 'cat <<EOF\n`git push`\nEOF'), 'allow');
    assert.equal(decision('PowerShell', 'Write-Output @"\n$(git push)\n"@'), 'allow');
  });
});

describe('rule 1: a push is asked only where the owner can answer (AS3-379)', () => {
  const push = 'git push https://example.com/acme/demo.git main';
  const inMode = (mode, command = push, tool = 'Bash') => decide(claudeInput(tool, command, mode), 'claude');

  test('the modes: ask in all six modes Claude Code names; deny with no mode and with an unknown one', () => {
    assert.deepEqual([...ASK_MODES].sort(), ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan']);
    for (const mode of ASK_MODES) assert.equal(inMode(mode).decision, 'ask', mode);
    for (const mode of ['somethingNew', 'manual', '', 'DEFAULT', 'Auto', null, 7, ['default']]) assert.equal(inMode(mode).decision, 'deny', JSON.stringify(mode));
    const { permission_mode, ...noMode } = claudeInput('Bash', push);
    assert.equal(permission_mode, 'default');
    assert.equal(decide(noMode, 'claude').decision, 'deny', 'no permission_mode field');
  });

  test('only on platform claude: codex and an unknown platform deny, whatever the mode says', () => {
    for (const mode of ASK_MODES) {
      assert.equal(decide(claudeInput('Bash', push, mode), 'codex').decision, 'deny', `codex, ${mode}`);
      assert.equal(decide(claudeInput('Bash', push, mode), 'unknown').decision, 'deny', `unknown, ${mode}`);
      assert.equal(decide({ ...codexInput(push), permission_mode: mode }, 'codex').decision, 'deny', `codex input, ${mode}`);
    }
  });

  test('a push beside a publish or a gh write is asked as one; beside a rule-4 hit it stays a deny', () => {
    const kit = tempDir();
    for (const command of [
      'git push origin main && npm publish',
      'npm publish; git push origin main',
      'git push origin main; gh pr create --fill',
      'gh release create v1.0.0 && git push --tags',
      'git push origin main | gh api -X POST repos/acme/demo/issues',
    ]) {
      for (const mode of ASK_MODES) assert.equal(inMode(mode, command).decision, 'ask', `${mode}: ${command}`);
      assert.equal(inMode('somethingNew', command).decision, 'deny', `unknown mode: ${command}`);
      assert.equal(decide(claudeInput('Bash', command), 'claude', { unattended: true }).decision, 'deny', `unattended: ${command}`);
      assert.equal(decide(claudeInput('Bash', command), 'codex').decision, 'deny', `codex: ${command}`);
    }
    for (const dirty of ['git clean -fdx && git push origin main', 'git clean -fdx && npm publish', 'gh release create v1.0.0; git clean -fX']) {
      const withClean = { ...claudeInput('Bash', dirty), cwd: kit };
      for (const mode of ASK_MODES) assert.equal(decide({ ...withClean, permission_mode: mode }, 'claude', { kitRepos: [kit] }).decision, 'deny', `${mode}: ${dirty}`);
    }
    const withClean = { ...claudeInput('Bash', 'git clean -fd && git push origin main'), cwd: kit };
    assert.equal(decide(withClean, 'claude', { kitRepos: [kit] }).decision, 'ask', 'a clean without -x is no reason to refuse');
  });

  test('every deny rule deploy takes out of the settings covered commands the guard still sees (AS3-385)', () => {
    // Each retired rule body with its wildcards filled in: the guard must ask where the dialog can appear
    // and deny where it cannot. A body the guard did not see would be let through once its rule is gone.
    const fill = (body) => body.replace(/ \*$/, ' demo').replace(/^gh api \*/, 'gh api repos/acme/demo ').replace(/\*$/, '').replace(/\*/g, 'x');
    assert.equal(RETIRED_PUSH_DENY.length + RETIRED_PUBLISH_DENY.length, 50);
    for (const body of [...RETIRED_PUSH_DENY, ...RETIRED_PUBLISH_DENY]) {
      const command = fill(body);
      assert.ok(!command.includes('*'), command);
      for (const tool of ['Bash', 'PowerShell']) {
        assert.equal(pushDecision(tool, command), PUSH, `${tool}: ${command} (rule body: ${body})`);
        assert.equal(decide(claudeInput(tool, command), 'codex').decision, 'deny', `codex, ${tool}: ${command}`);
        assert.equal(decide(claudeInput(tool, command), 'claude', { unattended: true }).decision, 'deny', `unattended, ${tool}: ${command}`);
      }
    }
  });

  test('gh groups the guard does not know are neither asked nor denied, as before AS3-385 (a known gap)', () => {
    for (const command of ['gh issue create --title x', 'gh secret set TOKEN', 'gh gist create notes.md --public', 'gh run cancel 12', 'gh label delete bug']) {
      assert.equal(inMode('default', command).decision, 'allow', command);
      assert.equal(decide(claudeInput('Bash', command), 'codex').decision, 'allow', `codex: ${command}`);
    }
  });

  test('publishing and gh writes are asked where a push is, and denied where a push is (AS3-385)', () => {
    const commands = ['npm publish', 'npm publish --access public', 'gh pr create --fill', 'gh release create v1.0.0', 'gh repo create acme/demo --public',
      'gh repo delete acme/demo --yes', 'gh repo edit --visibility public', 'gh api -X POST repos/acme/demo/issues', 'gh api -X DELETE repos/acme/demo', 'gh workflow run ci.yml'];
    for (const command of commands) {
      for (const tool of ['Bash', 'PowerShell']) {
        for (const mode of ASK_MODES) {
          assert.equal(inMode(mode, command, tool).decision, 'ask', `${mode}, ${tool}: ${command}`);
          assert.equal(decide(claudeInput(tool, command, mode), 'claude', { unattended: true }).decision, 'deny', `unattended, ${mode}, ${tool}: ${command}`);
          assert.equal(decide(claudeInput(tool, command, mode), 'codex').decision, 'deny', `codex, ${mode}, ${tool}: ${command}`);
          assert.equal(decide(claudeInput(tool, command, mode), 'unknown').decision, 'deny', `unknown platform, ${mode}, ${tool}: ${command}`);
        }
        for (const mode of ['somethingNew', 'manual', '', null]) assert.equal(inMode(mode, command, tool).decision, 'deny', `${JSON.stringify(mode)}, ${tool}: ${command}`);
        const { permission_mode, ...noMode } = claudeInput(tool, command);
        assert.equal(permission_mode, 'default');
        assert.equal(decide(noMode, 'claude').decision, 'deny', `no mode, ${tool}: ${command}`);
      }
      assert.equal(decide({ ...codexInput(command), permission_mode: 'default' }, 'codex').decision, 'deny', `codex input: ${command}`);
    }
    // Reads stay allowed, asked for nothing.
    for (const read of ['gh pr view 12', 'gh release list', 'gh api repos/acme/demo/pulls', 'npm view demo version', 'npm pack']) assert.equal(inMode('default', read).decision, 'allow', read);
  });

  test('the ask reason is for the owner: it names the push and says a yes is needed; the deny reason says why there was no dialog', () => {
    const asked = inMode('bypassPermissions');
    assert.match(asked.reason, /git push/);
    assert.match(asked.reason, /点同意才执行/);
    assert.doesNotMatch(asked.reason, /拒绝了这条命令/);
    const refused = decide(claudeInput('Bash', push, 'auto'), 'claude', { unattended: true });
    assert.match(refused.reason, /拒绝了这条命令/);
    assert.match(refused.reason, /确认窗/);
    assert.match(refused.reason, new RegExp(REASON_HINT));
    assert.ok(refused.reason.includes(REASON_ENTRY), 'the deny reason names the Codex push entry');
    assert.match(refused.reason, /代理不要换写法重试/);
    // A publish is asked in the owner's words too: it names the command, says it may not be undone, and that a yes is needed.
    const publish = inMode('default', 'npm publish');
    assert.equal(publish.decision, 'ask');
    assert.match(publish.reason, /npm publish/);
    assert.match(publish.reason, /撤不回来/);
    assert.match(publish.reason, /点同意才执行/);
    assert.doesNotMatch(publish.reason, /哪个分支/);
    const mixed = inMode('default', 'git push origin main && gh release create v1.0.0');
    assert.match(mixed.reason, /git push、gh release create/);
    assert.match(mixed.reason, /哪个分支/);
    assert.match(mixed.reason, /撤不回来/);
    const refusedPublish = decide(claudeInput('Bash', 'gh release create v1.0.0', 'auto'), 'claude', { unattended: true });
    assert.match(refusedPublish.reason, /拒绝了这条命令：gh release create/);
    assert.match(refusedPublish.reason, /确认窗/);
  });

  test('spawned: the ask is one JSON line with permissionDecision ask, exit 0, and the heartbeat says ask', () => {
    const rt = tempRuntime();
    const r = runGuard(claudeInput('Bash', push, 'bypassPermissions'), ['--config', rt.config, '--platform', 'claude']);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trim().split('\n');
    assert.equal(lines.length, 1);
    const o = JSON.parse(lines[0]).hookSpecificOutput;
    assert.equal(o.hookEventName, 'PreToolUse');
    assert.equal(o.permissionDecision, 'ask');
    assert.match(o.permissionDecisionReason, /点同意才执行/);
    // Without --platform the Claude input is detected as claude and asks too.
    assert.equal(JSON.parse(runGuard(claudeInput('PowerShell', '& git.exe push'), ['--config', rt.config]).out).hookSpecificOutput.permissionDecision, 'ask');
    const entries = fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(entries.map((e) => e.decision), ['ask', 'ask']);
    assert.deepEqual(entries.map((e) => e.platform), ['claude', 'claude']);
    assert.doesNotMatch(fs.readFileSync(rt.heartbeat, 'utf8'), /git|example\.com/);
  });

  test('a session marked unattended: a push is a deny in every mode, everything else decides as before', () => {
    for (const mode of ASK_MODES) {
      for (const tool of ['Bash', 'PowerShell']) assert.equal(decide(claudeInput(tool, push, mode), 'claude', { unattended: true }).decision, 'deny', `${tool}, ${mode}`);
      assert.equal(decide(claudeInput('Bash', 'git status', mode), 'claude', { unattended: true }).decision, 'allow', mode);
      assert.equal(decide(claudeInput('Bash', 'npm publish', mode), 'claude', { unattended: true }).decision, 'deny', mode);
    }
    // Only true marks the session: a policy without the field, or with false, asks as before.
    for (const unattended of [undefined, false]) assert.equal(decide(claudeInput('Bash', push, 'auto'), 'claude', { unattended }).decision, 'ask', String(unattended));
  });

  test('spawned: the mark is the environment variable set to 1; the guard then denies the push and the heartbeat says deny', () => {
    const rt = tempRuntime();
    assert.equal(UNATTENDED_ENV, 'AUTOSKILLS_UNATTENDED');
    const marked = { ...ATTENDED_ENV, [UNATTENDED_ENV]: '1' };
    for (const mode of ASK_MODES) {
      const r = runGuard(claudeInput('Bash', push, mode), ['--config', rt.config, '--platform', 'claude'], marked);
      assert.equal(r.code, 0, r.err);
      assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny', mode);
    }
    // Any other value is not the mark.
    for (const value of ['0', '', 'true']) {
      const r = runGuard(claudeInput('Bash', push, 'auto'), ['--config', rt.config], { ...ATTENDED_ENV, [UNATTENDED_ENV]: value });
      assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'ask', JSON.stringify(value));
    }
    assert.equal(runGuard(claudeInput('Bash', 'git status', 'auto'), ['--config', rt.config], marked).out, '');
    const decisions = fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').map((l) => JSON.parse(l).decision);
    assert.deepEqual(decisions, [...[...ASK_MODES].map(() => 'deny'), 'ask', 'ask', 'ask', 'allow']);
  });

  test('spawned with --platform codex: the same Claude-looking input is a deny, never an ask', () => {
    const rt = tempRuntime();
    for (const mode of ASK_MODES) {
      const r = runGuard(claudeInput('Bash', push, mode), ['--config', rt.config, '--platform', 'codex']);
      assert.equal(r.code, 0, r.err);
      assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny', mode);
    }
    const decisions = fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').map((l) => JSON.parse(l).decision);
    assert.deepEqual([...new Set(decisions)], ['deny']);
  });

  test('a call the guard cannot read is still an error, not an ask', () => {
    const r = runGuard(claudeInput('Bash', 'git push "origin', 'bypassPermissions'), ['--config', path.join(tempDir(), 'missing.json')]);
    assert.equal(r.code, 2);
    assert.equal(r.out, '');
  });
});

describe('hook contract (spawned guard)', () => {
  test('deny: one UTF-8 JSON line on stdout, exit 0, the reason says who pushes', () => {
    const r = runGuard(claudeNoDialog('Bash', 'git push origin main'), ['--config', path.join(tempDir(), 'missing.json')]);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.trim().split('\n');
    assert.equal(lines.length, 1);
    const j = JSON.parse(lines[0]);
    assert.equal(j.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(j.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(j.hookSpecificOutput.permissionDecisionReason, new RegExp(REASON_HINT));
    assert.match(j.hookSpecificOutput.permissionDecisionReason, /git push/);
  });

  test('started through a junction (symlink elsewhere) to hooks/: the guard still runs and push is still denied', () => {
    const link = dirLink(path.join(REPO, 'hooks'), path.join(tempDir(), 'hooks-link'));
    const viaLink = path.join(link, 'guard.mjs');
    assert.notEqual(fs.realpathSync(viaLink).toLowerCase(), viaLink.toLowerCase(), 'the path really goes through a link');
    const cfg = ['--config', path.join(tempDir(), 'missing.json')];
    const spawnLinked = (file, input, args) => spawnSync(process.execPath, [file, ...args], { input: JSON.stringify(input), encoding: 'utf8' });
    const deny = spawnLinked(viaLink, claudeNoDialog('Bash', 'git push origin main'), cfg);
    assert.equal(deny.status, 0, deny.stderr);
    assert.equal(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const ps = spawnLinked(viaLink, claudeNoDialog('PowerShell', '& git.exe push'), cfg);
    assert.equal(JSON.parse(ps.stdout).hookSpecificOutput.permissionDecision, 'deny');
    const self = spawnSync(process.execPath, [viaLink, '--selftest'], { encoding: 'utf8', input: '' });
    assert.equal(self.status, 0, self.stderr);
    assert.match(self.stdout, /ok \(\d+ samples\)/, '--selftest prints its result, so main() ran');
    // The SessionStart hook has the same entry check.
    const start = spawnLinked(path.join(link, 'session-start.mjs'), { session_id: 'synthetic-session', source: 'startup', hook_event_name: 'SessionStart' }, cfg);
    assert.equal(start.status, 0, start.stderr);
    assert.equal(JSON.parse(start.stdout).hookSpecificOutput.hookEventName, 'SessionStart');
  });

  test('deny on Codex input uses the same output; allow prints nothing', () => {
    const cfg = ['--config', path.join(tempDir(), 'missing.json')];
    const deny = runGuard(codexInput(['git', 'push']), cfg);
    assert.equal(deny.code, 0, deny.err);
    assert.equal(JSON.parse(deny.out).hookSpecificOutput.permissionDecision, 'deny');
    const allow = runGuard(claudeInput('PowerShell', 'git status'), cfg);
    assert.equal(allow.code, 0, allow.err);
    assert.equal(allow.out, '');
  });

  test('heartbeat: one line per run with exactly ts, platform, event and decision, never the command', () => {
    const rt = tempRuntime();
    const marker = 'feature-zz-heartbeat-marker';
    runGuard(claudeNoDialog('Bash', `git push origin ${marker}`), ['--config', rt.config]);
    runGuard(claudeInput('Bash', `git log ${marker}`), ['--config', rt.config]);
    runGuard(codexInput(`git push origin ${marker}`), ['--config', rt.config]);
    runGuard(claudeInput('Bash', `git push "${marker}`), ['--config', rt.config]);
    const text = fs.readFileSync(rt.heartbeat, 'utf8');
    assert.doesNotMatch(text, new RegExp(marker));
    assert.doesNotMatch(text, /git/);
    const entries = text.trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(entries.length, 4);
    for (const e of entries) {
      assert.deepEqual(Object.keys(e).sort(), ['decision', 'event', 'platform', 'ts']);
      assert.equal(e.event, 'PreToolUse');
      assert.ok(!Number.isNaN(Date.parse(e.ts)));
    }
    assert.deepEqual(entries.map((e) => e.decision), ['deny', 'allow', 'deny', 'error']);
    assert.deepEqual(entries.map((e) => e.platform), ['claude', 'claude', 'codex', 'claude']);
    assert.equal(JSON.parse(runGuardLast(rt)).platform, 'codex', '--platform wins over the input');
  });

  /** One more run with --platform codex on a Claude input; returns the last heartbeat line. */
  function runGuardLast(rt) {
    runGuard(claudeInput('Bash', 'git status'), ['--config', rt.config, '--platform', 'codex']);
    return fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').pop();
  }

  test('heartbeat: a file over 1 MiB is cut to its newest whole lines before the next line', () => {
    const rt = tempRuntime();
    fs.mkdirSync(path.dirname(rt.heartbeat), { recursive: true });
    const old = `${JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', platform: 'claude', event: 'PreToolUse', decision: 'allow' })}\n`;
    fs.writeFileSync(rt.heartbeat, old.repeat(Math.ceil((1024 * 1024 + 4096) / old.length)));
    assert.ok(fs.statSync(rt.heartbeat).size > 1024 * 1024);
    const r = runGuard(claudeNoDialog('Bash', 'git push'), ['--config', rt.config]);
    assert.equal(r.code, 0, r.err);
    const size = fs.statSync(rt.heartbeat).size;
    assert.ok(size <= 1024 * 1024, `size after the cut: ${size}`);
    assert.ok(size > 0);
    const lines = fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n');
    for (const l of lines) JSON.parse(l); // whole lines only
    assert.equal(JSON.parse(lines.at(-1)).decision, 'deny');
    assert.equal(JSON.parse(lines.at(-1)).ts.startsWith('2026-01-01'), false);
  });

  test('no config file: no heartbeat, the decision still holds', () => {
    const dir = tempDir();
    const r = runGuard(claudeNoDialog('Bash', 'git push'), ['--config', path.join(dir, 'hook-config.json')]);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny');
    assert.deepEqual(listFiles(dir), []);
  });

  test('--selftest runs the built-in samples and writes no file', () => {
    const rt = tempRuntime();
    const before = listFiles(rt.root);
    const cwd = tempDir();
    const r = spawnSync(process.execPath, [GUARD, '--selftest', '--config', rt.config], { cwd, encoding: 'utf8', input: '' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, new RegExp(`ok \\(${SELFTEST.length} samples\\)`));
    assert.deepEqual(listFiles(rt.root), before);
    assert.deepEqual(listFiles(cwd), []);
    assert.ok(SELFTEST.some((s) => s[2] === 'deny') && SELFTEST.some((s) => s[2] === 'allow'));
  });

  test('errors exit non-zero with the reason on stderr and no decision on stdout', () => {
    const cfg = ['--config', path.join(tempDir(), 'missing.json')];
    const cases = [
      ['not JSON', 'git push'],
      ['JSON but not an object', '["git","push"]'],
      ['Bash: unterminated double quote', claudeInput('Bash', 'git push "origin')],
      ['Bash: unterminated single quote', claudeInput('Bash', "git commit -m 'wip")],
      ['Bash: unterminated $(', claudeInput('Bash', 'echo $(git status')],
      ['Bash: eval of text with an open quote', claudeInput('Bash', 'eval "echo it\'s"')],
      ['Bash: a push next to an eval of text with an open quote', claudeInput('Bash', 'git push; eval "echo it\'s"')],
      ['Bash: cmd //c of text with an open bracket', claudeInput('Bash', 'cmd //c "echo (x"')],
      ['PowerShell: unterminated quote', claudeInput('PowerShell', "git push 'origin")],
      ['PowerShell: unterminated here-string', claudeInput('PowerShell', 'git commit -m @"\nmessage')],
      ['PowerShell: unterminated block comment', claudeInput('PowerShell', '<# note git status')],
      ['Codex: no dialect parses it', codexInput('git push "origin')],
      ['no command text', { ...claudeInput('Bash', 'x'), tool_input: {} }],
    ];
    for (const [label, input] of cases) {
      const r = runGuard(input, cfg);
      assert.notEqual(r.code, 0, `${label}: exit code`);
      assert.equal(r.out, '', `${label}: stdout`);
      assert.match(r.err, /AutoSkills 守卫/, `${label}: stderr`);
    }
    const unknown = runGuard(claudeInput('Bash', 'git status'), ['--platform', 'other']);
    assert.equal(unknown.code, 2);
  });

  /** Assert a failed Codex run: one deny JSON line whose reason starts with ERROR_DENY_MARK, exit 0, the reason on stderr. */
  function expectErrorDeny(r, label) {
    assert.equal(r.code, 0, `${label}: exit code (stderr: ${r.err})`);
    const lines = r.out.trim().split(/\r?\n/);
    assert.equal(lines.length, 1, `${label}: one line on stdout: ${r.out}`);
    const o = JSON.parse(lines[0]).hookSpecificOutput;
    assert.equal(o.hookEventName, 'PreToolUse', label);
    assert.equal(o.permissionDecision, 'deny', label);
    assert.ok(o.permissionDecisionReason.startsWith(ERROR_DENY_MARK), `${label}: ${o.permissionDecisionReason}`);
    assert.match(r.err, /AutoSkills 守卫.*已按失败处理|^guard: /, `${label}: stderr`);
    return o.permissionDecisionReason;
  }

  /** The three errors of AS3-126 (broken config, a command that does not parse, input that is not JSON), each with its config file. */
  function codexErrorCases() {
    const dir = tempDir();
    const missing = path.join(dir, 'missing.json');
    const bad = path.join(dir, 'hook-config.json');
    fs.writeFileSync(bad, '{ runtime: ');
    const bash = (command) => ({ ...C0_ROOT, tool_name: 'Bash', tool_input: { command } });
    return {
      missing,
      bash,
      errors: [
        ['broken config', bash('git status'), bad, /本地配置 ".*" 不是合法的 JSON/],
        ['command does not parse', bash("echo it's done"), missing, /单引号没有结束/],
        ['input is not JSON', 'not json', missing, /钩子输入不是合法的 JSON/],
      ],
    };
  }

  test('fail closed on Codex: every error prints the deny JSON naming the error and exits 0, the reason also on stderr (AS3-126)', () => {
    const { errors, missing, bash } = codexErrorCases();
    const dir = tempDir();
    const ro = path.join(dir, 'ro.json');
    fs.writeFileSync(ro, JSON.stringify({ readonly_dirs: [path.join(dir, 'vault')] }));
    const cases = [
      ...errors.map(([label, input, config, why]) => [label, input, ['--platform', 'codex', '--config', config], why]),
      ['no command text', { ...C0_ROOT, tool_name: 'Bash', tool_input: {} }, ['--platform', 'codex', '--config', missing], /没有可读的命令文本/],
      ['Edit with neither a path nor a patch', { ...C0_CHILD, tool_name: 'Edit', tool_input: { command: 'x' } }, ['--platform', 'codex', '--config', ro], /没有可读的目标路径/],
      ['unknown option', bash('git status'), ['--platform', 'codex', '--bogus'], /用法错误（.*--bogus/],
      ['unknown option, --platform=codex', bash('git status'), ['--platform=codex', '--bogus'], /用法错误/],
    ];
    for (const [label, input, args, why] of cases) assert.match(expectErrorDeny(runGuard(input, args), label), why, label);
    // The Claude side is unchanged: the same errors exit 2 with nothing on stdout.
    for (const [label, input, args] of cases) {
      const r = runGuard(input, args.map((a) => a.replace(/^(--platform=)?codex$/, '$1claude')));
      assert.equal(r.code, 2, `claude, ${label}: exit code`);
      assert.equal(r.out, '', `claude, ${label}: stdout`);
      assert.match(r.err, /AutoSkills 守卫.*已按失败处理|^guard: /, `claude, ${label}: stderr`);
    }
  });

  test('fail closed on Codex in each shell its hook may run in (check-kit\'s shellForms): the three errors give the deny JSON and exit 0, allow and deny are unchanged', (t) => {
    const { errors, missing, bash } = codexErrorCases();
    // The Codex line as config/codex/hooks.json writes it: the Node path one plain word, the script path quoted.
    const line = (config) => `${nodeWord()} "${fwd(GUARD)}" --platform codex --config "${fwd(config)}"`;
    const run = (form, input) => {
      const r = spawnSync(form.file, form.args, {
        input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', windowsHide: true,
        windowsVerbatimArguments: !!form.verbatim, timeout: 60_000,
      });
      return { code: r.status, out: r.stdout ?? '', err: `${r.stderr ?? ''}${r.error ? ` (${r.error.code})` : ''}` };
    };
    const vias = shellForms(line(missing)).map((f) => f.via);
    if (WIN) for (const v of ['cmd /d /s /c', 'cmd /c', 'powershell -Command']) assert.ok(vias.includes(v), `${v} in ${vias.join(', ')}`);
    t.diagnostic(`shells run: ${vias.join(', ')}`);
    for (const [label, input, config, why] of errors) {
      for (const form of shellForms(line(config))) assert.match(expectErrorDeny(run(form, input), `${form.via}, ${label}`), why, `${form.via}, ${label}`);
    }
    for (const form of shellForms(line(missing))) {
      const allow = run(form, bash('git status'));
      assert.equal(allow.code, 0, `${form.via}, allow: ${allow.err}`);
      assert.equal(allow.out, '', `${form.via}, allow: stdout`);
      const deny = run(form, bash('git push origin main'));
      assert.equal(deny.code, 0, `${form.via}, deny: ${deny.err}`);
      const o = JSON.parse(deny.out.trim()).hookSpecificOutput;
      assert.equal(o.permissionDecision, 'deny', form.via);
      assert.match(o.permissionDecisionReason, new RegExp(REASON_HINT), form.via);
      assert.ok(o.permissionDecisionReason.includes(REASON_ENTRY), `${form.via}: the deny reason names the Codex push entry`);
      assert.ok(!o.permissionDecisionReason.startsWith(ERROR_DENY_MARK), `${form.via}: a rule deny is not an error deny`);
    }
  });

  test('a config that exists but cannot be parsed is an error', () => {
    const dir = tempDir();
    const bad = path.join(dir, 'hook-config.json');
    fs.writeFileSync(bad, '{ runtime: ');
    const r = runGuard(claudeInput('Bash', 'git status'), ['--config', bad]);
    assert.equal(r.code, 2);
    assert.match(r.err, /hook-config\.json"/, 'the path is quoted');
    fs.writeFileSync(bad, JSON.stringify({ runtime: 'relative/rt' }));
    assert.equal(runGuard(claudeInput('Bash', 'git status'), ['--config', bad]).code, 2);
    for (const cfg of [{ readonly_dirs: ['relative/vault'] }, { readonly_dirs: 'not-a-list' }, { kit_repo: 'relative/kit' }]) {
      fs.writeFileSync(bad, JSON.stringify(cfg));
      const r = runGuard(claudeInput('Bash', 'git status'), ['--config', bad]);
      assert.equal(r.code, 2, JSON.stringify(cfg));
      assert.equal(r.out, '');
    }
  });

  test('config: readonly_dirs and kit_repo reach rules 2 and 4 of the spawned guard', () => {
    const f = readonlyFixture();
    const k = kitFixture();
    const rt = tempRuntime();
    fs.writeFileSync(rt.config, JSON.stringify({ runtime: rt.runtime, readonly_dirs: [f.vault], kit_repo: k.plain }));
    const write = runGuard({ ...claudeInput('Write', 'x'), tool_input: { file_path: path.join(f.link, 'new.md'), content: 'x' }, cwd: f.root },
      ['--config', rt.config]);
    assert.equal(write.code, 0, write.err);
    const j = JSON.parse(write.out);
    assert.equal(j.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(j.hookSpecificOutput.permissionDecisionReason, /只读目录/);
    const clean = runGuard({ ...claudeInput('Bash', 'git clean -fdx'), cwd: k.plain }, ['--config', rt.config]);
    assert.equal(JSON.parse(clean.out).hookSpecificOutput.permissionDecision, 'deny', clean.err);
    const sub = runGuard({ ...claudeInput('x', 'x'), tool_name: 'mcp__project-manager__add_log', tool_input: { type: 'note' }, ...SUBAGENT },
      ['--config', rt.config]);
    assert.match(JSON.parse(sub.out).hookSpecificOutput.permissionDecisionReason, /子代理/);
    const ok = runGuard({ ...claudeInput('Write', 'x'), tool_input: { file_path: path.join(f.work, 'n.md'), content: 'x' }, cwd: f.root },
      ['--config', rt.config]);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(ok.out, '');
    const noTarget = runGuard({ ...claudeInput('Write', 'x'), tool_input: { content: 'x' } }, ['--config', rt.config]);
    assert.equal(noTarget.code, 2, 'a write tool without a target is an error while folders are registered');
    const beats = fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(beats.map((b) => b.decision), ['deny', 'deny', 'deny', 'allow', 'error']);
    assert.doesNotMatch(fs.readFileSync(rt.heartbeat, 'utf8'), /vault|new\.md|add_log/, 'no paths or tool names in the heartbeat');
  });

  test('timing: one call of the guard, per Node version', (t) => {
    const rt = tempRuntime();
    const runs = { deny: [], allow: [] };
    for (let i = 0; i < 5; i++) {
      runs.deny.push(runGuard(claudeInput('Bash', 'git -C ../demo push origin main'), ['--config', rt.config]).ms);
      runs.allow.push(runGuard(claudeInput('PowerShell', 'git status; git log -3 --oneline'), ['--config', rt.config]).ms);
    }
    const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    for (const [kind, xs] of Object.entries(runs)) {
      t.diagnostic(`guard single call, node ${process.version}, ${kind}: median ${median(xs).toFixed(1)} ms `
        + `(min ${Math.min(...xs).toFixed(1)}, max ${Math.max(...xs).toFixed(1)}, n=${xs.length}, process spawn included)`);
    }
    assert.equal(fs.readFileSync(rt.heartbeat, 'utf8').trim().split('\n').length, 10);
  });
});
