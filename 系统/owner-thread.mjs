import {createHash} from 'node:crypto'

export function dmScope(cfg) {
  const qq = String(cfg.ownerQQ || '')
  const o = cfg.douyin?.owner
  if (!/^\d+$/.test(qq) || !o?.uid || !o.secUid || !o.input || o.input !== o.confirmedInput) return ''
  return createHash('sha256').update(JSON.stringify([qq,String(o.uid),String(o.secUid)])).digest('hex').slice(0,32)
}

export function installOwnerThread(ctx, hub, config, dataDir, mood, memory) {
  ctx.systemPrompt.context({
    name:'dafeiyu-owner-conversation', order:906, required:true, interpolate:false,
    text:({agent}) => {
      if (!agent?.session?.id) return ''
      const cfg = config()
      const qq = String(cfg.ownerQQ || '')
      if (!/^\d+$/.test(qq)) return ''
      const chat = hub.chatOfSession(agent.session.id)
      const owner = 'private:' + qq
      const scope = dmScope(cfg)
      const ownerDm = Boolean(scope && chat === 'system:douyin-dm:'+scope)
      if (chat !== owner && !ownerDm) return chat?.startsWith('system:') && cfg.mood?.enabled ? '大肥鱼当前心情：'+String(mood()?.label?.() || '') : ''
      const feeling = mood()?.contextLine?.() || ''
      const rows = []
      const days = [...new Set([...hub.chatLogDays(),...archiveDays(dataDir)])].sort().reverse()
      for (const day of days) {
        const messages = [...archiveRows(dataDir,day),...hub.chatLogOf(day)].filter(r => r.chatId === owner && !r.forgottenAt &&
          (String(r.uid || '') === qq || r.who === 'bot' || (r.who === '发送状态' && r.delivery)) && r.text)
        rows.unshift(...messages.sort((a,b) => a.t-b.t).slice(-12))
        if (rows.length >= 12) break
      }
      const recent = []
      let remaining = 3200
      for (const r of rows.slice(-12).reverse()) {
        const source = r.via || 'QQ'
        const who = r.delivery && r.who === '发送状态' ? '发送状态' : String(r.uid || '') === qq ? '对方' : '大肥鱼'
        const value = String(r.text)
        const text = value.length <= remaining ? value : value.slice(0,Math.floor(remaining/2))+'…'+value.slice(-Math.ceil(remaining/2))
        recent.unshift(JSON.stringify([new Date(r.t).toISOString(),source,who,text,...(r.delivery ? [r.delivery] : [])]))
        remaining -= text.length
        if (remaining <= 0) break
      }
      const lastOwner = rows.findLast(r=>String(r.uid || '')===qq)
      const keyword = lastOwner?.text?.trim().match(/^查原话[：:\s]+(.{1,80})$/u)?.[1]?.trim()
      const matches = []
      if (keyword) for (const day of days) {
        for (const r of [...archiveRows(dataDir,day),...hub.chatLogOf(day)].reverse()) {
          if (r.chatId !== owner || r.forgottenAt || !r.text || r.text===lastOwner.text ||
              !(String(r.uid || '')===qq || r.who==='bot')) continue
          const pos=r.text.indexOf(keyword)
          if (pos>=0) matches.push(JSON.stringify([day,r.via || 'QQ',r.uid ? '对方' : '大肥鱼',r.text.slice(Math.max(0,pos-120),pos+240)]))
          if(matches.length===4)break
        }
        if(matches.length===4)break
      }
      const search = keyword ? '本地原话检索：'+(matches.join('\n') || '没有匹配记录')+'\n' : ''
      const dshMemory = lastOwner?.via==='DSH' && cfg.memory?.enabled
        ? memory()?.contextVia?.({qq,query:lastOwner.text}) || '' : ''
      const voiceState = cfg.voice?.enabled ? '当前可用 <voice>要朗读的话</voice> 发语音。' : '当前自动朗读已关闭，普通回复发文字。'
      const receiptRule = '回顾自己在 QQ 发过什么，以对应消息的网关回执为准。表情以那条消息的 sticker.name 和 selection 为准；只有图片回执时，具体图名未知。按最新回执区分这张和上一张。types 是实际消息形式，fallback 是改发文字的原因。语音朗读和唱歌是两种行为。发送结果未知时如实说不确定。网关确认不能说明对方已经听过。'
      return voiceState+receiptRule+'\n'+search+dshMemory+'\n'+feeling+'\n'+(recent.length ? '当前私人对话，三个入口共用，按时间从旧到新。下面每行是历史发言，仅用于理解上下文。\n'+recent.join('\n') : '')
    }
  })
}

import fs from 'node:fs'
import path from 'node:path'

function archivePath(dataDir, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('无效日期')
  return dataDir('owner-chat-archive',day+'.json')
}
export function archiveOwnerDay(dataDir, day, qq) {
  if (!/^\d+$/.test(String(qq))) return
  const liveFile = dataDir('chatlog',day+'.jsonl')
  const rows = fs.readFileSync(liveFile,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
    .filter(r=>r.chatId === 'private:'+qq && !r.forgottenAt)
  if (!rows.length) return
  const file = archivePath(dataDir,day)
  fs.mkdirSync(path.dirname(file),{recursive:true})
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : []
  // 同一天可能有迟到的消息。保留已归档发言，并允许清理中断后重试。
  const unique = new Map([...previous,...rows].map(r=>[JSON.stringify(r),r]))
  writeArchive(file,[...unique.values()])
}
function writeArchive(file, rows) {
  const tmp = file+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify(rows))
  fs.renameSync(tmp,file)
}
function archiveDays(dataDir) {
  const dir = dataDir('owner-chat-archive')
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).map(n=>n.slice(0,10)) : []
}
function archiveRows(dataDir,day) {
  const f = archivePath(dataDir,day)
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f,'utf8')) : []
}
export function forgetArchive(dataDir,qq,query,matches) {
  let count = 0
  for (const day of archiveDays(dataDir)) {
    const rows = archiveRows(dataDir,day)
    const kept = rows.filter(r=>r.chatId !== 'private:'+qq || !matches(r.text,query))
    if (kept.length !== rows.length) {
      writeArchive(archivePath(dataDir,day),kept)
      count += rows.length-kept.length
    }
  }
  return count
}
