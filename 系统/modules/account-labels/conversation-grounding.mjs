import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const minute=60000, day=24*60*minute
const clock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const stamp = at => clock.format(at)
function age(at,now){
  const mins=Math.max(0,Math.floor((now-at)/minute))
  if(mins<1)return '不到1分钟前'
  if(mins<60)return mins+'分钟前'
  if(mins<1440)return Math.floor(mins/60)+'小时前'
  return Math.floor(mins/1440)+'天'+(Math.floor(mins/60)%24)+'小时前'
}
const asksActivity = s => /(?:最近|这段时间|这几天|这两天|这会儿|今天|刚才|这阵子|有没有|有啥|有什么).{0,24}(?:探[索寻]|[新发]发现|发现|研究|看.{0,5}(?:视频|东西)|刷.{0,5}(?:视频|什么)|新鲜|新东西|新进展|做了什么)|(?:有|有什么|有没有).{0,4}新的.{0,5}(?:吗|么|没)|怎么还是.{1,30}(?:之前|以前|已经)/u.test(s)
const escapeOnly = s => /^(?:[@＠]\d+\s*)?(?:[\\/](?:r[\\/]n|n))[？?!！。.\s]*$/iu.test(s.trim())
const formattingComplaint = s => escapeOnly(s) || /(?:换行|排版|一[大整]段).{0,8}(?:露|没|问题|不对|符号)|(?:怎么|没有|没|不会).{0,5}换行/u.test(s)

// Match broken line boundaries in prose; leave quoted examples, code, URLs and paths alone.
export function repairBreaks(text){
  if(!text.includes('\\n'))return text
  const protectedOrBreak=/\x60{3}[\s\S]*?(?:\x60{3}|$)|\x60[^\x60\n]*\x60|(?:https?:\/\/|[a-z]:[\\/]|\\\\)[^\s，。；！？]+|(?:\\r\\n|\\n)+/giu
  return text.replace(protectedOrBreak,(part,i)=>{
    if(!/^(?:\\r\\n|\\n)+$/.test(part))return part
    const before=text[i-1]||'',after=text.slice(i+part.length)
    if(!/[\p{Script=Han}，。！？；：、呀\d）)]/u.test(before) || !/^[ \t]*(?:[\p{Script=Han}【（①-⑳]|[-*•] |\d+[、.)])/u.test(after))return part
    return '\n'.repeat(Math.min(2,(part.match(/\\n/g)||[]).length))
  })
}

const groupLine=/^(?:\[\d+\] )?(.+?)\((\d+)\)(?:@了你)?：(.+)$/u
export function dateGroupHistory(content,rows,now){
  return content.map(b=>{
    if(b.type!=='text' || !b.text.includes('】之前在聊：\n') || !b.text.includes('】刚才新说的'))return b
    const lines=b.text.split('\n')
    const start=lines.findIndex(l=>/^【群聊 .*】之前在聊：$/.test(l)),end=lines.findIndex(l=>/^【群聊 .*】刚才新说的/.test(l))
    if(start<0 || end<=start)return b
    let cursor=rows.length
    // Bind by sender and exact message, backwards so repeated short replies retain their order.
    for(let i=lines.length-1;i>start;i--){
      const m=groupLine.exec(lines[i])
      if(!m)continue
      let found=-1
      for(let j=cursor-1;j>=0;j--)if(String(rows[j].uid)===m[2] && rows[j].text===m[3]){found=j;break}
      if(found>=0)cursor=found
      if(i<end && (found<0 || now-rows[found].t>=10*minute)){
        lines[i]=(found<0?'〔旧消息，时间未核实〕':'〔'+stamp(rows[found].t)+'，'+age(rows[found].t,now)+'〕')+lines[i]
      }
    }
    return {...b,text:lines.join('\n')}
  })
}
function readJson(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')return fallback;throw e}}
export function installGrounding(api,book){
  const file=api.dataDir('interaction-receipts.json'),base=path.resolve(api.dataDir(),'../..')
  let receipts=readJson(file,[])
  function record(entry){
    book?.recordInteraction?.(entry)
    if(!api.config().enabled || api.config().dryRun)return
    try{
      const next=[...receipts,entry].slice(-160),tmp=file+'.'+randomUUID()+'.tmp'
      try{fs.writeFileSync(tmp,JSON.stringify(next));fs.renameSync(tmp,file)}finally{fs.rmSync(tmp,{force:true})}
      receipts=next
    }catch(e){api.log.warn('保存工具回执失败：'+e.message)}
  }
  function recentRows(id){
    const hub=api.core.hub
    return hub.chatLogDays().slice().sort().slice(-4).flatMap(d=>hub.chatLogOf(d)).filter(r=>r.chatId===id&&!r.forgottenAt&&(!r.via||r.via==='QQ')).sort((a,b)=>a.t-b.t)
  }
  function activities(now,allowed,lastAsk){
    const rows=(api.use('autonomy')?.activity?.()||[]).filter(r=>r.note && ['research','bili','douyin','create','learn','art','write','draw'].includes(r.action))
      .map(r=>({at:r.at,note:r.note}))
    for(const [platform,f] of [['B站','bili.json'],['抖音','douyin.json']]){
      for(const r of readJson(path.join(base,f),{}).history||[])if(r.kind==='watch' && r.title)rows.push({at:r.at,note:platform+'浏览《'+r.title+'》'})
    }
    for(const r of receipts){
      if(!allowed.includes(r.chatId))continue
      if(r.kind==='watch')rows.push({at:r.at,note:'对话中打开'+r.platform+'《'+r.title+'》'+(r.frames?'并核对画面':'读资料')})
      if(r.kind==='search')rows.push({at:r.at,note:(r.chatId.startsWith('group:')?'群聊':'私聊')+'应询搜索「'+r.queries.join('；')+'」，找到可核实来源 '+r.count+' 条'})
    }
    const seen=new Set(),out=[]
    let added=false
    for(const r of rows.filter(r=>Number.isFinite(r.at)&&r.at<=now&&r.at>=now-7*day).sort((a,b)=>b.at-a.at)){
      const note=String(r.note).slice(0,100)
      if(seen.has(note))continue
      seen.add(note)
      if(lastAsk && r.at>lastAsk)added=true
      out.push(stamp(r.at)+'（'+age(r.at,now)+'）'+note)
      if(out.length===4)break
    }
    return (lastAsk?'上次问在'+stamp(lastAsk)+(added?'，此后有新行动。':'，此后没有查到新行动。'):'')+'截至这句提问，最近的行动凭据（北京时间）：'+(out.join('；')||'近七天没有可核实的探索记录')+'。按时间说，尝试未果也算经历；旧话题重看和新发现分开。此刻再搜属于被问之后。'
  }
  api.on('reply/items',(items,{text=''})=>{
    if(!text.includes('\\n'))return items
    // The parser may strip Markdown delimiters. Repair only strings also changed in the original.
    const fixed=repairBreaks(text)
    if(fixed===text)return items
    return items.map(i=>{
      if(i.kind!=='text'&&i.kind!=='voice')return i
      if(typeof i.value!=='string'||!text.includes(i.value)||fixed.includes(i.value))return i
      return {...i,value:repairBreaks(i.value)}
    })
  })
  api.on('prompt',(content,{chat,queryText='',prevText='',senderId}={})=>{
    const cfg=api.config(), group=String(api.settings().sharedQqGroup||''),gid='group:'+group
    const owner=chat.chatId==='private:'+cfg.ownerQQ
    if(!owner && (chat.chatId!==gid || !cfg.allow?.groups?.map(String).includes(group)))return content
    const now=Date.now(),q=String(queryText).trim()
    const needRows=(!owner && content.some(b=>b.text?.includes('】之前在聊：'))) || formattingComplaint(q) || asksActivity(q) || /今[夕昔]是何年|哪年|搜|查/.test(q)
    const rows=needRows?recentRows(chat.chatId):[]
    const hints=[]
    if(!owner)content=dateGroupHistory(content,rows,now)
    if(formattingComplaint(q)){
      const prior=rows.slice(-18).reverse().find(r=>r.who==='bot' && r.text.includes('\\n') && now-r.t<15*minute)
      hints.push(prior?'对方发来的符号有可见字符；你上一段消息确实把换行印成了字，正在指出排版。接住反馈，需要时把原文分行。':'对方发的是可见的符号或排版反馈，结合前一句理解。')
    }
    if(/今[夕昔]是何年|这是哪一年的事|活在哪一年/.test(q)&&!/认真问|真(?:的)?想知道|告诉我.{0,4}(?:年份|日期)/.test(q)){
      const previous=rows.slice(-10).reverse().find(r=>r.who==='bot'&&!r.delivery?.sticker)
      if(previous && now-previous.t<15*minute && /刚才|刚刚|才敢|上次|昨天|以前/.test(previous.text))hints.push('对方在接你上句的时间说法。先核对旧事离现在多久，考虑是在打趣你记岔了。')
    }
    const actualSearch=receipts.findLast(r=>r.kind==='search' && (r.chatId===chat.chatId || owner&&r.chatId===gid) && r.at<=now && now-r.at<2*60*minute)
    if(actualSearch && /搜(?:了|的|啥|什么|到)|查(?:了|的|啥|什么|到)|去搜啥/.test(q))
      hints.push('实际搜索回执 '+stamp(actualSearch.at)+'：'+actualSearch.queries.join('；')+'，返回可核实来源 '+actualSearch.count+' 条。')
    const follow=/^(?:那|你|那你|帮我|再|去|快|就|给我|请|\s)*(?:搜|查|看看)(?:一下|一搜|一查|搜|查|看|一下看)?[呗吧呀啊嘛呢。！？?！\s]*$/u.test(q)
    const context=follow?[...rows.filter(r=>r.uid && r.text!==q && now-r.t>=0 && now-r.t<10*minute).slice(-3).map(r=>r.text),prevText].join(' '):q
    if(/今晚|今天晚上|明晚|明天|还没(?:踢|打|开赛)|赛前|即将/.test(context) && /比赛|球赛|球|对阵|对战|踢|开赛|比分/.test(context) && !/昨天|上一场|上场比赛|踢完|赛后|结束了|终场|正在踢|已开赛/.test(context))
      hints.push('提问时是北京时间'+stamp(now)+'。按所指那场的开球时间分赛前、赛中和赛后。尚未开赛时，问怎么看或让你搜搜，沿着对阵查赛前分析、双方近况；自己的比分预测与已核实的信息分开。')
    if(owner && asksActivity(q)){
      const last=rows.findLast(r=>String(r.uid)===String(cfg.ownerQQ)&&r.t<now && asksActivity(r.text) && !(r.text===q && now-r.t<minute))
      hints.push(activities(now,[chat.chatId,...(cfg.allow?.groups?.map(String).includes(group)?[gid]:[])],last?.t))
    }
    return hints.length?[{type:'text',text:'本轮核对：'+hints.join('\n')},...content]:content
  })
  return {
    noteWatch(chatId,platform,r){if(r?.ok&&r.title)record({kind:'watch',chatId,platform,title:String(r.title).slice(0,100),frames:!!r.visual?.ok,at:Date.now()})},
    noteSearch(chatId,queries,count,source){record({source,kind:'search',chatId,queries:queries.map(s=>String(s).slice(0,100)).slice(0,4),count,at:Date.now()})}
  }
}
