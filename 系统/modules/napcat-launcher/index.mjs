import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const exec=promisify(execFile)
const helper=new URL('./gateway.ps1',import.meta.url)
async function native(start){
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const {stdout}=await exec(shell,['-NoLogo','-NoProfile','-NonInteractive','-File',fileURLToPath(helper),'-Action',start?'start':'status'],{windowsHide:true,timeout:16000,maxBuffer:65536})
  const status=stdout.trim()
  if(!['running','starting','stopped'].includes(status))throw Error('unexpected process state')
  return status
}
function localRequest(req,write){
  const host=req.headers?.host||'',peer=req.socket?.remoteAddress,origin=req.headers?.origin
  if(!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)||!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer))return false
  return !write||(req.method==='POST'&&/^application\/json\b/i.test(req.headers['content-type']||'')&&
    req.headers['sec-fetch-site']!=='cross-site'&&(!origin||origin==='http://'+host||origin==='https://'+host))
}
export function routes(api,run=native){
  let pending=null
  const connected=()=>api.core.onebot.state==='connected'
  async function handle(req,start){
    if(!localRequest(req,start))return {ok:false,message:'请从本机养鱼面板操作。'}
    if(connected())return {ok:true,state:'connected'}
    if(api.config().gateway!=='onebot')return {ok:false,message:'当前连接方式未选用已有的 OneBot 网关。'}
    try{
      if(start&&!pending)pending=run(true).finally(()=>{pending=null})
      const state=await (pending||run(false))
      return {ok:true,state:connected()?'connected':state}
    }catch{return {ok:false,message:start?'启动失败，请检查本机 NapCat 安装目录和登录窗口。':'无法读取本机 NapCat 状态。'}}
  }
  api.route('/status',req=>handle(req,false))
  api.route('/start',req=>handle(req,true))
}
export default {id:'napcat-launcher',name:'NapCat QQ 网关',version:'1.0.0',api:1,category:'manage',tab:'overview',panel:'panel.js',setup(api){routes(api)}}
