// Group speech and the fish's own direct forms of address provide dated evidence.
// Neither a first retained record nor a nickname establishes the date of a relationship.
const day = t => new Date(t + 8*3600000).toISOString().slice(0,10)
const roles = '哥哥|姐姐|弟弟|妹妹|老师|师傅|师父|师兄|师姐|叔叔|阿姨|同学|朋友'
const salutation = new RegExp('^<at:(\\d+)>\\s*([\\p{L}\\p{N}·]{0,10}?(?:'+roles+'))(?=[，,、~～！!？?：:\\s]|$)','u')
const roleSuffix=new RegExp('('+roles+')$','u')
const aboutPeople = /还记得.{1,16}(?:是谁|哥哥|姐姐|老师|师傅)|认识|认了|认的|初见|第一次见|结识|早就.{0,8}(?:叫|见|聊)|什么时候.{0,10}(?:见|叫)|新朋友|(?:什么|啥|怎么).{0,5}称呼|(?:谁是|是谁|开始叫|第一次叫|才叫|新认)/u
const review = /(?:今天|今日|这两天|最近|这几天).{0,12}(?:有什么新|新鲜事|新发现|新进展|发生|做了什么|都干了|认识了谁|有什么收获)/u
const scheduled = /【系统提醒：这是你自己主动想到群里聊聊/u
const dateChange = /(?:今天|今日|刚才|刚刚|现在|刚).{0,16}(?:刚认|新认|才认|认了|认识了|认作|开始叫|改叫|叫我|叫他|改口)|从今天起|以后(?:就)?叫我|刚(?:给你)?介绍|结拜|叫我(?:哥哥|姐姐|师傅|老师)/u
export function relationEvidence(rows, chatId, now) {
  const people=new Map()
  function get(id){
    if(!people.has(id))people.set(id,{id,aliases:new Map(),todayRoles:new Set(),last:0})
    return people.get(id)
  }
  let recentChange=false
  const forgotten=new Set(rows.filter(r=>r.forgottenAt&&r.eventId).map(r=>r.eventId))
  for(const r of rows){
    if(r.chatId!==chatId||r.forgottenAt||forgotten.has(r.eventId)||(r.via&&r.via!=='QQ')||!Number.isSafeInteger(r.t)||r.t<=0||r.t>now)continue
    if(r.uid&&r.who!=='bot'){
      const id=String(r.uid)
      if(!/^\d+$/.test(id))continue
      const p=get(id)
      p.first=Math.min(p.first??Infinity,r.t)
      p.last=Math.max(p.last,r.t)
      if(r.who&&r.t>=(p.namedAt||0)){p.name=String(r.who).replace(/[^\p{L}\p{N}·._-]/gu,'').slice(0,20);p.namedAt=r.t}
      if(day(r.t)===day(now)&&dateChange.test(r.text||''))recentChange=true
    }else if(r.who==='bot'&&!r.uid){
      const match=salutation.exec(String(r.text||'').trim())
      if(!match)continue
      const p=get(match[1]),name=match[2]
      const role=name.match(roleSuffix)[1]
      if(day(r.t)===day(now))p.todayRoles.add(role)
      if(r.t>=(p.addressedAt||0)){p.lastRole=role;p.addressedAt=r.t}
      p.aliases.set(name,Math.min(p.aliases.get(name)??Infinity,r.t))
      p.last=Math.max(p.last,r.t)
    }
  }
  return {people:[...people.values()].filter(p=>p.first),recentChange}
}
function matches(p,q){
  if(q.includes(p.id)||(p.name?.length>=2&&q.includes(p.name)))return true
  return [...p.aliases.keys()].some(name=>q.includes(name)||q.includes(name.match(roleSuffix)[1]))
}
function hint(e,q,broad){
  const people=e.people.filter(p=>broad||matches(p,q)).sort((a,b)=>Number(matches(b,q))-Number(matches(a,q))||b.last-a.last).slice(0,3)
  const facts=people.map(p=>{
    const aliases=[...p.aliases].sort((a,b)=>a[1]-b[1]||b[0].length-a[0].length)
    const requested=aliases.find(([name])=>q.includes(name.match(roleSuffix)[1]))
    const role=requested?.[0].match(roleSuffix)[1]||p.lastRole
    const a=aliases.find(([name])=>name.endsWith(role))
    const label=(p.name||'群成员')+'（QQ '+p.id+'）'
    return label+'在 '+day(p.first)+' 已在群里发过言'+(a?'；'+day(a[1])+' 已有你直接称呼对方「'+a[0]+'」的原话':'')
  })
  return (facts.length?facts.join('。')+'。':'')+'这是留存记录的日期。回顾今天，只把有当日证据的事说成新发生；再次聊天、改称呼和初识分别核对。称呼本身不能证明认亲或初识日期。'
}
// Drop only an unsupported add-on to a first-person proactive recap. Preserve other sentences,
// direct answers, quotes, new dated evidence, and cases with ambiguous accounts.
export function groundedRecap(text,e,now){
  if(e.recentChange)return text
  return text.split('\n').map(line=>{
    if(!/^我[^。！？“”「」"'？?]{0,20}(?:今天|今日)/u.test(line)||/[“”「」"'？?]|(?:如果|假如|要是|另外|另一个|群外|别的群|线下|新来的|正式|结拜|认亲)/u.test(line))return line
    return line.replace(new RegExp('([，,、])(?:还|又|也)(?:新|刚)?(?:认了|认识了|结识了)(?:一?个|一位)('+roles+')(?=[。！!]|$)','gu'),(part,_,role)=>{
      const known=e.people.filter(p=>[...p.aliases.keys()].some(a=>a.endsWith(role)))
      // A new speaker today could be the unnamed person in this sentence.
      if(known.length!==1||!known[0].todayRoles.has(role)||e.people.some(p=>day(p.first)===day(now)))return part
      return [...known[0].aliases].some(([name,at])=>name.endsWith(role)&&day(at)<day(now))?'':part
    })
  }).join('\n')
}
export function installRelationshipTime(api,clock=Date.now){
  function scope(chatId){
    const cfg=api.config(),group=String(api.settings().sharedQqGroup||''),gid='group:'+group
    return cfg.memory?.enabled&&cfg.allow?.groups?.map(String).includes(group)&&(chatId===gid||chatId==='private:'+cfg.ownerQQ)?gid:null
  }
  function history(gid,now){
    const hub=api.core.hub
    const rows=hub.chatLogDays().filter(d=>d<=day(now)).flatMap(d=>hub.chatLogOf(d).filter(r=>r.chatId===gid))
    return relationEvidence(rows,gid,now)
  }
  api.on('prompt',(content,{chat,queryText='',senderId='',prevText=''})=>{
    const gid=scope(chat?.chatId)
    if(!gid)return content
    const proactive=!queryText&&!senderId&&content.some(p=>p.type==='text'&&scheduled.test(p.text))
    const broad=proactive||review.test(queryText)||/认识了谁|新朋友/u.test(queryText)
    if(!broad&&!aboutPeople.test(queryText))return content
    const now=clock(),e=history(gid,now)
    let selection=String(queryText)
    if(!e.people.some(p=>matches(p,selection))){
      if(/(?:认识|记得|认得)我|我(?:们)?(?:是|跟你|和你|什么时候)/u.test(selection))selection+=' '+senderId
      else if(/[他她那]/u.test(selection))selection+=' '+String(prevText).slice(-200)
    }
    const identified=e.people.some(p=>matches(p,selection))
    // Without a resolved name, give bounded, separately attributed evidence instead of picking the sender.
    return [{type:'text',text:'群内交往时间凭据（北京时间）：'+hint(e,selection,broad||!identified)},...content]
  })
  api.on('reply',(text,{chatId,userText=''})=>{
    const gid=scope(chatId)
    if(gid!==chatId||!gid||!scheduled.test(userText)||!/(?:还|又|也)(?:新|刚)?(?:认了|认识了|结识了)/u.test(text))return text
    const now=clock()
    return groundedRecap(text,history(gid,now),now)
  })
}
