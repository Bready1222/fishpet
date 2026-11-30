import fs from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'

const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,24)
const compact=s=>String(s??'').replace(/\s+/g,' ').trim()
const day=86400000
const platformName={douyin:'抖音',bili:'B站'}
export function relayEvidence(row,owner){
  if(row.forgottenAt||row.who==='bot'||String(row.uid)!==String(owner)||row.chatId!=='private:'+owner)return
  const text=compact(row.text)
  const match=/^([\p{L}\p{N}·]{1,12}?)(?:托我|让我)(?:转告|转达给|捎话给|告诉)你(?:说)?[：:，,]\s*(.+)$/u.exec(text)
    || /^(?:转自|转达自)[：:\s]*([\p{L}\p{N}·]{1,12})[：:]\s*(.+)$/u.exec(text)
  if(!match || /^(?:我|你|他|她|它|有人|对方|朋友|一个人)$/.test(match[1]))return
  const [,name,quote]=match
  const reported=false
  return {key:'relay:'+name,name,reported,origin:'转达',id:String(row.eventId||digest(row.chatId+':'+row.t+':'+text)),at:Number(row.t),text:quote.slice(0,500),via:compact(row.who)||'授权账号',chatId:row.chatId}
}
export function contacts(file,now=Date.now){
  const state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{people:{},pending:{}}
  function save(){
    const temp=file+'.'+randomUUID()+'.tmp'
    try{fs.writeFileSync(temp,JSON.stringify(state));fs.renameSync(temp,file)}finally{fs.rmSync(temp,{force:true})}
  }
  function record(row,direct){
    const key=row.key,active=state.people[key]
    const p=active||state.pending[key]||{name:row.name,origin:row.origin,events:[],seen:[]}
    if(p.seen.includes(row.id))return false
    if(!active && direct)p.events=p.events.filter(x=>x.at>=now()-30*day)
    p.name=row.name;p.events.push(row);p.events.sort((a,b)=>a.at-b.at)
    p.seen=[...p.seen.slice(-255),row.id];if(direct)p.events=p.events.slice(-36)
    const substantive=row.text.replace(/[\s\p{P}\p{S}]/gu,'')
    const deep=substantive.length>=32 && /因为|所以|建议|发现|你觉得|你说|我觉得|之前|为什么|试过|具体|如果|能不能|请问|我的|我也|分享|[？?]/u.test(row.text)
    const recurring=new Set(p.events.map(e=>compact(e.text))).size>=3
    if(active||!direct||deep||recurring){
      state.people[key]=p;delete state.pending[key]
    }else state.pending[key]=p
    return true
  }
  function relay(rows,owner,turns=[]){
    let changed=false
    const eligible=rows.filter(r=>r.chatId==='private:'+owner && (r.who==='bot'||String(r.uid)===String(owner)))
    const byId=new Map(eligible.map(r=>[r.eventId,r])),assigned=new Map()
    const via=eligible.find(r=>r.who!=='bot')?.who||'授权账号'
    for(const t of turns){
      const batch=t.events.map(id=>byId.get(id))
      if(batch.some(r=>!r||r.forgottenAt))continue
      const first=batch[0],key='relay:'+t.name
      const event={id:first.eventId,key,name:t.name,origin:'转达',role:t.role,shared:t.shared,at:first.t,chatId:first.chatId,via,
        sources:t.events,text:batch.map(r=>compact(r.text)).join('\n')}
      for(const r of batch)assigned.set(r.eventId,r===first?event:null)
    }
    let anchor,lastOut=false
    for(const r of eligible){
      if(r.forgottenAt){anchor=null;continue}
      const text=compact(r.text)
      let ev=assigned.has(r.eventId)?assigned.get(r.eventId):relayEvidence(r,owner)
      if(!ev && !assigned.has(r.eventId)){
        const named=text.match(/^(?:帮我(?:跟|向)|请替我(?:跟|向))([\p{L}·]{1,12}?)(?:说|转达)[，,：:]/u)
        const addressed=named&&named[1]
        const follow=anchor && r.t>=anchor.at && r.t-anchor.at<5*60000
        const outgoing=r.who==='bot' && (addressed || (follow && lastOut && /^(?:还有|谢谢你|我还想|也请|替我说)/u.test(text)))
        if(outgoing){
          const name=addressed||anchor.name
          ev={key:'relay:'+name,name,origin:'转达',role:'sent',id:r.eventId||digest(r.chatId+r.t+text),at:r.t,via,text,chatId:r.chatId}
        }
      }
      if(ev){
        ev.role??=ev.reported?'reported':'received'
        const prior=state.people[ev.key]?.events.find(x=>x.id===ev.id)
        if(prior){
          if(!prior.role){prior.role=ev.role;changed=true}
          if(ev.sources && JSON.stringify(prior)!==JSON.stringify({...prior,...ev})){Object.assign(prior,ev);changed=true}
        }
        else if(record(ev,false))changed=true
        anchor=ev;lastOut=ev.role==='sent'
      }else if(!assigned.has(r.eventId) && r.who!=='bot'){anchor=null;lastOut=false}
    }
    if(changed)save()
  }
  function observe(platform,rows){
    if(!Object.hasOwn(platformName,platform))return
    let changed=false
    for(const r of rows){
      const uid=String(r.uid??''),id=String(r.id??''),text=compact(r.text),at=Number(r.at)
      if(!/^[1-9]\d{0,24}$/.test(uid)||!id||!at||at<now()-30*day||at>now()+60000)continue
      const plain=text.replace(/[\p{P}\p{S}\s]/gu,'')
      if(plain.length<4||new Set(plain).size<4||/^(?:哈哈|好看|好棒|不错|加油|谢谢|路过|打卡|支持|真棒|好可爱|太可爱了|表情|赞|的|呀|啊|你|啦|很|真|好|了)+$/u.test(plain))continue
      if(record({key:platform+':'+uid,origin:platformName[platform],id,name:compact(r.name).slice(0,40)||uid,at,text:text.slice(0,300),topic:compact(r.topic).slice(0,90),threadText:compact(r.threadText).slice(0,110)},true))changed=true
    }
    if(changed){
      const entries=Object.entries(state.pending).sort((a,b)=>b[1].events.at(-1).at-a[1].events.at(-1).at)
      state.pending=Object.fromEntries(entries.filter(([,p])=>p.events.at(-1).at>=now()-30*day).slice(0,200))
      save()
    }
  }
  function answer(platform,uid,id,text,current){
    const key=platform+':'+uid,p=state.people[key]
    if(!p||!text)return
    let event=p.events.find(e=>e.id===String(id))
    if(!event && current && current.id===id && String(current.uid)===String(uid) && current.at && current.text){
      event={key,origin:p.origin,id:String(id),name:p.name,at:current.at,text:compact(current.text).slice(0,300),topic:compact(current.topic).slice(0,90),threadText:compact(current.threadText).slice(0,110)}
      if(!record(event,true))return
    }
    if(event && text && !event.answer){event.answer=compact(text).slice(0,300);save()}
  }
  function detail(key){
    const p=state.people[key];if(!p?.events?.length)return null
    const last=p.events.at(-1),source=p.origin==='转达'?'由'+last.via+'通过 QQ 转达':p.origin+'用户，曾直接回复小鱼'
    const person={qq:key,name:p.name,origin:p.origin,text:source,tags:[p.origin],groups:[],isOwner:false,lastActive:last.at,notes:p.events.length}
    const notes=[...p.events].reverse().map(e=>({id:key+'/'+e.id,at:e.at,text:(e.role==='sent'?'小鱼托'+e.via+'带给'+p.name+'的话':e.role==='reflection'?'小鱼对'+p.name+'消息的复述':e.via?(e.reported||e.role==='reported'?e.via+'介绍'+p.name:e.via+'转达'+p.name+'的话'):p.name+'在'+p.origin+'回复')+'：「'+e.text+'」',chatId:e.chatId||p.origin,role:e.role,answer:e.answer,topic:e.topic,threadText:e.threadText,scope:'person',status:e.via?'hearsay':'confirmed'}))
    return {ok:true,person,notes,shortTerm:null,gists:[],styles:[],insights:[],relations:[]}
  }
  function groupRecall(query,previous=''){
    const clean=s=>String(s||'').replace(/\[CQ:at,[^\]]*\]/gu,'')
    return Object.values(state.people).filter(p=>p.origin==='转达' && (clean(query).includes(p.name) ||
      (/^(?:那|所以|嗯|她|姐姐|你们)/u.test(clean(query).trim()) && /她|姐姐|你们/.test(query) && clean(previous).includes(p.name))))
      .map(p=>{
        const facts=[...new Set(p.events.map(e=>e.shared).filter(Boolean))]
        const pair=Array.from({length:Math.max(0,query.length-1)},(_,i)=>query.slice(i,i+2))
        const terms=[...new Set(clean(query).replace(/[的了你我她们是什么那个和吗呀？?\s]/gu,''))]
        const score=t=>pair.reduce((n,w)=>n+Number(t.includes(w))*3,0)+terms.reduce((n,w)=>n+Number(t.includes(w))/Math.max(1,facts.filter(f=>f.includes(w)).length),0)
        const byRelevance=[...facts].sort((a,b)=>score(b)-score(a))
        return byRelevance.filter((t,i,a)=>t&&a.indexOf(t)===i).slice(0,3).join('')
      }).filter(Boolean).join('\n')
  }
  function history(platform,uid,query='',exclude=[],before=Infinity){
    if(!Object.hasOwn(platformName,platform)||!/^\d+$/.test(String(uid)))return ''
    const d=detail(platform+':'+uid)
    if(!d)return ''
    const skip=new Set(exclude.map(id=>platform+':'+uid+'/'+id))
    const words=new Set(Array.from({length:Math.max(0,query.length-1)},(_,i)=>query.slice(i,i+2)))
    const score=n=>[...words].reduce((sum,w)=>sum+Number((n.text+(n.topic||'')).includes(w)),0)
    return d.notes.filter(n=>n.at<=before && !skip.has(n.id)).sort((a,b)=>score(b)-score(a)||b.at-a.at).slice(0,2)
      .map(n=>new Date(n.at).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})+' '+(n.topic?'《'+n.topic+'》':'')+n.text.slice(0,180)+(n.answer?'；小鱼当时回答：'+n.answer:'')+(n.threadText?'（当时所回的上文：'+n.threadText+'）':'')).join('\n')
  }
  function recall(query){
    const platform=/抖音/u.test(query)?'抖音':/B\s*站|哔哩哔哩/iu.test(query)?'B站':''
    const discovery=platform && /认识|谁|哪[个位些]|网友|聊过|回复过/u.test(query)
    return Object.keys(state.people).filter(k=>(query.includes(state.people[k].name)&&(!platform||state.people[k].origin===platform))||(discovery && state.people[k].origin===platform))
      .sort((a,b)=>state.people[b].events.at(-1).at-state.people[a].events.at(-1).at).slice(0,3).map(k=>{
      const d=detail(k)
      const words=Array.from({length:Math.max(0,query.length-1)},(_,i)=>query.slice(i,i+2)).filter(w=>!d.person.name.includes(w))
      const score=n=>words.reduce((s,w)=>s+Number(n.text.includes(w)),0)+Number(n.role==='received')*.5+
        (/你.{0,6}(托|带话|回她|对她说)|你给她/.test(query)&&n.role==='sent'?4:0)+
        (/是谁|谁的姐姐|什么关系|谁起的/.test(query)&&/称呼|起名|关系/.test(n.text)?8:0)
      const hits=d.notes.sort((a,b)=>score(b)-score(a)).slice(0,2)
      return d.person.name+'（'+d.person.text+'）。'+hits.map(n=>{if(n.text.length<=200)return n.text;const pos=n.text.indexOf('：「');const clauses=n.text.slice(pos+2).split(/(?<=[。！？])/u);const rank=t=>words.reduce((s,w)=>s+Number(t.includes(w)),0);clauses.sort((a,b)=>rank(b)-rank(a));return n.text.slice(0,pos)+'（摘录）：「'+clauses[0].replace(/」$/,'').slice(0,165)+'」'}).join(' ')
    }).join('\n')
  }
  return {relay,observe,answer,recall,groupRecall,history,detail,list:()=>Object.keys(state.people).map(k=>detail(k).person)}
}
