import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {read,put} from './state.mjs'
// AuraBot a138d14 resolves an existing agent before its first turn. DSH exposes
// workingDirectory.set(agent, absolutePath) for precisely this offline handoff.
export function patchResume(profile){
 const f=path.join(profile,'node_modules','dsh-aurabot-qq','src','chat','hub.js')
 const source=fs.readFileSync(f,'utf8')
 if(source.includes('entry?.fishRelocationTarget'))return
 const anchor='    // 模型 / 思考强度和设置不一致就切过去'
 if(!source.includes(anchor))throw Error('当前 AuraBot 版本与会话迁移补丁不匹配')
 const code=[
  '    if (entry?.fishRelocationTarget && entry.sessionId === sid) {',
  "      const wd = dsh.get('workingDirectory')",
  "      if (!wd?.set) throw Error('DSH 缺少会话目录迁移服务')",
  '      await wd.set(agent, workspaceDirOf(cfg))',
  '      const latest = map()',
  '      if (latest.chats[chat.chatId]?.sessionId === sid) {',
  '        delete latest.chats[chat.chatId].fishRelocationTarget',
  '        saveMap(latest)',
  '      }',
  '    }',''
 ].join('\n')
 const tmp=f+'.'+randomUUID()+'.tmp'
 fs.writeFileSync(tmp,source.replace(anchor,code+anchor));fs.renameSync(tmp,f)
}
export function markMovedChats(p,previous,current){
 if(!previous || previous===current)return
 const f=path.join(p.aura,'sessions.json')
 if(!fs.existsSync(f))return
 const map=read(f)
 for(const entry of Object.values(map.chats||{})) if(entry?.sessionId)entry.fishRelocationTarget=current
 put(f,map)
}
