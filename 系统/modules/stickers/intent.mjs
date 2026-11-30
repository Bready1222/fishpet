// Each row names an existing sticker and common ways the fish describes her own intent.
const phrases = {
  '在吗':'你在吗|还在吗|你还在不在呀|探个头看看你在不在|看看你在不在|探头找你|呼叫一下|询问是否在线|找人聊天',
  '困困':'好困|我好困|我困了|我有点困|眼皮打架|我的眼皮打架了|眼皮都在打架|我都打哈欠了|打哈欠|犯困|睁不开眼|我快睡着了',
  '摇头':'不同意|我不同意|不赞成|不愿意|我不愿意|婉拒|轻轻拒绝|轻轻摇头|才不要呢|我才不要|我不认同',
  '点头':'我同意|同意|点点头|我也这么觉得|表示赞同',
  '不可以':'制止|禁止|不许这样', '没问题':'包在我身上|一口答应|答应帮忙',
  '来啦':'我在呢|我在呀|我来了|回应呼唤', '等等我':'别丢下我|我还没跟上',
  '等一下':'稍等|等我一下|请稍候', '好奇':'想知道|想听细节|我想知道',
  '疑问':'没听懂|不明白|一头问号|困惑', '想一想':'让我想想|思考|琢磨一下',
  '好耶':'太好啦|欢呼|开心|庆祝', '嘿嘿':'偷笑|窃喜|坏笑',
  '委屈':'感觉被冤枉了|受委屈|被误会了', '呜呜':'想哭|哭了|难过',
  '无语':'一时语塞|无话可说', '震惊':'惊呆了|大吃一惊|震惊了',
  '害羞':'脸红|不好意思啦', '生气了':'气鼓鼓|我生气了',
  '贴贴':'蹭蹭|亲近一下', '抱抱':'拥抱|给你一个拥抱|想抱抱你',
  '喜欢你':'表达喜欢|我好喜欢你', '比心':'给你一颗心|送你小心心',
  '辛苦啦':'心疼你辛苦|辛苦你了', '加油':'给你打气|为你鼓劲',
  '收到':'我知道了|收到消息', '好厉害':'佩服|太厉害啦|夸夸你',
  '早呀':'早安|早上好', '午安':'中午好', '晚安':'祝你好梦|睡个好觉',
  '你好':'打招呼|初次见面', '晚点见':'挥手|挥挥手|回头见|告别',
  '谢谢':'感谢|多谢', '对不起':'我错了|道歉', '没关系':'不用道歉|原谅你',
  '想你':'想念你', '我回来啦':'我回来了', '出发':'启程|动身',
  '找到了':'终于找到了|找着了', '慢慢来':'别着急|不用急',
  '吃饭啦':'开饭|干饭', '喝水':'补水|喝口水', '记下来':'记笔记|记下了',
  '看书':'读书|阅读', '看海':'去海边|看海浪', '摸鱼':'偷会懒|忙里偷闲',
  '发呆':'放空|走神', '救命':'求救|求助'
}
const normalize = s => String(s ?? '').trim().replace(/[，。！!、～~\s]+/gu,'')
const intents = new Map(Object.entries(phrases).flatMap(([name,words])=>words.split('|').map(word=>[normalize(word),name])))
export function sendChoice(items,query) {
  const raw=String(query ?? '').trim()
  if(!raw)return null
  const exact=items.find(i=>i.name===raw)
  if(exact)return exact
  // Only match an explicit selection. Incoming chat, negated clauses and quoted speech are never substring triggers.
  const key=normalize(raw)
  const asking=/[?？]$/.test(key)
  const word=asking?key.slice(0,-1):key
  const name=Object.hasOwn(phrases,word)?word:intents.get(word)
  if(name && (!asking || name==='在吗')){
    const found=items.find(i=>i.name===name)
    if(found)return found
  }
  if(['小鱼','第一套','第二套','不随机'].includes(raw))return null
  const tagged=items.filter(i=>i.tags?.includes(raw))
  return tagged.length===1?tagged[0]:null
}
export function intentNames(items) {
  const available=new Set(items.map(i=>i.name))
  return Object.keys(phrases).filter(name=>available.has(name))
}
export function stickerRule(items) {
  const names=intentNames(items)
  return '- 想配表情时，在最终回复正文末尾写 <sticker:图名>。可单独回图。选符合自己当下感受的一张，不必解释选图。可选：'+names.join('、')+'。'
}
