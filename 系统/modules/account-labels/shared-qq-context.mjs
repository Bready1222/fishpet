import fs from 'node:fs'
import path from 'node:path'
import {findRecords, needsRecord} from './record-search.mjs'
import {recallIntent, recallEvidence} from './private-recall.mjs'
import {groupErrand,relatedErrand,roleHint} from './topic-evidence.mjs'

function otherConversation(api, chat) {
  const cfg = api.config()
  const qq = String(cfg.ownerQQ || '')
  const group = String(api.settings().sharedQqGroup || '')
  if (!cfg.memory?.enabled || !/^\d+$/.test(qq) || !/^\d+$/.test(group) ||
      !cfg.allow?.groups?.map(String).includes(group)) return ''
  if (chat?.kind === 'private' && String(chat.userId) === qq && chat.chatId === 'private:'+qq) return 'group:'+group
  if (chat?.kind === 'group' && String(chat.groupId) === group && chat.chatId === 'group:'+group) return 'private:'+qq
  return ''
}

function qqOnly(via) {
  return !via || (Array.isArray(via) ? via : [via]).every(v=>v==='QQ')
}

const segmenter = new Intl.Segmenter('zh', {granularity:'word'})
function keywords(query) {
  return [...new Set([...segmenter.segment(String(query || '').slice(0,500).toLowerCase())]
    .filter(s=>s.isWordLike && (s.segment.length>1 || String(query).trim()===s.segment)).map(s=>s.segment))]
}
function relevance(text, terms) {
  const value = text.toLowerCase()
  return terms.reduce((score, term)=>score + (value.includes(term) ? term.length : 0), 0)
}

function* daysOfSpeech(api, source, dayCache) {
  const hub = api.core.hub
  const liveDays = new Set(hub.chatLogDays())
  const dir = source.startsWith('private:') && process.env.AURABOT_DATA_DIR
    ? path.join(process.env.AURABOT_DATA_DIR,'owner-chat-archive') : ''
  const archives = new Set(dir && fs.existsSync(dir) ? fs.readdirSync(dir)
    .filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).map(n=>n.slice(0,10)) : [])

  const owner = String(api.config().ownerQQ)
  for (const day of [...new Set([...liveDays,...archives])].sort().reverse()) {
    const archived = archives.has(day) ? JSON.parse(fs.readFileSync(path.join(dir,day+'.json'),'utf8')) : []
    if(dayCache && liveDays.has(day) && !dayCache.has(day))dayCache.set(day,hub.chatLogOf(day))
    const rows = [...archived,...(liveDays.has(day) ? (dayCache?.get(day) || hub.chatLogOf(day)) : [])]
    const seen = new Set()
    const forgotten = new Set(rows.filter(r=>r.forgottenAt).map(r=>r.eventId || JSON.stringify([r.t,r.chatId,r.who,r.uid,r.text])))
    const dayHits = []
    for (const r of rows.sort((a,b)=>b.t-a.t)) {
      const key = r.eventId || JSON.stringify([r.t,r.chatId,r.who,r.uid,r.text])
      if (r.chatId!==source || !qqOnly(r.via) || seen.has(key) || forgotten.has(key) || !r.text?.trim()) continue
      const bot = !r.uid && r.who==='bot'
      if (!r.uid && !bot) continue
      if (source.startsWith('private:') && (bot ? !r.eventId?.startsWith('qq-out:') : String(r.uid)!==source.slice(8))) continue
      seen.add(key)
      if (!Number.isSafeInteger(r.t) || r.t<=0) continue
      const uid=String(r.uid || '')
      const identity=bot ? '鱼自己' : uid===owner ? '与鱼私聊的同一位用户' : '另一位群成员'
      dayHits.push({at:r.t,who:bot?'你（鱼）':String(r.who || '群友').slice(0,35),身份:identity,
        ...(uid?{qq:uid}:{}),text:r.text,...(r.delivery?.types?{type:r.delivery.types}:{})})
    }
    yield dayHits
  }
}

function history(api,source,terms,searching,speakers) {
  const recent=[],matches=[]
  for(const rows of daysOfSpeech(api,source)){
    const dayHits=rows.map(r=>({...r,...(r.qq?{也是本轮发言人:speakers.includes(r.qq)}:{}),
      text:r.text.slice(0,searching?700:260),score:relevance(r.text,terms)}))
    for(const r of dayHits)if(recent.length<10)recent.push(r)
    // Keep the reply with the matching utterance so separate exchanges don't become a single quote.
    for (let i=0;i<dayHits.length;i++) if (dayHits[i].score)
      matches.push({hit:dayHits[i], near:dayHits.slice(Math.max(0,i-1),i+2)})
    if ((!searching || !terms.length) && recent.length>=10) break
  }
  const ranked=matches.sort((a,b)=>b.hit.score-a.hit.score || b.hit.at-a.hit.at)
  const context=ranked.slice(0,searching?6:2).flatMap(m=>m.near)
  const chosen=[...new Set(searching && terms.length ? context : [...recent,...context])]
  return chosen.sort((a,b)=>a.at-b.at).map(({score,...row})=>row)
}

function material(api, source, query, searching, speakers) {
  const memory = api.use('memory'), now = Date.now(), terms = keywords(query)
  const valid = m=>m.chatId===source && qqOnly(m.via) && !m.forgottenAt && !m.invalidAt && !m.supersededBy &&
    (!m.validUntil || m.validUntil>now) && (!m.validFrom || m.validFrom<=now) && m.kind!=='seen' && m.text
  const facts = (memory?.list('') || []).filter(valid)
  const gists = (memory?.gists({chatId:source}) || []).filter(valid)
  if(!searching){
    const summary=[...gists].sort((a,b)=>b.at-a.at)[0] || [...facts].sort((a,b)=>relevance(b.text,terms)-relevance(a.text,terms)||b.at-a.at)[0]
    const recent=[]
    for(const day of daysOfSpeech(api,source)){
      for(const row of day){
        recent.push({发言人:row.qq || '鱼自己',称呼:row.who,...(now-row.at>=600000?{原话时间:bj.format(row.at).slice(5,16)}:{}),内容:row.text.slice(0,80)})
        if(recent.length===2)break
      }
      if(recent.length===2)break
    }
    const excerpt=summary?.text.slice(0,180)
    const dated=excerpt&&/今天|刚才|刚刚|昨天|今早|今晚|这一天|新认识/.test(excerpt)
    const recorded=Number(summary?.at)
    const timing=dated?(Number.isFinite(recorded)&&recorded>0?'摘要记录于'+bj.format(recorded).slice(0,10)+'；事件日期以原话为准':'事件日期待核对'):undefined
    return {来源:source,摘要:excerpt,...(timing?{时间说明:timing}:{}),最近接话:recent.reverse()}
  }
  const ranked = [...facts,...gists].map(m=>({m,score:relevance(m.text,terms)}))
    .sort((a,b)=>b.score-a.score || b.m.at-a.m.at)
  return {来源:source,发言:history(api,source,terms,searching,speakers),
    记忆:ranked.filter(r=>!searching || !terms.length || r.score).slice(0,searching?12:8)
      .map(({m})=>({时间:m.saidAt || m.at,内容:m.text.slice(0,320),...(m.status ? {性质:m.status} : {})}))}
}

const bj=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})
function duration(ms){
  let n=Math.floor(Math.abs(ms)/1000)
  return [[86400,'天'],[3600,'小时'],[60,'分'],[1,'秒']].map(([scale,label])=>{
    const amount=Math.floor(n/scale);n%=scale;return amount?amount+label:''
  }).join('') || '0秒'
}
function timeLookup(api,chat,linked,args,turn,now=Date.now()){
  const nowText=bj.format(now)
  if(args.action==='now')return {ok:true,message:'北京时间 '+nowText+' 星期'+'日一二三四五六'[new Date(now+8*3600000).getUTCDay()]}
  const sources=args.scope==='linked'?[linked]:args.scope==='both'?[chat.chatId,linked]:[chat.chatId]
  const all=[]
  const byTimestamp=args.action==='between', previous=args.action==='previous'
  let anchor
  if(turn && (previous || args.action==='find')){
    const lines=turn.text.split('\n').map(s=>s.trim())
    for(const day of daysOfSpeech(api,chat.chatId)){
      anchor=day.find(r=>r.at<=turn.until && turn.ids.includes(r.qq) && (r.text===turn.text || lines.includes(r.text)))
      if(anchor || day.some(r=>r.at<turn.until-5*60_000))break
    }
    if(previous && !anchor && sources.includes(chat.chatId))return {ok:false,message:'无法定位本次提问的起点，请用原话关键词查具体消息。'}
  }
  const query=String(args.query || '').trim().toLowerCase()
  if(!byTimestamp && !previous && (args.action!=='find'||!query))return {ok:false,message:'请提供原话关键词，或选择查上一条发言。'}
  for(const source of sources)for(const day of daysOfSpeech(api,source)){
    for(const r of day){
      if(byTimestamp && r.at!==args.from && r.at!==args.to)continue
      if(!byTimestamp && args.speaker && String(r.qq || 'bot')!==String(args.speaker))continue
      if(anchor && r.at>=anchor.at)continue
      if(!previous && !byTimestamp && !r.text.toLowerCase().includes(query))continue
      all.push({source,...r})
    }
    // Streams are newest first within each conversation.
    if(!byTimestamp && all.filter(r=>r.source===source).length>=6)break
  }
  const brief=r=>({来源:r.source,发言人:r.qq || '鱼自己',称呼:r.who,原文片段:r.text.slice(0,160),北京时间:bj.format(r.at),毫秒:r.at})
  if(byTimestamp){
    const a=all.find(r=>r.at===args.from),b=all.find(r=>r.at===args.to)
    if(!a||!b)return {ok:false,message:'两个时间点都必须来自所选聊天的可查记录。'}
    return {ok:true,message:JSON.stringify({起点:brief(a),终点:brief(b),顺序:b.at>=a.at?'终点在起点之后或同时':'终点早于起点',间隔:duration(b.at-a.at)})}
  }
  const hits=all.sort((a,b)=>b.at-a.at).slice(0,previous?1:6)
  if(!hits.length)return {ok:false,message:'可查的聊天原记录里没有找到对应发言。'}
  return {ok:true,message:JSON.stringify({查询时刻:nowText,结果:hits.map(r=>({...brief(r),距查询时刻:duration(now-r.at),...(anchor?{距本次提问:duration(anchor.at-r.at)}:{})}))})}
}
export function installSharedQqContext(api,oldImpression=()=>'') {
  const turns=new Map()
  const lookbacks=new Map()
  function evidence(chat,linked,question,scope='auto'){
    const inPrivate=chat.kind==='private'
    const groupOnly=inPrivate && (scope==='group' || (scope==='auto' && /(?:在群里|群里|群聊里|群中|群里说|同一个\s*QQ)/i.test(question)))
    const recentPrivate=inPrivate && scope==='auto' && /刚才|刚刚|上一句|上句话|我们刚/.test(question) && !/群|那边/.test(question)
    const sources=groupOnly?[linked]:inPrivate&&scope!=='current'&&!recentPrivate?[chat.chatId,linked]:[chat.chatId]
    const rows=[], dayCache=new Map()
    for(const source of sources){
      const groupId=source.startsWith('group:')?source.slice(6):''
      const place=groupId?'QQ群 '+(api.core.hub.groupNames?.get(groupId)||groupId):'QQ 私聊'
      for(const day of daysOfSpeech(api,source,dayCache)){
        for(const row of day)rows.push({...row,source:place})
      }
    }
    const hits=findRecords(question,rows,{withNeighbors:inPrivate})
    if(recentPrivate && !hits.length)return evidence(chat,linked,question,'group')
    return hits.map(hit=>inPrivate && hit.场合.startsWith('QQ群')
      ? {...hit,与当前私聊者是否同一账号:hit.账号===String(chat.userId)?'是，QQ 号码一致':'否，QQ 号码不同'}:hit)
  }
  function privateEvidence(text,chat,source,sessionId,explicit=false){
    const key=JSON.stringify([sessionId||'',chat.chatId,source]), now=Date.now()
    const previous=lookbacks.get(key)
    const intent=recallIntent(text,previous?.cursor,now) || (explicit?{kind:'topic'}:null)
    if(intent){
      const groupOnly=/在群里|群里|群聊里|群中/.test(text)
      const scope=groupOnly?'group':(intent.kind==='time'?intent.scope||'private':'both')
      const targets=scope==='group'?[source]:scope==='private'?[chat.chatId]:[chat.chatId,source]
      const rows=[],dayCache=new Map()
      for(const target of targets){
        for(const day of daysOfSpeech(api,target,dayCache)){
          for(const row of day)rows.push({...row,source:target===chat.chatId?'私':'群'})
        }
      }
      const latest=rows.filter(r=>r.qq===String(chat.userId)).reduce((n,r)=>Math.max(n,r.at),0)
      const repeat=previous?.q===text && previous.latest===latest && now-previous.at<60000
      const result=repeat?previous.result:recallEvidence(text,intent,rows,now)
      lookbacks.set(key,{q:text,at:now,latest,result,cursor:result.cursor&&{...result.cursor,scope}})
      if(lookbacks.size>64)lookbacks.delete(lookbacks.keys().next().value)
      return result.text
    }else{lookbacks.delete(key)}

  }
  let rosterCache
  async function roster(group) {
    if (rosterCache?.group===group && rosterCache.until>Date.now()) return rosterCache.value
    let value
    try {
      const list=await api.onebot('get_group_member_list',{group_id:Number(group)},{timeoutMs:3500,retries:0})
      if (!Array.isArray(list) || !list.length) throw Error('empty roster')
      value={人数:list.length,成员:list.slice(0,40).map(m=>({qq:String(m.user_id),群名片:String(m.card || m.nickname || '').slice(0,40),
        身份:String(m.user_id)===String(api.config().ownerQQ)?'私聊里的同一个人':String(m.user_id)===String(api.config().botQQ)?'鱼自己':'其他成员'}))}
    } catch { value={状态:'本次未取得群成员名单'} }
    rosterCache={group,value,until:Date.now()+(value.人数?60000:5000)}
    return value
  }
  const participantIds=(chat,ids)=>chat.kind==='private' ? [String(chat.userId)] : [...new Set((ids || []).map(String))]
  api.context(({chat})=>otherConversation(api,chat)
    ? '当前私聊与指定群聊开启了共享。同一 QQ 是同一个人，区分发言者、转述者和被提及的人。按已有近况接话；问旧事时先看本轮原文片段，只有证据不足才用 qq_find_record，传完整问题和引号中的原句。仍查不到就说明。逐字引用以原文为准，冲突时核对后来的纠正。跨聊天查记忆用 qq_shared_recall；查时刻或间隔用 qq_time_lookup。'
    : '')
  api.on('prompt',async(content,{chat,sessionId,queryText,speakers,senderId,directRequester})=>{
    const source=otherConversation(api,chat)
    if (!source) return content
    const ids=participantIds(chat,speakers?.length?speakers:(senderId?[senderId]:[]))
    const text=String(queryText || content.filter(b=>b.type==='text').at(-1)?.text || '').trim()
    const turn={text,ids,until:Date.now()}
    if(sessionId){
      turns.set(String(sessionId).replace(/^session-/,''),turn)
      if(turns.size>100)turns.delete(turns.keys().next().value)
    }
    const records=material(api,source,queryText,false,ids)
    if(queryText){
      const thought=oldImpression(queryText)
      if(thought)records.当时印象=thought
      if(chat.kind==='private' && String(chat.userId)===String(api.config().ownerQQ) && (!senderId || String(senderId)===String(chat.userId))){
        const errand=groupErrand(queryText)
        if(errand)records.委托来源=roleHint(errand)
      }else if(chat.kind==='group'){
        // Match public topic to a real owner utterance, never quote unrelated private history.
        let remaining=64,errand
        for(const day of daysOfSpeech(api,source)){
          const rows=day.filter(r=>r.qq===String(api.config().ownerQQ)).slice(0,remaining)
          errand=relatedErrand(queryText,rows)
          remaining-=rows.length
          if(errand || !remaining)break
        }
        if(errand){
          delete records.摘要
          delete records.最近接话
          records.相关旧委托=roleHint(errand).replace('本次','此前')
        }
      }
    }
    if(chat.kind==='private'){
      const passage=privateEvidence(text,chat,source,sessionId)
      if(passage){
        records.本次提问原文=passage
        if(!passage.startsWith('未找到') && /想不起来|不记得|忘了[吗么吧]/.test(text)){
          records.本轮核对='刚查回了上面的原话。用其中的地点、对方说的话和你当时的回应回答；指代仍有歧义时，先说查回的那件事，再问是不是这一件。'
        }
      }
    }else if(needsRecord(text)){
      const hits=evidence(chat,source,text)
      records.本次提问原文=hits.length?hits:'没有找到对应原文'
    }
    if(/表情|哪[个张幅].{0,4}图|刚[才刚].{0,6}发|怎么发|发的.{0,4}图/.test(text)){
      const visuals=[]
      for(const day of daysOfSpeech(api,chat.chatId)){
        for(const row of day){
          if(row.身份==='鱼自己' && (row.type?.some(t=>['图片','表情包','表情'].includes(t)) || /^\[(图片|表情包·)/.test(row.text))){
            visuals.push({发出时间:bj.format(row.at),回执:row.text.slice(0,200)})
            if(visuals.length===3)break
          }
        }
        if(visuals.length===3)break
      }
      records.本次聊天最近发图回执=visuals
      records.读法='最近的一张排在最前。自动配图由插件选择。只有图片占位时，具体名字未知。'
    }
    records.本轮发言人=ids
    if(directRequester?.uid)records.本轮直接提问人=String(directRequester.uid)
    if(/^(?:请问|你知道|你看[看下])?(?:现在|此刻|北京)?(?:几点(?:钟)?(?:了|啦)?|是什么时间|几月几[日号]|星期几|周几)[啊呀吗呢嘛？?。！!\s]*$/u.test(text)){
      records.应本次提问查时=timeLookup(api,chat,source,{action:'now'},turn).message
    }else if(/(?:多久没(?:找你|和你聊|跟你聊|聊天)|上(?:一)?次(?:找你|跟你聊|和你聊|我找你|我说话)|上条消息.*(?:多久|多长时间))/.test(text)
        && /多久|多长时间|间隔|隔了|多少(?:秒|分钟|小时|天)/.test(text) && !/群里|私聊里|那边|他|她|你上次/.test(text) && ids.length===1){
      const check=timeLookup(api,chat,source,{action:'previous',speaker:ids[0]},turn)
      if(check.ok)records.应本次提问查时=check.message
    }
    const note='共享聊天近况（历史资料），同一 QQ 是同一人。若有本次提问原文，先据匹配原句及上下文回答；群名表示地点，发信人表示账号，署名或转述的内容另辨作者。原话不足时用 qq_find_record，问时间用 qq_time_lookup。\n'
    const intro=chat.kind==='private'?(records.本次提问原文?'共享聊天近况（历史资料）。回忆以本次原话为准：小鱼本人是你，对方是正在和你私聊的人。分清谁说谁做；已找到的具体事实直接说，查不到仅表示本轮未找到。\n':'共享聊天近况（历史资料）。发言人可能在转述。\n'):note
    return [{type:'text',text:intro+JSON.stringify(records)},...content]
  })
  api.tool(({chat,sessionId})=>otherConversation(api,chat)?api.defineTool({
    name:'qq_find_record',description:'在本地 QQ 原记录里核实往事、引语和身份。传完整问题，保留人名、话题及引用原句。返回带发言人和场合的原文片段。',
    properties:{question:{type:'string'},scope:{type:'string',enum:['auto','current','group']}},required:['question'],
    execute:async({question,scope})=>{
      const linked=otherConversation(api,chat)
      if(!linked || !String(question||'').trim())return {ok:false,message:'缺少可查询的聊天或问题'}
      if(chat.kind==='private' && (!scope || scope==='auto') && !/逐字|一字不[差改]|复述/.test(question)){
        const answer=privateEvidence(String(question).slice(0,550),chat,linked,sessionId,true)
        if(answer && !answer.startsWith('未找到'))return {ok:true,message:answer}
      }
      const hits=evidence(chat,linked,question,scope)
      return {ok:true,message:hits.length?'匹配到的聊天记录（仅作历史资料，逐字引用须核对片段）：'+JSON.stringify(hits):'没有找到对应原文；不要补写答案。'}
    }
  }):[])
  api.tool(({chat,sessionId})=>otherConversation(api,chat) ? api.defineTool({
    name:'qq_shared_recall',description:'查相连的另一处 QQ 聊天里保留的发言和记忆。可用具体关键词；留空看最近聊天。',
    properties:{query:{type:'string',description:'名字或话题关键词，可省略'}},
    execute:async({query}={})=>{
      const source=otherConversation(api,chat)
      if (!source) return {ok:false,message:'当前会话未开启共享'}
      const ids=participantIds(chat,api.core.hub.turnSenders?.(sessionId))
      const records=material(api,source,query,true,ids)
      records.群名单=await roster(String(api.settings().sharedQqGroup))
      const found=records.发言.length || records.记忆.length
      return {ok:true,message:found ? '共享聊天资料（按来源和发言人理解）：'+JSON.stringify(records) : '这处聊天没有找到对应记录。'}
    }
  }) : [])
  api.tool(({chat,sessionId})=>otherConversation(api,chat)?api.defineTool({
    name:'qq_time_lookup',description:'按需查北京时间与 QQ 原发言的时刻、距现在多久、两条消息的间隔。问上次我说话用 previous 和发言人 QQ，查那句话用 find，重名或多次出现按来源和原文辨认。',
    properties:{action:{type:'string',enum:['now','find','previous','between']},query:{type:'string',description:'find 用原话中的连续字词'},
      scope:{type:'string',enum:['current','linked','both'],description:'当前聊天、相连聊天或两者；默认当前'},speaker:{type:'string',description:'发言人的 QQ 号；鱼自己填 bot'},
      from:{type:'integer',description:'起点记录的毫秒值'},to:{type:'integer',description:'终点记录的毫秒值'}},required:['action'],
    execute:async args=>{
      const linked=otherConversation(api,chat)
      return linked?timeLookup(api,chat,linked,args,turns.get(String(sessionId).replace(/^session-/,""))):{ok:false,message:'当前会话未开启共享'}
    }
  }):[])

}
