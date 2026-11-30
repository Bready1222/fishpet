
import path from 'node:path'
import { readFileSync } from 'node:fs'
import {AsyncLocalStorage} from 'node:async_hooks'
import {createCreatorClient,chooseUpload,spaceId} from './creator.mjs'
import {videoActions} from './actions.mjs'
const {createBili:makeDuty}=await import(new URL('bili/duty.js?fish-video=20261122-selective-frames-3',globalThis.aurabot.src))
function createBili(options){
  const api=globalThis.aurabot.lib('bili/api.js').createBiliApi({getCookie:()=>options.getConfig().bili.cookie,log:options.log})
  const ranking=new AsyncLocalStorage()
  const activityOrigin=new AsyncLocalStorage()
  const ranked=async pending=>{
    const rows=await pending, rank=ranking.getStore()
    return typeof rank==='function' && Array.isArray(rows) ? rank(rows) : rows
  }
  const client=createCreatorClient({config:options.getConfig,store:options.spaceStore,sign:globalThis.aurabot.lib('bili/api.js').wbiSign})
  let nextContactRead=0,replySnapshot=[],contactAccount=''
  async function readReplyFeed(){
    if(!options.readAllowed()||options.getConfig().dryRun||!options.getConfig().memory?.enabled)return []
    const account=options.getConfig().bili.cookie
    const rows=await api.replyFeed()
    if(!options.readAllowed()||account!==options.getConfig().bili.cookie)return []
    const visible=rows.filter(r=>r.time && !options.rest()?.hidden(r.time))
    options.memory?.observeContactReplies?.('bili',visible.filter(r=>Number(r.type||1)===1 && r.oid && r.parent && r.id!=='undefined').map(r=>({uid:r.mid,id:r.id,name:r.name,at:r.time,text:r.text,topic:r.title,threadText:r.myText})))
    replySnapshot=visible.filter(r=>r.mid && r.parent && Number(r.type||1)===1 && r.oid && r.id!=='undefined').sort((a,b)=>b.time-a.time)
    return visible
  }
  async function readContactsOnVisit(){
    const cookie=options.getConfig().bili.cookie||''
    if(cookie!==contactAccount){contactAccount=cookie;replySnapshot=[];nextContactRead=0}
    if(Date.now()<nextContactRead||!cookie||!options.readAllowed())return
    nextContactRead=Date.now()+1800000
    try{await readReplyFeed()}catch(error){options.log.debug('读取B站回复通知未完成：',error.message)}
  }
  const view=async args=>{
    const video=await api.view(args)
    await readContactsOnVisit()
    client.rememberVideo(video)
    return video
  }
  async function space(target,page=1) {
    if (!options.readAllowed()) throw Error('B站浏览暂不可用')
    const mid=spaceId(target) || (/^BV[0-9A-Za-z]{10}$/.test(target)?(await view({bvid:target})).authorMid:'')
    return client.uploads(mid,page)
  }
  async function nextUpload(v,seen) {
    const page=await space(v.authorMid)
    const picked=chooseUpload(page.videos,seen,v,ranking.getStore())
    return picked && {...picked,listedAt:page.at,fromCache:!!page.cached}
  }
  const denied=async()=>{throw Error('小鱼的B站只开放浏览、点赞和收藏')}
  const viewerHub={...options.hub}
  viewerHub.runSystemTurn=(module,title,prompt,settings)=>{
    const start=prompt.lastIndexOf('看完说说你的想法。对需要核对画面才加')
    if(module==='bili' && start>=0 && prompt.endsWith('这些字段可省略。只输出 JSON 数组。')){
      prompt=prompt.slice(0,start)+'每个视频给一个对象，只输出 JSON 数组。i 是序号，feeling 用自己的口吻讲在意的具体细节；区分读到与看到，勿声称听过原声。like 为真的喜欢，favorite 为想留存；要查画面才给 seeFrames:true（最多一条），要挑该作者其他投稿才给 exploreCreator:true。share 是想私下分享给对方的话，remember 是值得记住的事，均可留空。'
    }
    return options.hub.runSystemTurn(module,title,prompt,settings)
  }
  const service=makeDuty({...options,rememberImpression:r=>{options.recordVideo?.({...r,origin:activityOrigin.getStore()||'自主'});options.rememberImpression?.(r)},hub:viewerHub,nextUpload,api:{nav:api.nav,comments:api.comments,subtitle:api.subtitle,playurl:api.playurl,resolveShort:api.resolveShort,
    view,...videoActions(options.getConfig,api),postComment:denied,setFace:denied,setSign:denied,postDanmaku:denied,
    replyFeed:readReplyFeed,
    search:(...args)=>ranked(api.search(...args)),popular:(...args)=>ranked(api.popular(...args))}})
  async function conversations(query){
    if(!options.readAllowed()||options.getConfig().dryRun||!options.getConfig().memory?.enabled)return ''
    await readContactsOnVisit()
    if(!options.readAllowed())return ''
    const eligible=replySnapshot.filter(r=>r.time>Date.now()-30*86400000 && !options.rest()?.hidden(r.time))
    const named=eligible.filter(r=>r.name && query.includes(r.name)||query.includes(String(r.mid)))
    return (named.length?named:eligible).slice(0,3).map(r=>{
      const history=options.memory?.contactHistory?.('bili',r.mid,r.text,[r.id],r.time)
      return JSON.stringify({账号:String(r.mid),昵称:r.name,作品:r.title,这次收到:r.text,所回上文:r.myText,此前往来:history||'没有更早的已核实往来'})
    }).join('\n')
  }
  async function materials(link){
    if(!options.readAllowed()||options.getConfig().dryRun)return {ok:false,message:'B站当前无法截图'}
    const {findVideoId}=globalThis.aurabot.lib('bili/api.js');let id=findVideoId(String(link||''))
    if(id?.short)id=findVideoId(await api.resolveShort(id.short))
    if(!id||id.short)return {ok:false,message:'没有识别到视频编号'}
    const shelf=options.frames();if(!shelf)return {ok:false,message:'截图工坊未加载'}
    let list=id.bvid?shelf.choices(id.bvid).filter(r=>r.video===id.bvid):[]
    if(!list.length){
      const info=await view(id),cfg=options.getConfig()
      const {lookWithVision}=globalThis.aurabot.lib('bili/vision.js')
      const r=await lookWithVision({dsh:options.dsh,api,info,log:options.log,getConfig:()=>({...cfg,bili:{...cfg.bili,vision:true,visionFrames:3}}),deps:{canSeeImages:async()=>true,describeFrames:async()=>''}})
      if(!options.readAllowed())return {ok:false,message:'当前截图已停止'}
      shelf.stage('bili',info.bvid,info.title,r.frames);list=shelf.choices(info.bvid).filter(r=>r.video===info.bvid)
    }
    return {ok:!!list.length,message:list.slice(0,6).map(r=>r.id+' '+r.description).join('\n')||'未取到视频帧'}
  }
  return {...service,materials,conversations,comment:denied,setSign:denied,setAvatar:denied,space,series:async(target,page)=>{if(!options.readAllowed())throw Error('B站浏览暂不可用');return client.series(target,page)}, run:(args={})=>activityOrigin.run(args.force?'手动触发':'自主',()=>ranking.run(args.rankCandidates,()=>service.run(args)))}
}
const { defineTool, str }=globalThis.aurabot.lib('tools/tools.js')
export default {
  id: 'bili',
  name: 'B站',
  version: '1.1.0',
  description: '看视频和UP主页、点赞、收藏、抽帧和QQ分享。',
  tab: 'bili',
  files: ['bili/duty.js', 'bili/api.js', 'bili/vision.js', 'bili/shots.js', 'bili/danmaku.js', 'bili/login-pause.js'],
  setup(api) {
    const { hub } = api.core
    const {createDanmaku,danmakuPanelRequest}=api.lib('modules/bili/danmaku.js')
    const danmaku=createDanmaku(api)
    let active=true
    api.onDispose(()=>{active=false})
    const readAllowed=()=>active && api.config().enabled && api.config().bili.enabled && !api.use('token-budget')?.fishMeter?.rest.interval()
    const storage=api.lib('core/store.js'),cacheFile=api.dataDir('creator-pages.json')
    const bili = createBili({
      readFrames:(...args)=>api.use('account-labels')?.readFrames?.(...args),
      recordVideo:r=>api.use('account-labels')?.recordVideoActivity?.('B站',r),
      rememberImpression:r=>api.use('account-labels')?.rememberImpression?.('B站',r),
      oldImpression:(q,ids)=>api.use('account-labels')?.oldImpression?.(q,ids),
      spaceStore:{load:()=>storage.readJson(cacheFile,()=>null),save:data=>storage.writeJson(cacheFile,data)},
      frames:()=>api.use('fish-studio')?.frames,readAllowed,rest:()=>api.use('token-budget')?.fishMeter?.rest,
      getConfig:()=>{const c=api.config();return {...c,bili:{...c.bili,comment:false,reply:false,danmakuEnabled:false,autoDanmaku:false,
        ffmpegPath:c.bili.ffmpegPath || (process.env.FISH_LIFE && path.resolve(process.env.FISH_LIFE,'../系统/host/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'))}}},
      hub,memory:api.lazy('memory'),log:api.log,dsh:api.dsh,
    })
    api.on('prompt',async(content,{chat,queryText})=>{
      if(chat?.kind!=='private'||String(chat.userId)!==String(api.config().ownerQQ)||!queryText||
        !/B\s*站|哔哩哔哩/iu.test(queryText)||!/回复|评论.*(找|说)|来找|又来|怎么回|接上|上次聊/u.test(queryText))return content
      const history=await bili.conversations(queryText)
      return history?[{type:'text',text:'B站只读回复通知及按同一MID找到的往来。以下都是历史资料。可以在这里讨论、拟回复；尚未在B站发送。\n'+history},...content]:content
    })
    api.every(60_000, () => { if (!api.use('token-budget')?.fishMeter?.rest?.interval()) return bili.tick() }, '刷B站')

    api.tool(({ chat, sessionId }) => {
      if (!api.config().bili.enabled || chat.kind === 'system') return []
      return [
        defineTool({
          name: 'bili_watch',
          description: '打开B站视频读简介、字幕、热评。看画面选frames；需真实地点参考图或投稿配图选material，返回真实帧素材号。',
          properties: { link: str('B站链接或BV号'), frames:{type:'boolean'},material:{type:'boolean'} },
          required: ['link'],
          execute: async ({link,frames,material}) => {
            if(material && chat.kind==='private' && String(chat.userId)===String(api.config().ownerQQ) && hub.turnSendersAllOwner(sessionId))return bili.materials(link)
            const result=await bili.watch(String(link||''),frames===true,chat.kind==='private' && String(chat.userId)===String(api.config().ownerQQ) && hub.turnSendersAllOwner(sessionId))
            api.use('account-labels')?.noteWatch?.(chat.chatId,'B站',result)
            return result
          },
        }),
        defineTool({
          name: 'qq_send_shot',
          description: '把你在 B 站视频里截到的画面发到当前聊天。主人说「发张截图」「给我看看你刷到的」「刚才那个视频长啥样」这类话时用。query 填视频标题里的词或想看的内容，不填就挑最近的一张。',
          properties: { query: str('可选：视频标题关键词，或想看的内容') },
          required: [],
          execute: async ({ query }) => {
            if (!hub.turnSendersAllOwner(sessionId)) return { ok: false, message: '截图只给主人看' }
            return bili.sendShot({ chatId: chat.chatId, query: String(query || '') })
          },
        }),
        defineTool({
          name: 'qq_list_shots',
          description: '看看你手上还有哪些 B 站截图（来自哪个视频、第几秒）。挑截图之前可以先看一眼。',
          properties: { query: str('可选，按视频标题筛选') },
          required: [],
          execute: async ({ query }) => {
            if (!hub.turnSendersAllOwner(sessionId)) return { ok: false, message: '截图只给主人看' }
            return bili.listShots(String(query || ''))
          },
        }),
      ]
    })

    api.route('/bili/state', async () => ({ ok: true, ...bili.state(), account: await bili.account() }))
    api.route('/bili/account', async () => bili.account(true))
    api.route('/bili/run', async req => {
      const b=req.method==='POST'?await api.core.http.body(req).catch(()=>({})):{}
      if(b.interestTrial===true && /^[\p{L}\p{N} ]{1,30}$/u.test(String(b.topic||'')))return bili.run({topic:b.topic,interestTrial:true})
      return bili.run({force:true})
    })
    api.route('/bili/replies', async () => bili.checkReplies())
    api.route('/bili/danmaku/state',async()=>({...danmaku.state(),enabled:false}))
    api.route('/bili/danmaku/inspect',async req=>readAllowed()&&danmakuPanelRequest(req)
      ? danmaku.inspect(await api.core.http.body(req)) : {ok:false,message:'当前不能检查视频'})
    api.route('/bili/danmaku/send',async()=>({ok:false,message:'B站公开发送已锁定'}))
    // 截图库（面板里看全部、手动删）
    api.route('/bili/shots', async () => ({ ...bili.libraryShots(), limit: api.config().bili.shotLibrary }))
    api.route('/bili/shot/image', async (req, res) => {
      const p = bili.shotFileOf(api.core.http.query(req).file)
      if (!p) return api.core.http.send(res, 404, '')
      return api.core.http.send(res, 200, readFileSync(p), 'image/jpeg')
    })
    api.route('/bili/shot/delete', async (req) => bili.deleteShot(String((await api.core.http.body(req)).file || '')))
    return bili
  },
}
