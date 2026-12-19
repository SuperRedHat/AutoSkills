// Tests for what the seven shared skills say to one platform only (node:test, zero dependencies).
// Both platforms load the same SKILL.md files, so a line for one of them is read by the other for nothing. These
// tests put a ceiling on such lines, keep the page the Codex push steps moved to (AS3-406) word for word, and run
// the kit commands the skills give Claude Code as they are written, against a synthetic project in an OS temp dir.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { main } from '../../scripts/autoskills.mjs';
import { hintText } from '../../hooks/session-start.mjs';
import { stateDir } from '../../scripts/lib/ledger-read.mjs';
import { runsDir, settingsFile } from '../../scripts/lib/run-paths.mjs';

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const SKILLS = ['project-consult', 'project-feedback', 'project-next', 'project-plan', 'project-quick', 'project-resume', 'project-status'];
const skill = (name) => read(`skills/${name}/SKILL.md`);
const chars = (text) => [...text].length;

// ---------- lines for one platform ----------

const CODEX = /Codex|GPT-6/;
const CLAUDE = /Claude/;
/** The characters of the lines of a text that name Codex only, Claude only, and both. */
function platformLines(text) {
  const out = { codex: 0, claude: 0, both: 0 };
  for (const line of text.split(/\r?\n/)) {
    const [co, cl] = [CODEX.test(line), CLAUDE.test(line)];
    if (co && cl) out.both += chars(line);
    else if (co) out.codex += chars(line);
    else if (cl) out.claude += chars(line);
  }
  return out;
}

// What the seven files held before AS3-406 (commit 16b6b33, measured the same way) and the ceilings since. A ceiling
// is what the files hold now: a new line for one platform has to make room, or the ceiling is raised on purpose.
const CODEX_ONLY_BEFORE = 2770;
const CODEX_ONLY_MAX = 2584;
// AS3-415 raised the Claude ceiling on purpose, from 1204 to 1352. The files held 1199 before it (what verify
// --check also tells, AS3-412, +7, still fit under 1204). It adds the index without a range and the reach of
// --awaiting-pass (project-next, +57; project-status, +11) and how a kept snapshot is checked after a compaction
// (a new line of project-resume, +85): 1199 + 57 + 11 + 85 = 1352.
const CLAUDE_ONLY_MAX = 1352;
// Lines that name both platforms count for neither side, so they get a ceiling of their own.
const BOTH_MAX = 418;

describe('lines of the shared skills that one platform reads for nothing', () => {
  test('the characters on Codex-only and Claude-only lines stay under their ceilings', (t) => {
    const total = { codex: 0, claude: 0, both: 0 };
    for (const name of SKILLS) {
      const n = platformLines(skill(name));
      t.diagnostic(`${name}: Codex only ${n.codex}, Claude only ${n.claude}, both ${n.both}`);
      for (const k of Object.keys(total)) total[k] += n[k];
    }
    t.diagnostic(`total: Codex only ${total.codex} (before AS3-406: ${CODEX_ONLY_BEFORE}), Claude only ${total.claude}, both ${total.both}`);
    assert.ok(CODEX_ONLY_MAX < CODEX_ONLY_BEFORE, 'the ceiling is below what the files held before');
    assert.ok(total.codex <= CODEX_ONLY_MAX, `Codex-only lines hold ${total.codex} characters, the ceiling is ${CODEX_ONLY_MAX}`);
    assert.ok(total.claude <= CLAUDE_ONLY_MAX, `Claude-only lines hold ${total.claude} characters, the ceiling is ${CLAUDE_ONLY_MAX}`);
    assert.ok(total.both <= BOTH_MAX, `lines that name both platforms hold ${total.both} characters, the ceiling is ${BOTH_MAX}`);
  });

  test('the counting itself: a line counts once, by the platforms it names', () => {
    assert.deepEqual(platformLines('a\nCodex 做甲\nClaude 做乙\nClaude 和 Codex 都做\nGPT-6.3 Astra\n'), { codex: 8 + 13, claude: 9, both: 17 });
    assert.deepEqual(platformLines(''), { codex: 0, claude: 0, both: 0 });
  });
});

// ---------- the Codex push steps on their own page ----------

// The two paragraphs of the "Codex 推送" section of skills/project-next/SKILL.md as they stood before AS3-406.
const PUSH_PARAGRAPHS = [
  '仅本人明确要求、本人在场、Windows 本地交互式 Codex 根线程使用。无人值守、已暂停、驱动在跑或状态不明时不发起。先核对当前分支、提交历史、目标和用户指定的条件，不能多推其他改动。若请求与当前同名分支不符，不擅自改目标。',
  '在目标仓库根目录仅调用已部署的 `node "$HOME/.agents/skills/project-next/github-push.mjs"`，无附加参数。需要唯一且无凭据的 GitHub HTTPS origin。Windows 确认窗必须由用户本人点“是”，不能代点。等原调用结束，按返回报告地址、分支和核实的远端提交。未部署、拒绝、无窗、失败或结果不明均如实报告，不重试，不改写命令，不在直接命令已被拒后改用此入口。需要登录交本人处理。标签、强推和发布不走此入口。',
];

describe('the Codex push steps', () => {
  test('every sentence of the section is on codex-push.md as it was, in order; the skill keeps a pointer that says when to read it', () => {
    const page = read('skills/project-next/codex-push.md');
    const lines = page.split(/\r?\n/);
    for (const p of PUSH_PARAGRAPHS) assert.ok(lines.includes(p), `the paragraph is a line of the page: ${p.slice(0, 24)}`);
    assert.ok(lines.indexOf(PUSH_PARAGRAPHS[0]) < lines.indexOf(PUSH_PARAGRAPHS[1]), 'in the order they had');
    const sentences = PUSH_PARAGRAPHS.flatMap((p) => p.split('。').filter(Boolean).map((s) => `${s}。`));
    assert.equal(sentences.length, 11);
    for (const s of sentences) assert.ok(page.includes(s), s);

    const next = skill('project-next').replaceAll('\r\n', '\n');
    for (const s of sentences) assert.ok(!next.includes(s), `not kept twice: ${s.slice(0, 24)}`);
    const section = next.slice(next.indexOf('## Codex 推送\n'), next.indexOf('## 受阻\n'));
    assert.equal(section, '## Codex 推送\n仅本人明确要求推送、本人在场、Windows 本地交互式 Codex 根线程时，读同目录的 `codex-push.md` 并照它做。其他情况不读。\n\n');
    // The lines of the skill that send a reader to the section are still there.
    assert.match(next, /^只要求 Codex 推送时，核对项目和运行锁后直接走“Codex 推送”，不认领其他任务。$/m);
    assert.match(next, /Codex 推送按下节专用入口。/);
  });
});

// ---------- what the skills tell Claude Code to run ----------

const HAS_KIT = 'SessionStart 提示里有“套件命令”时，';
const NO_KIT_READ = '提示里没有套件命令时照原来的读工具做。';
const NO_KIT_RUN = '提示里没有套件命令时照原来的做法逐条执行。';
// [skill, the command as the skill writes it, how the line ends]
const KIT_LINES = [
  ['project-next', 'ledger <主检出> index --range <首>..<尾>', NO_KIT_READ],
  ['project-next', 'verify <主检出> --task <id> --checkout <干活的检出>', NO_KIT_RUN],
  ['project-feedback', 'ledger <主检出> range <首>..<尾>', NO_KIT_READ],
  ['project-status', 'ledger <主检出> brief', NO_KIT_READ],
  ['project-quick', 'verify <主检出> --checkout <干活的检出> --name <英文简名> --cmd "<命令>"', NO_KIT_RUN],
];
const kitLines = (name) => skill(name).split(/\r?\n/).filter((l) => l.includes('<套件命令>'));

const temps = [];
after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

const T = (id, verification_commands, extra = {}) => ({
  id, title: `task ${id}`, description: '', dependencies: [], complexity: 'S', acceptance_criteria: [], files: [],
  module: 'm', needs_manual_review: false, acceptance_mode: 'auto', status: 'todo',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z', commit_hash: '', notes: '',
  verification_commands, priority: 0, stage_gate: false, ...extra,
});

/** A temp git repository with a ledger of four tasks; verify uses Git Bash there, as its run.json says. */
function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-kit-lines-'));
  temps.push(dir);
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, '.gitignore'), '.claude/state/\n.autoskills/\n');
  fs.writeFileSync(path.join(proj, 'pass.mjs'), 'console.log("fine");\n');
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: proj, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  };
  git('init', '-q');
  git('config', 'user.name', 'test');
  git('config', 'user.email', 'noreply@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  fs.mkdirSync(stateDir(proj), { recursive: true });
  const tasks = [
    T('T1', ['node pass.mjs'], { status: 'in_progress' }),
    T('T2', ['node pass.mjs'], { dependencies: ['T1'], status: 'awaiting_manual_acceptance', acceptance_mode: 'manual', needs_manual_review: true }),
    T('T3', ['node pass.mjs'], { dependencies: ['T2'] }),
    T('T4', ['node pass.mjs', 'git push origin main']),
  ];
  fs.writeFileSync(path.join(stateDir(proj), 'tasks.json'), JSON.stringify({ tasks }, null, 2));
  fs.writeFileSync(path.join(stateDir(proj), 'logs.json'), JSON.stringify({ logs: [] }, null, 2));
  fs.mkdirSync(path.join(proj, '.autoskills'), { recursive: true });
  fs.writeFileSync(settingsFile(proj), JSON.stringify({ verify_shell: 'bash' }));
  return proj;
}

/** The arguments of a command as a skill writes it, the placeholders filled in. */
function argsOf(template, proj, checkout = proj) {
  const fill = { '<主检出>': proj, '<首>..<尾>': 'T1..T3', '<id>': 'T1', '<干活的检出>': checkout, '<英文简名>': 'quick-demo', '"<命令>"': 'node pass.mjs' };
  const args = template.split(' ').map((word) => fill[word] ?? word);
  for (const a of args) assert.doesNotMatch(a, /^<|^"</, `a placeholder the test does not know: ${a}`);
  return args;
}

async function kit(args) {
  const sink = () => { const c = []; return { write: (s) => { c.push(String(s)); return true; }, text: () => c.join('') }; };
  const io = { stdout: sink(), stderr: sink() };
  const code = await main(args, io);
  return { code, out: io.stdout.text(), err: io.stderr.text() };
}

describe('the kit commands the skills give Claude Code', () => {
  test('each use names the command once, says when it applies and what to do without it; other skills have none', () => {
    const seen = SKILLS.flatMap((name) => kitLines(name).map((line) => [name, line]));
    assert.equal(seen.length, KIT_LINES.length, 'one line a use');
    for (const [name, template, ending] of KIT_LINES) {
      const lines = kitLines(name).filter((l) => l.includes(`\`<套件命令> ${template}\``));
      assert.equal(lines.length, 1, `${name}: ${template}`);
      const line = lines[0];
      assert.ok(line.startsWith('- Claude：'), line);
      assert.ok(line.includes(HAS_KIT) || line.startsWith('- Claude：提示里有套件命令时，'), line);
      assert.ok(line.endsWith(ending), line);
      assert.equal(line.split('<套件命令>').length, 2, 'the command is written once');
      assert.doesNotMatch(line, CODEX, 'a line for Claude Code only');
    }
    // The name the skills use is the one the SessionStart line carries.
    assert.match(hintText('id', 'startup', 'node "/opt/kit/scripts/autoskills.mjs"').split('\n').at(-1), /^- 套件命令：node "\/opt\/kit\/scripts\/autoskills\.mjs"，后面接 ledger（只读查账）或 verify（/);
    assert.doesNotMatch(hintText('id', 'startup'), /套件命令/);
  });

  test('the commands run as they are written, and do what the lines say', async () => {
    const proj = project();
    const run = (template, ...more) => kit([...argsOf(template, proj), ...more]);
    const stateBefore = fs.readFileSync(path.join(stateDir(proj), 'tasks.json'), 'utf8');

    // project-next, step 1: the index of a range, read-only; --awaiting-pass; the other options are in --help.
    const index = await run(KIT_LINES[0][1]);
    assert.equal(index.code, 0, index.err);
    assert.deepEqual(index.out.trimEnd().split('\n'), [
      'scope: 3 task(s); 0 more listed as dependencies or replacements',
      'T1 in_progress deps=- prio=0 gate=no', 'T2 awaiting_manual_acceptance deps=T1 prio=0 gate=no', 'T3 todo deps=T2 prio=0 gate=no', 'ready: none',
    ]);
    assert.match((await run(KIT_LINES[0][1], '--awaiting-pass')).out, /\nready: T3\n$/);
    const help = await kit(['ledger', '--help']);
    assert.equal(help.code, 0);
    for (const option of ['--ids', '--open', '--awaiting-pass', '--json']) assert.ok(help.out.includes(option), option);
    // The same line, without a range: --range taken away is --open, the default, and --ids names the tasks.
    const lineOf = ([name, template]) => kitLines(name).find((l) => l.includes(template));
    assert.match(lineOf(KIT_LINES[0]), /（只读；无区间时去掉 `--range`，默认 `--open`，或加 `--ids <a,b>`；契约写“待验收不挡下游：是”时加 `--awaiting-pass`，适用范围另按下条核对；其余选项见 `--help`）/);
    const template = KIT_LINES[0][1].replace(' --range <首>..<尾>', '');
    assert.notEqual(template, KIT_LINES[0][1]);
    const open = await run(template);
    assert.equal(open.code, 0, open.err);
    assert.deepEqual(open.out, (await run(template, '--open')).out);
    assert.deepEqual(open.out.trimEnd().split('\n'), [
      'scope: 4 task(s); 0 more listed as dependencies or replacements',
      'T1 in_progress deps=- prio=0 gate=no', 'T2 awaiting_manual_acceptance deps=T1 prio=0 gate=no', 'T3 todo deps=T2 prio=0 gate=no',
      'T4 todo deps=- prio=0 gate=no', 'ready: T4',
    ], 'the open tasks of the whole ledger, T4 beyond the range included');
    const ids = await run(template, '--ids', 'T1,T3');
    assert.equal(ids.code, 0, ids.err);
    assert.match(ids.out, /^scope: 2 task\(s\); 1 more listed as dependencies or replacements\n/);
    // What the help says about --awaiting-pass: the view cannot tell how far the contract lets it go.
    assert.match(help.out.replace(/\s+/g, ' '), /--awaiting-pass a task awaiting acceptance satisfies its dependents unless it is a stage gate \(for a project whose contract says so; this view cannot tell how far the contract lets that go, so check the ready line against it\)/);
    const nextLines = skill('project-next').split(/\r?\n/);
    assert.match(nextLines[nextLines.indexOf(lineOf(KIT_LINES[0])) + 1], /^- 选 todo，.*仅契约明示“待验收不挡下游：是”且在适用范围时/, 'the line right after the Claude line (下条) names the reach');
    assert.match(lineOf(KIT_LINES[3]), /（契约写“待验收不挡下游：是”时加 `--awaiting-pass`，适用范围按契约另核对）/);
    // The README and docs/run.md say the same next to the option.
    assert.ok(read('README.md').includes('仅在项目允许待验收任务放行下游时加 `--awaiting-pass`，阶段关卡始终阻挡。这个选项不区分契约允许的范围，就绪行要按契约再核对。'));
    assert.ok(read('docs/run.md').includes('加 `--awaiting-pass`。它不区分契约允许的范围，就绪行要按契约再核对。'));

    // project-feedback: a range in ledger order with id, status and stage gate; exit 1 for an end that is not there or a reversed range.
    const range = await run(KIT_LINES[2][1]);
    assert.equal(range.code, 0, range.err);
    assert.deepEqual(range.out.trimEnd().split('\n'), ['T1 in_progress gate=no', 'T2 awaiting_manual_acceptance gate=no', 'T3 todo gate=no']);
    assert.equal((await kit(['ledger', proj, 'range', 'T3..T1'])).code, 1);
    assert.equal((await kit(['ledger', proj, 'range', 'T1..T9'])).code, 1);

    // project-status: the brief, with and without --awaiting-pass.
    const brief = await run(KIT_LINES[3][1]);
    assert.equal(brief.code, 0, brief.err);
    for (const part of [/4 task\(s\)/, /^in progress \(1\):$/m, /^awaiting acceptance \(1\):$/m, /^next ready: T4\b/m, /^estimate: /m]) assert.match(brief.out, part);
    assert.equal((await run(KIT_LINES[3][1], '--awaiting-pass')).code, 0);

    // project-next, step 3: one pass; logs and index below <project>/.autoskills/runs/<task>/; 0 only when all passed.
    const pass = await run(KIT_LINES[1][1]);
    assert.equal(pass.code, 0, pass.out + pass.err);
    assert.match(pass.out, /^ {2}result: passed, 1 of 1 command\(s\) exited 0$/m);
    assert.ok(fs.existsSync(path.join(runsDir(proj), 'T1', 'verification.log')));
    assert.equal(fs.readdirSync(path.join(runsDir(proj), 'T1')).length, 2, 'the index and the folder of the pass');
    assert.equal((await run(KIT_LINES[1][1], '--shell', 'bash', '--label', 'again')).code, 0, '--shell bash');
    const check = await run(KIT_LINES[1][1], '--check');
    assert.equal(check.code, 0, check.out);
    assert.match(check.out, /^stands: /);
    // Exit 3: nothing ran, and the message sends the commands to the session's own tool.
    const stopped = await kit(['verify', proj, '--task', 'T4', '--checkout', proj]);
    assert.equal(stopped.code, 3);
    assert.match(stopped.err, /nothing was run\. 1 of 2 command\(s\) must not start here; what the guard asks about goes through the session's own tool/);
    assert.equal(fs.existsSync(path.join(runsDir(proj), 'T4')), false);

    // project-quick: commands that are not in the ledger, one --cmd each.
    const checkout = project();
    fs.writeFileSync(path.join(checkout, 'only-here.mjs'), 'process.exit(0);\n');
    const quick = await kit([...argsOf(KIT_LINES[4][1], proj, checkout),
      '--cmd', 'node only-here.mjs', '--shell', 'bash', '--label', 'q1']);
    assert.equal(quick.code, 0, quick.out + quick.err);
    assert.match(quick.out, /^ {2}result: passed, 2 of 2 command\(s\) exited 0$/m);
    assert.ok(fs.existsSync(path.join(runsDir(proj), 'quick-demo', 'verification.log')));

    assert.equal(fs.readFileSync(path.join(stateDir(proj), 'tasks.json'), 'utf8'), stateBefore, 'the ledger is as it was');
  });

  test('project-status stays read-only: of the kit commands it allows ledger, not verify', () => {
    const status = skill('project-status');
    assert.match(status.split('## 1. 读')[0], /^- 不改文件、不提交、不写 `\.autoskills\/`；.*套件命令只用 `ledger`（只读），不用 `verify`（它写 `\.autoskills\/`）。$/m);
    assert.doesNotMatch(status, /<套件命令> verify/);
  });
});

// ---------- the review step and the rule on calls that may still write ----------

describe('text for both platforms', () => {
  test('project-next: the next task is taken in the same turn only while the work can go on', () => {
    assert.match(skill('project-next'), /^- 核对停点及截止时间（每项结束用命令查时间，来不及的不开始）。仍可继续时同轮按第 1 步取下一项。待验收只影响相关依赖，不能越过阶段门或本轮范围。$/m);
  });

  test('project-resume: evidence kept across a compaction needs the snapshot checked on the spot; Claude is pointed at verify --check', () => {
    const lines = skill('project-resume').split(/\r?\n/);
    // A list of changed paths says nothing about what is in them, so without the kit only a clean checkout at the
    // recorded commit counts; verify --check compares by content (tests/kit/autoskills-verify.test.mjs).
    const at = lines.indexOf('- 同一会话压缩且执行未中断时，复用能从本会话日志核实、快照未变的证据，接着做未完成的步骤。快照未变要当场核对，不凭压缩摘要认定：验证后已提交、提交号记在账本或日志里的，`git rev-parse HEAD` 仍是它、`git status --short` 没有输出才算；验证后还没提交的改动证明不了没变，从第一条起重跑验证命令。真正中断或对不上，按卡在 in_progress、auto_verified 的两条复验。');
    assert.ok(at > 0, 'the line for both platforms');
    assert.equal(lines[at + 1], '- Claude：有套件命令时改用 project-next 第 3 步的 verify 加 `--check`：按文件内容比对，未提交的改动也算得出，退出 0 才复用。');
    // The two lines it names follow, in that order, and project-next step 3 does give --check.
    assert.match(lines[at + 2], /^- 卡在 in_progress 的任务接着做/);
    assert.match(lines[at + 3], /^- 卡在 auto_verified 的任务/);
    const next = skill('project-next').replaceAll('\r\n', '\n');
    const step3 = next.slice(next.indexOf('### 3. 验证（证据）\n'), next.indexOf('### 4. '));
    assert.match(step3, /^- Claude：.*`<套件命令> verify <主检出> --task <id> --checkout <干活的检出>`.*提交后可加 `--check` 核对证据和漏提交的文件。/m);
  });

  test('project-next: the first review is by a fresh verifier, a review after a fix goes on with the same one and still gets no success summary', () => {
    const step = skill('project-next').split('### 4. 独立校验')[1].split('### 5. 提交')[0];
    assert.match(step, /^- 在改成 auto_verified 之前交给只读校验者。只给原始标准和证据：.*不给实现总结，也不说"已经通过"。$/m);
    assert.match(step, /^- Claude：首审用全新的 project-verifier 子代理。修复后的复审用 SendMessage 续同一个校验者，只给修复的 diff、重跑的命令输出和日志位置，照样不给实现总结；它已经不在了就起全新的，给全量材料。$/m);
    assert.match(step, /^- Codex：用独立只读校验者，支持时设 `fork_turns="none"`/m);
  });

  test('project-resume: the rule on an earlier call that may still write is for both platforms and comes before set_project_dir', () => {
    const resume = skill('project-resume');
    const rule = resume.split(/\r?\n/).find((l) => l.includes('无法确认旧调用是否仍会写入时停止写入，不能重发或切换项目。'));
    assert.ok(rule, 'the sentence is kept');
    assert.equal(rule, '- 先核对用户最新指令、暂停状态、范围和截止时间。上下文压缩摘要只用于定位。切换账本或写入前等原调用结束：Claude 核对后台命令和还在跑的子代理，Codex 按 project-next 目录的 `codex-batch.md`。无法确认旧调用是否仍会写入时停止写入，不能重发或切换项目。结束后刷新受影响的账本和 Git 状态。');
    assert.ok(resume.indexOf(rule) < resume.indexOf('set_project_dir'));
    assert.doesNotMatch(resume, /^- Codex 先核对/m);
  });
});

// ---------- the shared contract ----------

describe('the shared contract (templates/global-AGENTS.md)', () => {
  // The three lines as they stood in v3.2.0's contract (commit 7f00cbf), which AS3-401 had merged into shorter ones.
  const RESTORED = [
    '- 只做本轮约定的范围；新发现记下来，不擅自扩大范围，也不降低验收标准。',
    '- 已授权、可逆、在范围内的工作直接做；常规选择用合理默认并记下假设，不为步骤、技能交接或提交请求确认。',
    '- 用户问进度时简短回答，然后继续；用户说暂停，就不再开始新任务。',
  ];

  test('the three sentences are back word for word, each as a line of its own; what replaced them is gone', () => {
    const lines = read('templates/global-AGENTS.md').split(/\r?\n/);
    for (const line of RESTORED) assert.equal(lines.filter((l) => l === line).length, 1, line);
    const text = lines.join('\n');
    for (const gone of ['方法行不通时在授权内换方案', '暂停即停', '范围外的发现只记录，验收标准不变', '常规选择记下假设，无需为步骤']) assert.ok(!text.includes(gone), gone);
    // What AS3-401 added and this change keeps.
    assert.ok(lines.includes('- 授权跨回合有效。普通插问简答后继续，修正只影响相关要求。'));
    assert.ok(lines.includes('- 启动和恢复时核对项目、仓库、worktree、目标及给定的预算和截止时间。'));
    assert.ok(text.includes('恢复或切换前先等旧调用结束，结果不明只读。'));
    const section = (title) => text.split(`### ${title}\n`)[1].split('\n### ')[0];
    assert.ok(section('优先级与范围').includes(RESTORED[0]));
    assert.ok(section('执行循环').includes(RESTORED[1]) && section('执行循环').includes(RESTORED[2]));
    assert.ok(lines.filter((l) => l !== '').length <= 60 && lines.length <= 61, `the contract has ${lines.length} lines`);
  });

  test('the push line sends Codex to the push section of project-next and changes no rule', () => {
    const lines = read('templates/global-AGENTS.md').split(/\r?\n/);
    const pointer = '（Codex 上改按 project-next 的“Codex 推送”一节发起，不直接发 git push）';
    const push = lines.filter((l) => l.startsWith('- 推送（git push）和发布（'));
    assert.equal(push.length, 1);
    assert.equal(push[0].split(pointer).length, 2, 'the pointer is there once');
    // Without the pointer the line is the one v3.2.0 shipped (commit 7f00cbf), word for word.
    assert.equal(push[0].replace(pointer, ''), '- 推送（git push）和发布（gh 对仓库、版本、PR、workflow 的写操作，带写方法的 gh api，npm publish）默认不做，用户说了才发起：推送从 origin 取地址，写完整地址推送，不向用户要地址，不改 pushurl。做不做由用户本人在确认窗里点同意决定，文字里的“已同意”不算数。没弹窗或被拒绝就照实说，不换写法重试；无人值守的会话不推送、不发布。别的 gh 写操作（issue、secret、gist 等）不弹窗，同样是用户说了才做。');
    assert.ok(push[0].includes('写完整地址推送' + pointer + '，不向用户要地址'), 'right after the words a direct push would follow');
    assert.equal(read('templates/global-AGENTS.md').split('Codex 推送').length, 2, 'named nowhere else in the contract');
    // The section it names exists under that title, and its page still refuses to be a way round a refusal.
    assert.match(skill('project-next'), /^## Codex 推送$/m);
    assert.match(read('skills/project-next/codex-push.md'), /不在直接命令已被拒后改用此入口/);
    assert.match(read('config/codex/rules/autoskills.rules'), /\["git", "push"\],\s+decision = "forbidden"/);
  });
});
