import fs from 'node:fs'
import {randomUUID} from 'node:crypto'

const segmenter = new Intl.Segmenter('zh', {granularity:'word'})
const stop = /^(?:你要|以后|今后|下次|每次|平时|记住|记得|一定|不要|别忘|需要|应该|可以|时候|如果|的话|必须|还有|自己|给我|帮我|大家|我们|你们|对方|这个|那个|总是|说话|一下|都要|都请|请你|长期|规矩|规则|发给|遇到|看到|碰到|跟我|群里|群聊|私聊)$/
const topics = [
  ['画画','绘画','画图','生图','画一张','画作'],
  ['分享视频','分享短片','发视频','发个视频','视频链接','发链接','分享链接'],
  ['写日记','日记'], ['纸条','便签'], ['搜资料','查资料','搜索','搜一下','查一下'],
  ['抖音','douyin'], ['哔哩哔哩','b站','bilibili']
]
function terms(s) {
  const str = String(s).toLowerCase()
  return [...new Set([...segmenter.segment(str)].filter(x=>x.isWordLike && x.segment.length>1 && !stop.test(x.segment)).map(x=>x.segment)
    .concat(topics.filter(row=>row.some(w=>str.includes(w))).map(row=>'#'+row[0])))]
}
const marker = /^(?:(?:嗯[，, ]*|那就|那|小鱼[，, ]*|我希望你|我想让你|我们说好[，, ]*|请你|你要|你|请)\s*)*(?:以后|今后|往后|下次开始|从今以后|每当|每次|凡是|长期(?:规矩|规则)[：:]|记住(?:这条规矩)?[：:，, ]*)/
function splitRule(text) {
  if (!marker.test(text) || /[？?]$/.test(text) || /^(?:以后|今后)(?:我想|我打算|我可能|有机会|也许|会不会|是不是)/.test(text)) return null
  const body=text.replace(marker,'').replace(/^[，,：:\s]+/,'').trim()
  const split=body.match(/^(.{1,80}?)(?:(?:的?时候|时(?=[，,]|要|就|先|记得|请)|的话)[，,、 ]*|[，,]|(?:都要|都得|记得|务必|一定要|别忘了|不用再|不需要|不用|不必|不要|必须|优先|一律|先看|先问|先查|按))(.+)$/u)
  if(!split && !/(?:要|记得|不要|别|用|先|请|分享|带上|叫我|提醒|发给|之前|之后|都|一律)/.test(body) && !/^(?:记住|长期|每次|每当)/.test(text))return null
  const condition=(split?.[1] || body).trim()
  const keys=terms(condition)
  if(!keys.length)return null
  return {condition,keys}
}
function localWrite(file,value) {
  const temp=file+'.'+randomUUID()+'.tmp'
  try {fs.writeFileSync(temp,JSON.stringify(value,null,2),'utf8');fs.renameSync(temp,file)}
  finally {fs.rmSync(temp,{force:true})}
}
export function installStandingRules(api) {
  const file=api.dataDir('standing-rules.json')
  let rules=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[]
  const ownerChat=()=> 'private:'+api.config().ownerQQ
  api.on('message',msg=>{
    if(msg.kind!=='private'|| msg.chatId!==ownerChat() || String(msg.userId)!==String(api.config().ownerQQ) || msg.raw?.simulated)return
    const text=String(msg.text||'').trim()
    if(!text || text.length>600 || text.includes('\n'))return
    const cancel=text.match(/^(?:请)?(?:取消|撤销|忘掉|删除)(?:以前|之前|那条|关于|有关|这条|的|我说的|[「“ ])*(.+?)(?:的)?(?:那条)?(?:规定|规则|规矩|约定)[」”。！! ]*$/u)
    if(cancel){
      const hits=rules.filter(r=>r.ownerChat===ownerChat() && (r.text.includes(cancel[1]) || r.condition?.includes(cancel[1])))
      if(hits.length===1){
        const hit=hits[0]
        const next=rules.filter(r=>r!==hit)
        localWrite(file,next);rules=next
      }
      return
    }
    const parsed=splitRule(text)
    if(!parsed)return
    let row={...parsed,text,ownerChat:ownerChat(),source:msg.messageId,scope:/群里|群聊|群内/.test(parsed.condition)?'group':'private'}
    const next=rules.filter(r=>r.ownerChat!==row.ownerChat || r.scope!==row.scope || r.text!==text)
    next.push(row);localWrite(file,next);rules=next
  })
  api.on('prompt',(content,info)=>{
    const {chat,queryText='',autoReply,speakers=[]}=info
    const priv=chat.chatId===ownerChat()
    if(!priv && (chat.kind!=='group' || chat.chatId!=='group:'+api.settings().sharedQqGroup))return content
    const lines=[]
    const keys=new Set(terms(queryText))
    const groupTask=priv && /(?:到|往|去|发|转|在)群(?:里|聊|中|内)|群里(?:发|提醒|分享)/.test(queryText)
    for(const r of rules){
      if(!r.kind && r.ownerChat===ownerChat() && (r.scope===(priv?'private':'group') || groupTask && r.scope==='group') && r.text!==queryText &&
          r.keys.some(k=>keys.has(k)))lines.push(r)
    }
    if(!lines.length)return content
    const hints=lines.slice(-4).map(r=>r.text)
    return [{type:'text',text:'与你眼前这件事有关的私聊约定：'+hints.join('\n')},...content]
  })
}
