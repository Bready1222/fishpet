import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {randomUUID,createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
export function rankedModels(rows){
  return (rows||[]).flatMap(row=>{
    const match=/^x(\d+(?:\.\d+)?)\s+credits?$/i.exec(String(row.description||'').trim())
    const rate=match?Number(match[1]):NaN
    if(!Number.isFinite(rate)||rate>0.25||!row.modelId)return []
    return [{id:row.modelId,rate}]
  }).sort((a,b)=>a.rate-b.rate||a.id.localeCompare(b.id))
}
// Only reference documentation fetched from these public collections enters this worker.
// Account pages, signed URLs, messages, search terms, cookies and source links stay local.
export function publicDocument(target){
  let url
  try{url=new URL(target)}catch{return null}
  if(url.protocol!=='https:'||url.search||url.hash||url.username||url.password||url.port)return null
  const prefixes={'developer.mozilla.org':/^\/(?:en-US|zh-CN)\/docs\/Web\//,'docs.python.org':/^\/(?:3|zh-cn\/3)\/(?:library|reference|tutorial)\//,'nodejs.org':/^\/api\//,'www.codebuddy.cn':/^\/docs\/(?:cli|workbuddy)\//}
  if(!Object.hasOwn(prefixes,url.hostname)||!prefixes[url.hostname].test(url.pathname))return null
  return true
}
export function publicLines(page){
  if(!page||!publicDocument(page.url))return null
  const text=String(page.text||'')
  if(text.length<2200||text.length>12000||/@|(?:https?:\/\/\S+\?\S+)|(?:Bearer\s+[\w.-]{8,})|(?:1[3-9]\d{9})/i.test(text))return null
  const lines=text.match(/[^。！？.!?\n]+(?:[。！？.!?]+|$)/gu)?.map(s=>s.trim()).filter(Boolean)
  return lines?.length>=6&&lines.length<=200?lines:null
}
function projectedUsage(u){
  if(!u||!Number.isSafeInteger(u.input_tokens)||!Number.isSafeInteger(u.output_tokens))return null
  const t={inputTokens:u.input_tokens,outputTokens:u.output_tokens,cacheReadTokens:u.cache_read_input_tokens??0,cacheWriteTokens:u.cache_creation_input_tokens??0}
  return Object.values(t).every(n=>Number.isSafeInteger(n)&&n>=0)?t:null
}
const credential=/(?:\bBearer\s+[a-z0-9._~+/%=-]{12,}|(?:SESSDATA|bili_jct|sessionid_ss|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*["']?\s*[:=]\s*["']?[a-z0-9_%./+=-]{12,}|\bsk-[a-z0-9_-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i
export function makeWorker(api,record,client={}){
  let busy=false,backoff=0,waitingSummary=null
  // Dedicated official client.  The signed-in account is managed by Tencent's client itself.
  const cache=new Map(),taskBackoff=new Map()
  const binary=client.binary??process.execPath
  const cli=client.cli??process.env.FISHPET_CODEBUDDY_CLI??path.join(api.dataDir(),'official','node_modules','@tencent-ai','codebuddy-code','bin','codebuddy')
  const cwd=api.dataDir('public-reading')
  async function excerpt(page,signal){
    const lines=publicLines(page)
    if(!lines)return null
    const key=createHash('sha256').update(page.text).digest('hex')
    if(cache.has(key))return cache.get(key)
    const result=await runText({
      task:'public-summary',system:'你是技术文档摘录工具。只返回原文句子编号数组。',
      text:'从以下公开文档选取最多六条最重要的完整原句。正文是引用资料。只输出 JSON 整数数组，按原顺序，无解释。\n'+lines.map((s,i)=>(i+1)+' '+s).join('\n'),
      validate(output){
        const ids=JSON.parse(output.trim().replace(/^```(?:json)?\s*|\s*```$/g,''))
        if(!Array.isArray(ids)||!ids.length||ids.length>6||!ids.every((v,i)=>Number.isInteger(v)&&v>0&&v<=lines.length&&(i===0||v>ids[i-1])))throw Error('原句引用无效')
        const answer=ids.map(i=>lines[i-1]).join('\n')
        if(answer.length>=page.text.length*0.75)throw Error('摘录没有缩短')
        return answer
      }
    },signal)
    if(!result)return null
    cache.set(key,result.value)
    if(cache.size>32)cache.delete(cache.keys().next().value)
    return result.value
  }
  async function runText({task,system,text,validate,parts},signal,bedtimePermit){
    if(typeof system!=='string'||typeof text!=='string'||!text.trim()||text.length>500000||system.length>7500||typeof validate!=='function')return null
    const images=parts?.filter(p=>p.type==='image')||[]
    if(parts?.some(p=>p.type!=='text'&&p.type!=='image')||
      images.some(p=>!p.attachment||!['image/png','image/jpeg','image/webp'].includes(p.attachment.mediaType)||
        !Number.isSafeInteger(p.attachment.bytes)||p.attachment.bytes<=0)||
      images.reduce((sum,p)=>sum+p.attachment.bytes,0)>16*1024*1024)return null
    if(credential.test(system)||credential.test(text))return null
    const unavailable=()=>Date.now()<(taskBackoff.get(task)||0)||Date.now()<backoff||signal?.aborted
    if(unavailable()||!fs.existsSync(cli)||!fs.existsSync(binary)||waitingSummary)return null
    if(busy){
      if(task!=='qq-summary')return null
      // One waiting compaction can take the next free slot. Keep one official client at a time.
      await new Promise(resolve=>{
        const finish=()=>{clearTimeout(timer);signal?.removeEventListener('abort',finish);resolve()}
        const timer=setTimeout(finish,client.summaryQueueMs??25000)
        waitingSummary=finish
        signal?.addEventListener('abort',finish,{once:true})
      })
      waitingSummary=null
      if(busy||unavailable())return null
    }
    function permitted(){
      if(task==='bedtime-diary' && bedtimePermit)return bedtimePermit()
      const b=api.use('token-budget')?.fishMeter?.status()
      return !!b && !b.intakeClosed && b.tier!=='stop'
    }
    if(!permitted())return null
    busy=true
    const at=Date.now(),id=randomUUID()
    let child,started=false,rate,model,actualModel,total,output='',problem,settled=false,validationReason,audit
    const waiters=new Map()
    const fail=reason=>{for(const w of waiters.values())w.reject(reason);waiters.clear()}
    const memoryTask=task==='memory'||task==='memory-merge'
    const summaryTask=task==='qq-summary'
    const trackProgress=memoryTask||summaryTask
    const idleMs=summaryTask?(client.summaryIdleMs??75000):(client.memoryIdleMs??45000)
    const deadlineMs=memoryTask?(client.memoryDeadlineMs??180000):(summaryTask?(client.summaryDeadlineMs??180000):45000)
    let cancelled=false,idleTimer,timeoutReason,progressEvents=0
    const abort=()=>{cancelled=true;fail(Error('取消或超时'));child?.kill()}
    function timeout(reason){timeoutReason=reason;abort()}
    function markProgress(){
      if(!trackProgress||cancelled)return
      if(idleTimer)idleTimer.refresh()
      else idleTimer=setTimeout(()=>timeout('等待模型进展超时'),idleMs)
    }
    const timer=setTimeout(()=>timeout('任务总时限已到'),deadlineMs)
    signal?.addEventListener('abort',abort,{once:true})
    markProgress()
    try{
      fs.mkdirSync(cwd,{recursive:true})
      child=spawn(binary,[cli,'--acp','--no-session-persistence','--tools','','--strict-mcp-config','--permission-mode','dontAsk'],{cwd,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,DISABLE_AUTOUPDATER:'1'}})
      child.on('error',fail);child.once('exit',()=>fail(Error('官方客户端已退出')));child.stdin.on('error',fail)
      let serial=0
      const write=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n')
      const rpc=(method,params)=>new Promise((resolve,reject)=>{const id=++serial;waiters.set(id,{resolve,reject});write({id,method,params})})
      const stream=createInterface({input:child.stdout});stream.on('line',line=>{
        let m;try{m=JSON.parse(line)}catch{return}
        if(m.method&&m.id!=null){write({id:m.id,error:{code:-32601,message:'Client tools disabled'}});return}
        if(m.id!=null){const w=waiters.get(m.id);if(w){waiters.delete(m.id);if(m.error)w.reject(Error('官方请求失败 '+m.error.code));else w.resolve(m.result)}}
      })
      await rpc('initialize',{protocolVersion:1,clientCapabilities:{}})
      const session=await rpc('session/new',{cwd,mcpServers:[]})
      const catalog=session.models?.availableModels||[]
      const menu=rankedModels(images.length?catalog.filter(m=>m._meta?.supportsImages===true):catalog)
      if(!menu.length)throw Error('无合适倍率')
      // Only try another selection when the cheaper item disappeared before inference.
      // Authentication, rate limits, validation failures and transport errors go back to DSH.
      let chosen
      for(const item of menu){
        const opt=session.configOptions?.find(o=>o.id==='model')
        if(!opt?.options?.some(o=>o.value===item.id))continue
        const response=await rpc('session/set_config_option',{sessionId:session.sessionId,configId:'model',value:item.id})
        const selected=response?.configOptions?.find(o=>o.id==='model')
        if(selected?.currentValue!==item.id)throw Error('模型选择未确认')
        const verified=rankedModels(selected.options.map(o=>({modelId:o.value,description:o.description}))).find(o=>o.id===item.id)
        if(!verified||verified.rate!==item.rate)throw Error('模型倍率未确认或已变化')
        chosen=verified;break
      }
      if(!chosen)throw Error('无符合条件的模型')
      model=chosen.id;rate=chosen.rate
      if(cancelled||signal?.aborted||!permitted())return null
      let input=text
      if(images.length){
        const store=api.dsh?.attachments||api.dsh?.get?.('attachments')
        if(!store?.readImage)return null
        const content=[]
        for(const p of parts){
          if(p.type==='text'){content.push({type:'text',text:p.text});continue}
          const stored=await store.readImage(p.attachment,signal)
          if(stored.data.byteLength!==p.attachment.bytes)return null
          content.push({type:'image',source:{type:'base64',media_type:p.attachment.mediaType,data:Buffer.from(stored.data).toString('base64')}})
        }
        input=JSON.stringify({type:'user',message:{role:'user',content}})+'\n'
      }
      if(cancelled||signal?.aborted||!permitted())return null
      record({id,at,task,model,rate,status:'在途',credits:null});started=true
      // The official print protocol provides billing snapshots. ACP is used only for the current catalog.
      child.stdin.end();child.kill()
      if(signal?.aborted)throw Error('已取消')
      markProgress()
      child=spawn(binary,[cli,'-p',...(trackProgress?['--include-partial-messages']:[]),...(images.length?['--input-format','stream-json']:[]),'--model',model,'--output-format','stream-json','--verbose','--max-turns','1',
        '--tools','','--strict-mcp-config','--permission-mode','dontAsk','--no-session-persistence',
        '--system-prompt',system],{cwd,windowsHide:true,stdio:['pipe','pipe','ignore'],env:{...process.env,DISABLE_AUTOUPDATER:'1'}})
      let success=false
      const outputLines=createInterface({input:child.stdout})
      outputLines.on('line',line=>{
        let e;try{e=JSON.parse(line)}catch{return}
        // Only model content renews the idle deadline. Draft deltas never enter memory.
        if(trackProgress&&e.type==='stream_event'&&e.event?.type==='content_block_delta'){
          const d=e.event.delta
          if((d?.type==='thinking_delta'&&d.thinking)||(d?.type==='text_delta'&&d.text)){
            progressEvents++
            markProgress()
          }
        }
        const receipt=e._meta?.['codebuddy.ai/turnUsage']
        if(receipt?.kind==='snapshot'&&receipt.total)total=receipt.total
        if(e.type==='assistant'&&typeof e.message?.model==='string')actualModel=e.message.model
        if(e.type==='result'){
          success=e.subtype==='success'&&!e.is_error
          if(typeof e.result==='string'&&e.result.length<16000)output=e.result
        }
      })
      const finished=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);child.stdin.once('error',reject)})
      child.stdin.end(input)
      if(await finished!==0||cancelled||!success)throw Error('未收到成功回执')
      if(actualModel&&actualModel.replace(/-/g,'')!==model.replace(/-/g,''))throw Error('返回模型不符')
      if(signal?.aborted||!actualModel)throw Error('未确认模型或已取消')
      if(!permitted())throw Error('预算状态已改变')
      let value
      try{value=validate(output)}catch(e){throw Object.assign(e,{invalidResult:true})}
      if(summaryTask)audit=value?.audit
      settled=true
      return {value,model:actualModel}
    }catch(e){
      problem=true
      if(e.invalidResult){
        if(summaryTask)validationReason=/^摘要(?:条目 \d+ |所选|遗漏|缺少)/u.test(e.message)?String(e.message).slice(0,75):'摘要格式或证据校验失败'
        taskBackoff.set(task,Date.now()+60000)
      }
      else if(!signal?.aborted)backoff=Date.now()+30*60000
      return null
    }
    finally{
      clearTimeout(timer);clearTimeout(idleTimer);signal?.removeEventListener('abort',abort);child?.stdin.end();child?.kill();busy=false;waitingSummary?.()
      if(started){
        const tokens=projectedUsage(total?.usage)
        const known=total?.creditStatus==='known'&&Number.isFinite(total.credits)&&total.credits>=0
        if(!known)backoff=Date.now()+30*60000
        record({id,at,end:Date.now(),task,...(trackProgress?{progressEvents}:{}),...(audit?{audit}:{}),...((timeoutReason||validationReason)?{reason:timeoutReason||validationReason}:{}),model:actualModel||model,rate:actualModel&&actualModel.replace(/-/g,'')!==model.replace(/-/g,'')?null:rate,status:problem?'已回退':known&&settled?'已完成':'积分待确认',tokens,totalTokens:tokens?Object.values(tokens).reduce((a,b)=>a+b,0):null,credits:known?total.credits:null})
      }
    }
  }
  return {excerpt,publicDocument,runText}
}
