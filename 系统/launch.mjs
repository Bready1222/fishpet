import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createInterface} from 'node:readline/promises'
import {once} from 'node:events'
import {paths,read,put,identity,newFish,backup,restore} from './state.mjs'
import {prepare} from './prepare.mjs'
import {publish} from './release.mjs'
const sys=path.dirname(fileURLToPath(import.meta.url)),root=path.dirname(sys),p=paths(root)
const port=Number(process.env.FISHPET_PORT || 47954),mode=process.argv[2]||'start'
const registry=path.join(process.env.LOCALAPPDATA||process.env.XDG_STATE_HOME||path.join(os.homedir(),'.local','state'),'Fishpet','active.json')
const cli=path.join(sys,'host','node_modules','@deepseek-ai','dsh','lib','bin.js')
const input=createInterface({input:process.stdin,output:process.stdout})
const ask=prompt=>input.question(prompt)
async function lock(port){
  const srv=net.createServer(s=>s.end())
  srv.listen({host:'127.0.0.1',port,exclusive:true})
  try{await once(srv,'listening');return srv}catch{throw Error('已有大肥鱼进程在运行或本机端口 '+port+' 已占用。请先回到原窗口。')}
}
function bindId(){
  const id=identity(p)
  if(fs.existsSync(registry)){
    const old=read(registry)
    if(old.id!==id)throw Error('本机已登记另一份身份，请使用原鱼生或恢复原鱼备份。登记路径 '+old.root)
    if(path.resolve(old.root)!==root && fs.existsSync(paths(old.root).id) && !fs.existsSync(paths(old.root).handoff))
      throw Error('原目录仍是主存档，请先在原目录执行交接：'+old.root)
  }
  put(registry,{id,root})
  return id
}
async function start(){
  if(!fs.existsSync(p.id)){
    if(fs.existsSync(p.bound))throw Error('检测到原鱼生缺失，请从备份恢复。')
    console.log('首次启动。已有大肥鱼存档时请选择恢复，旧版未编号存档请参阅说明。')
    const choice=(await ask('输入 1 创建第一条鱼，或 2 恢复备份：')).trim()
    if(choice==='2')await restore(p,(await ask('粘贴含 snapshot.json 的备份目录：')).trim().replace(/^"|"$/g,''))
    else if(choice==='1'){
      if(fs.existsSync(registry))throw Error('本机已有大肥鱼身份，请回到原目录或恢复备份。')
      newFish(p)
    }else throw Error('本次启动已取消')
  }
  if(fs.existsSync(p.handoff))throw Error('此目录已经交接。请在接任主机运行。')
  const id=bindId()
  const database=path.join(p.aura,'memory.sqlite')
  const marker=read(p.bound)
  if(marker.hadDatabase && !fs.existsSync(database))throw Error('此前使用的主记忆库缺失，请从备份恢复。')
  if(fs.existsSync(database)){
    const day=new Date().toLocaleDateString('sv-SE')
    if(marker.lastBackupDay!==day){
      console.log('正在保存本日开机前快照…')
      const folder=await backup(p); console.log('今日快照 '+folder)
      put(p.bound,{...marker,hadDatabase:true,lastBackupDay:day})
    }
  }
  prepare(p)
  const workspace=path.join(p.life,'聊天工作区')
  const ff=path.join(sys,'host','node_modules','@ffmpeg-installer','win32-x64','ffmpeg.exe')
  const env={...process.env,DSH_HOME:p.home,AURABOT_DATA_DIR:p.aura,FISH_LIFE:p.life,
    FISH_FFMPEG:fs.existsSync(ff)?ff:'ffmpeg',PATH:[path.dirname(process.execPath),...(fs.existsSync(ff)?[path.dirname(ff)]:[]),process.env.PATH||process.env.Path].join(path.delimiter)}
  for(const key of ['DSH_PROFILE_DIR','DSH_CONFIG_DIR','DSH_STORAGE_DIR','DSH_WORKSPACE','DSH_MAIN_CONFIG'])delete env[key]
  console.log('大肥鱼 '+id+'\n鱼生 '+p.life+'\n运行期间保留此窗口。输入 停止 并回车，或按 Ctrl+C。')
  const child=spawn(process.execPath,[cli,'web','--host','127.0.0.1','--port',String(port),...(process.env.FISH_NO_OPEN==='1'?['--no-open']:[])],{cwd:workspace,env,stdio:['ignore','inherit','inherit']})
  const pidfile=path.join(sys,'.host-pid')
  if(child.pid)put(pidfile,{pid:child.pid})
  const startedAt=Date.now()
  const startupTimeoutMs=8*60_000
  let nextNoticeAt=startedAt+30_000,checking=false
  const health=setInterval(async()=>{
    if(checking)return
    checking=true
    try{
      const res=await fetch('http://127.0.0.1:'+port+'/aurabot/api/modules',{signal:AbortSignal.timeout(2000)})
      const body=await res.json()
      const wanted=['memory','mood','autonomy','douyin','fish-studio','token-budget','local-diary']
      const bad=wanted.filter(id=>!body.list?.some(m=>m.id===id && (m.enabled===false || (m.running && !m.error))))
      if(path.resolve(body.dir)!==path.resolve(p.aura,'modules') || bad.length)throw Error('未就绪：'+bad.join(', '))
      if(fs.existsSync(database))put(p.bound,{...read(p.bound),hadDatabase:true})
      if(!body.list.find(m=>m.id==='memory')?.running)console.warn('主记忆模块已被关闭；请在面板启用以保存和召回经历。')
      console.log('启动自检通过，AuraBot 已连接本存档。')
      clearInterval(health)
    }catch(e){
      const now=Date.now()
      if(now>=nextNoticeAt && now-startedAt<startupTimeoutMs){
        console.log('正在等待本机面板和模块就绪（'+Math.floor((now-startedAt)/1000)+' 秒）…')
        nextNoticeAt=now+30_000
      }
      if(now-startedAt>=startupTimeoutMs){console.error('宿主自检失败：'+e.message);clearInterval(health);child.kill('SIGTERM');process.exitCode=1}
    }finally{checking=false}
  },1000)
  health.unref()
  const stop=()=>child.kill('SIGTERM')
  input.on('line',line=>{if(line.trim()==='停止')stop()})
  process.on('SIGINT',stop);process.on('SIGTERM',stop)
  try{
    const [code,signal]=await once(child,'exit')
    if(code && !signal)throw Error('DSH 退出码 '+code)
  }finally{clearInterval(health);process.off('SIGINT',stop);process.off('SIGTERM',stop);fs.rmSync(pidfile,{force:true})}
}
async function run(){
  const guard=await lock(port+1)
  try{
    const pidfile=path.join(sys,'.host-pid')
    if(fs.existsSync(pidfile)){
      try{process.kill(read(pidfile).pid,0);throw Error('原 DSH 进程仍在运行，请先关闭。')}catch(e){if(e.code!=='ESRCH')throw e}
      fs.unlinkSync(pidfile)
    }
    const probe=await lock(port);await new Promise(resolve=>probe.close(resolve))
    if(mode==='start')return await start()
    if(mode==='restore'){
      const dir=process.argv[3]||(await ask('粘贴备份目录：')).trim().replace(/^"|"$/g,'')
      const manifest=read(path.join(dir,'snapshot.json'))
      if(fs.existsSync(registry) && read(registry).id!==manifest.id)throw Error('备份身份与本机登记的鱼不同')
      console.log('已恢复身份 '+await restore(p,dir));return
    }
    if(mode==='backup'||mode==='handoff'){
      console.log('正在逐文件校验鱼生，请稍候。')
      console.log(await backup(p,mode==='handoff'));return
    }
    if(mode==='publish'){
      if(fs.existsSync(p.handoff))throw Error('请在接任主机投稿')
      bindId();console.log(await publish(p,ask));return
    }
    throw Error('未知操作')
  }finally{guard.close()}
}
try{await run()}catch(e){console.error(e.message);process.exitCode=1}finally{input.close()}
