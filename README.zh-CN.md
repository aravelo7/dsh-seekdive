# SeekDive Companion 0.1

[English](README.md) · [记事本演示](DEMO.md) · MIT

在 AI 操作桌面时接管，手动修改文档，再让 AI 重新读取原窗口并继续。插件由 DSH Host 和当前主会话的 Web 悬浮条组成。验证环境为 Windows 11、DSH **0.3.0-rc.3** 和单个未保存的记事本窗口。语音、多窗口和其他平台均未验证。

## 记事本实测

在一次 Windows 11 演示中，用户在代理运行且有一项待审批请求时点击「接管」。Host 记录了审批取消，并在代理空闲、操作结束后确认接管。用户手动添加第三行并交还控制权，`getState` 命中原窗口。观察成功并刷新会话后，插件在下一次模型决策时恢复写入权限。经审批的 `setValue` 和随后的读取均成功。用户确认前三行完整保留，第四行回应了手动新增的内容，文档未保存。

## 从源码安装

使用 Node 24.22.3 和 pnpm 10.34.10，在项目根目录打开 PowerShell。请选择**全新的配置名称**。模板命令会覆盖同名配置，只运行一次。首次启动后按 Ctrl+C 停止，再执行插件安装和启动命令。本地链接依赖源码目录，请保留该目录。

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

在隔离配置中设置模型和 Windows CUA，在 DSH 中添加或选择工作区并新建会话。保留人工审批和 `workspace-write`。建议在个人主目录下使用有权设置沙箱权限的文件夹。若出现 `SetNamedSecurityInfoW` 错误 5，请检查目录归属和继承权限。实测用户目录下的工作区可用，原失败对象未定位。保留沙箱设置，可将脱敏诊断提交至 [DSH 官方讨论区](https://github.com/deepseek-ai/deepseek-harness/discussions)。

## 接管和交还

1. 确认悬浮条的应用和窗口 ID 末四位。执行中点「接管」，插件立即拦截后续受控调用并请求取消。已派发的操作仍可能完成。
2. 等待「你已接管」再编辑。此时在线代理须已空闲，审批已结清，受跟踪的工具及原生操作均已结束。若显示「停止未确认」，暂停编辑并点「重新确认停止」。
3. 可填写补充说明，再点「交还控制权」。重新读取的内容会发给模型。只有读到绑定窗口、工具成功返回非空结果、会话刷新成功且进入后续模型步骤，才会恢复写入审批。刷新不能证明模型读取了全文或理解了修改。

## 保护边界

仅拦截本会话的 `cua` 和 `cua_run_code`。文件、终端、MCP、其他工具、代理、会话及应用仍可操作。状态存在内存中，重新加载后丢失。仅在可信单用户环境使用，勿分享登录链接。插件的动作摘要脱敏不覆盖 DSH 对话、审批面板或模型传输内容。

rc.3 的 `USER_ACTIVE` 表示等待输入空档超时，该次动作未派发。可等待用户暂停操作，或继续受支持的后台工作。Windows UI 自动化（UIA）的 `setValue` 是独立的官方后台写入操作，仍经过适用的 DSH 工具审批、应用授权及插件的执行前检查、guard 和执行时复查。系统输入审批和静默期按对应路径生效，并非每个原生动作都会单独弹窗。

**整值替换可能覆盖人工修改。** 插件没有内置差异比较、合并或防覆盖机制。审批前请重新读取并逐行核对完整新值，拒绝过期或缺行的写入。
