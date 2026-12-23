# SeekDive v0.1 Specification — Human Edit-aware Continuation

> Product direction frozen: lightweight human-AI handoff plugin for official DeepSeek Harness (DSH `0.3.0-rc.3`) Computer Use, Windows 11 first.

## 1. Goal & User Loop

Deliver a real, verifiable human-AI desktop handoff loop built natively on DSH official CUA, Session API, approval, and event mechanisms:

```text
AI executes (real Windows CUA)
  → User clicks "Take Over" (接管)
  → Confirm prior operation stopped (idle + pending approvals settled + no in-flight CUA ops)
  → Human manually edits target window
  → User explicitly clicks "Hand Back Control" (交还控制权, optional follow-up instruction)
  → Target window re-observed (full getState or screenshot)
  → Observation tool/result committed to session & model enters a subsequent decision step (step/start)
  → Writes re-enabled (normal DSH approval still preserved)
  → AI preserves human edits and finishes remaining task
```

## 2. Scope, Non-Goals & Explicit Bypass Boundaries

### In Scope (v0.1)
- Session-scoped handoff state machine (`Map<SessionId, SessionHandoffState>`) with strict isolation across sessions.
- Explicit target-window binding (`appId`, `appName`, `windowId`) for the active session.
- Authoritative CUA blocking during takeover and pre-decision re-observation using DSH official `tools/pre-execute` AND monotonic `ctx.tools.guard()`.
- Cancellation + quiescence confirmation (`agent.cancel` / `session.cancel`, pending approval settlement, timeout fail-closed into `stop_unconfirmed`).
- Anti-bypass re-observation gate preventing same-script read-then-write inside `cua_run_code`.
- Compact `shell.overlay` handoff UI: Take Over, Hand Back Control, optional follow-up instruction, optional draft-only voice input (when `remote.speech` is mounted), status/target/redacted action/stop-unconfirmed/privacy/bypass notices.
- Version & capability compatibility guard (fail closed on unsupported DSH versions).
- MIT license, honest `README.md` documenting real verified scope, limitations, and bypass boundaries.

### Non-Goals
- No custom Agent Runtime, no native OS helper binary, no global keyboard/mouse hook, no custom visual/text Diff engine.
- No multi-window choreography or cross-session coordination in v0.1.
- No modification to DSH Runtime packages, no ACL edits, no disabling of `workspace-write` sandbox.
- No automatic execution after voice transcription; no auto-approval of DSH tool/CUA prompts.

### Explicit Bypass Boundaries (Must Be Stated in UI & README)
- SeekDive v0.1 **only** intercepts DSH CUA tools (`cua`, `cua_run_code`) for the taken-over session.
- Non-CUA tools (`read`, `write`, `edit`, `bash`, `pwsh`, terminal, MCP, web, subagents, etc.) are **not** blocked by SeekDive's takeover gate and can still read/modify files or run commands outside CUA. SeekDive is a CUA human-AI handoff coordinator, not a global OS or workspace security boundary.
- Within `cua_run_code`, DSH's PTC runtime controls what values a script passes to `inspect(...)`; SeekDive enforces that a full target-window observation (`getState` with `showDiff !== true`, or `screenshot`) succeeds, its enclosing `tool/result` commits with non-empty non-error content, and a subsequent model `step/start` begins before mutating CUA methods unlock.

## 3. Repository & Environment Baseline

- Use the project root and leave unrelated local shortcuts untouched.
- Run only in an isolated DSH profile and a registered, user-owned Windows workspace with workspace-write and human approval. Leave the default profile unchanged.
- Compatible tooling: Node 24.22.3 and pnpm 10.34.10.

## 4. Technical Design (DSH `0.3.0-rc.3` Contracts)

### 4.1 Version & Capability Compatibility Guard (Fail Closed)
- Target DSH version: `0.3.0-rc.3` (verify installed `@deepseek-ai/dsh` / `@deepseek-ai/dsh-cua` version if resolvable AND verify runtime capabilities: `ctx.tools.guard`, `ctx.agents.get`, `ctx.webServer.register`, `ctx.sessions`, `tools/pre-execute`, `tools/result`, `session/event`, `cua/operation-submit`).
- If version is outside supported range or any required capability is absent:
  - Enter `incompatible` mode (never silently drop handoff protection).
  - Deny controlled CUA calls via any available gate (`ctx.tools.guard` / `tools/pre-execute`) if takeover is active or protection cannot be guaranteed, and surface a clear incompatibility error in SSE/HTTP and `OverlayBar`.

### 4.2 Per-Session Handoff State Machine
Each session (`sessionId`) has an isolated record (LRU cap e.g. 256, never shared across sessions):

```ts
type HandoffPhase =
  | 'active'                  // Normal AI execution (normal DSH ask gate applies)
  | 'taking_over'             // Cancel requested; waiting for quiescence confirmation
  | 'stop_unconfirmed'        // Cancel timed out or quiescence unverified; stays DENIED
  | 'taken_over'              // Confirmed quiescent; human owns target window; CUA DENIED
  | 'resuming_observe'        // Handed back; ONLY read/observe CUA allowed; writes DENIED
  | 'resuming_await_decision' // Target re-observed; writes STILL DENIED until tool/result commits AND new step/start begins
  | 'incompatible'            // Runtime/version mismatch; fail closed
```

Per-session tracked fields:
- `phase: HandoffPhase`
- `handoffEpoch: number` (monotonic counter incremented on every takeover/resume transition)
- `agentStatus: 'idle' | 'running' | 'unknown'` (from `agent/status` and live `ctx.agents.get(sessionId)`)
- `pendingApprovals: Set<string>` (from `session/event` `approval/asked` / `approval/decided`)
- `inFlightCuaOps: number` (incremented on `cua/operation-submit`, decremented when `event.finished` resolves)
- `target?: { appId?: string; appName?: string; windowId?: string }` (updated from `cua/operation-submit` `target` and `event.finished.then(r => r.windowId)` for `activate`/`show`; also captures `windowId` from successful `cua` calls when available)
- `requiredTarget?: { appId?: string; appName?: string; windowId?: string }` (snapshot captured on takeover / handback)
- `observation?: { rootCallId: string; callId: string; method: 'getState' | 'screenshot'; windowId?: string; appId?: string; returnedToModel: boolean; resultSeq?: number }`
- `lastAction?: string` (strictly redacted summary)
- `lastBlocked?: { method: string; phase: HandoffPhase; reason: string; at: number }`
- `stopReason?: string` (diagnostic message when in `stop_unconfirmed`)

### 4.3 CUA Method Classification (`@deepseek-ai/dsh-cua` protocol)
Every nested `cua.*` call inside `cua_run_code` traverses `ctx.tools` as `exec.name === 'cua'` with `exec.arguments = { method, params }`, `exec.rootCallId`, and `exec.agent.id === sessionId`.

- **Read / Discovery / Observation methods** (allowed during `resuming_observe` & `resuming_await_decision`, still subject to normal DSH approval):
  - `getCapabilities`, `listApps`, `findApps`, `getApp`, `listWindows`, `listActions`, `getActionSchema`, `screenshot`, and `getState` **ONLY when `params?.showDiff !== true`**.
  - Note: `getState` with `params?.showDiff === true` is **DENIED** during `resuming_observe` so incremental diffs cannot skip full re-observation after human edits.
- **Controlled Mutating / Focus / Input / Launch methods** (DENIED in `taking_over`, `stop_unconfirmed`, `taken_over`, `resuming_observe`, `resuming_await_decision`, and `incompatible`):
  - `launchApp`, `activate`, `show`, `performAction`, `invoke`, `toggleMouse`, `mouseMove`, `click`, `setValue`, `selectText`, `typeText`, `paste`, `pressKey`, `sendKeyEvent`, `scroll`, `drag`.
- **Fail-closed default**: any unrecognized `cua` method or malformed `arguments` is treated as mutating (DENIED outside `active`).

### 4.4 Blocking Seam, Approval Race & Late-Operation Handling
Use **both** `tools/pre-execute` AND monotonic `ctx.tools.guard()` on Host:
1. **`tools/pre-execute`** (prepended waterfall):
   - If `sessionId` is in `taking_over` | `stop_unconfirmed` | `taken_over` | `incompatible`:
     - Immediately return `{ kind: 'deny', reason }` for `cua_run_code` and `cua` (no approval dialog is spawned).
   - If `sessionId` is in `resuming_observe` | `resuming_await_decision`:
     - Allow `cua_run_code` to pass through to normal `ask` policy (so the model can run an observation script).
     - For `exec.name === 'cua'`: allow read/observation methods (except `getState` with `showDiff: true`) to pass through normal policy; **immediately return `{ kind: 'deny', reason }` for all mutating/focus/input/unknown methods**.
   - In `active`: preserve existing DSH `ask` gating (`{ kind: 'ask', reason: 'SeekDive · ' + exec.name }`, honoring upstream `deny`/`cancel`).
2. **`ctx.tools.guard()`** (monotonic post-approval guard evaluated right before dispatch):
   - Re-checks the exact same phase & method rules synchronously immediately before dispatch.
   - **Why critical**: closes the approval/cancel race window! If an approval was already pending when the user clicked Take Over and resolves late (or races with cancel), `ctx.tools.guard()` monotonically denies execution before the tool body or native CUA client runs.
   - Records `lastBlocked` (method name only, NEVER plaintext text/secrets) and pushes SSE update so the user and logs can verify blocked operations.

### 4.5 Takeover & Quiescence Confirmation (`POST /api/seekdive/takeover`)
1. Authenticate via DSH `peer` (`if (!peer) 403`) and require explicit `sessionId`.
2. Transition session immediately to `taking_over` (blocking new/late CUA calls before cancel settles) and bump `handoffEpoch`.
3. Look up live agent via `ctx.agents.get(sessionId)`:
   - If live agent exists and is running (or status unknown), invoke `agent.cancel({ kind: 'user' })` (which aborts the turn signal, cancelling pending approvals and releasing held CUA inputs, and clears unconsumed queued inbox messages).
   - Remember: `cancel()` returning `accepted: true` is **NOT** quiescence.
4. Wait up to bounded timeout (default `5000ms`, configurable for testing) for ALL quiescence conditions:
   - `agentStatus === 'idle'` (verified via `agent/status` or `agent.whenIdle()`),
   - `pendingApprovals.size === 0`,
   - `inFlightCuaOps === 0`.
5. Outcome:
   - All confirmed before timeout (and `handoffEpoch` unchanged) → transition to `taken_over`, record `requiredTarget` from `target`, push SSE update, return `{ ok: true, phase: 'taken_over', ... }`.
   - Timeout or unconfirmed (e.g., agent stuck running, approval unresolved, or in-flight native op did not settle) → transition to `stop_unconfirmed`, keep CUA strictly DENIED, set clear `stopReason`, push SSE update, return `{ ok: false, phase: 'stop_unconfirmed', stopReason, ... }`.
   - From `stop_unconfirmed`, if quiescence signals later all clear naturally, auto-promote to `taken_over` and notify UI; user may also retry "重新确认停止 / 再次停止" without ever lifting the block.

### 4.6 Hand Back Control, Target Re-Observation & Anti-Bypass Rule
1. User clicks **交还控制权** (only enabled from `taken_over`; disabled in `taking_over` / `stop_unconfirmed` / `incompatible`).
2. UI displays explicit privacy notice before/at handback: *"交还控制权后，SeekDive 会要求模型重新读取目标窗口的当前内容并发送给模型用于后续决策。"*
3. Client calls `POST /api/seekdive/resume` with `{ sessionId }`:
   - Host validates `phase === 'taken_over'`, bumps `handoffEpoch`, transitions to `resuming_observe`, resets `observation = undefined`, snapshots `requiredTarget = target ? { ...target } : undefined`, and returns `{ ok: true, phase: 'resuming_observe', continuationHint, requiredTarget }`.
4. Client immediately submits the continuation prompt via official Session API `session.prompt([{ type: 'text', text }], 'queue')` (including the user's optional follow-up instruction if provided). If `session.prompt` fails or returns `accepted: false`, Client displays an explicit error and keeps `resuming_observe` (writes remain blocked; user can retry or return to `taken_over`).
5. **Re-observation match rule** (on `tools/result` for `exec.name === 'cua'`):
   - Only when `phase === 'resuming_observe'` and `!result.isError`:
   - Method must be `'getState'` (with `params?.showDiff !== true`) or `'screenshot'`.
   - Target match:
     - Read `params.windowId` and resolve `appId` (tracked from `cua/operation-submit` for that call/handle).
     - If `requiredTarget?.windowId` is set: `params.windowId` MUST equal `requiredTarget.windowId` (if the model observes a different window, do NOT satisfy re-observation; keep writes blocked!).
     - Else if `requiredTarget?.appId` is set: observed `appId` MUST match `requiredTarget.appId` AND a concrete `windowId` should be present (or app-level `getState` for that `appId` if provider omitted `windowId`).
     - Else (no prior CUA target existed before takeover): require concrete `params.windowId` (and bind `target` to it).
   - On match: transition `resuming_observe` → `resuming_await_decision` and record:
     - `observation = { rootCallId: String(exec.rootCallId), callId: String(exec.callId), method, windowId, appId, returnedToModel: false }`.
   - **Anti-bypass enforcement**:
     - While in `resuming_await_decision`, ALL mutating/focus/input CUA methods remain **DENIED**! Specifically, if the SAME `cua_run_code` script attempts `typeText`/`click`/etc. right after `getAccessibilityTree()` (`exec.rootCallId === observation.rootCallId`), it is DENIED with explicit reason telling the model to finish the observation turn so the refreshed state enters the next model decision step.
6. **Model re-decision unlock** (on `session/event`):
   - Step A: When `event.type === 'tool/result'` commits for `toolCallId === observation.rootCallId` (or `observation.callId` for direct `cua`), verify `!event.data.message.isError` and non-empty message content; set `observation.returnedToModel = true` and `observation.resultSeq = event.seq`.
   - Step B: When `event.type === 'step/start'` commits with `event.seq > observation.resultSeq` AND `observation.returnedToModel === true` (meaning the model has received the fresh observation and begun a new decision step):
     - Transition `resuming_await_decision` → `active`!
     - Normal DSH `ask` approval gating remains active for subsequent operations.
   - If the `observation.rootCallId` finishes with `isError: true` or the turn ends (`turn/end`) before a valid observation returned to model: stay in `resuming_observe` (reset `observation = undefined`) so writes stay blocked until a fresh observation succeeds.

### 4.7 HTTP / SSE Endpoints (DSH `webServer`, Peer-Authenticated)
All endpoints require DSH `peer` authentication (`if (!peer) 403`) and valid `session` / `sessionId`:
- `GET /api/seekdive/events?session=<id>` — SSE stream emitting redacted session handoff snapshot (`phase`, `agentStatus`, `pending`, `inFlight`, `target`, `action`, `lastBlocked`, `stopReason`, `compatible`, `compatReason`, `handoffEpoch`).
- `POST /api/seekdive/takeover` — Body `{ sessionId }`; initiates takeover + cancel + quiescence wait.
- `POST /api/seekdive/resume` — Body `{ sessionId }`; transitions `taken_over` → `resuming_observe` and returns target/prompt metadata (client then submits continuation via official `session.prompt`).
- `POST /api/seekdive/cancel-resume` (or re-triggering `/takeover`) — Allows returning safely to `taken_over` if user aborts resumption.

### 4.8 Client `shell.overlay` UX (`OverlayBar.tsx`)
- Keep overlay compact, pointer-events pass-through (`pointerEvents: 'none'` on wrapper, `'auto'` on controls), zero obstruction of 3-column DSH layout.
- Display:
  - Current handoff phase badge (`AI 执行中` / `正在确认停止…` / `停止未确认（已拦截）` / `你已接管` / `待重新观察目标窗口` / `待模型重新决策` / `版本不兼容（已保护）`).
  - Bound target window label (e.g. `目标: 记事本 (windowId 末 4 位)` or `未绑定窗口`).
  - Redacted latest CUA action + pending approval count (`待审批 ×N`) + latest blocked CUA notice when triggered.
  - Primary controls:
    - **接管 (Take Over)** button (available in `active`, `resuming_observe`, `resuming_await_decision`, and retryable from `stop_unconfirmed`).
    - **交还控制权 (Hand Back)** panel (only in `taken_over`):
      - Optional follow-up instruction input (`补充说明（可选）`).
      - Optional voice-to-draft button: ONLY enabled when `ctx.get('remote.speech')?.transcribe` is mounted; clicking records/transcribes into the draft input ONLY and NEVER auto-submits or auto-resumes. When unmounted, show `语音未挂载`.
      - Explicit concise notices: (1) re-observation sends updated window content to the model; (2) takeover only blocks CUA tools (files/terminal/other tools are outside scope).

### 4.9 Redaction & Logging
- Never log, send over SSE, or render in DOM: `typeText`/`paste` `input.text`, arbitrary `cua` argument text payloads, API keys, or `?token=` URLs.
- Keep structured `[SeekDive]` Host console logs for every state transition, cancel/quiescence result, blocked CUA method + phase, re-observation match, `tool/result` commit, `step/start` unlock, and redacted CUA actions.

## 5. Numbered Acceptance Criteria & Required Evidence

- **V1-1 (Initial Real CUA Execution)**: Under preserved `workspace-write` sandbox + human approval in the isolated profile and workspace, AI executes an initial real Windows CUA task on a blank Notepad window (writing initial draft lines without saving), and SeekDive binds the explicit target window (`appName` + `windowId`) and displays redacted live action status.
  - *Evidence*: Host log + SSE/DOM snapshot showing real `cua/operation-submit`/`prepare`, bound target window, and Notepad initial content confirmed.
- **V1-2 (Takeover + Real Blocked Operation)**: User clicks **接管 (Take Over)**; SeekDive confirms quiescence (`taken_over`) and demonstrates at least one real controlled CUA operation blocked during takeover (denied before dispatch, recorded in Host log, SSE, and overlay UI, and NOT executed on Notepad).
  - *Evidence*: Host log showing `taking_over → taken_over`, real denied `cua` / `cua_run_code` call with reason, and SSE/DOM evidence of `taken_over` + blocked indicator.
- **V1-3 (Human Manual Edit)**: During `taken_over`, the user manually modifies the target Notepad window content (clearly distinct human edits).
  - *Evidence*: User confirmation of manual edit performed while session remained in `taken_over` with zero AI writes occurring during the edit window.
- **V1-4 (Hand Back → Genuine Re-Observation → Model Re-Decision Before Write)**: User explicitly clicks **交还控制权** (with optional follow-up instruction); SeekDive enters `resuming_observe`, blocks writes until target window is genuinely re-observed (`getState` with `showDiff !== true` or `screenshot`), enters `resuming_await_decision`, and unlocks writes ONLY after the observation `tool/result` commits AND a subsequent `step/start` begins.
  - *Evidence*: Host log showing ordered sequence: `taken_over → resuming_observe → [getState/screenshot on bound windowId ok] → resuming_await_decision → tool/result committed → step/start → active → write allowed (after human approval)`.
- **V1-5 (Human Edit Preservation & Task Completion)**: After model re-decision and human approval, AI completes the remaining task on the Notepad window while **preserving** the user's manual edits (neither overwriting nor ignoring them).
  - *Evidence*: Verified final Notepad result / model output + user confirmation that human edits were preserved alongside AI's continuation.
- **V1-6 (Redaction & Privacy)**: Throughout the entire run, SeekDive's own Host logs, SSE frames, overlay DOM, and client console contain ZERO plaintext from `typeText`/`paste` (showing `[redacted]`), and UI displays both the re-observation data-transmission notice and the non-CUA bypass boundary notice.
  - *Evidence*: Regex/search check across Host log, captured SSE frames, DOM/console logs confirming 0 plaintext hits + UI snapshot showing notices.
- **V1-7 (Race, Anti-Bypass, Session Isolation & Failure Boundary Verification + Docs)**: Automated/unit verification (targeting the real state machine & DSH hook logic) AND real runtime verification as applicable covering:
  1. Same-script read-then-write bypass attempt inside `cua_run_code` (`getState` followed immediately by `typeText` under same `rootCallId` before `step/start`) → **DENIED**.
  2. `getState({ showDiff: true })` during `resuming_observe` → **DENIED**; observation on wrong `windowId` → does NOT unlock.
  3. Pending approval / late-operation race (operation approved late after takeover started) → monotonically **DENIED** by `ctx.tools.guard()`.
  4. Cancel acceptance without quiescence (timeout) → transitions to `stop_unconfirmed` and keeps CUA **DENIED**.
  5. Cross-session isolation (taking over Session A does NOT block Session B, and vice versa).
  6. Unsupported DSH version / missing hook → fail-closed `incompatible` state, no silent degradation.
  7. Voice-to-draft check: if `remote.speech` is unmounted, UI cleanly shows `语音未挂载`; code/unit check confirms voice transcription only fills draft state and never triggers resume/submit.
  8. Build (`node scripts/build.mjs`), syntax check (`node --check`), `npm pack --dry-run`, and honest `README.md` update covering v0.1 workflow, verified evidence, limitations, and explicit bypass boundaries.
  - *Evidence*: Runnable test script output (all cases passing), build/pack outputs, and updated `README.md`.
