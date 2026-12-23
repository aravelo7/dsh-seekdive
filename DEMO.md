# Live Notepad demo / 记事本演示

Use the [isolated setup](README.md) with manual approvals. Open one blank untitled Notepad window. Use disposable text. The observation goes to the model.

1. Start a new session and paste this prompt. Review each request and allow only the intended operations once.

   > 仅用 cua_run_code 操作唯一空白无标题记事本，遵守官方 CUA 指引。将 Window 保存在 globalThis.seekWin。先单独写入两行“海边计划”和“上午看海”，结束该次脚本。然后在新的独立调用中读取该窗口，再另一次调用追加“下午散步”。不要保存、切换窗口或使用系统输入。目标不唯一就停止。

2. Once the two lines appear and the overlay shows the bound window, leave the next approval pending. Click **接管** while the agent is running. Wait for **你已接管**. An already idle agent cannot demonstrate cancellation during execution.
3. Append **傍晚放风筝** by hand. Enter this in **补充说明** and click **交还控制权**.

   > 复用 globalThis.seekWin，先单独 inspect(await globalThis.seekWin.getAccessibilityTree()) 并结束脚本。下一步根据最新全文，保留每一行，末尾只追加“已安排：”加上我手动新增的活动。仅用 cua_run_code，不保存，不使用系统输入。原窗口丢失或全文不清就停止。

4. Approve the separate read. Compare the proposed write with the current document, especially for whole-value `setValue`. Reject any loss of text. Verify all three lines remain and the new line mentions flying a kite. Leave the document unsaved.

Expected host sequence:

```text
running → taking_over → cancel requested → idle + approvals cleared + operations finished
→ quiescent / taken_over → resuming_observe → getState (same windowId)
→ resuming_await_decision → tool/result + session flushed → step/start → unlock / active
```
