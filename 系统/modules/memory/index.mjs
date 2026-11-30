// Extend the two read-only panel views. The built-in module still owns memory storage and tools.
import fs from 'node:fs'
import path from 'node:path'
import {contacts} from './contacts.mjs'
const builtin=(await import(new URL('modules/memory/index.js?attribution=4',globalThis.aurabot.src))).default
export default {
  id:'memory', name:'记忆', version:'1.2.0', api:1, tab:'mood',
  description:'长期记忆与人物墙，在墙上显示共享 QQ 群的成员。',
  setup(api) {
    const book=contacts(api.dataDir('人物往来.json'))
    const enabled=()=>Boolean(api.config().enabled && api.config().memory?.enabled && !api.config().dryRun)
    const owner=()=>String(api.config().ownerQQ||'')
    const refs=api.dataDir('转达出处.json')
    const manifest=fs.existsSync(refs)?JSON.parse(fs.readFileSync(refs,'utf8')):null
    const turns=manifest && process.env.FISH_LIFE && manifest.fish===JSON.parse(fs.readFileSync(path.join(process.env.FISH_LIFE,'身份.json'),'utf8')).id?manifest.turns:[]
    const syncRelays=days=>{
      if(enabled())for(const d of days)book.relay(api.core.hub.chatLogOf(d),owner(),turns)
    }
    syncRelays(api.core.hub.chatLogDays())
    api.on('message',msg=>{
      if(msg.kind==='private' && String(msg.userId)===owner())
        api.later(500,()=>syncRelays([...api.core.hub.chatLogDays()].sort().slice(-1)),'关联转达原话')
    })
    api.on('prompt',(content,{chat,queryText,prevText})=>{
      if(!enabled()||!queryText)return content
      const group=chat?.kind==='group' && (api.config().allow?.groups||[]).map(String).includes(String(chat.groupId))
      const priv=chat?.kind==='private' && String(chat.userId)===owner()
      if(!group&&!priv)return content
      const previous=String(prevText||'')
      const hint=group?book.groupRecall(String(queryText),previous):book.recall(String(queryText))
      return hint?[{type:'text',text:(group?'与当前话题有关的人物关系和共同经历：':'人物往来记录（引号内是历史发言）：')+hint},...content]:content
    })
    let snapshot
    async function roster() {
      const cfg=api.config(), group=String(cfg.ext?.['account-labels']?.sharedQqGroup || '')
      if (!/^\d+$/.test(group) || !cfg.allow?.groups?.map(String).includes(group)) return []
      if (snapshot?.group===group && snapshot.until>Date.now()) return snapshot.rows
      let members
      try {
        members=await api.onebot('get_group_member_list',{group_id:Number(group)},{timeoutMs:3500,retries:0})
        if (!Array.isArray(members)) throw Error('成员名单未返回')
      } catch { return snapshot?.group===group ? snapshot.rows : [] }
      let groupName=api.core.hub.groupNames?.get?.(group) || group
      if (groupName===group) {
        try { groupName=(await api.onebot('get_group_info',{group_id:Number(group)},{timeoutMs:2500,retries:0}))?.group_name || group } catch {}
      }
      const active=new Map()
      for (const day of api.core.hub.chatLogDays()) for (const row of api.core.hub.chatLogOf(day)) {
        if (row.chatId!=='group:'+group || !row.uid || row.kind==='seen' || row.forgottenAt) continue
        const id=String(row.uid)
        active.set(id,Math.max(active.get(id) || 0,Number(row.t) || 0))
      }
      const rows=members.filter(m=>/^\d+$/.test(String(m.user_id)) && String(m.user_id)!==String(cfg.botQQ))
        .map(m=>({qq:String(m.user_id),name:String(m.card || m.nickname || m.user_id),notes:0,tags:[],
          lastActive:active.get(String(m.user_id)) || 0,groups:[{id:group,name:groupName}],
          isOwner:String(m.user_id)===String(cfg.ownerQQ),hasInsights:false,hasRelations:false}))
      snapshot={group,rows,until:Date.now()+60000}
      return rows
    }
    function merge(person,member) {
      if (!member) return person
      if (!person) return member
      const groups=new Map((person.groups || []).map(g=>[g.id,g]))
      groups.set(member.groups[0].id,member.groups[0])
      return {...person,name:person.name || member.name,lastActive:Math.max(person.lastActive || 0,member.lastActive),groups:[...groups.values()]}
    }
    const memory=builtin.setup({...api,route(endpoint,handler){
      if (endpoint==='/profiles/save') return api.route(endpoint,async req=>{
        const {qq,text}=await api.core.http.body(req)
        const id=String(qq || '')
        if(!/^\d+$/.test(id)) return {ok:false,message:'无效账号'}
        let name=''
        for(const day of [...api.core.hub.chatLogDays()].sort().reverse()){
          const row=api.core.hub.chatLogOf(day).findLast(r=>String(r.uid || '')===id && r.who && !r.forgottenAt)
          if(row){name=row.who;break}
        }
        api.use('memory').setProfile(id,String(text || ''),name)
        return {ok:true}
      })
      if (endpoint==='/persona/overview') return api.route(endpoint,async req=>{
        const overview=await handler(req)
        if (!overview.ok) return overview
        const people=new Map([...overview.list,...book.list()].map(p=>[p.qq,p]))
        for (const p of await roster()) people.set(p.qq,merge(people.get(p.qq),p))
        return {...overview,list:[...people.values()].sort((a,b)=>Number(b.isOwner)-Number(a.isOwner) || b.lastActive-a.lastActive || a.qq.localeCompare(b.qq))}
      })
      if (endpoint==='/persona/person') return api.route(endpoint,async req=>{
        const id=String(api.core.http.query(req).qq || '')
        const external=book.detail(id)
        if(external)return external
        const detail=await handler(req)
        const member=(await roster()).find(p=>p.qq===id)
        if (!member) return detail
        if (detail.ok) return {...detail,person:merge(detail.person,member)}
        return {ok:true,person:member,shortTerm:null,notes:[],gists:[],insights:[],styles:[],relations:[]}
      })
      return api.route(endpoint,handler)
    }})
    return {...memory,rememberContactAnswer:(p,u,id,text,current)=>enabled()&&book.answer(p,u,id,text,current),contactHistory:(platform,uid,q,exclude,before)=>enabled()?book.history(platform,uid,q,exclude,before):'',ownerContactRecall:q=>enabled()?book.recall(String(q||'')):'',observeContactReplies:(platform,rows)=>{
      if(enabled()&&!api.use('token-budget')?.fishMeter?.rest?.interval())book.observe(platform,rows)
    }}
  }
}
