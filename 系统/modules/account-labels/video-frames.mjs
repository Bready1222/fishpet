import {createHash,randomUUID} from 'node:crypto'

export function createFrameReader(api){
  const file=api.dataDir('video-frames.json')
  const store=api.lib('core/store.js')
  const book=store.readJson(file,()=>({rows:[]}))
  const pending=new Map()
  const save=()=>store.writeJson(file,book)
  return async (platform,id,capture,foreground=false)=>{
    if(!(platform==='bili'?/^BV[0-9a-zA-Z]{10}$/.test(id):platform==='douyin' && /^\d{15,22}$/.test(id)))return {ok:false,message:'视频编号无效'}
    const key=platform+':'+id, meter=api.use('token-budget')?.fishMeter
    const available=()=>api.config().enabled && !api.config().dryRun && meter && !meter.rest.interval() && !['unknown','stop'].includes(meter.status().tier)
    const hit=book.rows.find(r=>r.key===key)
    if(!available())return {ok:false,message:'当前预算或运行状态不允许看画面'}
    if(hit)return {ok:true,text:hit.text,seconds:hit.seconds,cached:true}
    if(pending.has(key))return pending.get(key)
    if(pending.size)return {ok:false,message:'另一条视频正在看画面'}
    const autoAllowed=()=>['normal','quiet'].includes(meter.status().tier)
    if(!foreground && !autoAllowed())return {ok:false,message:'这次只读文字资料'}
    const task=(async()=>{
      const cfg=api.config(), helpers=api.lib('core/llm.js'),host=api.dsh
      if(await helpers.canSeeImages(host,cfg)===false)return {ok:false,message:'当前模型不支持图片'}
      const model=helpers.defaultModel(host,cfg)
      if(!model)return {ok:false,message:'视觉模型未配置'}
      const frames=await capture()
      const seen=new Set(),pictures=[]
      for(const f of frames||[]){
        if(!Buffer.isBuffer(f.buf)||f.buf.length<500||f.buf.length>1200000||f.buf[0]!==255||f.buf[1]!==216||!Number.isFinite(f.sec))continue
        const hash=createHash('sha256').update(f.buf).digest('hex')
        if(seen.has(hash))continue
        seen.add(hash);pictures.push(f)
        if(pictures.length===3)break
      }
      if(!pictures.length)return {ok:false,message:'没有取得可核验的视频帧'}
      const llm=host.llm||host.get('llm'),attachments=host.attachments||host.get('attachments')
      const seconds=pictures.map(f=>Number(f.sec.toFixed(1)))
      const content=await attachments.admitPromptContent([{type:'text',text:'按时间排列的截图，秒数 '+seconds.join('、')+'。请用中文简述能确认的主体和不同帧中的可见变化。'},...pictures.map(f=>({type:'image',data:f.buf.toString('base64'),mediaType:'image/jpeg',name:'视频截图'}))])
      const effort=await helpers.pickReasoningEffort(host,model.provider,model.model,'off')
      if(!available() || (!foreground&&!autoAllowed()))return {ok:false,message:'预算已收紧，跳过画面'}
      let text='',usage=null
      for await(const chunk of llm.stream({...model,...(effort?{reasoningEffort:effort}:{}),system:'只描述附图可见内容，最多三句。认不清的字和零件不猜；静态帧无法证实连续动作或声音。',messages:[{role:'user',id:randomUUID(),content,source:{kind:'plugin',plugin:'aurabot'}}],maxTokens:effort==='off'?320:1200})){
        if(chunk.type==='text-delta')text+=chunk.text
        if(chunk.type==='usage')usage=chunk.usage
        if(chunk.type==='finish' && chunk.reason?.kind==='error')throw Error(chunk.reason.failure?.message||'视觉请求失败')
      }
      text=text.trim().slice(0,450)
      if(!text)return {ok:false,message:'未返回可用的画面描述',usage}
      const row={key,at:Date.now(),text,seconds,usage,model:model.model}
      book.rows=[row,...book.rows].slice(0,48);save()
      return {ok:true,text,seconds,usage,cached:false}
    })().catch(e=>({ok:false,message:String(e.message||e).slice(0,160)})).finally(()=>pending.delete(key))
    pending.set(key,task)
    return task
  }
}
