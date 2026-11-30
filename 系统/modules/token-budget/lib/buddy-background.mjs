const phrase=(value,max=500)=>typeof value==='string'&&value.trim().length>0&&value.length<=max
const list=(v,accept)=>Array.isArray(v)&&v.every(accept)
const strings=v=>list(v,s=>phrase(s))
function jsonOutput(raw){
  return JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''))
}

// Only standalone, text-only jobs with a known output contract can use the worker.
export function backgroundJob(options,kind){
  const msg=options.messages?.[0], s=options.system
  if(options.sessionId||options.tools?.length||options.messages?.length!==1||msg?.role!=='user'||
    msg.source?.kind!=='plugin'||msg.source.plugin!=='aurabot'||typeof s!=='string'||
    !Array.isArray(msg.content)||!msg.content.length)return null
  const visual=/^(请观察实际附图，用两三句中文记录清晰可见的主体|只描述附图可见内容，最多三句)/u.test(s)
  if(msg.content.some(b=>b.type!=='text'&&!(visual&&b.type==='image'&&b.attachment?.attachmentId)))return null
  const text=msg.content.filter(b=>b.type==='text').map(b=>b.text).join('\n')
  let check,plain=false,task=kind
  if(visual){
    if(!msg.content.some(b=>b.type==='image'))return null
    task='visual-observation';plain=true;check=v=>phrase(v,650)&&!/(无法查看|看不到图片|没有附图)/u.test(v)
  }else if(kind==='mood'){
    check=v=>Number.isInteger(v.delta)&&Math.abs(v.delta)<=15&&Number.isFinite(v.confidence)&&v.confidence>=0&&v.confidence<=1&&phrase(v.reason,100)
  }else if(kind==='private-impression'||s.includes('写一张给自己看的人物小档案')){
    plain=true;check=v=>phrase(v,500)&&!/[{}]|^\s*(?:我不能|我无法|抱歉)/u.test(v)
  }else if(s.includes('聊天角色整理长期记忆')){
    const sourceId=id=>!id||typeof id==='string'&&/^\d+$/.test(id)&&text.includes(id)
    check=v=>list(v.facts,f=>phrase(f.text)&&sourceId(f.speaker)&&sourceId(f.about_qq)&&
      (!f.op||['add','update','outdated'].includes(f.op))&&(!f.op||f.op==='add'||text.includes('#'+f.id)))&&
      (!v.relations||list(v.relations,r=>sourceId(r.speaker)&&sourceId(r.subj_qq)&&sourceId(r.obj_qq)&&phrase(r.quote)&&text.includes(r.quote)))&&
      (!v.people||list(v.people,p=>sourceId(p.qq)&&Object.entries(p).every(([k,a])=>k==='qq'||(a&&sourceId(a.speaker)&&phrase(a.quote)&&text.includes(a.quote)))))
  }else if(s.includes('聊天角色从旧档案')){
    check=v=>list(v,f=>phrase(f.text)&&Number.isFinite(f.importance))
  }else if(s.includes('输出一个 JSON 对象 {"insights"')){
    check=v=>strings(v.insights)&&strings(v.style)
  }else if(s.includes('说话方式（口头禅')){
    check=v=>strings(v)&&v.length<=6
  }else if(s.includes('只输出 JSON：{"merges"')){
    task='memory-merge';check=v=>list(v.merges,r=>phrase(r.text)&&Array.isArray(r.ids)&&r.ids.length>=2&&r.ids.every(id=>text.includes('#'+id+' ')))
  }else if(s.includes('概括成 1~2 句「长期印象」')){
    check=v=>phrase(v.text)
  }else if(s.startsWith('你是大肥鱼，私下回顾最近的真实经历')){
    task='self-growth';check=v=>v.action==='keep'||v.action==='revise'&&strings(v.lines)&&v.lines.length<=2&&phrase(v.evidence)&&text.includes(v.evidence)
  }else if(s.startsWith('你在帮一个角色从她的经历里形成「看法」')){
    task='beliefs';check=v=>list(v,x=>phrase(x.text,20)&&phrase(x.topic)&&x.confidence>=0.4&&x.confidence<=0.6)
  }else if(s.startsWith('对下面每一条「个人看法」')){
    task='belief-selection'
    const count=(text.split('\n\n看法：\n').at(-1).match(/^\d+\. /gm)||[]).length
    check=v=>list(v,x=>Number.isInteger(x.i)&&x.i>=1&&x.i<=count&&typeof x.ok==='boolean'&&phrase(x.why))&&count>0&&new Set(v.map(x=>x.i)).size===count
  }else return null
  return {task,system:s,text,parts:msg.content,validate(raw){
    const value=plain?raw.trim():jsonOutput(raw)
    if(!check(value))throw Error('后台任务的返回格式或依据不匹配')
    return plain?value:JSON.stringify(value)
  }}
}
