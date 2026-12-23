import { useEffect, useRef, useState } from 'react'
import type { SessionFace } from '@deepseek-ai/dsh-api-session-controller/client'
import type { UseSessions } from '@deepseek-ai/dsh-client-ui-session/client'
import { fillDraft, record, type SpeechSource } from './voice'

type Props = {
  useSessions: UseSessions
  resolveSession: (id: SessionFace['sessionId']) => SessionFace | undefined
  speech: SpeechSource
}
const labels = {
  active: 'AI 执行中', taking_over: '正在确认停止…', stop_unconfirmed: '停止未确认（已拦截）',
  taken_over: '你已接管', resuming_observe: '待重新观察目标窗口', resuming_await_decision: '待模型重新决策',
  incompatible: '版本不兼容（已保护）'
}
type Feed = { phase: keyof typeof labels, pending: number, agentStatus: string, action?: string,
  target?: { appName?: string, windowId?: string }, lastBlocked?: { method: string, phase: keyof typeof labels },
  stopReason?: string, compatReason?: string }
const interactive = { pointerEvents: 'auto' as const, border: '1px solid #8886', borderRadius: 6, padding: '2px 6px' }

export function OverlayBar({ useSessions, resolveSession, speech }: Props) {
  const id = useSessions(s => Object.values(s.byId).find(row => row.retainedBy.mainView)?.id)
  const session = id && resolveSession(id)
  return <div data-seekdive="" style={{ position: 'absolute', top: 6, left: '50%', transform: 'translateX(-50%)',
    width: 'max-content', maxWidth: '94%', background: 'var(--dsw-alias-bg-base, Canvas)', color: 'inherit',
    border: '1px solid #8886', borderRadius: 12, boxShadow: '0 3px 12px #0002', padding: '5px 9px',
    fontSize: 12, pointerEvents: 'none', display: 'flex', alignItems: 'center', gap: '3px 7px', flexWrap: 'wrap' }}>
    <strong>SeekDive</strong>
    {session ? <Controls key={id} session={session} speech={speech}/> : '未选择会话'}
  </div>
}

function Controls({session,speech}: {session: SessionFace, speech: SpeechSource}) {
  const [feed,setFeed] = useState<Feed>()
  const [draft,setDraft] = useState('')
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [mounted,setMounted] = useState(() => typeof speech()?.transcribe === 'function')
  const voice = useRef<AbortController | undefined>(undefined)
  const phase = feed?.phase
  useEffect(() => {
    const stream = new EventSource('/api/seekdive/events?session=' + encodeURIComponent(session.sessionId))
    stream.onmessage = e => setFeed(JSON.parse(e.data))
    stream.onerror = () => setFeed(undefined)
    const timer = setInterval(() => setMounted(typeof speech()?.transcribe === 'function'),2000)
    return () => { stream.close(); clearInterval(timer) }
  },[session,speech])
  useEffect(() => () => voice.current?.abort(),[phase])
  async function dictate() {
    const service = speech()
    if (busy || !service) return
    const controller = voice.current = new AbortController()
    setBusy(true)
    setNotice('录音 6 秒，仅填草稿')
    try {
      const audio = await record(controller.signal)
      await fillDraft(service,audio,controller.signal,text => setDraft(d => d + text))
      setNotice('请核对草稿')
    } catch { setNotice('语音未完成') } finally { setBusy(false) }
  }
  async function change(resume: boolean) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      const res = await fetch('/api/seekdive/' + (resume ? 'resume' : 'takeover'),{
        method:'POST',headers:{ 'Content-Type':'application/json' },body:JSON.stringify({sessionId:session.sessionId})
      })
      const data = await res.json()
      if (!data.ok) { setNotice(data.stopReason || data.compatReason || '操作未受理，请检查会话状态'); return }
      if (resume) {
        const text = data.continuationHint + (draft.trim() ? '\n补充说明：' + draft.trim() : '')
        const result = await session.prompt([{type:'text',text}],'queue')
        if (!result.ok || !result.value.accepted) throw Error()
        setDraft('')
      }
    } catch { setNotice(resume ? '交还或提交未确认，请重新接管后重试' : '接管未确认，请检查连接') }
    finally { setBusy(false) }
  }
  const t = feed?.target
  return <>
    <strong role="status">{!phase ? '事件未连接，无法确认保护' :
      phase === 'active' && feed?.agentStatus === 'idle' ? 'AI 空闲' : labels[phase]}</strong>
    <span>{t?.windowId ? (t.appName || '窗口') + ' · …' + t.windowId.slice(-4) : '未绑定窗口'}</span>
    <span>{feed?.action ?? 'CUA —'}</span>
    <span>待审批 ×{feed?.pending ?? '—'}</span>
    {feed?.lastBlocked && <span>上次拦截 {feed.lastBlocked.method}（{labels[feed.lastBlocked.phase]}）</span>}
    {!mounted && <span>语音未挂载</span>}
    {phase === 'taken_over' ? <>
      <input style={{...interactive,width:145}} aria-label="补充说明（可选）" placeholder="补充说明（可选）"
        disabled={busy} value={draft} onChange={e => setDraft(e.target.value)}/>
      {mounted && <button style={interactive} disabled={busy} onClick={dictate}>语音填草稿</button>}
      <button style={interactive} disabled={busy || feed?.agentStatus !== 'idle'} onClick={() => change(true)}>交还控制权</button>
    </> : phase && phase !== 'incompatible' &&
      <button style={interactive} disabled={busy || phase === 'taking_over'} onClick={() => change(false)}>
        {phase === 'stop_unconfirmed' ? '重新确认停止' : '接管'}</button>}
    <span role="alert">{feed?.compatReason || feed?.stopReason || notice}</span>
    <span style={{flexBasis:'100%'}}>交还后将重新读取目标窗口并将当前内容发送给模型。仅拦截本会话 CUA，文件、终端等其他工具仍可操作。</span>
  </>
}