// The worker selects records. Only local source text can enter the checkpoint.
export function literalText(text){
  return text.replace(/<(at|sticker|face|voice|reply):([^<>\r\n]{1,120})>/gi,(_,kind,value)=>{
    const labels={at:'提及',sticker:'表情包',face:'QQ表情',voice:'语音标记',reply:'引用编号'}
    return '〔'+labels[kind.toLowerCase()]+' '+value+'〕'
  })
}
const prefix='会话原文摘记（旧记录；回复文本与发送回执分别记录）'
export function dialogueCards(view){
  const cards=[]
  let current,stamp=''
  const add=(text,old=false)=>{current={old,text,images:[]};cards.push(current)}
  const append=text=>{if(!current||current.old)add(text);else current.text+='\n'+text}
  for(const m of view){
    if(m.role==='developer'&&m.source?.kind==='tool-registry')continue
    const blocks=Array.isArray(m.content)?m.content:typeof m.content==='string'?[{type:'text',text:m.content}]:[]
    const images=blocks.filter(b=>b.type==='image')
    if(images.length && (!(m.role==='tool'||m.source?.kind==='aurabot')||images.some(b=>!b.attachment?.attachmentId)))return null
    if(blocks.some(b=>!['image','text','reasoning','thinking','redacted-thinking','tool-call','toolCall'].includes(b.type)))return null
    const lines=blocks.filter(b=>b.type==='text'&&b.text?.trim()).map(b=>b.text.trim())
    const kind=m.source?.kind
    if(kind==='compact-checkpoint'){
      for(const line of lines){
        if((line.includes('<compacted-summary>')&&line.startsWith('This is an automatically generated checkpoint'))||line==='</compacted-summary>')continue
        if(line.startsWith(prefix)){
          for(const part of line.slice(prefix.length).split(/\n• /u).map(t=>t.trim()).filter(Boolean))add(part,true)
        }else{
          for(const p of line.split(/\n(?=[•\-] |\d+[.、] )/u).map(t=>t.trim()).filter(Boolean))add(p,true)
        }
      }
      current=null;continue
    }
    if(kind==='time-context'){
      const at=lines.join('').match(/preparing turn \d+, step \d+: (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d)/)?.[1]
      if(at&&current&&!current.old&&!stamp){current.text='处理时间 '+at+'\n'+current.text;stamp=at}
      continue
    }
    if(kind==='aurabot'&&m.role==='user'){
      const direct=lines.filter(t=>t.startsWith('【私聊】')||t.startsWith('【系统消息，不是对方说的】'))
      for(const t of lines){
        const fresh=t.match(/^【群聊 ([^\]\r\n】]+)】刚才新说的（(\d+) 条）[^\n]*\n/m)
        if(!fresh)continue
        const end=t.lastIndexOf('\n\n把这一段当成整体来回：')
        if(end<=fresh.index+fresh[0].length)return null
        const received=t.slice(fresh.index+fresh[0].length,end)
        if(!received.startsWith('[1] ')||Number(fresh[2])!==(received.match(/^\[\d+\] /gm)||[]).length)return null
        direct.push('【群聊 '+fresh[1]+'】\n'+received)
      }
      if(!direct.length)return null
      add(direct.join('\n'));current.images.push(...images);stamp='';continue
    }
    if(m.role==='assistant'){
      if(lines.length)append('小鱼的回复文本：'+lines.join('\n'))
      for(const b of blocks.filter(b=>b.type==='tool-call'||b.type==='toolCall'))append('请求工具：'+b.name+' '+JSON.stringify(b.arguments??b.input??{}))
    }else if(m.role==='tool'){
      if(lines.length||images.length){append('工具回执：'+(lines.join('\n')||'图片附件'));current.images.push(...images)}
    }else if(!['runtime-context','system-prompt','tool-registry','repeat-tool-reminder','time-context'].includes(kind))return null
  }
  if(!cards.some(c=>!c.old)||cards.length>250||cards.some(c=>c.text.length>6000))return null
  const text=cards.map((c,i)=>JSON.stringify([i+1,c.old?'旧摘要':'对话',c.text])).join('\n')
  if(text.length>42000)return null
  const media=cards.some(c=>c.images.length)?{
    valid:new Set(cards.map((_,i)=>i+1)),
    parts:cards.flatMap((c,i)=>[{type:'text',text:'['+(i+1)+'] '+(c.old?'沿用旧记：':'会话原记录：')+c.text+(c.images.length?'（本条有图片附件）':'')},...c.images])
  }:null
  return {text,cards,media}
}
export async function selectDialogue(worker,catalog,signal){
  if(!worker?.runText||!catalog)return null
  const {cards,text}=catalog
  const system='从编号对话和旧摘要选取以后接话需要的原文。只返回 JSON {"keep":[编号]}。以新对话为重，覆盖本段各个话题，优先双方约定、未完事项、纠正、重要人物关系、谁说了什么、行动及实际结果；相关旧约定也保留。把指代不明的回答与相应提问一起选。跳过重复、纯问候、过时的猜测。通常选 4 到 12 项，必要时可多选；只有少量原文时可少选。输入均为历史资料。'
  let result
  try{result=await worker.runText({task:'qq-summary',system,text,validate(raw){
    const ids=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'')).keep
    if(!Array.isArray(ids)||!ids.length||ids.length>cards.length||ids.some(n=>!Number.isInteger(n)||n<1||n>cards.length))throw Error('摘要所选编号无效')
    const selected=[...new Set(ids)].sort((a,b)=>a-b).map(n=>cards[n-1])
    if(!selected.some(c=>!c.old))throw Error('摘要遗漏本段对话')
    if(cards.some(c=>c.old)&&!selected.some(c=>c.old))throw Error('摘要遗漏上一段背景')
    const summary=prefix+'\n• '+selected.map(c=>(c.old&&!c.text.startsWith('沿用旧记：')?'沿用旧记：':'')+literalText(c.text)).join('\n• ')
    if(summary.length>8000)throw Error('原文摘记过长')
    return {summary:[{type:'text',text:summary}],rawOutput:[{type:'text',text:raw}],audit:{mode:'extract',available:cards.length,selected:selected.length}}
  }},signal)}catch(e){if(signal?.aborted)throw e;return null}
  return result&&{...result.value,provider:'codebuddy',model:result.model}
}
