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

  if (round >= 5) {
    log(`Giving up after ${round} fix rounds for "${specResult.title}" — did not converge`)
    break
  }

  const feedback = verdicts.filter(Boolean).flatMap((v) => v.reasons)
  log(`Round ${round} rejected, revising: ${feedback.join(' | ')}`)
  phase('Fix')
  await build(feedback)
}

return {
  shipped: approved,
  folderName,
  folderPath,
  title: specResult.title,
  type: specResult.type,
  oneLiner: specResult.one_liner,
  rounds: round,
  judgeNotes: (lastVerdicts || []).flatMap((v) => (v ? v.reasons : [])),
}
