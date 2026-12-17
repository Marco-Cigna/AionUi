# Team token efficiency plan

Status: proposal, ready for review (last updated 2026-12-02). Applies to every team, not only JEG.
Clickable mockup of the task board and Lead chat: [taskboard-mockup.html](taskboard-mockup.html).

## 1. The problem, measured

Evidence from the "Jeg Team" (Lead on Opus, Developer and Play-tester on Sonnet,
Reviewer on Codex, Researcher on Gemini, Pack Scout on Haiku), from the app
database and the Lead's own audit:

| Driver                 | Evidence                                                                                                                                            | Root cause (AionCore v0.2.2)                                                                                                                                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| History growth         | The Claude members re-read ~400M tokens of history in 5 days and wrote 1.6M. The Developer ran 747 turns at 200–360k context (~155M).               | Each member is one long-lived conversation. Nothing ever compacts or rotates it, so every turn costs the whole history.                                                                                                                                   |
| Idle wakes of the Lead | 95 `idle_notification` mails, 61 from the Developer. About 26% of the Lead's usage.                                                                 | `scheduler/state.rs` `mark_idle` writes an idle mail to the Lead after **every** teammate turn. `event_loop.rs` `finalize_scheduler_turn` then sends a wake signal. The prompt says "don't react", but waking the Lead already costs a full context read. |
| Lead as the hub        | 65 Lead→Developer and 27 Developer→Lead messages (replies average ~2k characters). 36% of the Lead's usage came from teammate and system mails.     | The prompt tells the Lead to chain all dependent work by hand ("wait for A's idle_notification, then dispatch B"). The `blocked_by`/`blocks` fields on tasks are never used to dispatch work automatically.                                               |
| Delivery failures      | A dropped message costs three turns: a pause notice, a resend from the Lead, and the teammate waking again. The Codex member dropped every message. | Delivery retries report each failure to the Lead (`DeliveryFailureNotification`). Codex delivery is broken.                                                                                                                                               |
| Polling                | 400+ shell calls by the Developer to check whether a build or test had finished, plus monitor loops.                                                | No way to run a process and get woken once when it exits.                                                                                                                                                                                                 |
| Heavy context          | ~18 MB of screenshots in the Play-tester's history.                                                                                                 | Images go into the conversation, not into files.                                                                                                                                                                                                          |

## 2. How your two pool repos do it

`forge-to-fabric-portlab` and `eutility-dashboard` share one design. eutility's is more mature: it has
usage accounting and resume.

| Concern            | Pool repos                                                                                                                                                                     | AionUi Teams today                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Worker context     | **New context for each task** (`codex exec --ephemeral`). A revision resumes the same session only when a fingerprint of the task, route, worktree and CLI matches (ADR 0100). | One permanent conversation per member, across unrelated jobs.         |
| Completion signal  | The coordinator launches `assign` as a background command and is notified **once**, when the process exits.                                                                    | The Lead is woken by an idle mail after every teammate turn.          |
| Work hand-off      | `task.md` contract with fixed headings: owned paths, interfaces, acceptance criteria, expected handoff. Workers get references, not dumps.                                     | Free-form chat messages.                                              |
| Result             | `result.md` with a fixed handoff format. The coordinator reads the file and the diff.                                                                                          | ~2k-character chat replies that end up in the Lead's history.         |
| Dependencies       | A plan DAG. A task can't be assigned until its dependencies are integrated. Owned paths can't overlap. There's a concurrency limit.                                            | The Lead orders work by hand in chat.                                 |
| Model choice       | Routing per task, decided while planning: cheap routes for mechanical work, strong ones for complex work. The model never spends a call on classifying.                        | A fixed model per member.                                             |
| Non-LLM work       | "Don't start coding agents just to run tests." Tests run as processes (pytest-xdist), outside the agents.                                                                      | Agents run and poll builds themselves.                                |
| Worker tools       | Web search, sub-agents, MCP, browser and plugins are switched off.                                                                                                             | Every member gets every MCP server and skill.                         |
| Cache friendliness | A stable protocol prefix first, then the task data.                                                                                                                            | The wake payload (task board and so on) is rebuilt every turn.        |
| Accounting         | Per-launch usage records and `feature-report` (eutility). portlab has none.                                                                                                    | None per member or per task (your fork shows only per-session usage). |

What the pool repos got wrong, so it's not repeated here:

- **Maximum reasoning effort on every route.** portlab's audit: 2.04M tokens over 21 runs, all at `max`. They later lowered it to `high`/`xhigh`.
- **~21k words of instructions** and four failed launches.
- **Machinery tied to one repo.** The worktrees, Postgres roles and PowerShell scripts don't carry over to other projects.
- **The coordinator's own conversation still grows unbounded.**

**Takeaway.** The pool repos are efficient mainly for two reasons: a worker's context is scoped to one task, and the
coordinator is woken once per finished task, not once per turn. Everything else is
refinement. AionUi Teams has the opposite defaults. The plan puts both
properties into the team runtime itself, so any team gets them without per-repo tooling.

## 3. Design principles

1. **Wake an agent only when there's a decision to make.** Wake for a user message, a finished task that needs
   review, a blocker, or a failure. Never for "a teammate's turn ended".
2. **Context belongs to a task, not a member.** A new task gets a new session.
   Memory across tasks lives in files.
3. **Results are files and messages are pointers.**
4. **Machines do non-LLM work.** Builds, tests and waits run as processes that wake the agent
   once, with bounded output.
5. **Least tooling.** A member gets only the tools its role needs.
6. **Defaults that work for any assistant.** None of this relies on the assistant's own prompt.
   The runtime enforces it.
7. **Generalist workers; roles are task types.** Any free worker takes the next ready task. The task's
   `kind` decides the prompt, tools and model. A separate member exists only for independence (a reviewer) or
   different permissions (web access, push or publish). An exclusive resource (one build, one game
   client) gets a lock, not a dedicated agent.

## 3a. Team model: Lead + worker pool + optional reviewer

Today a team is a fixed set of role members (Developer, Play-tester, Researcher, …), each with
one permanent conversation. The new model:

| Part                    | What it is                                                                                              | Lifetime                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Lead**                | Plans, writes contracts, reviews, talks to the user. Sonnet-class by default.                           | Permanent seat; its session rotates at the context budget (2.2).                                 |
| **Worker pool**         | 1…N generalist slots. Each picks up any ready task and gets a fresh session for it.                     | The pool grows with the number of ready tasks, up to `max_workers`, and shrinks when idle (4.3). |
| **Reviewer** (optional) | Independent review gate, ideally on a different model. Never reviews its own work.                      | Spawned for tasks with `requires_review: true`.                                                  |
| **Specialist** (rare)   | Only when permissions or tools differ: a researcher with web access, a release manager allowed to push. | Spawned for tasks of its kind.                                                                   |

**The Lead is the user's only contact.** The team has one chat, with the Lead. Workers, the
reviewer and specialists have no chat input. Their sessions can be opened read-only, and they report
only to the Lead.

- Everything aimed at a worker goes through the Lead: questions, notes, revisions, new tasks.
  New tasks are simply asked for in the chat; the board has no add-task button. A task's panel
  has "Ask Lead about this" and "Ask Lead to revise", which pre-fill the chat with the task ID.
- Direct controls stay because they must work instantly, cost no tokens, and still work when the Lead is
  busy or is the problem:
  - **Pause team**: no new tasks start. Use it when you need the machine, are editing the workspace yourself,
    are near a plan limit, or something is going wrong. Later it can trigger automatically near a plan limit.
  - Stop a task, approve, give OK.

Why:

- Messages typed straight to a worker today (`user → JEG Developer` in the mailbox) bypass the plan.
- The Lead loses track of state and ends up re-reading to catch up.
- Two people end up steering one worker.

The Lead stays affordable as the single contact because its session rotates at the context budget (2.2)
and it isn't woken by idle notices (1.1).

**Role templates replace role assistants.** A template holds what a role assistant held
(prompt, rules, skills, MCP allowlist, default model and effort), keyed by task `kind`:

| `kind`      | Typical template                                                   |
| ----------- | ------------------------------------------------------------------ |
| `implement` | Project rules, code tools, model by `task_class`                   |
| `test`      | Test runner via `team_run_check`, screenshot-to-file, bounded logs |
| `fix`       | Same as `implement`, plus the failing evidence attached            |
| `research`  | Web or MCP access, read-only workspace                             |
| `review`    | Read-only, diff plus `result.md`, a different model where possible |
| `release`   | Push or publish rights, needs user confirmation                    |

Existing role assistants (JEG Developer, Play-tester, …) are imported as templates, so no
setup work is lost.

**Why this is faster as well as cheaper:**

- No idle specialists: work isn't stuck behind one busy role member.
- No relay hops through the Lead, because of auto-dispatch (3.1).
- Small contexts, so each turn starts replying faster.

Parallelism is still capped by exclusive resources (one build, one game client). That's why
`max_workers` should match the number of independent tasks the machine can actually run, not the
number of roles.

## 4. Plan

Work spans two repos:

- **AionCore** (Rust; a new fork, `Marco-Cigna/AionCore`) holds the runtime, scheduler and prompts.
- **AionUi** (this fork) holds the UI and settings.

New behaviour sits behind team settings so it can be sent upstream as opt-in PRs, which avoids a permanent fork.

### Phase 0: Setup and baseline (do first)

- 0.1 Fork `iOfficeAI/AionCore` and clone it to `C:\Users\User\dev\AionCore`. Install the Rust toolchain
  (rustup, MSVC target). Build `aioncore.exe` from `v0.2.2` with no changes.
- 0.2 Let the fork's bundling read a local build: `sourceType: "local"` in
  `resources/bundled-aioncore/<platform>/manifest.json`, plus a script that copies
  `target/release/aioncore.exe` into place. The fork's auto-update must also ship that binary.
- 0.3 **Per-member, per-task usage records** in AionCore. For each turn, record the work source (user, idle,
  mcp_send, delivery failure, …), input, cache-read, cache-write and output tokens,
  and context size, using what each backend reports (Claude ACP usage, Codex footers, Gemini stats where available).
  Missing values stay "unknown", as eutility ADR 0099 does.
- 0.4 Baseline metrics on one representative JEG job:
  - tokens per completed task
  - Lead wakes per task, broken down by reason
  - average context per turn for each member
  - share of turns with no useful action

### Phase 1: Stop wasted wakes (small changes, big win)

- 1.1 **Idle-notification policy** (`scheduler/state.rs`, `event_loop.rs`). A new team setting,
  `idle_notify`:
  - `passive` (new default): write the idle mail without waking the Lead. It arrives
    with the next real wake.
  - `on_silence`: wake only if the teammate ended its turn without messaging the Lead
    and without updating a task.
  - `always` (today's behaviour).

  When the teammate already messaged the Lead that turn, never write a separate idle mail.

- 1.2 **"Team settled" signal.** Wake the Lead once, when every teammate is idle and
  nothing is queued, instead of after each teammate's turn.
- 1.3 **Batch wakes.** Hold Background-priority work for a short window (3–10 s,
  configurable) so several mails land in one Lead turn. `work_coordinator` already batches; widen its window
  for background sources.
- 1.4 **Quiet delivery retries.** Retry with backoff, without involving the Lead. Send
  `DeliveryFailureNotification` only after the final failure, and only once per teammate. Find and
  fix the root cause of Codex dropping messages.
- 1.5 **Wake payload as a diff.** `prompts/wake_summary.rs` should send only the task-board changes since that
  member's last wake, after a stable prefix (better prompt-cache hits).

Expected effect (estimate): most of the Lead's non-user wakes go away. That's ~60% of the Lead's
usage in the JEG data.

### Phase 2: Bounded context (the biggest saving)

- 2.1 **Sessions scoped to a task.** When a worker starts a _new_ task, start a fresh backend session. Its prefix is the role
  prompt, then the team protocol, then the task contract, then pointers to the files
  the member needs. Follow-ups on the same task resume the same session, gated by a fingerprint check like ADR 0100.
  This works the same for Claude, Codex, Gemini and any other ACP backend, because it's only a choice of session.
- 2.2 **Context budget for every member, Lead included.** When context passes a threshold
  (default 50% of the model's window, or 120k tokens), the runtime asks the member for a handoff summary
  in a fixed format. It saves the summary to `.aionui-team/<team>/members/<name>/state.md` and starts a new session seeded with it.
  This fixes "the Lead can't reset itself".
  This is a handoff, not compaction. The backend's own auto-compact only fires near the full window,
  after you've paid for a huge context on every turn, and its summary is uncontrolled. Rotation fires
  earlier, uses a fixed format, and keeps the full transcript on disk.
- 2.2a **Clean boundaries.**
  - **New project = new team.** A team is bound to one workspace. Nothing from another project's
    conversations is loaded. What carries over is configuration: presets, role templates, models and
    rules. Project know-how belongs in templates or repo files (CLAUDE.md), not in chat history.
  - **New goal in the same team = new Lead session.** The new session is seeded with `state.md` (the
    project's current state) and the goal, and nothing else.
  - **Old sessions are archived.** Transcripts and state files stay on disk, read-only, and cost no
    tokens unless someone opens them.
  - **Workers never carry context between tasks.** Their session closes when the task is approved, and
    only `result.md` remains. A revision of the same task resumes that task's session (2.1).
- 2.3 **Results in files.** `.aionui-team/<team>/tasks/<id>/result.md` with fixed headings
  (STATUS / SUMMARY / FILES CHANGED / CHECKS RUN / RESULTS / RISKS / BLOCKERS /
  REVIEW FOCUS). `team_send_message` to the Lead carries status plus a pointer, capped at ~600 characters.
  The Lead reads the file only when it needs the details.
- 2.4 **Task contract template.** `team_task_create` takes structured fields:
  objective, owned paths, paths not to touch, interfaces, acceptance criteria,
  required checks, expected handoff. The runtime renders them into the session prefix.

Expected effect (estimate): context per turn drops from 200–360k to roughly 20–60k, so the
re-read cost per turn falls about 5–10×.

### Phase 3: Orchestrate by the runtime, not the Lead's chat

- 3.0 **Task kinds and worker slots.** Tasks get `kind`, `task_class`, `requires_review` and an
  optional `exclusive_resource`. Team members become generic slots (`worker-1…N`) that can take any
  kind. `team_task_create` without an owner means "next free worker". The runtime applies the role
  template for the task's kind when it starts the task's session (2.1). An explicit owner still works,
  for a reviewer or specialist.
- 3.1 **Automatic dispatch from the DAG.** When a task completes, the runtime starts any task whose
  `blocked_by` entries are now all complete, on the next free worker (or its explicit owner). A dev→tester handoff
  no longer goes through the Lead. Tasks with `requires_review: true` go to the reviewer first. The Lead
  is woken only with the review verdict, a failure, a blocker, or "all done".
- 3.2 **Model and effort per task.** Tasks carry `task_class` (`mechanical | standard |
complex`). The role template names a model per class and per provider (for example Haiku for mechanical,
  Sonnet for complex). The Lead picks the class while planning, never with an extra classification call. Reasoning effort is set per route,
  defaulting to medium or high, never max.
- 3.3 **`team_run_check` tool.** It runs a build, test or command as a background process, ends the
  agent's turn, and wakes the agent once on exit with the exit code and a bounded output tail
  (by default the last 80 lines, with the full log saved to a file). This removes polling.
- 3.4 **Shared-resource locks.** A team-level lock for exclusive resources: one Gradle
  build, one game client. Queued work waits on the lock without an agent sitting idle in a turn.
  This replaces "draft now, apply later", which reads the same code twice.
- 3.5 **No overlapping edits.** Parallel workers share one workspace, so the runtime refuses to run two tasks at
  once whose owned paths overlap, as the pool repos do. The later task waits in Ready. Later, an optional
  `workspace_mode: worktree` could give each worker its own git worktree.
- 3.6 **Pause and resume (runtime).** While paused, no new task starts and running tasks stop after their current step.
  It works without the Lead and costs no tokens. Opt-in: pause automatically when a provider's plan limit is
  nearly reached (uses the fork's usage data).

### Phase 4: Lean members

- 4.1 **Tool and skill allowlist per role template.** Workers get the team MCP and the core tools by
  default. Browser, image and office MCP servers or skills are added only when the role needs them. MCP tool
  schemas are large: chrome-devtools alone is ~31 KB.
- 4.2 **Images as files.** Screenshot tools save to `.aionui-team/<team>/artifacts/` and return a path plus
  a small thumbnail, or a contact sheet. Full images are attached only on request.
- 4.3 **Elastic pool.** Workers are spawned when ready tasks exceed busy workers, up to
  `max_workers`, and shut down after N idle minutes. The reviewer and specialists spawn only for tasks
  of their kind. Nothing is warmed in advance. State lives in files, so a stopped slot loses nothing.

### Phase 5: Prompts (`aionui-team-prompts`)

- 5.1 **Lead prompt.** The Lead is the user's only contact and relays requests to the board. Plan first, write contracts, and dispatch in batches through the task board. Rely on
  the DAG instead of "wait for idle". Prefer fewer members when tasks share context. Never
  do a teammate's job yourself because of a delivery failure: report it instead.
- 5.2 **Teammate prompt.** Read the contract, keep output bounded, write `result.md`, send a short
  pointer message, use `team_run_check` instead of polling, and end the turn.
- 5.3 Keep the prompt prefix stable and put changing data last. Check the size with `prompt_dump.rs`.

### Phase 6: UI (this fork)

- 6.1 **Team efficiency panel.** For each member: context size, tokens today, wakes by reason, and tokens
  per completed task. This builds on the existing usage and context-ring work.
- 6.2 **Lead reset.** A "Reset Lead" button does the same as `/handoff`. Workers need no reset, because their
  sessions are per task. A worker slot can be put to sleep.
- 6.3 **Team settings UI** for `idle_notify`, wake batching, the context budget, auto-dispatch, `max_workers`,
  the Pause button and auto-pause near limits (3.6).
- 6.4 **Team creation by preset.** Instead of picking role assistants one by one, choose:
  - a preset: "Solo + reviewer", "Lead + 2 workers + reviewer", or "Lead + 4 workers + reviewer + researcher"
  - `max_workers`
  - the models: Lead, strong worker, cheap worker, reviewer
  - which role templates apply, imported from existing assistants or built in

  The default is a Sonnet-class Lead, and `max_workers` is suggested from the CPU and RAM
  (builds are the usual bottleneck).

- 6.5 **Role template editor.** Edit a template's prompt, skills, MCP allowlist and default model. This
  reuses the assistant editor, so a template is an assistant with a `kind`.
- 6.6 **Lead-only chat.**
  - In the UI, the Lead chat is docked beside the task board. Member tabs become read-only session viewers.
  - In AionCore, `POST /api/conversations/{id}/messages` refuses user messages to non-Lead team
    members, with a clear error.
  - The `user_intervention` path is kept for the Lead only.
  - Task-panel actions pre-fill the Lead chat instead of messaging a worker.
- 6.7 **Team view shows tasks and slots, not role chats.** A task board with live slots
  (which worker is running which task, its context size and tokens). Opening a task shows that task's
  session and `result.md`. See the mockup for the layout.

### Phase 7: Lead native commands and provider switching

The Lead can run on Claude, Codex or Gemini. You can switch it between them at any time and use that
provider's native commands in the Lead chat.

What exists today:

- ACP agents advertise their commands. The chat's `/` menu shows them (`useSlashCommands`,
  `common/chat/slash/`).
- AionCore passes native commands straight to the agent (`WorkSource::UserCommand`).
- What's missing is switching the Lead's provider inside a running team. A team member's backend is
  fixed when the member is created.

- 7.1 **Native commands in the Lead chat.**
  - The `/` menu lists the current Lead provider's native commands, labelled with the provider
    (Claude, Codex or Gemini), plus a small set of team commands labelled "Team".
  - The menu is rebuilt from the agent's own command list after every switch.
  - Commands that need the CLI's own terminal screens aren't offered.
  - Codex commands appear once its session is active (existing `availability.ts` rule).
- 7.2 **Team commands** (built-in, handled by the app, cost no tokens):
  - `/lead <claude|codex|gemini> [model]`: switch the Lead's provider (7.3).
  - `/handoff`: rotate the Lead's session now.
  - `/pause` and `/resume`: the same as the Pause button.
  - `/status`: the board summary, rendered locally without a Lead turn.
- 7.3 **Switching the Lead's provider** (AionCore). This reuses the handoff from 2.2:
  1. If the Lead is mid-turn, the switch waits for the turn to end (or "switch now" stops it).
  2. The current Lead writes `state.md` in the fixed handoff format. If the old provider is unavailable
     (limit reached, outage), the runtime builds `state.md` from the task board, the latest
     `result.md` files and the last N chat messages, with no model call.
  3. A new Lead session starts on the chosen provider and model, seeded with the role template,
     `state.md` and the goal. It gets the same team MCP tools, so it can drive the board immediately.
  4. `lead_agent_id` stays the same, so the team, the board and the workers are untouched. Only the
     Lead's backend and session change.
  5. The chat timeline stays one continuous conversation, with a divider: "Lead switched to Codex ·
     gpt-6.1-sol · handoff saved". Earlier messages stay visible but are not in the new session's context.

  Cost of a switch: one handoff turn plus a fresh ~15–25k-token session. That's far cheaper than
  carrying a long history.

- 7.4 **Provider-neutral project rules.**
  - The Lead's role template is the same text for every provider.
  - Project rules should live in one file that every provider reads. Recommended: AGENTS.md as the
    source, with CLAUDE.md and GEMINI.md pointing to it. That way a switch doesn't change the rules.
  - On team creation, the app warns when these files disagree or are missing.
  - AionUi's own skills (`builtin-skills/auto-inject`) work on every provider. Provider-only features
    (Claude skills, hooks, `.claude/commands`) are available only while that provider is the Lead.
- 7.5 **Limit-aware suggestions, never automatic by default.**
  - When the usage panel shows the Lead's provider near its plan limit, the chat shows a banner with a
    one-click switch, for example "Claude session limit at 90%. Switch the Lead to Codex?".
  - An opt-in setting allows switching automatically to a named fallback provider, following portlab's
    rule that a provider fallback is never silent: it's announced in the chat and noted in `state.md`.
- 7.6 **Workers are unaffected.** A Lead switch doesn't change any worker's provider. Role templates carry a
  model for each provider, so the Lead can route tasks to whichever providers have headroom.

## 5. Order and rough size

| Step                                                                  | Repo                      | Size | Saving                      |
| --------------------------------------------------------------------- | ------------------------- | ---- | --------------------------- |
| 0.1–0.2 Fork, toolchain, local bundling                               | both                      | S    | — (enabler)                 |
| 0.3–0.4 Usage records and baseline                                    | AionCore                  | M    | needed to prove the gains   |
| 1.1–1.2 Idle policy and settled signal                                | AionCore                  | S    | high                        |
| 1.4 Quiet retries and Codex delivery fix                              | AionCore                  | M    | medium                      |
| 2.1 Sessions scoped to a task                                         | AionCore                  | M    | **highest**                 |
| 2.2 Context budget and rotation                                       | AionCore                  | M    | high                        |
| 3.3 `team_run_check`                                                  | AionCore                  | S–M  | medium                      |
| 2.3–2.4, 3.1 Results files, contracts, auto-dispatch                  | AionCore                  | M–L  | high                        |
| 3.0, 3.5, 4.3 Task kinds, worker slots, no-overlap rule, elastic pool | AionCore                  | M–L  | high (speed and cost)       |
| 3.6 Pause and resume                                                  | AionCore + AionUi         | S    | control                     |
| 6.4–6.7 Presets, template editor, Lead-only chat, task and slot view  | AionUi                    | M–L  | usability                   |
| 7.1–7.2 Lead native and team commands                                 | AionUi (+ small AionCore) | S–M  | usability, saves Lead turns |
| 7.3–7.6 Lead provider switching, shared rules, limit banner           | both                      | M    | resilience to plan limits   |
| 4.x Lean members                                                      | AionCore                  | M    | medium                      |
| 5.x Prompts                                                           | AionCore                  | S    | medium                      |
| 6.1–6.3 Efficiency panel, Lead reset, settings                        | AionUi                    | M    | usability                   |

Suggested milestones:

- **M1:** Phase 0 plus 1.1, 1.2 and 1.4.
- **M2:** 2.1, 2.2 and 3.3.
- **M3:** 2.3, 2.4, 3.0, 3.1, 3.5, 3.6 and 4.3, which together make up the generalist pool, plus 7.1–7.3.
  Provider switching reuses the handoff from 2.2, so it fits right after M2.
- **M4:** the rest: Phases 4, 5 and 6, and 7.4–7.6.

After each milestone, rerun the baseline job and compare tokens per completed task.

## 6. Risks

- **Fork maintenance.** AionCore is a large Rust codebase that changes quickly. Keep changes behind settings, merge
  upstream regularly, and send the general fixes (idle policy, quiet retries) upstream as PRs.
- **Behaviour per backend.** A fresh session and the usage reports differ between Claude ACP, Codex
  and Gemini. Test each backend, and fall back to today's behaviour when a capability is missing.
- **Losing context on rotation.** Use a fixed handoff format, keep the full transcript on
  disk, and let a member reopen its previous session's summary.
- **Codex as reviewer depends on 1.4.** Until Codex delivery is fixed, use a Claude reviewer on a different model
  from the worker.
- **Savings are estimates** until the Phase 0 baseline exists. Compare equivalent completed work, as both pool repos require.
