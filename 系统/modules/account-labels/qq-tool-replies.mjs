// 只暂存明确面向 QQ 的工具前发言，等正常结束后和最终回复共用一次投递。
const toolTypes = new Set(['tool-call', 'tool_use', 'toolCall'])
const silent = text => !text || /^(?:\[沉默\]|［沉默］|\(沉默\)|（沉默）)$/.test(text.trim())
function publicPhrases(text) {
  if (text.includes('```')) return []
  if (text.includes('<qq>')) return [...text.matchAll(/<qq>([\s\S]*?)<\/qq>/g)].map(m => m[1].trim()).filter(Boolean)
  // 兼容旧提示下模型主动使用 QQ 表情或分泡的写法。
  if (/<\/?(?:think|reasoning|analysis)\b/i.test(text)) return []
  return /<sticker:[^<>\n]+>|\|\|\|/.test(text) ? [text] : []
}
export function installPrivateToolReplies(api) {
  const hub = api.core.hub
  const pending = new Map()
  const off = api.dsh.on('session/event', (session, event) => {
    const sid = session?.id
    const d = event?.data
    if (!sid || !d) return
    if (event.type === 'turn/start' || (event.type === 'turn/end' && d.reason?.kind !== 'completed')) {
      pending.delete(sid)
      return
    }
    if (event.type === 'turn/end') {
      const state = pending.get(sid)
      if (state && state.turn === d.turn) {
        state.completed = true
        const cleanup = setTimeout(() => { if (pending.get(sid) === state) pending.delete(sid) }, 15_000)
        cleanup.unref?.()
      }
      return
    }
    if (event.type !== 'assistant/message' || d.interrupted || !Number.isInteger(d.turn)) return
    const blocks = d.message?.content
    if (!Array.isArray(blocks)) return
    const tool = blocks.some(b => toolTypes.has(b?.type))
    let state = pending.get(sid)
    if (state?.turn !== d.turn) state = undefined
    if (!tool && !state) return
    const text = blocks.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n').trim()
    if (!tool) { state.final = text; return }
    const phrases = publicPhrases(text)
    if (!phrases.length) return
    const chatId = hub.chatOfSession(sid)
    if (!chatId?.startsWith('private:')) return
    if (!state) { state = {turn:d.turn, chatId, session, parts:new Map(), final:''}; pending.set(sid,state) }
    state.parts.set(d.step ?? event.seq, phrases)
    state.final = ''
  }, {global:true})
  api.onDispose(off)
  api.on('rules', (text, kind) => kind === 'private' ? text + '\n私聊中，调用工具前要一起发给对方的话用 <qq>…</qq> 包住；最终回复照常写。' : text)
  api.on('reply', (out, {chatId}) => {
    if (!chatId.startsWith('private:') || !pending.size) return out
    for (const [sid, state] of pending) {
      if (state.chatId !== chatId || !state.final) continue
      // 模块代发也经过 reply 钩子。须与本会话刚结束的那一轮最终文本吻合。
      if (silent(state.final)) { pending.delete(sid); continue }
      if (hub.cleanOutbound(chatId,state.final).trim() !== out.trim()) continue
      if (!state.completed) {
        const last = state.session.snapshotEvents().findLast(e => e.type === 'turn/end' || e.type === 'turn/start')
        if (last?.type !== 'turn/end' || last.data?.turn !== state.turn || last.data?.reason?.kind !== 'completed') continue
      }
      pending.delete(sid)
      const norm = s => s.replace(/\s+/g,' ').trim()
      const finalParts = new Set(out.split(/\|\|\||\n+/).map(norm))
      const seen = new Set()
      const prior = []
      for (const phrases of state.parts.values()) for (const phrase of phrases) {
        const safe = hub.cleanOutbound(chatId,phrase)
        if (silent(safe) || norm(safe) === norm(out)) continue
        for (const part of safe.split(/\|\|\||\n\s*\n/)) {
          const key = norm(part)
          if (!key || seen.has(key) || finalParts.has(key)) continue
          prior.push(part.trim())
          seen.add(key)
        }
      }
      return [...prior,out].join('|||')
    }
    return out
  })
}
