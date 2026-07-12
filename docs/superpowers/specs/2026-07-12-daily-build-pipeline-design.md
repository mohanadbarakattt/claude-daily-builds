# Daily Build Pipeline — Design

Date: 2026-07-12

## Goal

Every day, an autonomous multi-agent pipeline researches a genuinely useful,
novel idea for Claude/Claude Code users, builds it, puts it through an
adversarial judge panel with a fix loop, and publishes it to a public GitHub
repo — `mohanadbarakattt/claude-daily-builds`. Output type per day is
whichever fits the idea best: a Claude Code plugin/skill, an MCP server, or a
small standalone app/CLI. Quality bar: real, working, worth downloading — not
a toy demo.

Side goal: this is also meant to qualify for Anthropic's build-and-get-free-
Claude-Max-months program, but that is a side effect of shipping genuinely
good tools, not the design driver.

## Repo layout

```
claude-daily-builds/
  README.md                 <- running index: date | project | type | one-liner | judge notes
  .claude/workflows/
    daily-build.js           <- the Workflow script (source of truth, run via Workflow tool)
  docs/superpowers/specs/    <- this spec and future ones
  YYYY-MM-DD-<slug>/         <- one folder per shipped day's project, self-contained
  logs/
    YYYY-MM-DD.md             <- per-run log: ideas considered, judge rounds, decision
```

Each dated project folder is self-contained (its own README, package.json /
plugin manifest / MCP config as appropriate) so it can be used or copied out
independently of the monorepo.

## Trigger

A daily cron routine (registered via the `schedule` skill) invokes the
`daily-build` Workflow script once per day. Unattended — no manual kickoff
required, though it can also be run manually for testing.

## Pipeline stages

1. **R&D (agent, last30days + WebSearch/WebFetch)**
   Inputs: current README index (to avoid repeats), today's date.
   Searches Reddit/HN/X/YouTube (last30days) and general web/GitHub trending
   for: gaps Claude/Claude Code users are hitting, popular repos worth a
   Claude-native remix, new MCP/skill ideas. Returns 5-8 ranked candidates as
   structured JSON: `{title, type, problem, why_download, differentiation}`.

2. **Pick + spec (main model, not delegated)**
   Reviews candidates, picks the strongest one, writes a concrete build spec:
   what it does, file/folder layout, acceptance criteria the judges will
   check against. This is a judgment step, kept off the cheap agents per the
   token-budget policy.

3. **Build (executor agent, git worktree isolation)**
   Implements the full project per spec in an isolated worktree under the
   dated folder. Must be immediately usable (install/run instructions
   included, no placeholder TODOs, no fabricated data/keys).

4. **Judge panel (3 agents, run in parallel, unanimous approval required)**
   - **Usefulness/creativity judge**: actually exercises the tool (installs
     it, runs it, or reads it end-to-end for a plugin/skill) and scores
     against "would a real Claude user download and keep this."
   - **Code-quality/security judge**: adversarial review — real bugs,
     injection/secrets risks, correctness, no dead code.
   - **Novelty judge**: diffs the idea and implementation against the README
     index of prior days; rejects near-duplicates.
   Each returns `{approve: bool, reasons: [...]}`. All three must approve to
   ship.

5. **Fix loop**
   On any rejection, consolidated judge feedback goes back to the executor
   agent for a revision round, then back to step 4. Uncapped per owner
   instruction, but the script logs a warning to `logs/YYYY-MM-DD.md` every
   3rd round so a stuck loop is visible in the log, not silently burning
   forever.

6. **Publish**
   On unanimous approval: commit the dated project folder + updated
   `README.md` index row, push to `main` on GitHub. Auto-push, no per-day
   confirmation (owner pre-authorized this in the design conversation).

7. **No-ship path**
   If R&D turns up nothing sufficiently novel/useful (all candidates too
   close to prior days or too thin to pass judges even after review), the run
   logs "no ship today" with reasoning in `logs/YYYY-MM-DD.md` instead of
   forcing something out. Streak pressure never overrides the quality bar.

## Judge scoring detail

Judges are told to be a picky, unimpressed expert vibe-coder reviewer (per
the Fable Doctrine quality bar) — 8.5/10-equivalent bar, not a rubber stamp.
Each judge agent independently reads the actual code/build output (not a
description of it) before scoring.

## Error handling / edge cases

- If GitHub push fails (auth, conflict), the run stops and logs the failure;
  it does not silently drop the day's work — the built folder stays on disk
  for manual recovery.
- If the executor produces something that doesn't match the spec's
  acceptance criteria at all (not just quality issues), that's a normal
  judge rejection, not a special case — same fix loop.
- Idea de-duplication relies on the README index as source of truth; the R&D
  agent is explicitly given the full index each run.

## Out of scope for this spec

- Auto-submitting to any Anthropic program (manual follow-up once builds
  exist).
- Cross-repo defect-class loops (per owner's global rule this normally
  applies ecosystem-wide, but this is a new, isolated repo with no shared
  code yet — revisit if/when patterns emerge across days).
- Analytics on actual downloads/stars (future addition, not needed to ship
  the pipeline).
