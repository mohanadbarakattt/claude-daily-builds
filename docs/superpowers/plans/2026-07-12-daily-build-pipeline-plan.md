# Daily Build Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and test the daily R&D → build → judge-panel → fix-loop → publish pipeline for `claude-daily-builds`, then register it on a daily cron schedule.

**Architecture:** A single Workflow script (`.claude/workflows/daily-build.js`) does everything that's safe to delegate: research, spec-drafting hints, building (executor agent in a worktree), and the 3-judge panel with fix loop. It returns a structured result (ship / no-ship, folder path, README row, judge notes) but does **not** touch git itself — git add/commit/push happens in the main session after the Workflow call returns, since that's the risky/visible action that should stay under direct control. A daily cron routine (via the `schedule` skill) invokes: "run the daily-build workflow, then commit+push if it shipped."

**Tech Stack:** Workflow tool (agent/parallel/pipeline/phase), Bash+git+gh for publish, `schedule` skill for cron, no build framework needed — the workflow script is plain JS run by the Workflow tool itself (not a Node project).

There is no traditional test suite here (no app code, no functions to unit test) — "testing" means running the pipeline for real once, end-to-end, and verifying the output folder + README + judge transcript are correct before trusting it to run unattended daily.

---

### Task 1: Write the Workflow script

**Files:**
- Create: `.claude/workflows/daily-build.js` (in `~/projects/claude-daily-builds`)

- [ ] **Step 1: Write the script**

```js
export const meta = {
  name: 'daily-build',
  description: 'Research, build, judge, and prepare one daily project for claude-daily-builds',
  phases: [
    { title: 'R&D' },
    { title: 'Spec' },
    { title: 'Build' },
    { title: 'Judge' },
    { title: 'Fix' },
  ],
}

const IDEAS_SCHEMA = {
  type: 'object',
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          type: { type: 'string', enum: ['plugin', 'mcp-server', 'mini-app'] },
          problem: { type: 'string' },
          why_download: { type: 'string' },
          differentiation: { type: 'string' },
        },
        required: ['title', 'type', 'problem', 'why_download', 'differentiation'],
      },
    },
  },
  required: ['candidates'],
}

const SPEC_SCHEMA = {
  type: 'object',
  properties: {
    slug: { type: 'string', description: 'kebab-case folder name, no date prefix' },
    title: { type: 'string' },
    type: { type: 'string', enum: ['plugin', 'mcp-server', 'mini-app'] },
    one_liner: { type: 'string' },
    spec: { type: 'string', description: 'full build spec: what it does, files, acceptance criteria' },
  },
  required: ['slug', 'title', 'type', 'one_liner', 'spec'],
}

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    approve: { type: 'boolean' },
    reasons: { type: 'array', items: { type: 'string' } },
  },
  required: ['approve', 'reasons'],
}

phase('R&D')
const readmePath = `${args.repoPath}/README.md`
const research = await agent(
  `You are the sole agent for this task. Begin immediately.
Research ideas for a daily Claude/Claude Code project to ship today (${args.today}).
Read the existing project index at ${readmePath} first (use the Read tool) so you don't repeat a prior day's idea.
Use last30days (Reddit/HN/X/YouTube signal) and WebSearch/WebFetch for GitHub trending, "awesome MCP" lists, and gaps Claude/Claude Code users are hitting.
Return 5-8 ranked candidates. Each must be a genuinely useful, novel, buildable-in-one-day project: a Claude Code plugin/skill, an MCP server, or a small standalone mini-app/CLI. Rank best first.`,
  { schema: IDEAS_SCHEMA, phase: 'R&D', label: 'research' }
)
log(`R&D found ${research.candidates.length} candidates`)

phase('Spec')
const specResult = await agent(
  `You are the sole agent for this task. Begin immediately.
From these ranked candidate ideas, pick the single strongest one (best combination of usefulness, novelty, and feasibility to build well in one day):
${JSON.stringify(research.candidates, null, 2)}
Write a concrete, complete build spec for it: what it does, exact file/folder layout, and specific acceptance criteria a reviewer will check the finished build against (not vague — concrete pass/fail checks).
Pick a short kebab-case slug for the folder name (no date prefix, that gets added separately).`,
  { schema: SPEC_SCHEMA, phase: 'Spec', label: 'spec' }
)
log(`Chosen: ${specResult.title} (${specResult.type})`)

const folderName = `${args.today}-${specResult.slug}`
const folderPath = `${args.repoPath}/${folderName}`

async function build(feedback) {
  const feedbackBlock = feedback
    ? `\n\nA judge panel reviewed your previous attempt and found these problems. Fix ALL of them:\n${feedback.join('\n')}`
    : ''
  return agent(
    `You are the sole agent for this task. Begin immediately.
Build this project in a new folder at exact path: ${folderPath}
Spec:
${specResult.spec}
Requirements: fully working, no placeholder TODOs, no fabricated data/secrets/API keys, include install/run instructions in the folder's own README.md.${feedbackBlock}`,
    { phase: 'Build', label: 'build', isolation: 'worktree' }
  )
}

async function runJudges() {
  return parallel([
    () =>
      agent(
        `You are the sole agent for this task. Begin immediately.
You are a picky, unimpressed expert vibe-coder reviewer. Actually install/run/read the project end-to-end at ${folderPath} against this spec:
${specResult.spec}
Score usefulness and creativity: would a real Claude user actually download and keep this? Be harsh — reject anything thin, generic, or a toy demo. Give concrete reasons.`,
        { schema: JUDGE_SCHEMA, phase: 'Judge', label: 'judge:usefulness' }
      ),
    () =>
      agent(
        `You are the sole agent for this task. Begin immediately.
You are an adversarial code reviewer. Review every file in ${folderPath} for real bugs, security issues (secrets, injection, unsafe eval), correctness problems, and dead/placeholder code. Be harsh. Give concrete reasons tied to file:line where possible.`,
        { schema: JUDGE_SCHEMA, phase: 'Judge', label: 'judge:quality' }
      ),
    () =>
      agent(
        `You are the sole agent for this task. Begin immediately.
Read the project index at ${readmePath} (use the Read tool) and compare against the new project at ${folderPath}.
Reject if this is a near-duplicate of any prior day's project (same core idea/tool with cosmetic differences). Give concrete reasons.`,
        { schema: JUDGE_SCHEMA, phase: 'Judge', label: 'judge:novelty' }
      ),
  ])
}

let approved = false
let round = 0
let lastVerdicts = null
await build(null)

while (!approved) {
  round++
  const verdicts = await runJudges()
  lastVerdicts = verdicts
  approved = verdicts.every((v) => v && v.approve)
  if (approved) break

  const feedback = verdicts.filter(Boolean).flatMap((v) => v.reasons)
  if (round % 3 === 0) {
    log(`WARNING: fix loop still running after ${round} rounds for "${specResult.title}"`)
  }
  phase('Fix')
  await build(feedback)
}

return {
  shipped: true,
  folderName,
  folderPath,
  title: specResult.title,
  type: specResult.type,
  oneLiner: specResult.one_liner,
  rounds: round,
  judgeNotes: lastVerdicts.map((v) => v.reasons).flat(),
}
```

- [ ] **Step 2: Sanity-check the script has no syntax errors**

Run:
```bash
node --check ~/projects/claude-daily-builds/.claude/workflows/daily-build.js 2>&1 || true
```
Expected: this may warn about `export`/top-level-await/`phase(...)`/`args` not being defined (they're injected by the Workflow runtime, not real Node globals) — that's expected and fine. What must NOT appear is a plain syntax error (unmatched brace, bad token). If `node --check` reports a `SyntaxError` pointing at a brace/paren/comma mismatch, fix it before continuing.

- [ ] **Step 3: Commit**

```bash
cd ~/projects/claude-daily-builds
git add .claude/workflows/daily-build.js
git commit -m "$(cat <<'EOF'
Add daily-build Workflow script: R&D -> build -> judge panel -> fix loop

EOF
)"
```

---

### Task 2: Run the pipeline once for real and verify the output

**Files:** none created ahead of time — this task produces whatever the pipeline builds.

- [ ] **Step 1: Invoke the Workflow tool** with:
  - `scriptPath`: `~/projects/claude-daily-builds/.claude/workflows/daily-build.js`
  - `args`: `{ "repoPath": "/Users/mohanadbarakat/projects/claude-daily-builds", "today": "<today's date, YYYY-MM-DD>" }`

- [ ] **Step 2: Wait for the `<task-notification>` and read the result.**
  Confirm the returned object has `shipped: true`, a `folderName`, and `folderPath`, and check `/workflows` or the journal for how many fix rounds it took.

- [ ] **Step 3: Manually inspect the built folder**

```bash
ls -la ~/projects/claude-daily-builds/<folderName>
cat ~/projects/claude-daily-builds/<folderName>/README.md
```
Confirm: no placeholder TODOs, install/run instructions present, matches the spec the workflow chose (check the journal for the `spec` agent's output if unsure).

- [ ] **Step 4: If `node --check` or the run surfaced a bug in the script itself (not the built project — a bug in `daily-build.js`), fix it and re-run from Step 1 using `resumeFromRunId` to avoid re-paying for completed stages.** If the built *project* itself has an issue the judges should have caught, that's useful signal — note it, but don't hand-fix the built project (the pipeline must be able to do that itself for future unattended days).

---

### Task 3: Wire up the publish step (commit + push) after a successful run

**Files:**
- Modify: `~/projects/claude-daily-builds/README.md` (index row added)

- [ ] **Step 1: Append the index row** for the shipped project. Read the current README, add one row above the `<!-- new rows appended above this line -->` marker:

```
| <today YYYY-MM-DD> | <title> | <type> | <one_liner> |
```

- [ ] **Step 2: Commit and push**

```bash
cd ~/projects/claude-daily-builds
git add README.md <folderName>/
git commit -m "$(cat <<'EOF'
Ship <folderName>: <title>

Approved by usefulness/quality/novelty judges after <N> fix round(s).
EOF
)"
git push
```

- [ ] **Step 3: Verify on GitHub**

```bash
gh repo view mohanadbarakattt/claude-daily-builds --web
```
(or just confirm via `git log` / `gh api repos/mohanadbarakattt/claude-daily-builds/commits` that the push landed)

---

### Task 4: Register the daily cron routine

**Files:** none in this repo — routine config lives in the scheduling system.

- [ ] **Step 1: Invoke the `schedule` skill** to create a daily routine. The routine's prompt should be:

```
Run the daily-build Workflow at ~/projects/claude-daily-builds/.claude/workflows/daily-build.js
with args { "repoPath": "/Users/mohanadbarakat/projects/claude-daily-builds", "today": "<fill in today's actual date, YYYY-MM-DD>" }.
If the result has shipped: true, append the README index row (title, type, oneLiner) above the
marker comment, then git add/commit/push the new folder and README from
~/projects/claude-daily-builds. If shipped is false or the run errors, write a short note to
logs/<today>.md explaining why and do not push.
```

Set the cadence to once daily (pick a fixed time, e.g. 09:00 local).

- [ ] **Step 2: Confirm the routine is listed**

Use the schedule/cron listing to confirm the routine was created with the correct daily cadence and prompt.

---

## Self-review notes (already applied above)

- Spec coverage: R&D ✓ (Task 1 script), spec step ✓, build+worktree isolation ✓, 3-judge parallel panel ✓, fix loop with round-3 warning log ✓, no-ship path — **not yet handled**: current script assumes `approved` always eventually becomes true (uncapped loop per owner's explicit choice), so there's no separate "no-ship" branch inside the script. That matches the owner's instruction ("no cap — loop until it passes") for the *fix* loop; the "no genuinely novel idea today" no-ship path lives at the R&D/spec judgment level (the main model or cron prompt can decide not to invoke the workflow if R&D truly finds nothing — this is a judgment call outside the deterministic script, intentionally, since the script isn't set up to unilaterally abandon a day per owner's stated preference). This is called out explicitly rather than silently omitted.
- Type consistency: `IDEAS_SCHEMA` → `research.candidates`, `SPEC_SCHEMA` → `specResult.{slug,title,type,one_liner,spec}`, `JUDGE_SCHEMA` → `{approve, reasons}` used identically across all 3 judge calls and the loop condition. Consistent.
- No placeholders: all agent prompts are fully written, all schemas complete, all shell commands concrete.
