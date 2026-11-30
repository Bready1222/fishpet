import fs from 'node:fs'
import {installActivityBook} from './activity-book.mjs'
import path from 'node:path'
import { installSharedQqContext } from './shared-qq-context.mjs'
import { installSpeechLearning } from './speech-learning.mjs'
import { installStandingRules } from './standing-rules.mjs?v=optional-sticker'
import { archiveImpressions } from './topic-evidence.mjs'
import { createFrameReader } from './video-frames.mjs'
import { installRelationshipTime } from './relationship-time.mjs'
import { installPrivateToolReplies } from './qq-tool-replies.mjs'
import { installGrounding } from './conversation-grounding.mjs'

function hasPrivateExchange(hub, qq) {
  let incoming = false, outgoing = false
  function check(rows) {
    for (const row of rows) {
      if (row.chatId !== 'private:'+qq || row.forgottenAt || (row.via && row.via !== 'QQ')) continue
      if (String(row.uid || '') === qq) incoming = true
      if (row.who === 'bot' && !row.uid && row.eventId?.startsWith('qq-out:')) outgoing = true
      if (incoming && outgoing) return true
    }
    return false
  }
  for (const day of [...hub.chatLogDays()].reverse()) if (check(hub.chatLogOf(day))) return true
  if (!process.env.AURABOT_DATA_DIR) return false
  const archive = path.join(process.env.AURABOT_DATA_DIR,'owner-chat-archive')
  if (!fs.existsSync(archive)) return false
  const files = fs.readdirSync(archive).filter(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse()
  for (const f of files) if (check(JSON.parse(fs.readFileSync(path.join(archive,f),'utf8')))) return true
  return false
}

function sharedGroup(api, cfg, group) {
  return cfg.allow?.groups?.map(String).includes(group) && group===String(api.settings().sharedQqGroup||'')
}

function sharedImpression(profile) {
  if (!profile) return ''
  const fields = [['alias','平时的称呼'],['handle','你们怎么相处'],['style','说话方式'],['persona','你对这个人的性格印象']]
  const impression = Object.fromEntries(fields.filter(([key])=>profile[key]?.trim())
    .map(([key,label])=>[label,profile[key].trim().slice(0,100)]))
  return Object.keys(impression).length ? '你对同一个人的已有印象（资料）：'+JSON.stringify(impression)+'。' : ''
}

export default {
  id:'account-labels', name:'称呼与权限', version:'1.9.1', api:1,
  defaults:{sharedQqGroup:''},
  settings:[{key:'sharedQqGroup',label:'共享记忆的 QQ 群号',type:'text',hint:'还需在 QQ 群白名单中允许该群。留空即关闭。'}],
  setup(api) {
    const book=installActivityBook(api)
    installPrivateToolReplies(api)
    function recentQQ(chatId) {
      const day=api.core.hub.chatLogDays().slice().sort().at(-1)
      return day ? api.core.hub.chatLogOf(day).filter(row=>row.chatId===chatId && !row.forgottenAt && (!row.via || row.via==='QQ')).slice(-40) : []
    }
    api.on('items',(items,{chatId,userText})=>{
      if (!items.some(i=>i.kind==='sticker')) return items
      const rows=recentQQ(chatId)
      const lastUser=rows.findLastIndex(row=>row.uid && row.who!=='bot')
      const sentThisTurn=lastUser>=0 && rows.slice(lastUser+1).some(row=>row.delivery?.sticker)
      const recent=rows.filter(row=>row.delivery?.sticker && Date.now()-row.t<15*60000).slice(-3)
      const requested=/(发|来|换|再|用).{0,12}(表情|贴图)|表情.{0,10}(发|再来)/u.test(userText || rows[lastUser]?.text || '')
      let picked=false
      return items.filter(item=>{
        if(item.kind!=='sticker')return true
        if(picked || sentThisTurn)return false
        const store=api.use('stickers')
        const actual=typeof item.value==='object'?item.value:store?.match?.(item.value)
        if(!requested && actual && recent.some(row=>row.delivery.sticker.md5===actual.md5))return false
        picked=true
        return true
      })
    })
    api.on('prompt',(content,{chat,queryText})=>{
      if(!['group','private'].includes(chat.kind))return content
      const asks=/表情|贴图/u.test(queryText || '')
      if(!asks)return content
      const rows=recentQQ(chat.chatId)
      const last=rows.filter(row=>row.delivery?.sticker && Date.now()-row.t<15*60000).at(-1)
      const store=api.use('stickers')
      const collection=store?.library?.().items || []
      const inRules=new Set(store?.intentNames?.(collection) || [])
      const names=collection.filter(v=>v.tags?.includes('小鱼') && v.name && !inRules.has(v.name)).map(v=>v.name)
      const hint='你可以光说话。想用自己的图就挑一张贴合当下语气的；同一轮发过就够了。'+(last?'刚在这里用过「'+last.delivery.sticker.name+'」。':'')+(names?.length?'你自己的图库：'+names.join('、')+'。':'')
      return [{type:'text',text:hint},...content]
    })
    let verified = {until:0, rows:[]}
    const {read:oldImpression,store}=archiveImpressions(api)
    function rememberImpression(platform,watch){
      if(!api.config().enabled || api.config().dryRun)return
      store(platform,watch)
      if(watch.basis!=='title')api.use('autonomy')?.observeVideoTaste?.(watch.title,watch.text,platform+':'+(watch.bvid||watch.awemeId)+':'+watch.at)
    }
    installSharedQqContext(api,oldImpression)
    const grounding=installGrounding(api,book)
    installStandingRules(api)
    const speechLearning=installSpeechLearning(api)
    installRelationshipTime(api)
    api.on('rules', text => text.replaceAll('主人','授权账号') +
      '\n账号权限只用于判断管理操作。称呼用“你”。对方叫什么、你们是什么关系，只根据你们实际的交流来了解。')
    api.on('message', msg => {
      const cfg = api.config(), qq = String(cfg.ownerQQ || '')
      if (!cfg.memory?.enabled || String(msg.userId) !== qq) return
      if (msg.kind !== 'private' && !(msg.kind === 'group' && msg.mentioned && sharedGroup(api,cfg,String(msg.groupId)))) return
      // Only an unambiguous, first-person request changes the shared form of address.
      const request = String(msg.text || '').trim()
      const match = request.match(/^(?:请)?(?:把我的称呼改[成为]|我的新称呼是)[「“]?([\p{L}\p{N}·]{1,12})[」”]?[。！!]?$/u)
        || request.match(/^(?:你)?(?:以后|今后|平时)?(?:就|可以)?(?:叫我|喊我|称呼我)[「“]([\p{L}\p{N}·]{1,12})[」”](?:就好|就行|吧)?[。！!]?$/u)
      if (!match) return
      const memory = api.use('memory')
      if (memory && memory.profiles().find(p=>String(p.qq)===qq)?.alias !== match[1])
        memory.savePersonaPerson(qq,{alias:match[1]})
    })
    api.on('prompt', (content, {chat, speakers = [], queryText}) => {
      const cfg = api.config(), qq = String(cfg.ownerQQ || ''), group = String(chat?.groupId || '')
      if (!/^\d+$/.test(qq) || !cfg.memory?.enabled) return content
      const inGroup = chat?.kind === 'group'
      if (inGroup) {
        if (!sharedGroup(api,cfg,group) || !speakers.map(String).includes(qq)) return content
      } else if (chat?.kind !== 'private' || String(chat.userId) !== qq) return content
      const memory = api.use('memory')
      const question = String(queryText || content.filter(b=>b.type==='text').at(-1)?.text || '')
      if(!inGroup && memory && Date.now() >= verified.until){
        verified={until:Date.now()+60000, rows:memory.list('').filter(m=>m.tags?.includes('关系核对'))}
      }
      const corrections = !inGroup && question && memory ? verified.rows.filter(m=>
        !m.invalidAt && (!m.validUntil || m.validUntil>Date.now()) && (!m.validFrom || m.validFrom<=Date.now()) && m.chatId === chat.chatId && m.tags?.includes('关系核对') &&
        m.tags.some(tag=>tag!=='关系核对' && question.includes(tag))
      ).slice(0,2).map(m=>m.text) : []
      if(corrections.length) content=[{type:'text',text:'已据当事人原话核对的人物关系：'+corrections.join(' ')},...content]
      const profile = memory?.profiles().find(p=>String(p.qq)===qq)
      const impression = sharedImpression(profile)
      if (!impression && (!inGroup || !hasPrivateExchange(api.core.hub,qq))) return content
      const text = inGroup
        ? '群里号码为 '+qq+' 的发言人与你平时认识的是同一个人，群名片可能不同。'+impression+'照你们已有的关系自然回应。其他发言人各自识别。'
        : '眼前这个人的 QQ 号是 '+qq+'。'+impression
      return [{type:'text',text}, ...content]
    })
    return {...book,speechLearning,oldImpression,rememberImpression,readFrames:createFrameReader(api),...grounding}
  }
}
