import { creatorId } from './creators.mjs'

function ownerMessage(msg, who) {
  const raw = msg?.raw
  return who && msg.kind === 'private' && msg.chatId === 'private:' + who &&
    String(msg.userId) === who && raw?.post_type === 'message' && raw.message_type === 'private' &&
    String(raw.user_id) === who && String(raw.self_id) !== who && /^-?[1-9]\d*$/.test(String(raw.message_id))
}

function originalText(raw, replyId) {
  if (typeof raw.message === 'string') return raw.message.includes('[CQ:') ? '' : raw.message.trim()
  if (!Array.isArray(raw.message)) return ''
  const text = []
  for (const seg of raw.message) {
    if (seg.type === 'text') text.push(seg.data?.text || '')
    else if (!(seg.type === 'reply' && String(seg.data?.id) === replyId) &&
             !(replyId && seg.type === 'at' && String(seg.data?.qq) === String(raw.self_id))) return ''
  }
  return text.join('').trim()
}

// Common replies stay local. Longer answers go through the existing chat turn.
function verdict(text) {
  const t = text.normalize('NFKC').toLowerCase().trim()
  if (!t || /[?？]|吗|谁|为何|为什么|能不能|要不要|是不是|可不可以/.test(t)) return 'chat'
  const plain = t.replace(/[\s,，。.!！~～、]+/g, '')
  if (/^(?:先别|别|不|不要|不用|不许|不行|算了|暂时不|先不用|不同意|下次吧)(?:点)?(?:关注)?(?:他|她|吧|了|呀|啊|啦)*$/u.test(plain)) return 'no'
  if (/^(?:我(?:已经|刚才|都)?(?:同意|允许|支持|赞成)你|(?:好的?|行|嗯+|可以|那就)(?:呀|啊)?(?:你)?|你)?(?:去|点)?关注(?:一下|上)?(?:她|他|这位作者|这个作者)?(?:就行|就好)?(?:了|呀|啊|啦|吧|呗|嘛|哦)*$/u.test(plain)) return 'follow'
  if (/^(?:嗯+|好+|好[的哒嘞]|那好|行+|可以|当然可以|没问题|没意见|赞成|我同意|同意|准了|ok(?:ay)?|yes|👌|👍|🉑)(?:呀|啊|哇|哒|呢|呗|啦|吧|哦|噢|哈|嘛|👌|👍|🏻|🏼|🏽|🏾|🏿)*$/iu.test(plain)) return 'yes'
  if (/^(?:(?:嗯+|好|行|可以|对)(?:啊|呀|的)?|那)?(?:你)?(?:想关注就关注|喜欢就关注|想关就关|去关注|关注一下|关注|你决定|随你|你做主|你自己决定|你看着办)(?:一下)?(?:他|她|这个作者)?(?:就好|就行)?(?:呀|啊|啦|吧|呗|嘛|哦)*$/u.test(plain)) return 'yes'
  return 'chat'
}

// A QQ reply may be split into several gateway receipts. Keep the question as
// the anchor even if the fish adds a reminder or a separate closing remark.
export function matchesFollowQuestion(rows, mid, question, explicit, profile) {
  const anchor = rows.findLastIndex(r => r.eventId === 'qq-out:' + mid)
  if (anchor < 0) return false
  for (const row of rows.slice(anchor + 1)) {
    if (row.who !== 'bot' || !row.eventId?.startsWith('qq-out:') ||
        !row.delivery?.types?.some(t => t === '文字' || t === '语音')) continue
    const text = String(row.text || '').trim()
    if (text === question || text === profile) continue
    if (row.t - rows[anchor].t > 60000) return false
    const urls = text.match(/https?:\/\/[^\s]+/gu) || []
    if (urls.some(url => url !== profile) || /换.{0,4}(?:个人|一个|作者)|另一(?:个|位)|别的作者/u.test(text)) return false
    if (/^(?:那)?(?:我)?(?:等你(?:点头|回答|回复)|听你的|你觉得呢|可以嘛|可以吗)[吧呀啦哦~～。！!？? ]*$/u.test(text)) continue
    // A reminder about the existing request does not ask about another author.
    if (!/[？?]|吗|要不要|能不能/u.test(text) && /刚又问了|又问了一次|新那条已经发出|等你点头|等你同意|回.{0,8}(?:同意|好)(?:就(?:好|成|行)|[，,。])/u.test(text) &&
        (!text.includes('关注') || /关注(?:上)?[她他](?:[呀啦哦吧了。！!]|$)/u.test(text))) continue
    if (!explicit || /关注|取关/u.test(text)) return false
  }
  return true
}

// A tool proposal becomes actionable only after the normal QQ reply asks about
// the verified creator. An unsent draft or a different conversation cannot bind it.
export function findFollowQuestion(rows, item) {
  let question, named = false, proposed = false
  for (const r of rows) {
    if (r.t < item.askedAt || r.t > item.askedAt + 120_000) continue
    if (r.uid && r.eventId?.startsWith('qq-in:')) break
    if (r.who !== 'bot' || !r.eventId?.startsWith('qq-out:') || r.delivery?.status !== '网关已确认') continue
    const text = String(r.text || '').trim()
    const urls = text.match(/https?:\/\/[^\s]+/gu) || []
    if (urls.some(url => url !== item.profile) || /另一个作者|换个人关注/u.test(text)) return null
    const hasTarget = (item.name && text.includes(item.name)) || text.includes(item.profile)
    const asks = text.split(/[。！!；;\n]/u).some(part =>
      /关注|点个关/u.test(part) && /[?？]|吗|嘛|好不好|行不行|可不可以|要不要|能不能|可以不|行不/u.test(part) &&
      !/不想关注|先不关注|已经关注|取消关注|取关|我关注过/u.test(part))
    // A normal QQ turn may put the proposal and its short question in separate bubbles.
    const offersFollow = /我(?:还)?想(?:去|先)?关注|我(?:想|要)给.{1,30}点个关/u.test(text)
    if (offersFollow && !asks) proposed = true
    const asksAboutProposal = proposed && text.split(/[。！!；;\n]/u).some(part => /^(?:这样|你觉得)?(?:行不行|可以吗|可以嘛|好不好|行吗|好吗|好嘛)[呀啊~～？?。 ]*$/u.test(part.trim()))
    if (asks || asksAboutProposal) question = {mid:r.eventId.slice(7),text}
    if (hasTarget) named = true
    if (question && named) return question
  }
  return null
}

export function createFollowConsent({owner, allowed, follow, questionReceipt, isLatest, now = Date.now}) {
  let pending
  const current = () => {
    if (pending && (pending.who !== owner() || now() >= pending.expires)) pending = undefined
    return pending
  }
  const privateOwner = chat => chat?.kind === 'private' && String(chat.userId) === owner() && chat.chatId === 'private:' + owner()

  function request(target, chat, name) {
    const id = creatorId(target)
    if (!id || !privateOwner(chat) || !allowed(chat)) return {ok:false,message:'需要本人私聊和确切的作者主页'}
    const profile = 'https://www.douyin.com/user/' + id
    const prev = current()
    if (prev?.bili) return {ok:false,message:'刚才那位B站UP主还在等答复。'}
    if (prev && prev.profile !== profile && !prev.needsExplicit && !prev.answer)
      return {ok:false, message:'刚才还在等对方回答另一位作者，先别换人。'}
    if (prev && prev.profile === profile && !prev.answer && !prev.needsExplicit &&
        (prev.mid || questionReceipt(chat.chatId,prev)))
      return {ok:true,pending:true,message:'刚才那句已经问到了，等对方自然回答即可。'}
    pending = {who:owner(), profile, name, askedAt:now(), expires:now()+600_000}
    return {ok:true,pending:true,message:'尚未关注。请在这轮正常回复里，用自己的话提到'+
      (name ? '作者「'+name+'」' : '这个主页 '+profile)+'，顺着刚才的话题问一句能不能关注。只说你想说的，不用解释工具、通知或教人怎么回。'}
  }

  async function offerBili({profile,name,question,allowed:permitted,send,commit},chat) {
    if (!/^https:\/\/space\.bilibili\.com\/[1-9]\d{0,15}$/.test(profile) || !privateOwner(chat) || !permitted())
      return {ok:false,message:'当前不能申请关注这位UP主'}
    if (current()) return {ok:false,message:'已有一个关注问题在等答复'}
    const item={bili:true,who:owner(),profile,name,question,permitted,commit,askedAt:now(),expires:now()+600000}
    pending=item
    try {
      const receipt=await send(question)
      if (!/^-?[1-9]\d*$/.test(String(receipt?.message_id))) throw Error('QQ没有确认送达')
      item.mid=String(receipt.message_id)
      return {ok:true,pending:true,message:'已在QQ私聊问过了，等回复。'}
    } catch (e) {
      if (pending===item) pending=undefined
      return {ok:false,message:String(e.message)}
    }
  }
  async function accept(item, chat) {
    pending = undefined
    if (!(item.bili ? item.permitted() : allowed(chat))) return {ok:false,message:'我这边暂时点不了关注。'}
    try {
      const r = item.bili ? await item.commit() : await follow(item.profile)
      if (!r.ok) return {ok:false,message:'我这次没能确认关注成功。'+(r.message || '')}
      const label = item.name || '这个作者'
      if (r.dryRun) return {ok:true,message:'刚才是试运行，还没真的点关注。'}
      return {ok:true,message:r.already?'原来我已经关注过'+label+'啦。':'好啦，关注'+label+'了。'}
    } catch { return {ok:false,message:'我没看清刚才点上没有，先跟你说一声。'} }
  }

  async function receive(msg) {
    const item = current()
    if (!item || !ownerMessage(msg, item.who)) return null
    const mid = String(msg.raw.message_id)
    if (Number(msg.raw.time) > 0 && Number(msg.raw.time) < Math.floor(item.askedAt/1000)) return null
    if (item.lastIncoming === mid) return null
    if (item.bili && !item.mid) return null
    if (!item.mid) {
      const receipt = questionReceipt(msg.chatId,item)
      if (!receipt) { pending = undefined; return null }
      item.mid = receipt.mid
      item.question = receipt.text
    }
    const replyId = String(msg.replyId || '')
    const text = originalText(msg.raw,replyId)
    const intent = verdict(text)
    const explicit = intent === 'follow' || ((intent === 'yes' || intent === 'no') && text.includes('关注'))
    if (!text || (replyId ? replyId !== item.mid :
        ((item.answer || item.needsExplicit) && !explicit) || !isLatest(msg.chatId,item.mid,item.question,explicit,item.profile))) {
      // An unrelated answer is not a refusal. A later explicit answer (or a
      // direct quote of our question) must still pass the same target checks.
      item.needsExplicit = true
      item.answer = undefined
      return null
    }
    item.lastIncoming = mid
    if (intent === 'yes' || intent === 'follow') return accept(item,msg)
    if (intent === 'no') { pending = undefined; return {ok:true,message:'好，那我先不关注啦。'} }
    // Only this exact reply can be interpreted on the normal QQ turn.
    item.answer = text
    item.quoted = Boolean(replyId)
    return null
  }

  function hint(chat, text) {
    const item = current()
    if(item?.bili && privateOwner(chat) && item.answer===String(text||'').trim())
      return '刚才在问能不能关注B站的'+item.name+'。这条回复还不明确，先照常接话，不能说已经关注。'
    if (!privateOwner(chat) || !item?.answer || item.answer !== String(text || '').trim()) return ''
    return '这是对你刚刚询问是否关注'+(item.name || '该抖音作者')+'的回复。只有这句话确实允许现在关注这一位，才调用 douyin_follow，profile 填 '+item.profile+'，answer 填这条回复原文。疑问、转述、换话题或附条件时照常聊。如果问的是哪位或为什么，解释后还想关注，可以用 question 自然地再问。'
  }

  function interpret(target, chat, answer) {
    const item = current()
    if (!item) return {ok:false,message:'这次没有还在等待的关注申请，也没有执行。需要的话重新问一次，自然回答即可；旧编号和按钮都已停用。'}
    if (item.bili || !privateOwner(chat) || !item.answer || creatorId(target) !== creatorId(item.profile) ||
        String(answer||'').trim() !== item.answer || (!item.quoted && !isLatest(chat.chatId,item.mid,item.question)) ||
        /[?？]|吗|不同意|不许|先别|别关注|暂时不|不要关注|不想.{0,6}关注|不准|先不|等.{0,16}再|再说|先不要|要不要|能不能|是不是/u.test(item.answer))
      return {ok:false,message:'没有把这条回复关联到当前作者，尚未执行。别让对方回编号或点按钮。'}
    return accept(item,chat)
  }
  return {request, receive, hint, interpret, offerBili}
}
