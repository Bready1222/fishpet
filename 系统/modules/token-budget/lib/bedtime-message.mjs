import {readFileSync,writeFileSync,renameSync} from 'node:fs'

function read(file){
  try{return JSON.parse(readFileSync(file,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
}
function save(file,value){
  writeFileSync(file+'.tmp',JSON.stringify(value))
  renameSync(file+'.tmp',file)
}
export function bedtimeMessage(api,dayOf,now){
  const file=(kind,day)=>api.dataDir('bedtime-'+kind+'-'+day+'.json')
  let busy=false, retryAt=0, deliveredDay=''
  const remember=(text,chatId)=>{
    const match=typeof text==='string' && /(?:^|\n)\s*【睡前留话】([^\n]*)\s*$/u.exec(text)
    if(!match || chatId!=='private:'+api.config().ownerQQ)return text
    const words=match[1].trim()
    if(words && words.length<=100 && /睡|休息|晚安|困/u.test(words) && !/[<>]/.test(words))save(file('draft',dayOf(now())),{words})
    return text.slice(0,match.index).trimEnd()
  }
  function ownWords(day,chat){
    const draft=read(file('draft',day))?.words
    if(draft)return draft
    const hub=api.core.hub
    for(const date of (hub.chatLogDays?.()||[]).slice(-2).reverse()){
      for(const r of [...hub.chatLogOf(date)].reverse()){
        if(r.chatId!==chat || r.who!=='bot' || r.delivery?.status!=='网关已确认')continue
        const words=/^(?:我(?:先去|要去|要|得|先|去)|那我(?:先去|去))睡(?:一觉|觉)?(?:啦|了|咯|喽|哦)?(?=[，。！～~\s]|$)/u.exec(r.text)?.[0]
        if(words)return words+'，晚安。'
      }
    }
    return '我先去睡啦，晚安。'
  }
  async function flush(gate,send){
    const at=now(), day=dayOf(at), cfg=api.config()
    const deliveryKey=gate?.earlier?.length ? day+'-'+gate.from : day
    if(!gate || at>=gate.until || !cfg.enabled || cfg.dryRun || !cfg.ownerQQ || busy || at<retryAt || deliveredDay===deliveryKey)return
    const dest=file('delivery',deliveryKey)
    const prior=read(dest)
    if(prior?.state==='sent'){deliveredDay=deliveryKey;return}
    // Losing the client while awaiting a receipt can still leave a delivered message.
    if(prior && prior.state!=='retry')return
    const chat='private:'+cfg.ownerQQ
    const store=api.use('stickers')
    const items=store?.library()?.items || []
    const candidates=items.filter(i=>['晚安','睡觉','困困'].includes(i.name))
      .sort((a,b)=>Number(!!b.tags?.includes('小鱼'))-Number(!!a.tags?.includes('小鱼')) || Number(b.name==='晚安')-Number(a.name==='晚安'))
    let item,image
    for(item of candidates){image=store.segmentFor(item);if(image?.type==='image')break}
    if(!image){retryAt=at+15000;return}
    const words=prior?.words || ownWords(day,chat)
    const record={chat,words,sticker:item.name,md5:item.md5,at}
    busy=true
    try{
      // A crash or ambiguous timeout after dispatch must not send the same farewell twice.
      save(dest,{...record,state:'sending'})
      const receipt=await send({user_id:Number(cfg.ownerQQ),message:[{type:'text',data:{text:words}},image]})
      if(receipt?.message_id==null || !String(receipt.message_id).trim() || String(receipt.message_id).startsWith('sim-'))throw Error('没有真实网关回执')
      const id=String(receipt.message_id)
      save(dest,{...record,state:'sent',qqMessageId:id})
      deliveredDay=deliveryKey
      api.core.hub.logChat(chat,'bot',words,'',{eventId:'qq-out:'+id,delivery:{status:'网关已确认',types:['文字','图片'],sticker:{name:item.name,md5:item.md5,selection:'睡前收尾'}}})
    }catch(e){
      if(read(dest)?.state!=='sent')save(dest,{...record,state:e.transport===true || (e.uncertain===false && e.data?.retcode!=null)?'retry':'unconfirmed',error:String(e.message).slice(0,180)})
      retryAt=now()+30000
      api.log.warn('睡前告别发送或记账未完成',e.message)
    }finally{busy=false}
  }
  return {remember,flush}
}
