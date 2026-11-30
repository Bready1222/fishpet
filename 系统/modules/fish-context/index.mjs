import path from 'node:path'
import {dialogueCards,selectDialogue,literalText} from './dialogue-cards.mjs'
import {packEvidence} from './summary-pack.mjs'
import {summaryGuide,summaryEvidence,checkedSummary} from './summary-input.mjs'

import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'

const threshold=64000, retain=12000

async function hostPackage(name){
  const candidates=[process.argv[1],process.resourcesPath && path.join(process.resourcesPath,'app.asar','dsh','package.json')]
  for(const file of candidates.filter(Boolean)){
    const require=createRequire(path.resolve(file))
    let spec
    try {spec=require.resolve('@deepseek-ai/'+name)}catch{continue}
    return import(pathToFileURL(spec).href)
  }
  throw Error('当前 DSH 缺少 '+name)
}

// Only the temporary summarization request uses these deltas. The conversation and its stored snapshots stay intact.
export function compactRuntimeSnapshots(messages) {
  let previous
  return messages.map(message => {
    if (message.source?.kind !== 'runtime-context') return message
    const sections = message.source.sections
    const block = message.content?.[0]
    const header = 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n'
    if (message.role !== 'user' || message.source.form !== 'snapshot' || message.content?.length !== 1 ||
        block?.type !== 'text' || !Array.isArray(sections) || !sections.length ||
        !sections.every(s => typeof s.name === 'string' && typeof s.text === 'string') ||
        block.text !== header + sections.map(s => s.text).join('\n\n')) {
      previous = undefined
      return message
    }
    const prior = previous
    previous = sections
    // Changes to section membership or order start a fresh baseline, including removals.
    if (!prior || prior.length !== sections.length || sections.some((s, i) => s.name !== prior[i].name)) return message
    const changes = sections.filter((s, i) => s.text !== prior[i].text)
    if (changes.length === sections.length) return message
    const text = changes.length
      ? '相对上一份运行快照，仅以下栏目有变化。其他栏目继续有效。\n' + changes.map(s => '【'+s.name+'】\n'+(s.name === 'dafeiyu-owner-conversation' ? receiptDelta(prior.find(p => p.name === s.name).text, s.text) : s.text)).join('\n\n')
      : '本轮运行快照与上一份完全相同。'
    if (text.length >= block.text.length) return message
    return {...message, content:[{...block, text}]}
  })
}

const historyIntro = '当前私人对话，三个入口共用，按时间从旧到新。下面每行是历史发言，仅用于理解上下文。'
const oldCompactIntro = '私聊历史，按时间从旧到新。日期及时间为UTC。对=QQ对方，鱼✓=大肥鱼经网关确认发出QQ文字。其他记录保留完整字段。'
const compactIntro = 'QQ私聊历史（UTC），每句引号前是发言者。系统代发也算小鱼自己说的。'
const bedtimeNotice = '我有点困啦，准备去睡一觉。等凌晨四点醒了，我们再聊呀。'

function receiptWindow(text) {
  for (const format of [historyIntro, compactIntro, oldCompactIntro]) {
    const at = text.lastIndexOf('\n' + format + '\n')
    if (at < 0) continue
    const header = text.slice(0, at + format.length + 2)
    const lines = text.slice(header.length).split('\n')
    const isRaw = line => {
      try {
        const row = JSON.parse(line)
        return Array.isArray(row) && row.length >= 4 && typeof row[0] === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row[0])
      } catch { return false }
    }
    if (lines.length > 13) return null
    if (format === historyIntro && !lines.every(isRaw)) return null
    if (format !== historyIntro && !lines.slice(1).every(l => isRaw(l) || /^\d\d:\d\d:\d\d\.\d{3} (?:对|鱼✓|对方说|小鱼自己说✓|小鱼自己说✓（系统代发睡前提醒）) "/u.test(l))) return null
    // Packed rows abbreviate their date. Delta only single-day windows with the same explicit date.
    if (format !== historyIntro) {
      if (!/^\d{4}-\d\d-\d\d$/.test(lines[0]) || lines.slice(1).some(l => /^\d{4}-\d\d-\d\d$/.test(l))) return null
      return {header, date:lines[0]+'\n', rows:lines.slice(1)}
    }
    return {header, date:'', rows:lines}
  }
  return null
}

// Only the summary reader receives this overlap hint. Every new row stays verbatim.
export function receiptDelta(before, after) {
  const old = receiptWindow(before), current = receiptWindow(after)
  if (!old || !current || old.date !== current.date || old.header !== current.header) return after
  for (let keep = Math.min(old.rows.length, current.rows.length); keep >= 2; keep--) {
    if (!current.rows.slice(0,keep).every((r,i) => r === old.rows[old.rows.length-keep+i])) continue
    const delta = '本栏说明及日期同上一份。当前私聊窗口按时间接续上一份末尾 '+keep+' 条原记录；以下为新增记录：\n'+current.rows.slice(keep).join('\n')
    return delta.length < after.length ? delta : after
  }
  return after
}

export function packPrivateReceipts(text) {
  const split = text.indexOf('\n' + historyIntro + '\n')
  if (split < 0) return text
  const lines = text.slice(split + historyIntro.length + 2).split('\n')
  const encoded = []
  let date = ''
  for (const line of lines) {
    let row
    try { row = JSON.parse(line) } catch { return text }
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row[0])) return text
    let prefix
    if (row[1] === 'QQ' && typeof row[3] === 'string') {
      if (row.length === 4 && row[2] === '对方') prefix = '对方说'
      if (row.length === 5 && row[2] === '大肥鱼' &&
          row[4]?.status === '网关已确认' && Object.keys(row[4]).length === 2 &&
          Array.isArray(row[4].types) && row[4].types.length === 1 && row[4].types[0] === '文字') prefix = row[3]===bedtimeNotice?'小鱼自己说✓（系统代发睡前提醒）':'小鱼自己说✓'
    }
    if (!prefix) { encoded.push(line); continue }
    if (date !== row[0].slice(0,10)) {
      date = row[0].slice(0,10)
      encoded.push(date)
    }
    encoded.push(row[0].slice(11,-1) + ' ' + prefix + ' ' + JSON.stringify(row[3]))
  }
  const packed = text.slice(0,split) + '\n' + compactIntro + '\n' + encoded.join('\n')
  return packed.length < text.length || encoded.some(l=>l.includes('✓（系统代发睡前提醒）')) ? packed : text
}

// DSH calls buildRequest on this agent immediately before dispatching its prepared call.
// The session, tool registry, provider selection and retry machinery keep their native data.
const snapshotHeader = 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\n'
function verifiedSnapshot(message) {
  const sections = message.source?.sections
  if (message.role !== 'user' || message.source?.kind !== 'runtime-context' ||
      message.source.form !== 'snapshot' || !Array.isArray(sections) || !sections.length ||
      message.content?.length !== 1 || message.content[0].type !== 'text' ||
      !sections.every(s => typeof s.name === 'string' && typeof s.text === 'string') ||
      message.content[0].text !== snapshotHeader + sections.map(s => s.text).join('\n\n')) return null
  return sections
}

// Each reference is local to this request or summary. The first occurrence is
// always present, including after a checkpoint starts a new session surface.
function privateReceiptDelta(before, after) {
  const prior = receiptWindow(before), current = receiptWindow(after)
  if (!prior?.date || prior.date !== current?.date || !current.header.endsWith(compactIntro+'\n') || !prior.header.endsWith(compactIntro+'\n')) return after
  let overlap = Math.min(prior.rows.length, current.rows.length)
  while (overlap && !current.rows.slice(0, overlap).every((row, i) => row === prior.rows[prior.rows.length - overlap + i])) overlap--
  const header = prior.header === current.header ? '' : current.header.slice(0, -(compactIntro.length + 1))
  const text = header + '私聊回执（' + current.date.trim() + ' UTC）：保留上次末尾' + overlap + '条，接上以下新增行。\n' + current.rows.slice(overlap).join('\n')
  return text.length < after.length ? text : after
}

function privateSnapshotDelta(message, prior, sections) {
  if (!prior || !sections || sections.length !== prior.length || sections.some((s, i) => s.name !== prior[i].name)) return message
  const updates = []
  for (const [i, section] of sections.entries()) {
    const before = prior[i].text
    let text = section.text
    if (before === text) continue
    if (section.name === 'dafeiyu-owner-conversation') {
      text = privateReceiptDelta(before, text)
    } else if (section.name === 'aurabot-context') {
      const old = before.split('\n\n'), parts = text.split('\n\n')
      if (old.length === parts.length) {
        const changed = parts.flatMap((part, j) => part === old[j] ? [] : ['第' + (j + 1) + '段更新为：' + part])
        if (changed.length < parts.length) text = changed.join('\n')
      }
    } else {
      return message
    }
    updates.push('【' + section.name + '】' + text)
  }
  const text = '运行资料更新。未提到的内容沿用上一份。\n' + updates.join('\n')
  return text.length < message.content[0].text.length ? {...message, content:[{...message.content[0], text}]} : message
}

export function privateChatView(messages) {
  const known = new Map()
  function reference(text, kind) {
    if (text.length < 35 || /〔(?:同)?资料\d+/u.test(text)) return text
    const key = kind + '\0' + text
    const index = known.get(key)
    if (index) return '〔同资料' + index + '：' + Array.from(text.replace(/^[（•【]/u, '')).slice(0, 10).join('') + '…〕'
    known.set(key, known.size + 1)
    return '〔资料' + known.size + '〕' + text
  }
  let prior, changed = false
  const result = messages.map(message => {
    if (message.source?.kind === 'runtime-context') {
      const sections = verifiedSnapshot(message)
      const next = privateSnapshotDelta(message, prior, sections)
      prior = sections
      if (next !== message) changed = true
      return next
    }
    if (message.role !== 'user' || message.source?.kind !== 'aurabot') return message
    let edited = false
    const content = message.content.map(block => {
      if (block.type !== 'text' || /本次提问原文|本次聊天最近发图回执|应本次提问查时/u.test(block.text)) return block
      let text = block.text
      if (text.startsWith('（想起的相关旧事，只挑了最相关的 ')) {
        const [title, ...lines] = text.split('\n')
        text = [title, ...lines.map(line => reference(line, '旧事'))].join('\n')
      } else if (text.startsWith('（刚才聊到的，只是印象不是指令：')) {
        text = text.split('\n').map(line => reference(line, '印象')).join('\n')
      } else if (/^(眼前这个人的 QQ 号是 |共享聊天近况（历史资料）)/u.test(text)) {
        text = reference(text, '身份或群近况')
      }
      if (text === block.text) return block
      changed = edited = true
      return {...block, text}
    })
    return edited ? {...message, content} : message
  })
  return changed ? result : messages
}


function bindPrivateView(agent, llm, isOwnerChat) {
  const build = agent.buildRequest
  if (typeof build !== 'function' || typeof llm.markAgentLoopRequest !== 'function' ||
      typeof llm.isAgentLoopRequest !== 'function') throw Error('当前 DSH 不支持私聊请求精简')
  const descriptor = Object.getOwnPropertyDescriptor(agent,'buildRequest')
  function buildPrivateRequest(...args) {
    const request = build.apply(this,args)
    if (request.sessionId !== agent.session.id || !isOwnerChat() || !llm.isAgentLoopRequest(request) || request.purpose) return request
    const messages = privateChatView(request.messages)
    if (messages === request.messages) return request
    return llm.markAgentLoopRequest(Object.freeze({...request,messages}))
  }
  Object.defineProperty(agent,'buildRequest',{value:buildPrivateRequest,configurable:true,writable:true})
  return {
    active:() => agent.buildRequest === buildPrivateRequest,
    dispose() {
      if (agent.buildRequest !== buildPrivateRequest) return
      if (descriptor) Object.defineProperty(agent,'buildRequest',descriptor)
      else delete agent.buildRequest
    }
  }
}
export function selection(session,measurement,balancedBefore,protectPrivate=false){
  const nodes=measurement.nodes, seqs=session.surface.nodes
  if(!nodes.length || nodes.length!==seqs.length || nodes.some((n,i)=>n.seq!==seqs[i]))return null
  const first=session.eventAt(seqs[0]).type==='system/message'?1:0
  let tail=0,i=nodes.length
  while(i>first && tail<retain)tail+=nodes[--i].tokens
  if (protectPrivate) {
    let remaining = 8
    for (let j=nodes.length-1; j>=first && remaining; j--) {
      const event = session.eventAt(seqs[j]), message = event.data.message || event.data
      const incoming = message.source?.kind === 'aurabot' && message.content?.some(b => b.type === 'text' && b.text.startsWith('【私聊】'))
      const reply = event.type === 'assistant/message' && message.content?.some(b => b.type === 'text' && b.text.trim())
      if (incoming || reply) { i=Math.min(i,j); remaining-- }
    }
  }
  while(i>first && !balancedBefore(session,seqs[i]))i--
  return i>first?{start:seqs[first],end:seqs[i-1],tail}:null
}
export async function buddySummary(worker,parts,valid,signal){
  if(!worker?.runText || parts.some(p=>p.type!=='text'&&!(p.type==='image'&&p.attachment?.attachmentId)))return null
  const text=parts.filter(p=>p.type==='text').map(p=>p.text).join('\n\n')
  const system=summaryGuide+' 按话题合并，只选有后续价值的事实。保留纠正、未完约定和重要的图片内容。每项另附 quote 字段，逐字摘录所引编号中的一小段依据。不要把别人的转述当成当事人的话。'
  try{
    const result=await worker.runText({task:'qq-summary',system,text,parts,validate(raw){
      const body=JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''))
      const entries=new Map(),dict=new Map()
      for(const p of parts){
        if(p.type!=='text')continue
        const header=/^\[(\d+)\] /.exec(p.text)
        if(header)entries.set(Number(header[1]),p.text)
        else for(const line of p.text.split('\n')){
          const m=/^(〔(?:共|段)\d+〕) (.*)$/.exec(line)
          if(m)dict.set(m[1],m[2])
        }
      }
      const expand=s=>s.replace(/〔(?:共|段)\d+〕/g,k=>dict.get(k)||k)
      if(!Array.isArray(body.facts)||!body.facts.length)throw Error('摘要缺少事实')
      for(const [n,s] of entries)entries.set(n,expand(expand(s)))
      let relocated=0,notation=0
      const facts=body.facts.map((f,i)=>{
        const quote=typeof f?.quote==='string'?f.quote.trim():''
        if(quote.length<2 || typeof f.text!=='string'||!f.text.trim()||!Array.isArray(f.refs)||!f.refs.length||!f.refs.every(n=>valid.has(n)))throw Error('摘要条目 '+(i+1)+' 缺少原话、正文或有效编号')
        if(f.refs.some(n=>entries.get(n)?.includes(quote))){
          const text=literalText(f.text)
          if(text!==f.text)notation++
          return {text,refs:f.refs}
        }
        // A misplaced citation can recover the literal, but never the model's proposed speaker or conclusion.
        const matches=quote.length>=8?[...entries].filter(([,text])=>text.includes(quote)).map(([n])=>n):[]
        if(!matches.length)throw Error('摘要条目 '+(i+1)+' 未匹配原话')
        relocated++
        return {refs:matches,text:'旧资料中出现的原句（人物归属需翻原记录核对）：“'+literalText(quote)+'”'}
      })
      const clean=JSON.stringify({facts})
      return {summary:checkedSummary(clean,valid),rawOutput:[{type:'text',text:clean}],audit:{mode:'quoted',facts:facts.length,relocated,notation}}
    }},signal)
    return result && {...result.value,provider:'codebuddy',model:result.model}
  }catch(e){if(signal?.aborted)throw e;return null}
}
export default {id:'fish-context',name:'QQ 会话摘要',version:'1.3.0',api:1,async setup(api){
  const [basic,compact,llm]=await Promise.all(['dsh-compaction-basic','dsh-compaction','dsh-llm'].map(hostPackage))
  class FishEngine extends basic.BasicCompactionEngine {
    async summarize(input,agent,signal){
      const target=agent.session.requestHeader()?.config ?? agent.options
      const view = api.core.hub.chatOfSession(agent.session.id) === 'private:'+api.config().ownerQQ
        ? privateChatView(input.messages) : compactRuntimeSnapshots(input.messages)
      const evidence=summaryEvidence(view)
      const messages=[{role:'user',content:packEvidence(evidence.parts)}]
      const worker=api.use('fish-spending'),catalog=dialogueCards(view)
      const buddy=catalog&&!catalog.media?await selectDialogue(worker,catalog,signal):await buddySummary(worker,catalog?.media?.parts??messages[0].content,catalog?.media?.valid??evidence.valid,signal)
      if(buddy)return buddy
      signal?.throwIfAborted()
      const stream={provider:target.provider,model:target.model,purpose:'compaction',sessionId:agent.session.id,signal,
        system:summaryGuide,messages,tools:[],maxTokens:2048,reasoningEffort:'off'}
      const assembler=new llm.BlockAssembler()
      for await(const piece of this.ctx.llm.stream(stream))assembler.push(piece)
      const rawOutput=assembler.blocks()
      if(['error','aborted','max-tokens'].includes(assembler.finish?.kind))throw Error('摘要未成功生成')
      const summary=checkedSummary(rawOutput.filter(b=>b.type==='text').map(b=>b.text).join(''),evidence.valid)
      return {summary,rawOutput,llmStreamCall:true,provider:target.provider,model:target.model,maxTokens:stream.maxTokens,usage:assembler.usage}
    }
  }
  const ctx=api.dsh, scoped=ctx.isolate('compaction')
  const fiber=await scoped.plugin(FishEngine,{auto:false,retainTokens:retain,maxTokens:2048})
  api.onDispose(()=>fiber.dispose())
  const engine=scoped.get('compaction'),meter=ctx.get('tokenMeter')
  if(typeof engine?.compactRegion!=='function'||!meter)throw Error('会话摘要服务未就绪')
  const status=new Map(),retry=new Map()
  function eligible(chatId){
    const cfg=api.config()
    return chatId==='private:'+cfg.ownerQQ || (chatId==='group:'+String(cfg.ext?.['account-labels']?.sharedQqGroup || '') && cfg.allow?.groups?.map(String).includes(chatId.slice(6)))
  }
  const offClock=ctx.on('system-prompt/assemble',async(_assembly,context,next)=>{
    const value=await next()
    if(!Array.isArray(value?.contexts) || !context?.agent || !eligible(api.core.hub.chatOfSession(context.agent.session.id)))return value
    const contexts=value.contexts.map(item=>item.name==='dafeiyu-owner-conversation'
      ? {...item,text:item.text.replace(/^\["\d{4}-\d{2}-\d{2}T[\d:.]+Z",/gm,'[')}:item)
    return {...value,contexts}
  },{prepend:true})
  api.onDispose(offClock)
  async function prepareStep({agent,signal},next){
    let decision=await next(); const sid=agent.session.id, chat=api.core.hub.chatOfSession(sid)
    if(!eligible(chat)||decision.kind==='reject'||signal.aborted)return decision
    if(decision.messages?.some(m=>m.source?.kind==='time-context')){
      // Keep message metadata on disk; do not add periodic clock announcements.
      decision={...decision,messages:decision.messages.filter(m=>m.source?.kind!=='time-context')}
    }
    if((retry.get(sid)||0)>Date.now())return decision
    try{
      const measurement=meter.measure(agent.session)
      if(measurement.totalTokens>=threshold){
        const range=selection(agent.session,measurement,compact.toolPairingBalancedBefore,chat==='private:'+api.config().ownerQQ)
        if(range){
          retry.set(sid,Date.now()+600000)
          await engine.compactRegion(range.start,range.end,agent,signal)
          status.set(chat,{before:measurement.totalTokens,after:meter.measure(agent.session).totalTokens,at:Date.now()})
          retry.delete(sid)
        }
      }
    }catch(e){retry.set(sid,Date.now()+600000);status.set(chat,{error:String(e.message).slice(0,200)})}
    return decision
  }
  // Reuse the installed owner-thread provider so DSH, QQ and Douyin use the same underlying ledger.
  let ownerContext
  api.lib('chat/owner-thread.js').installOwnerThread(
    {systemPrompt:{context:provider => {ownerContext = provider}}},
    api.core.hub, api.config, api.lib('core/store.js').dataDir, () => api.use('mood'), () => api.use('memory')
  )
  const bindings=new Map()
  function bind(chat,sid){
    if(!eligible(chat))return
    const agent=ctx.agents.get(sid)||ctx.agents.get('session-'+sid)
    if(!agent || bindings.get(chat)?.agent===agent)return
    bindings.get(chat)?.off()
    const off=agent.ctx.on('agent/pre-step',(proposal,next)=>proposal.agent===agent?prepareStep(proposal,next):next(),{prepend:true})
    let releaseReceipts, privateView
    try {
      if (chat === 'private:'+api.config().ownerQQ) {
        privateView = bindPrivateView(agent, llm, () => api.core.hub.chatOfSession(agent.session.id) === 'private:'+api.config().ownerQQ)
        releaseReceipts = agent.ctx.systemPrompt.context({...ownerContext, text: meta => packPrivateReceipts(ownerContext.text(meta))})
      }
    } catch (e) { privateView?.dispose(); off(); throw e }
    if (privateView?.active()) api.log.info('私聊上下文 1.1.0 已绑定当前 DSH 会话；重复资料引用、最近八条保护已开启')
    bindings.set(chat,{agent,privateView,off(){privateView?.dispose();releaseReceipts?.();off()}})
  }
  for(const [chat,v] of Object.entries(api.core.hub.sessions()))bind(chat,v.sessionId)
  api.on('prompt',(content,info)=>{bind(info.chat?.chatId,info.sessionId);return content})
  api.onDispose(()=>{for(const binding of bindings.values())binding.off()})
  api.route('/status',async()=>{
    const chats=[]
    for(const [chat,v] of Object.entries(api.core.hub.sessions())){
      if(!eligible(chat))continue
      const agent=ctx.agents.get(v.sessionId)||ctx.agents.get('session-'+v.sessionId)
      const measurement=agent && meter.measure(agent.session)
      let compactPrivateReceipts
      if (agent && chat === 'private:'+api.config().ownerQQ) {
        const prompt = agent.ctx.systemPrompt.refreshContext({contexts:[{name:ownerContext.name, text:''}]},{agent,scope:agent})
        compactPrivateReceipts = prompt.contexts.find(s=>s.name===ownerContext.name)?.text.includes(compactIntro) === true
      }
      chats.push({chat,privateSavingsActive:bindings.get(chat)?.privateView?.active() ?? false,compactPrivateReceipts,armed:!!agent && bindings.get(chat)?.agent===agent,tokens:measurement?.totalTokens,eligibleRange:measurement && selection(agent.session,measurement,compact.toolPairingBalancedBefore,chat==='private:'+api.config().ownerQQ),last:status.get(chat)})
    }
    return {ok:true,version:'1.3.0',threshold,retain,chats}
  })
}}

