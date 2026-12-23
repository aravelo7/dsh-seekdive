// Isolated local acceptance launcher. Never persist the CLI login banner or raw stderr.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { homedir } from 'node:os'
import { join } from 'node:path'
const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const profile = process.env.SEEKDIVE_PROFILE || 'seekdive-demo'
const workspace = process.env.SEEKDIVE_WORKSPACE || join(home, 'seekdive-cua-workspace')
const log = process.env.SEEKDIVE_LOG || join(home, 'profiles', profile, 'seekdive-release-demo.log')
const child = spawn(process.execPath,[fileURLToPath(new URL('../node_modules/@deepseek-ai/dsh/lib/bin.js',import.meta.url)),
  '--profile',profile,'--port','31848',...(process.argv.includes('--no-open')?['--no-open']:[])],
  { cwd:workspace,env:{...process.env,DSH_HOME:home},windowsHide:true,stdio:['ignore','pipe','pipe'] })
function save(line) {
  appendFileSync(log,line+'\n')
  console.log(line)
}
save('start '+Date.now()+' pid='+child.pid)
for(const stream of [child.stdout,child.stderr]) {
  createInterface({input:stream}).on('line',raw=>{
    const line=stripVTControlCharacters(raw)
    if (/token[=:]|https?:|bearer |sk-[a-z0-9]{10}/i.test(line)) return
    const at=line.indexOf('[SeekDive]')
    if(at>=0) save(line.slice(at))
    else if(/seekdive-companion/i.test(line) && /error|failed|warn/i.test(line)) save('plugin diagnostic: loading warning or error')
    else if(/EADDRINUSE|SetNamedSecurityInfoW|Win32Error|ERR_MODULE_NOT_FOUND/.test(line)) save('runtime error: '+line.match(/EADDRINUSE|SetNamedSecurityInfoW|Win32Error|ERR_MODULE_NOT_FOUND/)[0])
  })
}
child.on('exit',code=>save('exit '+Date.now()+' code='+code))
