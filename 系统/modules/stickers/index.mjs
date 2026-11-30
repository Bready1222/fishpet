import {sendChoice,stickerRule,intentNames} from './intent.mjs?v=2'
const builtin=(await import(new URL('modules/stickers/index.js',globalThis.aurabot.src))).default
export function stickerLast(items) {
  if(!items.some(item=>item.kind==='sticker'))return items
  return [...items.filter(item=>item.kind!=='sticker'),...items.filter(item=>item.kind==='sticker')]
}
export default {...builtin, version:'1.1.0', api:1,
  setup(api) {
    // Keep a chat reply in one delivery. The immediate sticker tool used to send
    // before the QQ bridge had received the accompanying final text.
    const store=builtin.setup({...api,tool:builder=>api.tool(where=>{
      const tools=typeof builder==='function'?builder(where):builder
      if(!['private','group'].includes(where.chat.kind))return tools
      return [].concat(tools || []).filter(tool=>tool.name!=='qq_send_sticker')
    })})
    api.on('items',stickerLast)
    api.on('rules',text=>text.replace(/^- 想发表情包，写 <sticker:标签>.*$/m,()=>stickerRule(store.library().items)))
    // Built-in editing tools keep their own lookup. Only outbound choices use intent matching.
    return {...store, intentNames, match:query=>sendChoice(store.library().items,query)}
  }
}
