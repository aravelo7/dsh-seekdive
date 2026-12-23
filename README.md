# SeekDive Companion 0.1

[简体中文](README.zh-CN.md) · [Notepad demo](DEMO.md) · MIT

Take over a running computer-use task, edit the document yourself, then ask the agent to continue from the updated window. This Cordis plugin pairs a DSH host with a Web overlay for the current main session. The tested setup is Windows 11, DSH **0.3.0-rc.3** and a single unsaved Notepad window. Voice, multi-window workflows and other platforms are unverified.

## Live Notepad verification

In one Windows 11 run, the user took over while the agent was running with one approval pending. The host logged cancellation of that approval and confirmed takeover once the agent was idle and operations had settled. After the user added a third line and returned control, `getState` matched the original window. The observation succeeded and the session flushed before the next model step unlocked writes. An approved `setValue` and a follow-up read succeeded. The user confirmed that all three lines remained, the fourth acknowledged the edit, and the document stayed unsaved.

## Install from source

Use Node 24.22.3 and pnpm 10.34.10. Start in the project root in PowerShell. Choose a **new** profile name. The template command replaces that profile, so run it only once. Stop the initial server before adding the plugin. Keep the linked checkout in place.

```powershell
pnpm install
pnpm run build
$cli = (Resolve-Path .\node_modules\.bin\dsh.cmd).Path
$bundle = "link:" + ($PWD.Path -replace '\\','/')
$workspace = Join-Path $HOME 'SeekDiveDemo'
New-Item -ItemType Directory -Path $workspace -Force | Out-Null
Set-Location $workspace
& $cli --profile seekdive-demo --from-default-profile web
# Stop the first launch with Ctrl+C before continuing.
& $cli plugin --profile seekdive-demo add $bundle
& $cli --profile seekdive-demo --port 31848
```

Configure a model and Windows CUA in the isolated profile. Select or register the workspace in DSH and start a new session. Keep manual approvals and `workspace-write`. Use a directory under your own home where Windows permits sandbox permission setup. If `SetNamedSecurityInfoW` fails with error 5, check directory ownership and inherited permissions. A user-owned workspace worked in testing, though the failing object was unidentified. Keep the sandbox enabled and report sanitized diagnostics to [DSH Discussions](https://github.com/deepseek-ai/deepseek-harness/discussions).

## Hand off safely

1. Check the overlay’s app and window ID suffix. Click **接管** during execution. SeekDive blocks new covered calls and requests cancellation. Dispatched actions may still finish.
2. Wait for **你已接管** before editing. The live agent must be idle, approvals settled and tracked calls and native operations finished. If stopping is unconfirmed, leave the document alone and use **重新确认停止**.
3. Enter optional guidance and click **交还控制权**. The model receives the new observation. A read of the bound window, a successful nonempty tool result, session flush and a later model step must precede writes. Review the proposed change before approving it. A flush cannot prove the model saw every line or understood the edit.

## Scope and input safety

Only `cua` and `cua_run_code` in this session are gated. Files, shells, MCP, other tools, agents, sessions and applications can still act. State is in memory and disappears on reload. Use a trusted single-user machine. Keep login links private. Redacted action summaries do not cover DSH transcripts, approval dialogs or model traffic.

In rc.3, `USER_ACTIVE` means the input wait expired without dispatch. Wait for quiet or continue with supported background work. Windows UI Automation (UIA) `setValue` is a separate background write. It retains applicable DSH tool approvals, app consent and SeekDive’s pre-execution, guard and execution checks. System-input approval and quiet intervals apply to their respective routes. A separate prompt per native operation is not guaranteed.

**A whole value can be replaced.** SeekDive has no built-in diff, merge or overwrite protection. Re-read the control and compare the entire proposed value with the latest text. Reject stale or incomplete replacements.
