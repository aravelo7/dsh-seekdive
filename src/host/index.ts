import { AsyncLocalStorage } from 'node:async_hooks'
import { createRequire } from 'node:module'
import type { Context } from '@deepseek-ai/cordis'
import type { ServerResponse } from 'node:http'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-cua'

export const name = 'seekdive-companion'
export const inject = []
const version = '0.3.0-rc.3'
const protocol = await import('@deepseek-ai/dsh-cua/protocol').catch(() => undefined)
const read = new Set(['getCapabilities','listApps','findApps','listWindows','listActions','getActionSchema','screenshot','getState'])
const known = new Set([...read,'getApp','launchApp','activate','show','performAction','invoke','toggleMouse','mouseMove','click','setValue','selectText','typeText','paste','pressKey','sendKeyEvent','scroll','drag'])
const methodName = (m: unknown) => typeof m === 'string' && known.has(m) ? m : 'unknown'
const controlled = (e: ToolExecution) => e.name === 'cua' || e.name === 'cua_run_code'
type Target = { appId?: string, appName?: string, windowId?: string }
type Phase = 'active'|'taking_over'|'stop_unconfirmed'|'taken_over'|'resuming_observe'|'resuming_await_decision'|'incompatible'
type Observation = Target & { rootCallId: string, callId: string, method: string, resultSeq?: number, step?: number, returnedToModel: boolean }
type State = {
  id: string, phase: Phase, handoffEpoch: number, pending: Set<string>, inFlight: number,
  target?: Target, requiredTarget?: Target, observation?: Observation, action?: string,
  lastBlocked?: { method: string, phase: Phase, reason: string, at: number },
  stopReason?: string, wake?: () => void, executions: number
}
function runtimeError() {
  if (!protocol?.SystemInputRequest?.safeParse) return '缺少 CUA 协议'
  for (const base of [import.meta.url, process.argv[1]].filter(Boolean)) {
    const require = createRequire(base)
    for (const pkg of ['dsh','dsh-cua','dsh-tools']) {
      try {
        if (require('@deepseek-ai/' + pkg + '/package.json').version !== version) return '版本不兼容 · 需要 DSH ' + version
      } catch { if (base === import.meta.url) return '无法核验 DSH 版本' }
    }
  }
}
function request(e: ToolExecution) {
  if (e.name !== 'cua') return
  const result = protocol?.SystemInputRequest.safeParse(e.arguments)
  if (result?.success) return result.data
}
function contentOk(message: any) {
  return message && !message.isError && Array.isArray(message.content) &&
    message.content.some((b: any) => b?.type === 'text' ? typeof b.text === 'string' && !!b.text.trim()
      : b?.type === 'image' && !!(b.data || b.source || b.url))
}

export function apply(ctx: Context, config: { policy?: string, stopTimeoutMs?: number } = {}) {
  let error = runtimeError()
  let guardReady = false
  let routesReady = false
  function checkServices() {
    const sessions = ctx.get('sessions')
    if (!error && (!guardReady || !routesReady || !ctx.get('agents')?.get || !sessions?.get || !sessions?.flush))
      incompatible('缺少 DSH 服务或门控尚未就绪')
  }
  const states = new Map<string, State>()
  const peers = new Map<ServerResponse, string>()
  const calls = new WeakMap<ToolExecution, { state: State, epoch: number, target?: Target, method?: string }>()
  // rc.3 submit has no callId. Carry the execution through the native async chain.
  const current = new AsyncLocalStorage<ToolExecution>()
  const agent = (s: State) => ctx.get('agents')?.get?.(s.id)
  const status = (s: State) => agent(s)?.status ?? 'unknown'
  function state(id: string): State {
    let s = states.get(id)
    if (!s) {
      if (states.size >= 256) {
        const victim = [...states.values()].find(v => v.phase === 'active' && !v.pending.size && !v.inFlight &&
          !v.executions && !ctx.get('sessions')?.get?.(v.id) && ![...peers.values()].includes(v.id))
        if (victim) states.delete(victim.id)
        else incompatible('会话容量已满，已暂停 CUA')
      }
      s = { id, phase: error ? 'incompatible' : 'active', handoffEpoch: 0, pending: new Set(), inFlight: 0, executions: 0 }
      if (states.size < 256) states.set(id, s)
    }
    return s
  }
  function snapshot(s: State) {
    return { phase: s.phase, handoffEpoch: s.handoffEpoch, agentStatus: status(s), pending: s.pending.size,
      inFlight: s.inFlight, target: s.requiredTarget ?? s.target, action: s.action, lastBlocked: s.lastBlocked,
      stopReason: s.stopReason, compatible: !error, compatReason: error }
  }
  function send(res: ServerResponse, s: State) {
    if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(snapshot(s)) + '\n\n')
  }
  function publish(s: State, event: string) {
    console.info('[SeekDive]', JSON.stringify({ at: Date.now(), session: s.id, event, ...snapshot(s) }))
    for (const [res,id] of peers) if (id === s.id) send(res,s)
  }
  function incompatible(reason: string) {
    error = reason
    console.error('[SeekDive]', reason)
    for (const s of states.values()) { s.phase = 'incompatible'; s.wake?.(); publish(s,'incompatible') }
  }
  function quiet(s: State) {
    return status(s) === 'idle' && !s.pending.size && !s.inFlight && !s.executions
  }
  function settle(s: State) {
    if ((s.phase === 'taking_over' || s.phase === 'stop_unconfirmed') && quiet(s)) {
      s.phase = 'taken_over'
      s.stopReason = undefined
      s.requiredTarget = s.target && { ...s.target }
      publish(s,'quiescent')
      s.wake?.()
    }
  }
  async function take(s: State) {
    if (s.phase === 'taking_over' || s.phase === 'taken_over' || error) return
    const epoch = ++s.handoffEpoch
    s.phase = 'taking_over'
    s.observation = undefined
    s.stopReason = undefined
    publish(s,'takeover')
    const live = agent(s)
    if (live && live.status !== 'idle') {
      try {
        live.cancel({ kind: 'user' })
        publish(s,'cancel requested')
        void live.whenIdle().then(() => settle(s), () => {})
      } catch { publish(s,'cancel unconfirmed') }
    }
    settle(s)
    if (s.phase !== 'taking_over') return
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        if (s.handoffEpoch === epoch && s.phase === 'taking_over') {
          settle(s)
          if (s.phase === 'taking_over') {
            s.phase = 'stop_unconfirmed'
            s.stopReason = '尚未确认空闲、审批结清及原生操作结束，请勿编辑'
            publish(s,'timeout')
          }
        }
        resolve()
      }, config.stopTimeoutMs ?? 5000)
      s.wake = () => { clearTimeout(timer); resolve() }
    })
    if (epoch === s.handoffEpoch) s.wake = undefined
  }
  function deny(e: ToolExecution, stage: string) {
    if (!controlled(e)) return
    checkServices()
    const id = e.agent?.id
    if (!id) return 'SeekDive · 缺少会话'
    const s = state(id)
    const call = calls.get(e)
    const m = e.name === 'cua_run_code' ? e.name : methodName((e.arguments as any)?.method)
    const observing = s.phase === 'resuming_observe' || s.phase === 'resuming_await_decision'
    const op = observing && request(e)
    const stale = !call || call.state !== s || call.epoch !== s.handoffEpoch
    if (!error && !stale && config.policy !== 'deny' && (s.phase === 'active' ||
      observing && (m === 'cua_run_code' || op && read.has(op.method) &&
        !(op.method === 'getState' && op.params.showDiff)))) return
    const reason = 'SeekDive · ' + (error || (stale ? '审批已过期' : observing
      ? '仅可复用已有窗口对象完整观察。请 inspect 结果并结束脚本，等待下一决策步骤'
      : 'CUA 已拦截 · ' + s.phase))
    s.lastBlocked = { method: m, phase: s.phase, reason, at: Date.now() }
    publish(s,stage + ' denied')
    return reason
  }
  function unlock(s: State, o: Observation) {
    if (s.phase === 'resuming_await_decision' && s.observation === o && o.returnedToModel &&
        o.resultSeq !== undefined && o.step !== undefined && o.step > o.resultSeq) {
      s.phase = 'active'
      s.requiredTarget = undefined
      publish(s,'unlock step/start ' + o.step)
    }
  }
  function reset(s: State) {
    s.observation = undefined
    s.phase = 'resuming_observe'
    publish(s,'observation invalid')
  }
  function hook(event: string, listener: (...args: any[]) => any, prepend = false) {
    try {
      if (typeof ctx.on(event as any, listener, { prepend }) !== 'function') incompatible('无法注册 ' + event)
    } catch { incompatible('缺少 ' + event) }
  }
  hook('tools/pre-execute', async (e: ToolExecution,next) => {
    if (!controlled(e)) return next()
    if (e.agent?.id) {
      const s = state(e.agent.id)
      calls.set(e,{ state: s, epoch: s.handoffEpoch })
    }
    const reason = deny(e,'pre')
    if (reason) return { kind: 'deny', reason }
    const d = await next()
    if (d.kind === 'deny' || d.kind === 'cancel') return d
    const late = deny(e,'policy')
    return late ? { kind: 'deny', reason: late } : { kind: 'ask', reason: 'SeekDive · ' + e.name }
  },true)
  // A missing dependency must not prevent the independent pre-execute hook from loading.
  ctx.inject(['tools'], scope => {
    try {
      guardReady = typeof scope.tools.guard(e => deny(e,'guard')) === 'function'
      if (!guardReady) incompatible('缺少 tools.guard')
      scope.effect(() => () => { guardReady = false })
    } catch { incompatible('缺少 tools.guard') }
  })
  hook('tools/execute', async (e: ToolExecution,next) => {
    if (!controlled(e)) return next()
    const reason = deny(e,'dispatch')
    if (reason) throw new Error(reason)
    const { state: s } = calls.get(e)!
    s.executions++
    try { return await current.run(e,next) }
    finally { s.executions--; settle(s) }
  },true)
  hook('agent/status', ({agent}) => {
    const s = state(agent.id)
    publish(s,'agent/status')
    settle(s)
  })
  hook('cua/operation-submit', ({sessionId,method,target,finished}) => {
    const s = state(sessionId)
    const m = methodName(method)
    const t: Target | undefined = target && { appId: target.appId, appName: target.appName, windowId: target.windowId }
    const e = current.getStore()
    const call = e && calls.get(e)
    if (call?.state === s && e?.name === 'cua') { call.target = t; call.method = m }
    if (t && (s.phase === 'active' || s.phase === 'taking_over') &&
        (t.windowId || !s.target?.windowId || m === 'activate' || m === 'show')) s.target = t
    s.inFlight++
    s.action = action('submit',m)
    publish(s,'cua/operation-submit')
    if (!finished?.then) return incompatible('缺少 CUA finished')
    finished.then((r: Target) => {
      if (t && t === s.target && (m === 'activate' || m === 'show') && r?.windowId) t.windowId = r.windowId
      s.inFlight--
      publish(s,'cua/finished')
      settle(s)
    }, () => incompatible('无法确认原生操作结束'))
  })
  function action(stage: string,m: string) {
    return stage + ' · ' + m + (m === 'typeText' || m === 'paste' ? ' [redacted]' : '')
  }
  hook('cua/operation-prepare', ({sessionId,method}) => {
    const s = state(sessionId)
    s.action = action('prepare',methodName(method))
    publish(s,'cua/operation-prepare')
  })
  hook('tools/result', (e: ToolExecution,r) => {
    const call = calls.get(e)
    if (!call || e.name !== 'cua' || r.isError) return
    const {state:s,target:t} = call
    if (s.phase !== 'resuming_observe' || call.epoch !== s.handoffEpoch || !t || !e.callId || !e.rootCallId) return
    const op = request(e)
    if (!op || op.method !== call.method || !(op.method === 'screenshot' ||
        op.method === 'getState' && !op.params.showDiff)) return
    const required = s.requiredTarget
    if (!op.params.windowId || op.params.windowId !== t.windowId ||
        required?.windowId && required.windowId !== t.windowId || required?.appId && required.appId !== t.appId) {
      publish(s,'target mismatch')
      return
    }
    s.target = t
    s.observation = { ...t, rootCallId: e.rootCallId, callId: e.callId, method: op.method, returnedToModel: false }
    s.phase = 'resuming_await_decision'
    publish(s,'matched ' + op.method)
  })
  hook('session/event', (session,{type,data,seq}) => {
    const s = state(session.id)
    if (type === 'approval/asked' || type === 'approval/decided') {
      if (type === 'approval/asked') s.pending.add(data.id)
      else s.pending.delete(data.id)
      publish(s,type + ' ' + seq + (type === 'approval/decided' ? ' ' + data.outcome : ''))
      settle(s)
    }
    if (type === 'tool/result') publish(s,'tool/result ' + seq + (data.message.isError ? ' error' : ' ok'))
    const o = s.observation
    if (!o || s.phase !== 'resuming_await_decision') return
    if (type === 'tool/result' && data.message.toolCallId === o.rootCallId) {
      if (!contentOk(data.message)) return reset(s)
      o.resultSeq = seq
      publish(s,'observation committed ' + seq)
      void Promise.resolve().then(() => ctx.get('sessions')!.flush(session)).then(ok => {
        if (s.observation !== o || s.phase !== 'resuming_await_decision') return
        if (!ok) return reset(s)
        o.returnedToModel = true
        publish(s,'session flushed ' + seq)
        unlock(s,o)
      }).catch(() => { if (s.observation === o && s.phase === 'resuming_await_decision') reset(s) })
    } else if (type === 'step/start' && o.resultSeq !== undefined && seq > o.resultSeq) {
      o.step = seq
      publish(s,'step/start ' + seq)
      unlock(s,o)
    } else if (type === 'turn/end' && !o.returnedToModel && o.resultSeq === undefined) reset(s)
  })
  ctx.inject(['webServer'], scope => {
    if (!scope.webServer?.register) return incompatible('缺少 webServer.register')
    for (const endpoint of ['events','takeover','resume','cancel-resume']) {
      const dispose = scope.webServer.register({
        kind: 'exact', path: '/api/seekdive/' + endpoint,
        async handler(req,res,peer) {
          const stream = endpoint === 'events'
          if (!peer || req.method !== (stream ? 'GET' : 'POST')) { res.writeHead(403).end(); return }
          checkServices()
          let id: string
          try {
            if (stream) id = new URL(req.url!,'http://localhost').searchParams.get('session')!
            else {
              if (!req.headers['content-type']?.startsWith('application/json')) throw Error()
              let body = ''
              for await (const chunk of req) { body += chunk; if (body.length > 2048) throw Error() }
              id = JSON.parse(body).sessionId
            }
            if (typeof id !== 'string' || !/^[\w.-]{1,160}$/.test(id) ||
                (ctx.get('sessions')?.get && !ctx.get('sessions')!.get(id))) throw Error()
          } catch { res.writeHead(400).end(); return }
          const s = state(id)
          if (stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
            peers.set(res,id)
            res.once('close', () => peers.delete(res))
            send(res,s)
            return
          }
          const resume = endpoint === 'resume'
          let ok = false
          if (!error && resume && s.phase === 'taken_over' && quiet(s)) {
            s.handoffEpoch++
            s.requiredTarget = s.target && { ...s.target }
            s.observation = undefined
            s.phase = 'resuming_observe'
            publish(s,'resume')
            ok = true
          } else if (!error && !resume) {
            await take(s)
            ok = s.phase === 'taken_over'
          }
          res.writeHead(ok ? 200 : 409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
          res.end(JSON.stringify({ ok, ...snapshot(s), requiredTarget: s.requiredTarget,
            continuationHint: ok && resume ? '用户已交还控制权。复用原有窗口对象（不要 getApp），核对目标 windowId ' +
              (s.requiredTarget?.windowId ?? '须明确') + '。先单独 inspect(await 窗口.getAccessibilityTree({showDiff:false})) 或截图并结束脚本。下一步根据新内容保留人工修改，继续原任务。无法复用时停止并说明。' : undefined }))
        }
      })
      scope.effect(() => dispose)
    }
    routesReady = true
    scope.effect(() => () => { routesReady = false; for (const res of peers.keys()) res.end() })
    console.info('[SeekDive]', error ?? 'routes ready ' + version)
  })
  ctx.inject(['tools','agents','sessions','webServer'], () => {
    if (guardReady && routesReady) checkServices()
    console.info('[SeekDive]', error ?? (guardReady && routesReady ? 'host ready ' + version : 'initializing'))
  })
}
