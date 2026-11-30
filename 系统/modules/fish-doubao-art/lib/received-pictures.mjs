import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

const maxBytes=20*1024*1024
const fileTitle=value=>{
  const title=String(value??'').trim().normalize('NFC')
  if(!title || [...title].length>64 || /[<>:"/\\|?*\u0000-\u001f]/u.test(title) || /[. ]$/u.test(title) ||
     /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(title) ||
     /^\d{4}-\d\d-\d\d-[\da-f-]{36}$/iu.test(title)) throw Error('请给图片起一个不带路径的简短名字')
  return title
}

export function installReceivedPictures(api,folder,identify) {
  const {hub,onebot}=api.core
  const {segmentBytes}=api.lib('core/net.js')
  const {segmentsOf,isStickerSegment}=api.lib('chat/inbound.js')
  api.tool(({level,chat,sessionId})=>{
    const qq=String(chat.userId||'')
    if(level!=='full' || chat.kind!=='private' || chat.chatId!=='private:'+qq || qq!==String(api.config().ownerQQ))return []
    return api.defineTool({name:'qq_save_picture',description:'给本人 QQ 私聊发来的普通图片起名并收进图片夹。最近一张可直接存，旧图或引用图填原消息号。只在工具确认后说存好了。',
      properties:{title:{type:'string',description:'你起的图片名字，不带路径和扩展名'},messageId:{type:'string',description:'旧图的 QQ 原消息号'},index:{type:'integer',minimum:1,description:'原消息里的第几张图，从 1 开始'}},required:['title'],
      execute:async({title,messageId,index})=>{
        const rest=()=>api.use('token-budget')?.fishMeter?.rest
        const allowed=()=>{const cfg=api.config();return cfg.enabled && !cfg.dryRun && String(cfg.ownerQQ)===qq && hub.turnSendersAllOwner(sessionId) && !rest()?.interval()}
        try{
          if(!allowed())throw Error('当前不能在这条私聊保存图片')
          const name=fileTitle(title)
          let seg
          if(messageId!=null){
            if(!/^-?\d{1,12}$/.test(String(messageId)))throw Error('需要 QQ 原消息号')
            const msg=await onebot.call('get_msg',{message_id:Number(messageId)},{timeoutMs:12000,retries:0})
            if(String(msg?.message_id)!==String(messageId) || msg.message_type!=='private' || msg.group_id || String(msg.sender?.user_id)!==qq ||
              !Number(msg.time) || rest()?.hidden(Number(msg.time)*1000))throw Error('这条消息不在可读取的本人私聊中')
            const images=segmentsOf(msg).filter(s=>s.type==='image' && !isStickerSegment(s))
            if(images.length>1 && index==null)throw Error('原消息有多张图片，请指定第几张')
            const n=index??1
            if(!Number.isSafeInteger(n)||n<1||!images[n-1])throw Error('原消息里没有指定的普通图片')
            seg=images[n-1]
          }else{
            if(index!=null)throw Error('选择第几张图时请同时给出原消息号')
            const row=hub.recentMedia(chat.chatId,qq).filter(m=>!m.sticker && m.seg.type==='image' && !rest()?.hidden(m.at)).at(-1)
            if(!row)throw Error('最近没有可用图片，请引用原图或提供原消息号')
            seg=row.seg
          }
          const buf=await segmentBytes(seg,onebot,{maxBytes,allowLocal:false,timeoutMs:12000})
          const ext=buf.length>=14 && /^(GIF87a|GIF89a)$/.test(buf.toString('ascii',0,6)) && buf.at(-1)===59?'gif':identify(buf)
          const filename=name+'.'+ext
          if(!allowed())throw Error('当前不能保存图片')
          // Publish only complete files. Another request may reserve the same title first.
          const tmp=path.join(folder,'.qq-picture-'+randomUUID()+'.tmp'), dest=path.join(folder,filename)
          await fs.writeFile(tmp,buf,{flag:'wx'})
          try{
            try{await fs.link(tmp,dest)}
            catch(e){
              if(e.code!=='EEXIST')throw e
              const st=await fs.lstat(dest)
              if(!st.isFile() || st.size!==buf.length || !(await fs.readFile(dest)).equals(buf))throw Error('这个名字已有另一张图，请另取名字')
              return {ok:true,message:'这张图片已经保存在图片夹：'+filename,filename,bytes:buf.length}
            }
          }finally{await fs.unlink(tmp)}
          return {ok:true,message:'已保存到图片夹：'+filename,filename,bytes:buf.length}
        }catch(e){return {ok:false,message:'图片未保存：'+String(e.message||e).replace(/https?:\/\/\S+/g,'[图片地址]').slice(0,180)}}
      }})
  })
}
