[中文](README.md) | **English**

# dsh-autospec | Automatic Task Protocol

An engine-side plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): say one short sentence, and the plugin turns it into an acceptance-checked task, asks when key information is missing, and requires evidence before calling it done. The model can also give its own opinions and spontaneous "spark" ideas in the conversation.

No buttons. No panels. No UI clicking required.

> Current version: `0.4.1` (2027-01-02)
> Compatible with DSH `0.2.1-rc.2` – `0.3.x`; Node.js 20+  
> This is an engine-side plugin (Cordis bundle).

## What it does

- **Catches requests automatically**: before each turn it decides whether you asked for a task to complete; greetings and acknowledgements do not create tasks. Task and feedback recognition covers Chinese (Simplified and Traditional), English, Japanese, Korean, Spanish, French, German, Portuguese, Italian and Russian, including colloquial and indirect requests ("could you possibly...", "能不能帮我..."), question forms ("how do I fix...", "这个页面怎么改"), suggestion forms ("we should refactor..."), problem reports ("the app crashes", "登录页打不开了") and verb-less requests such as "I want a todo app"; delivered notes and prompt templates exist in Chinese and English, other languages use the English templates and reply language follows the user.
- **Writes the acceptance checklist**: one background model call turns the request into a contract (goal, steps, 2–4 checkable acceptance criteria, assumptions, blind spots).
- **Asks when it should**: if critical information is missing or interpretations would change the work substantially, it asks you 1–3 plain-language questions instead of guessing; small low-risk gaps are handled as assumptions.
- **Gives opinions and ideas**: the model states its own stance in normal replies; when it sees a worthwhile shortcut it writes "灵机一动" (a spark) with something you can verify right away, without asking "do you want me to".
- **Evidence-based acceptance**: before claiming completion, evidence is recorded for every acceptance criterion; criteria without evidence cannot pass, and failures lead to fixes.
- **Reads natural feedback**: "不对 / 重做" (wrong / redo) continues fixing the same task; "谢谢 / 可以了" (thanks / good) is recorded as user feedback, while completion still requires evidence and `spec_review`; only an explicit topic switch or a new request supersedes the old task.
- **Full Harness² RSI (recursive self-improvement)**: instead of the old fixed rule pool, it references Google Research's [Harness²](https://github.com/google-research/harness2) and improves 8 harness components through Propose–Probe–Compose: base rollouts → invariant/domain proposals (INV/DOM) → candidate probes → composition → blind selection → reflection → per-domain adoption. The budget ledger is `R=4k` rollouts and `P=3k` improvement sessions. It only starts when the model calls `spec_rsi_refine`; it never runs the full process silently.
- **Team subtask orchestration**: when a task is large enough to split, the model can call `spec_team_start` to generate a recursive task tree (decomposition plus sibling dependencies), create a persistent shared task board, and assign subtasks to different subagents. Each parent reviews its children; failed outputs are sent back for rework up to `maxReviewRetries`, and results aggregate upward. It runs in the background by default and notifies the main conversation when done; `planOnly` can stage a plan first.
- **Current-conversation memory**: automatically maintains a short task-related memory card every turn; after context compaction it restores a larger task-memory card with the user's words, clarifications/corrections, acceptance progress, evidence and open details. Older full text stays on disk and can be retrieved with `mem_search` / `ctx_get`.
- **Cross-conversation memory on demand**: other conversations and the long-term knowledge base are **never injected automatically**. They appear only when the model explicitly calls `mem_search` with `scope="project"` or `scope="global"` (or `mem_read`), avoiding contamination of the current conversation.
- **Local knowledge base**: searches experience entries locally by project type and keywords. Success/failure, pitfalls, and success-case demotions are written deterministically without extra model calls. By default it is stored under the workspace directory as `经验总结知识库（dsh-autospec创建）/`.
- **Idle lightweight reflection**: after about 10 minutes without conversation and with no running improvement, at most one small model call writes a pending suggestion or experience to `rsi/pending/`; it does not probe or adopt, and yields as soon as the user speaks. Can be disabled in config.
- **Context management**: records conversation details, trims excessive tool output automatically, and lets the model retrieve earlier text when needed.

## Installation

Requires DSH `0.2.1-rc.2` – `0.3.x` and Node.js 20+.

**Option 1: install directly from GitHub (recommended; no manual download)**

```sh
dsh plugin --profile web add github:RyanZGY307/dsh-autospec
```

**Option 2: release package (offline or pinned version)**

Download `dsh-autospec-0.4.1.tgz` from [GitHub Releases v0.4.1](https://github.com/RyanZGY307/dsh-autospec/releases/download/v0.4.1/dsh-autospec-0.4.1.tgz) (later versions on the Releases page), then run:

```sh
dsh plugin --profile web add ./dsh-autospec-0.4.1.tgz
```

**Option 3: local source**

```sh
git clone https://github.com/RyanZGY307/dsh-autospec.git
cd dsh-autospec
dsh plugin --profile web add "$PWD"
```

After installing, restart DSH (and refresh the Web client if you use it). Verify it is configured:

```sh
dsh --profile web --dump-config | grep -A2 dsh-autospec
```

## Usage

Just talk normally after installing; no commands to memorize.

- State a request, for example: "帮我做个能用的记账小工具。" The plugin writes an acceptance checklist and hands the task to the model.
- If it truly lacks key information, it asks you a plain question, for example: "这个工具是只给自己用，还是也要分享给别人？" Answer it and work continues.
- If unsatisfied, say "不对，重来" or "不是这个意思"; when satisfied, say "谢谢，可以了". The plugin records the feedback, but completion is still confirmed by acceptance evidence.
- To see what was recorded: tasks, evidence and rule state are plain text files under `$DSH_HOME/autospec/`.
- To run a full self-improvement pass: say "用 RSI 改进最近这个任务"; the model calls `spec_rsi_refine` in the background (returns a job id; check progress with `spec_rsi_status`). This consumes many model calls, so try a small task first.
- To inspect the last improvement: call `spec_rsi_report`; to judge the last deliverable against the task rubric again: call `spec_rsi_judge`.
- For a large task that can be split: say "把这件事拆成几个子任务，分给队友并行完成"; the model calls `spec_team_start` to plan, build the shared board, dispatch, review/rework, and aggregate.

## How it works

1. Before each turn, the plugin decides whether the current user message is a task.
2. For a new task, it asks the current session's model to generate a task contract; if the model needs more information it asks clarifying questions.
3. Once contracted, the plugin records a **local task package**: the user's original words, the request, acceptance criteria (hidden in `rubric.json`, never placed in proposal context), and a size-bounded workspace snapshot.
4. The plugin puts the adopted harness's always-on rules for the current domain and the current-conversation memory card into the turn's prompt (initially the seed rules; there are no buttons). Cross-conversation memory and the knowledge base do not appear automatically; the model calls `mem_search` when needed.
5. The model works, asks questions, gives opinions and sparks, and calls the tools below to record evidence and review acceptance.
6. When a task succeeds or fails, deterministic code writes knowledge-base entries, saves a task memory to project memory, and marks that RSI improvement may be considered; full improvement runs only when `spec_rsi_refine` is explicitly called later.

### What full Harness² improvement does

- Prepares `k` base rollouts for the task, then lets INV (invariant) and DOM (domain) proposers edit `context/harness/`, probing each candidate once; a composer then merges and the result is probed again.
- Parallel mode: `k` INV + `k` DOM proposals and `k` compositions; serial mode: `k` rounds, carrying the adopted harness and history into the next round.
- All proposals are grounded in trajectories and deliverables; acceptance criteria/rubric never enter proposal or blind-selection context.
- For selection, `k=1` adopts the sole final candidate; `k>1` anonymizes deliverables before blind selection so the model does not favor its own harness.
- After selection a reflection extracts cue/lesson/evidence/confidence into the machine library (`_rsi/library/<domain>/`) and the local knowledge base; the adopted harness is written to `_rsi/harness/<domain>/`.
- The ledger is enforced: `R=4k` rollouts (`k` base + `2k` candidates + `k` final) and `P=3k` improvement sessions (`2k` proposals + `k` compositions); duplicate labels or mismatches fail.

### Local knowledge base

- Default location: `经验总结知识库（dsh-autospec创建）/` under the workspace (override with `DSH_AUTOSPEC_KB_ROOT`).
- Each project type has 7 content types: pitfalls, experience notes, success cases, tool/skill suggestions, theoretical analysis, technical advice, project research. `_rsi/` holds Harness² seeds, adopted harnesses and the machine experience library.
- Retrieval is fully local and makes no model calls; it returns active entries and only appears when the model explicitly calls `mem_search`.
- If a success case is consulted through `mem_search` and the task still fails at least twice across distinct tasks, it is automatically marked invalid and a pitfall entry is created; demotion makes no model calls.

### How the memory system works

- Current-task memory is injected automatically each turn; saying "记住……" creates a pinned detail.
- After context compaction (`compaction/summary` / `compaction/end`), a "memory restore" card is inserted before the next model call so key requirements are not lost with the summary.
- `mem_search` defaults to `scope="session"` (current conversation only); other conversations require explicitly passing `project` or `global`.
- `mem_read` loads the full matched entry; `mem_save` writes long-term memory only when the user explicitly asks, and it is never auto-injected either.
- Harness² link: task packages include `sessionId`; proposal/reflection contexts include `context/task_memory.md` containing only user facts (no criteria or scoring).

### How team subtasks work

- A planner subagent splits the goal into a task tree; each node has a description, acceptance criteria, an owner role and a write scope; siblings may declare `dependsOn`.
- Leaf tasks are executed by independent subagents in the shared workspace; dependants start only after prerequisites complete, bounded by `concurrency`.
- After each child output, the parent's reviewer subagent checks it immediately; on failure the feedback is sent back for rework up to `maxReviewRetries`. Once exhausted, the child fails and the failure bubbles upward.
- When all children pass, the parent aggregates their outputs into its own deliverable, which its parent reviews; the root result is written to the board and notifies the main conversation.
- Boards persist at `$DSH_HOME/autospec/team/<boardId>/board.json`; execution starts automatically unless `planOnly: true` is used, in which case `spec_team_approve` starts it.
- Defaults: `maxReviewRetries=2`, `maxDepth=2`, 2–4 subtasks per node, up to 12 tasks; override with tool parameters or `team.config` in `state.json`.
- This orchestration neither depends on nor modifies the state of existing Agent Teams / legion / task-supervisor installations, avoiding interference between team systems.

Automatic contract generation adds one model call; if no result arrives within 30 seconds it falls back to a simple local acceptance checklist, so the conversation is never blocked.

## Tools available to the model

These are called by the model in the background, not buttons for users.

| Tool | Purpose |
| --- | --- |
| `spec_status` | Show the current contract, acceptance state, evidence count and subtasks |
| `spec_evidence` | Record evidence for a criterion (command output, file, observed behavior, quotable note) |
| `spec_review` | Review each criterion; no evidence means no pass |
| `spec_split` | Split a task that is too large into subtasks |
| `ctx_get` | Retrieve earlier or compacted original text from the context vault |
| `mem_search` | On-demand memory search: current conversation by default; other conversations require explicit `scope=project` or `global` |
| `mem_read` | Read the full entry matched by `mem_search` |
| `mem_save` | Save a fact to project/global long-term memory when the user explicitly asks |
| `skill_find` | Find skill candidates by domain and stage (up to 3; the model decides whether to use them) |
| `spec_rsi_refine` | Start full Harness² improvement (background by default, many model calls; args k/mode/taskId/wait) |
| `spec_rsi_status` | Show adopted versions, experience library, task packages and background improvement state |
| `spec_rsi_reset` | Archive the adopted harness and restore seed (requires `confirm: true`) |
| `spec_rsi_judge` | Independently score the final deliverable of the latest/specified run against its rubric |
| `spec_rsi_report` | Generate a text report for the latest/specified run and write it to the run directory |
| `spec_team_start` | Plan a task tree, create the shared board, dispatch subagents, review/rework and aggregate |
| `spec_team_status` | Show the task board: tree, states, attempts, reviews and output summaries |
| `spec_team_approve` | Confirm a staged (planned but not dispatched) board and start execution |

## Data and privacy

- All task state stays locally under `$DSH_HOME/autospec/`: `state.json`, `specs/`, `context/`, `audit.jsonl`, `experience.jsonl`, `memory/`, `team/`, `rsi/tasks/`, `rsi/runs/`, `rsi/pending/`.
- The local knowledge base defaults to `经验总结知识库（dsh-autospec创建）/` under the workspace (override with `DSH_AUTOSPEC_KB_ROOT`).
- The plugin has no network service or telemetry of its own.
- Automatic contract generation and task execution send necessary content through the model route configured for the current session, using the same model settings as normal conversation.
- `spec_rsi_refine` starts multiple real subagents; idle lightweight reflection makes at most one small model call only after new results and about 10 minutes without conversation, and can be disabled via `rsi.config.idle` in `state.json`.

## Compatibility

- Developed and tested on DSH `0.3.0-rc.2`.
- Declared compatible with DSH `0.2.1-rc.2` – `0.3.x` (not `0.4.0` and later).
- The plugin uses DSH engine events and tool interfaces; after a major DSH upgrade, interface changes may require an update.

## Development and tests

```sh
node --test test/*.test.mjs
```

65 tests pass, covering prompt validation, user profiling, zero-click flow, clarifying questions and natural feedback, clarify answers reaching the model prompt, cancelling clarification for a new task, negative feedback not creating false new tasks, positive feedback not bypassing acceptance, harness tree validation, ledger identity, parallel/serial Harness² flow, knowledge-base search and demotion, task-package snapshots, internal-session isolation, idle-call bounds, RSI tools, current-conversation memory, on-demand cross-conversation search, compaction restore, task-memory linkage, consulted success-case tracking, team task-tree validation, dependency scheduling, review/rework, failure propagation, upward aggregation and background notification, plus idle-reflection state merge without overwriting concurrent writes, aborting without committing, list-cache copies, cleanup flush of the context queue, English task recognition and English prompt templates, task language inheritance, English negative feedback, a 50-entry job-table cap, request/feedback/topic-switch recognition in ten languages, Simplified and Traditional Chinese matching, verb-less requests such as "I want a todo app", and colloquial/indirect/question/suggestion/problem-report phrasings.

Main files:

- `lib/index.js`: engine entry; listens to turns and processes tasks automatically
- `lib/auto.js`: task detection, natural feedback, internal notes
- `lib/kernel.js`: contracts, evidence, review and splitting
- `lib/rsi/`: full Harness² (surface, tasks, context, runner, runtime recursion, selection, ledger, library, prompts, store, idle, tools)
- `lib/kb/`: local knowledge base (store, query, capture; demotion in capture)
- `lib/memory/`: conversation memory (store, capture, card, search, tools)
- `lib/team/`: team subtask orchestration (config, state, store, planner, prompts, runtime, tools)
- `lib/context.js`: context vault and automatic pruning
- `lib/lang.js`: lightweight language choice for prompts
- `lib/tools.js`: model-facing tools

## Known limits

- "Is this message a task?" is heuristic; edge phrasing may be misjudged.
- Acceptance depends on the model calling `spec_evidence` and `spec_review`; if it does not, the plugin does not fabricate a pass.
- Whether the model's opinions and sparks were adopted is not tracked automatically.
- Workspace snapshots cap at 50MB by default; oversized top-level directories are skipped and marked as partial snapshots. Probes on such tasks may be incomplete and are not recommended for improvements that depend on that large project.
- Full Harness² needs DSH's real subagent runtime; subagent interface changes may require adaptation. Idle lightweight reflection only calls a model when `state.rsi.lastRoute` exists (after a normal conversation).
- `spec_rsi_judge` needs the task package's rubric; without a rubric or saved deliverable it cannot score.
- Long-term memory uses local keyword search, not a vector database; a completely different phrasing may miss it.
- Team subagents share one workspace directory; write scopes are advisory, not file locks, so concurrent edits to the same file can conflict.
- Team boards persist, but this version does not automatically resume interrupted runs; state is kept for inspection only.
- Candidate plugins are text rules only (`plugins/*.md`); third-party plugin code is never executed. Scripts are ordinary Python helper files used in an isolated workspace. There is no external benchmark and no OS sandbox.

## License

[MIT](LICENSE)

RSI methods reference Google Research's Harness²; third-party attribution and the full Apache-2.0 text are in [`NOTICE.md`](NOTICE.md) and [`LICENSES/Apache-2.0.txt`](LICENSES/Apache-2.0.txt).

Community plugin; not affiliated with DeepSeek.
