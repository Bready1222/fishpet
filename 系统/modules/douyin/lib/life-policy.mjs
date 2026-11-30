// All times refer to Beijing regardless of the desktop's local timezone.
export function gameHours(at = Date.now()) {
  const start = Number(process.env.FISHPET_BROWSER_QUIET_FROM ?? 24)
  return Number.isInteger(start) && start >= 0 && start < 24 &&
    new Date(Number(at) + 8 * 3600000).getUTCHours() >= start
}

export function spendingDay(at = Date.now()) {
  return new Date(Number(at) + 4 * 3600000).toISOString().slice(0, 10)
}

export function budgetTier(micros) {
  if (!Number.isSafeInteger(micros) || micros < 0) return 'unknown'
  if (micros >= 2000000) return 'stop'
  if (micros >= 1500000) return 'minimal'
  return micros >= 1000000 ? 'quiet' : 'normal'
}

export function ownerWorkKind(text){
  const positive=String(text||'').replace(/(?:不要|别|不是|不用|不要做成|不发|别发)(?:做成|发成|做|发)?(?:图文|视频|短片)/g,'')
  const cues=positive.match(/(?:改成|要发|发成|做成|发|做|要)(?:一(?:个|条|篇))?(图文|视频|短片)/g)
  const formats=cues?.length?[cues.at(-1)]:(/^\s*(?:图文|视频|短片)(?:投稿|作品|草稿)?[。！!\s]*$/u.test(positive)?[positive.trim()]:[])
  const kinds=new Set(formats.map(s=>s.includes('图文')?'photo':'video'))
  return kinds.size===1?[...kinds][0]:undefined
}
// Honor an explicit QQ audience even if the tool call omitted or misread it.
export function ownerVisibility(text,choice){
  const cues=String(text||'').match(/(?:不要|别|不许)(?:设(?:成|为)?)?(?:公开|私密|仅(?:我|自己|本人)可见)|仅(?:我|自己|本人)可见|只有(?:我|自己)能看|(?:设成|设为|改成|改为|设|用)(?:公开|私密)|公开(?:发布|发出)|私密(?:发布|发出)/g)
  if(!cues?.length)return choice
  const last=cues.at(-1)
  const publicWord=last.includes('公开'),negative=/^(不要|别|不许)/.test(last)
  return publicWord!==negative?'public':'private'
}

// A proactive turn can reuse the owner's QQ chat. Require a real sender and a
// matching instruction in the current turn, never the model's tool arguments.
export function requestedBrowserTask(hub, sid, owner, kind) {
  const senders = hub?.turnSenders?.(sid) || []
  if (!owner || !senders.length || !senders.every(uid => String(uid) === String(owner))) return false
  const text = String(hub.lastTextOf(sid) || '').trim()
  if (!text || /别|不要|不许|不用|先不|能不能先不|禁止|停止|取消/u.test(text)) return false
  if (!/^(?:请|麻烦|帮我|给我|你(?:去|帮|能|可|来|再|现在)|去|现在|再|来|画|生图|刷|搜|找|打开|看看|看一下|看这|看那|收藏|关注|点赞|转发|分享|重发|发布|投稿|发给|把|https?:)/u.test(text)) return false
  if (kind === 'art') return /(?:画[一幅张个下只]|画画|帮我画|请.{0,4}画|去画|生[成张个一]*图|重发.{0,6}画)/u.test(text)
  if (/(?:发布|投稿|发到|发上).{0,16}(?:抖音|短片|作品|图文)|(?:抖音|短片|作品|图文).{0,16}(?:发布|投稿|发出去)/u.test(text))return true
  return /(?:刷|搜|找|看|打开|转发|分享|收藏|推荐|关注|点赞|评论|私信|发给).{0,24}(?:抖音|视频|作者|主页|这条|那条|给我)|(?:抖音|这条视频|这个作者).{0,16}(?:刷|搜|找|看|打开|转发|分享|收藏|关注|点赞|发给)|https?:\/\/(?:[\w-]+\.)?douyin\.com\//iu.test(text)
}
