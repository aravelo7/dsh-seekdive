import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { readFileSync } from 'node:fs'
import { apply } from '../lib/index.js'
import { fillDraft } from '../src/client/voice.ts'

const secret = 'SENSITIVE_SENTINEL_2397'
const tick = () => new Promise(resolve => setImmediate(resolve))
const target = { appId:'app', appName:'Notepad', windowId:'W1' }
function harness({missing,flush=async()=>true,install=apply}={}) {
  const hooks = {}, routes = {}, frames = [], logs = []
  const agents = Object.fromEntries(['A','B'].map(id => [id,{id,status:'idle',cancel(){this.cancelled=true;return {accepted:true}},whenIdle:()=>new Promise(()=>{})}]))
  const ctx = {
    get(key){return ctx[key]},
    inject(keys,fn){if(keys.every(k=>ctx[k]))fn(ctx)},
    on(key,cb){ if(key===missing) throw Error(); hooks[key]=cb; return ()=>{} },
    agents:{get:id=>agents[id]}, sessions:{get:id=>agents[id],flush},
    tools:{guard(fn){hooks.guard=fn;return ()=>{}}},
    webServer:{register({path,handler}){routes[path.split('/').pop()]=handler;return ()=>{}}},
    effect(){}
  }
  if(missing==='guard') delete ctx.tools.guard
  if(['agents','sessions','tools'].includes(missing)) delete ctx[missing]
  const old = console.info
  console.info = (...args)=>logs.push(args.join(' '))
  install(ctx,{stopTimeoutMs:12})
  async function api(path,id='A',peer=true){
    const stream=path==='events'
    const req=Object.assign(Readable.from([JSON.stringify({sessionId:id})]),{method:stream?'GET':'POST',url:'/?session='+id,headers:{'content-type':'application/json'}})
    let answer
    const res={writeHead(n){this.code=n;return this},once(){},end(body){answer=body?JSON.parse(body):this.code},write(frame){frames.push(JSON.parse(frame.slice(6)));answer=frames.at(-1)}}
    await routes[path](req,res,peer)
    return answer
  }
  const exec=(method,id='A',params={},root='root')=>({name:method==='script'?'cua_run_code':'cua',agent:agents[id],callId:method==='script'?root:'child',rootCallId:root,arguments:{method,params}})
  const pre=e=>hooks['tools/pre-execute'](e,async()=>({kind:'allow'}))
  const event=(type,seq,data={})=>hooks['session/event'](agents.A,{type,seq,data})
  const commit=(id='root',text='tree',isError=false)=>event('tool/result',10,{message:{toolCallId:id,isError,content:[{type:'text',text}]}})
  async function run(method,t=target,params={},isError=false) {
    const e=exec(method,'A',{appHandle:'app',windowId:t.windowId,...params})
    assert.equal((await pre(e)).kind,'ask')
    assert.equal(hooks.guard(e),undefined)
    await hooks['tools/execute'](e,async()=>{
      await tick()
      hooks['cua/operation-submit']({sessionId:'A',method,target:t,finished:Promise.resolve({})})
      hooks['cua/operation-prepare']({sessionId:'A',method,input:{text:secret}})
    })
    hooks['tools/result'](e,{isError})
  }
  async function resume(){
    await run('typeText',target,{text:secret})
    assert.equal((await api('takeover')).phase,'taken_over')
    assert.equal((await api('resume')).phase,'resuming_observe')
  }
  return {api,pre,exec,event,commit,run,resume,hooks,agents,frames,logs,close(){console.info=old}}
}
function check(name,fn,options){
  test(name,async()=>{const h=harness(options);try{await fn(h)}finally{h.close()}})
}
check('same script denied until root result + successful flush + later step',async({resume,run,api,pre,exec,commit,event})=>{
  await resume()
  await run('getState')
  assert.equal((await api('events')).phase,'resuming_await_decision')
  const write=()=>pre(exec('typeText'))
  assert.equal((await write()).kind,'deny')
  commit('child');event('step/start',9)
  assert.equal((await write()).kind,'deny')
  commit();event('step/start',10);await tick()
  assert.equal((await write()).kind,'deny')
  event('step/start',11)
  assert.equal((await write()).kind,'ask')
})
check('wrong window/app, showDiff, launch-capable getApp, malformed input and unknown denied or ignored',async({resume,run,api,pre,exec,event,commit})=>{
  await resume()
  for(const e of [exec('getState','A',{appHandle:'a',showDiff:true}),exec('getApp','A',{selector:'test'}),exec('getState'),exec('other'),exec('click')]) assert.equal((await pre(e)).kind,'deny')
  await run('getState',{...target,windowId:'W2'})
  await run('screenshot',{...target,appId:'other'})
  await run('getState',target,{},true)
  commit();event('step/start',11)
  assert.equal((await api('events')).phase,'resuming_observe')
  await run('screenshot');commit('root','  ');assert.equal((await api('events')).phase,'resuming_observe')
  await run('getState');commit('root','error',true);assert.equal((await api('events')).phase,'resuming_observe')
  await run('getState');event('turn/end',12);assert.equal((await api('events')).phase,'resuming_observe')
})
check('approval race, accepted cancel without idle, timeout, late finish, isolation, stale epoch',async({agents,api,pre,exec,event,hooks})=>{
  const e=exec('paste')
  assert.equal((await pre(e)).kind,'ask')
  agents.A.status='running'
  event('approval/asked',1,{id:'x'})
  const done=Promise.withResolvers()
  hooks['cua/operation-submit']({sessionId:'A',method:'paste',finished:done.promise})
  const pending=api('takeover');await tick()
  assert.ok(agents.A.cancelled)
  assert.match(hooks.guard(e),/SeekDive/)
  assert.equal((await pending).phase,'stop_unconfirmed')
  assert.equal((await pre(exec('script'))).kind,'deny')
  assert.equal((await pre(exec('script','B'))).kind,'ask')
  agents.A.status='idle';hooks['agent/status']({agent:agents.A})
  event('approval/decided',2,{id:'x',outcome:'allowed-once'})
  assert.equal((await api('events')).phase,'stop_unconfirmed')
  done.resolve({});await tick()
  assert.equal((await api('events')).phase,'taken_over')
  assert.equal((await pre(exec('script'))).kind,'deny')
  await api('resume')
  assert.match(hooks.guard(e),/过期/)
})
check('flush rejection keeps writes blocked',async({resume,run,event,commit,api})=>{
  await resume();await run('getState');commit();event('step/start',11);await tick()
  assert.equal((await api('events')).phase,'resuming_observe')
},{flush:async()=>{throw Error()}})
const delayed = Promise.withResolvers()
check('step before flush stays gated, stale approval remains denied even after unlock',async({pre,exec,resume,run,event,commit,api,hooks})=>{
  const stale=exec('typeText')
  assert.equal((await pre(stale)).kind,'ask')
  await resume()
  await run('screenshot')
  commit();event('step/start',11);await tick()
  assert.equal((await api('events')).phase,'resuming_await_decision')
  assert.equal((await pre(exec('click'))).kind,'deny')
  delayed.resolve(true);await tick()
  assert.equal((await api('events')).phase,'active')
  assert.match(hooks.guard(stale),/过期/)
  assert.equal((await pre(exec('click'))).kind,'ask')
},{flush:()=>delayed.promise})
check('cancel-resume invalidates outstanding flush and disallows double resume',async({resume,run,event,commit,api})=>{
  await resume()
  assert.equal((await api('resume')).ok,false)
  await run('getState')
  commit();event('step/start',11)
  assert.equal((await api('cancel-resume')).phase,'taken_over')
  await tick()
  assert.equal((await api('events')).phase,'taken_over')
})
check('peer and live session required, upstream deny retained, logs and SSE redacted',async({api,hooks,exec,run,frames,logs})=>{
  assert.equal(await api('events','A',false),403)
  assert.equal(await api('takeover','missing'),400)
  assert.equal((await api('resume')).ok,false)
  assert.equal((await hooks['tools/pre-execute'](exec('script'),async()=>({kind:'cancel'}))).kind,'cancel')
  await api('events')
  for(const method of ['typeText','paste'])await run(method,target,{text:secret})
  for(const data of [logs,frames]){
    assert.ok(!JSON.stringify(data).includes(secret))
    for(const m of ['typeText','paste'])assert.ok(JSON.stringify(data).includes(m+' [redacted]'))
  }
})
for(const missing of ['agents','sessions','tools','guard','tools/result','cua/operation-submit','session/event','tools/pre-execute']){
  check('incompatible missing '+missing,async({api,pre,exec,hooks})=>{
    assert.equal((await api('events')).phase,'incompatible')
    if(missing!=='tools/pre-execute')assert.equal((await pre(exec('script'))).kind,'deny')
    else assert.ok(hooks.guard(exec('script')))
  },{missing})
}
test('unsupported version fails closed',async()=>{
  const original=readFileSync(new URL('../lib/index.js',import.meta.url),'utf8')
  const changed=original.replaceAll('0.3.0-rc.3','unsupported').replaceAll('import.meta.url',JSON.stringify(new URL('../lib/index.js',import.meta.url).href)).replace('@deepseek-ai/dsh-cua/protocol',import.meta.resolve('@deepseek-ai/dsh-cua/protocol'))
  const {apply:install}=await import('data:text/javascript;base64,'+Buffer.from(changed).toString('base64'))
  const h=harness({install})
  try{assert.match((await h.api('events')).compatReason,/版本/);assert.equal((await h.pre(h.exec('script'))).kind,'deny')}finally{h.close()}
})
test('speech fills draft only, no submission, absent speech has a visible fallback',async()=>{
  let draft=''
  await fillDraft({transcribe:async()=>({ok:true,value:{text:'spoken'}})},'audio',new AbortController().signal,t=>draft=t)
  assert.equal(draft,'spoken')
  assert.doesNotMatch(readFileSync('src/client/voice.ts','utf8'),/prompt\(|resume|fetch\(/)
  assert.match(readFileSync('src/client/OverlayBar.tsx','utf8'),/语音未挂载/)
})
