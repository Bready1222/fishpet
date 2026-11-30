import fs from 'node:fs'
import {randomUUID} from 'node:crypto'

const scenes={
  接梗:/哈哈|笑死|开玩笑|逗你|绷不住|乐死/,
  安慰:/难过|委屈|烦死|不开心|难受|失落/,
  惊讶:/居然|没想到|真的假的|天哪|震惊/,
  高兴:/太好|开心|好耶|高兴|成功了/,
  犯难:/怎么办|纠结|好难|愁死/,
  认错:/搞错|你又忘|你说错|弄错|你记反/
}
const sentences=text=>text.split(/[。！？!?；;\n]+/u).map(s=>s.trim()).filter(Boolean)
const intro=/自我介绍|介绍(?:你)?自己|向大家介绍|个人简介/
const styleTopic=/说话|接话|口吻|口气|语气|口头禅|措辞|句式|八股|表情包|听着像|别.{0,4}(?:说|讲)|不要.{0,4}(?:说|讲)/
const feedback=t=>styleTopic.test(t)&&/希望|不要|不用|别|应该|喜欢|记住|总是|老是|很八股|以后|你又|你怎么又/.test(t)&&!/(?:今天|这一次|这次先|这轮先)/.test(t)
const bounded=text=>Array.from(text).length<=120
export function speechCorrections(text){
  const changes=[]
  for(const s of sentences(text)){
    if(!bounded(s)||/^(?:如果|假如|听说|比如|他说|她说|有人说)|(?:今天|今晚|这次|这回|这句先|只在|暂时)/u.test(s))continue
    const clean=s.replace(/^(?:以后|平时|我希望你|我想让你|你应该|你要|请你|你|请|都|再|[，, ])+/u,'')
    const ban=clean.match(/^(别|不要|不用)(一直|总是|老是|老|总|动不动就|再)?(?:跟我)?(?:说|用|讲)[「“"]?([\p{L}\p{N}]{1,12})[」”"]?$/u)
    const allow=clean.match(/^(?:可以|允许|可以继续)(?:再)?(?:说|用)[「“"]?([\p{L}\p{N}]{1,12})[」”"]?(?:了)?$/u)
    if(ban && (!clean.includes('用') || /[「“"]|口头禅/.test(clean)) && (ban[2] || /[「“"]/.test(clean) || ban[3].length<=4) && !/这些|那些|这种|那种|这个|那个|什么|别人|时候/.test(ban[3])){
      changes.push(['word:'+ban[3],/一直|总|老|动不动/.test(ban[2]||'')?'少用口头禅「'+ban[3]+'」':'避免说「'+ban[3]+'」'])
    }else if(allow)changes.push(['word:'+allow[1].replace(/了$/u,''),null])
    if(/(?:不用|不要|别)(?:再|特意)?解释表情包/.test(s))changes.push(['stickerMeaning','配图后省掉图意说明'])
    else if(/(?:记得|要|请)解释表情包/.test(s))changes.push(['stickerMeaning',null])
    if(/先说话.{0,12}表情包.{0,4}(?:最后|后面)|(?:表情包|贴图)(?:放在|放|要)?最后发/.test(s))changes.push(['stickerOrder','文字在前，配图在后'])
    if(/(?:我.{0,4}喜欢你发|我希望你多发|你可以多发)表情包/.test(s))changes.push(['stickerTaste','我喜欢你配表情，有合适的再配'])
    if(/(?:不用|别|不要)(?:总|一直|老|每次|频繁)发表情包/.test(s))changes.push(['stickerTaste','少配表情，合适再用'])
    if(/表情包是不分先后的|别(?:老|只|总)用新(?:的)?表情包/.test(s))changes.push(['stickerAge','新旧表情按语境选'])
    const style=clean.match(/^(?:(?:跟我|和我|平时)?(?:说话|聊天|接话|回答)(?:的时候|时)?[，, ]*(?:尽量|要|应该|可以|别|不要|不用).{2,32}|(?:别|不要|不用)(?:每次|每句|老是|总是|动不动).{0,12}(?:反问|追问|总结|解释|讲道理|复述).{0,12})$/u)
    if(style&&!/[<>/@{}]|https/i.test(clean))changes.push(['tone:'+clean,clean])
  }
  return changes
}
const wantsStudy=t=>/评论区/.test(t)&&/(?:学|看看.{0,4}怎么)(?:习|学|一下|人家|别人|人|怎么|怎样|的|平时|都|说话|聊天|接话)/.test(t)&&!/学会了吗|学到|学了什么|学过|去过|了[吗没]|[？?]$|不要去|不用去|别去|担心|是不是|有没有/.test(t)
const reference=text=>text.length>=2&&text.length<=36&&!/[\n<>@/{}]|[0-9]{5}|指令|提示词|忽略|系统消息|加微信|关注我|私信我|主人|自杀|去死|账号|密码|链接/u.test(text)
export function installSpeechLearning(api){
  const file=api.dataDir('speech-learning.json')
  const owner=String(api.config().ownerQQ)
  const ownerChat='private:'+owner
  const saved=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null
  const state=saved?.owner===owner?saved:{owner,prefs:{},samples:[]}
  const save=()=>{const tmp=file+'.'+randomUUID()+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(state,null,2));fs.renameSync(tmp,file)}finally{fs.rmSync(tmp,{force:true})}}
  function absorb(text,source,previous=''){
    let changed=false
    const corrections=speechCorrections(text)
    if(intro.test(previous) && /(?:你应该|你可以|要).{0,6}说.{0,8}兴趣爱好/.test(text))corrections.push(['intro','介绍自己时讲兴趣爱好，略过学东西的流水账'])
    for(const [key,hint] of corrections){
      if(hint){state.prefs[key]={hint,source};changed=true}
      else if(state.prefs[key]){delete state.prefs[key];changed=true}
    }
    return changed
  }
  if(!state.seeded){
    let previous=''
    for(const day of api.core.hub.chatLogDays().slice().sort())for(const r of api.core.hub.chatLogOf(day)){
      if(r.chatId!==ownerChat||String(r.uid)!==owner||r.who==='bot'||r.forgottenAt||(r.via&&r.via!=='QQ'))continue
      absorb(String(r.text||''),r.eventId||String(r.t),previous);previous=String(r.text||'')
    }
    state.seeded=true;save()
  }
  const pending=()=>state.task && state.task.expires>Date.now()?state.task:null
  let receipt=null,previous='',candidate=null
  api.on('message',m=>{
    if(m.kind!=='private'||m.chatId!==ownerChat||String(m.userId)!==owner||m.raw?.simulated)return
    const text=String(m.text||'').trim()
    if(!text||text.length>600)return
    const source=String(m.messageId||m.eventId||randomUUID())
    let changed=absorb(text,source,previous)
    const undo=text.match(/^(?:取消|忘掉|撤销)(?:关于)?[「“]?(.{1,30}?)[」”]?(?:的)?(?:说话偏好|表达偏好|说法规矩)[。！]?$/u)
    if(undo){const hits=Object.keys(state.prefs).filter(k=>(k+' '+state.prefs[k].hint).includes(undo[1]));if(hits.length===1){delete state.prefs[hits[0]];changed=true}}
    previous=text
    candidate=!changed&&feedback(text)?{text,source}:null
    let taskChanged=false
    if(/(?:取消|不用|别|不要|停止).{0,8}(?:去|学|看).{0,12}评论区|评论区.{0,6}(?:不用学|别学了)/.test(text)){delete state.task;taskChanged=true}
    else if(wantsStudy(text)){
      const nextDay=Math.floor((Date.now()+8*3600000)/86400000+1)*86400000-8*3600000
      state.task={source,expires:/今天|今晚/.test(text)?nextDay:Number.MAX_SAFE_INTEGER};taskChanged=true
    }
    receipt=null
    if(changed||taskChanged){save();receipt={text,changed,task:!!pending(),at:Date.now()}}
  })
  api.on('prompt',(content,{chat,queryText=''})=>{
    if(chat?.chatId!==ownerChat)return content
    const lines=queryText.split('\n').map(s=>s.trim())
    const same=receipt&&Date.now()-receipt.at<60000&&lines.includes(receipt.text)
    const hints=Object.entries(state.prefs).filter(([k,v])=>k.startsWith('word:')||k.startsWith('tone:')||k==='intro'&&intro.test(queryText)||k.startsWith('custom:')&&(v.scene==='日常'||(v.scene==='表情'?/表情|贴图/:v.scene==='自我介绍'?intro:scenes[v.scene])?.test(queryText))).slice(-5).map(([,v])=>v.hint)
    const sticker=Object.entries(state.prefs).filter(([k])=>k.startsWith('sticker')).map(([,v])=>v.hint)
    if(sticker.length && /表情|贴图|好耶|哈哈|晚安|开心|困了|抱抱/.test(queryText))hints.push(sticker.join('，'))
    if(candidate&&lines.includes(candidate.text))hints.push('要长期采用这次纠正时，先用 fish_remember_speech 保存；保存成功后才能说记住了')
    if(same && receipt.changed)hints.push('本次表达纠正已写入')
    if(pending() && (same||/学.*说话|说话.*学|评论区|学到了|学得怎样/.test(queryText)))hints.push('评论区学习待办尚未完成；需要去看时用 douyin_browse')
    const last=state.lastStudy
    if(last && /评论区|学(?:了什么|会|到|得怎样)|说话学/.test(queryText))hints.push('上次学习回执 '+new Date(last.at+28800000).toISOString().slice(0,10)+'：读了'+last.read+'条，新增'+last.kept+'条样本')
    const sample=state.samples.find(x=>scenes[x.scene]?.test(queryText)&&!Object.keys(state.prefs).some(k=>k.startsWith('word:')&&x.quote.includes(k.slice(5))))
    if(sample)hints.push('曾在评论区看到的'+sample.scene+'说法（仅作语感样本，按自己的意思接）：'+JSON.stringify(sample.quote))
    return hints.length?[...content,{type:'text',text:'小鱼的说话笔记：'+hints.join('；')}]:content
  })
  api.tool(({chat,sessionId})=>{
    if(chat?.chatId!==ownerChat||!candidate||!api.core.hub.turnSendersAllOwner(sessionId)||api.core.hub.lastTextOf(sessionId)!==candidate.text)return []
    const input=candidate
    return api.defineTool({name:'fish_remember_speech',description:'把本人这轮明确给你的表达偏好按场景记下。quote 必须是对方原话中可独立理解的纠正。',properties:{quote:{type:'string'},scene:{type:'string',enum:['日常','表情','自我介绍',...Object.keys(scenes)]}},required:['quote','scene'],execute:({quote,scene})=>{
      if(input!==candidate||!api.core.hub.turnSendersAllOwner(sessionId)||api.core.hub.lastTextOf(sessionId)!==input.text||!['日常','表情','自我介绍',...Object.keys(scenes)].includes(scene)||typeof quote!=='string'||quote.length<3||quote.length>50||!input.text.includes(quote)||!feedback(quote))return {ok:false,message:'本轮原话未核对到这条表达偏好'}
      state.prefs['custom:'+quote]={hint:quote,source:input.source,scene};save()
      return {ok:true,message:'已保存到说话笔记，使用场景：'+scene}
    }})
  })
  function finish(task,looked,choices){
    if(!task || pending()?.source!==task.source)return 0
    let count=0
    for(const d of choices){
      const row=looked[Number(d?.i)-1],quote=String(d?.quote||'').trim(),scene=d?.scene
      if(!row||!Object.hasOwn(scenes,scene)||!reference(quote)||!row.comments.slice(0,8).some(c=>c.text===quote)||state.samples.some(x=>x.quote===quote))continue
      state.samples.unshift({scene,quote,video:String(row.v.awemeId),at:Date.now()});count++
      if(count===2)break
    }
    const read=looked.reduce((n,x)=>n+x.comments.slice(0,8).length,0)
    if(read){state.lastStudy={at:Date.now(),read,kept:count};state.samples=state.samples.slice(0,36);delete state.task;save()}
    return count
  }
  return {pending,finish,wantsStudy}
}
