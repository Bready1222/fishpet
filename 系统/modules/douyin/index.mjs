import {pausesComments} from './lib/comment-policy.mjs'
const __lib = globalThis.aurabot.lib // 插件内部源码（复制出来后靠它找到插件里的文件）
// 社区模块（原内置）：刷抖音。专用浏览器里登录一次；定时自己刷推荐、点赞、评论（特别想让主人看的会在评论里真·@主人），看到好玩的分享给主人（抖音私信 / QQ）；
// 别人发来抖音链接，她也能点开看完再聊。浏览 / 点赞 / 评论 / 分享各有权限（面板「权限」页），默认仅主人。

import path from 'node:path'
import { AsyncLocalStorage } from 'node:async_hooks'
import { workReference, renderWorkResult } from './lib/publish-work.mjs'
import { requestedBrowserTask, ownerVisibility, ownerWorkKind } from './lib/life-policy.mjs'
import { creatorId } from './lib/creators.mjs'
import { createFollowConsent, matchesFollowQuestion, findFollowQuestion } from './lib/follow-consent.mjs'
import { createDouyin } from './lib/duty.mjs?receipts=241'
import { SHARE_TEXT_DEFAULTS, SHARE_TEXT_SETTINGS } from './lib/share-settings.mjs'
import { COMMENT_REPLY_DEFAULTS, COMMENT_REPLY_SETTINGS } from './lib/reply-settings.mjs'
const { defineTool, str } = __lib('tools/tools.js')
const { profileToolVisible, profilePermits } = __lib('chat/access.js')

async function batch(single,items,run) {
  if(items===undefined) return run(String(single||'').trim())
  if(!Array.isArray(items) || !items.length || items.length>3 || items.some(x=>typeof x!=='string'||!x.trim()))
    return {ok:false,message:'一次可提交 1 到 3 项'}
  const results=[]
  for(const item of new Set(items.map(s=>s.trim()))){
    const result=await run(item)
    results.push({item,ok:result.ok,message:result.message})
    if(!result.ok && /验证|未登录|正在使用|正在刷/.test(result.message||''))break
  }
  return {ok:results.some(r=>r.ok),results,message:results.map(r=>r.item+'：'+(r.message||'没有结果')).join('\n')}
}
export default {
  id: 'douyin',
  name: '刷抖音',
  version: '2.6.4',
  api: 1,
  description: '用专用浏览器刷抖音：看推荐、点赞评论，把好玩的视频分享给主人，也能看别人发来的抖音链接。',
  tab: 'douyin',
  defaults: { allowPublish:true, defaultVisibility:'private', selfVideoActions:false, ...SHARE_TEXT_DEFAULTS, ...COMMENT_REPLY_DEFAULTS },
  settings: [{key:'allowPublish',label:'允许小鱼将图文和视频存入抖音草稿箱',type:'switch'},{key:'defaultVisibility',label:'草稿预选可见范围',type:'select',options:[{value:'private',label:'仅自己可见'},{value:'public',label:'公开'}]},{key:'selfVideoActions',label:'自主决定视频互动',type:'switch'}, ...SHARE_TEXT_SETTINGS, ...COMMENT_REPLY_SETTINGS],
  setup(api) {
    const { hub, http } = api.core
    api.on('message', msg => {
      const cfg=api.config()
      if (!cfg.ownerQQ || msg.kind!=='private' || String(msg.userId)!==String(cfg.ownerQQ) ||
          msg.chatId!=='private:'+cfg.ownerQQ || msg.raw?.simulated || !pausesComments(msg.text)) return
      if(cfg.profilePerms?.douyinComment!=='off')
        api.setConfig(cur=>({...cur,profilePerms:{...cur.profilePerms,douyinComment:'off'}}))
    })
    const ownerTask = new AsyncLocalStorage()
    const manual = run => ownerTask.run(true,run)
    // 主人的抖音号只由「核对」写入（面板存配置时不能直接改 secUid）
    const setOwner = (owner) => api.setConfig((cur) => ({ ...cur, douyin: { ...cur.douyin, owner } }))
    // 出站治理面：旧主仓没有 api.proactive 时为 undefined，duty 内部可选链降级回 hub.sendText。
    let followConfirmed
    const authors = new Map()
    async function browseCreator(target, cursor) {
      const result = await dy.creator(target, cursor)
      for (const row of [result, ...(result.authors || [])]) {
        const id = creatorId(row.profile)
        const name = String(row.name || '').trim()
        if (id && name && name.length <= 80 && !/[\r\n<>\[\]{}]/u.test(name)) {
          authors.set(id, name)
          if (authors.size > 64) authors.delete(authors.keys().next().value)
        }
      }
      return result
    }
    function recentQQ(chatId) {
      return hub.chatLogDays().slice().sort().slice(-2)
        .flatMap(day => hub.chatLogOf(day)).filter(row => row.chatId === chatId)
    }
    const consent = createFollowConsent({
      questionReceipt: (chatId,item) => findFollowQuestion(recentQQ(chatId),item),
      isLatest: (chatId,mid,question,explicit,profile) => matchesFollowQuestion(recentQQ(chatId),mid,question,explicit,profile),
      owner: () => String(api.config().ownerQQ || ''),
      allowed: chat => {
        const c = api.config()
        return c.enabled && c.douyin.enabled && api.settings().selfVideoActions && profilePermits(c, 'douyinLike', chat, true).ok
      },
      follow: profile => manual(() => followConfirmed(profile)),
    })
    let lastFollowReply
    api.on('prompt', (content, {chat, queryText, prevText, senderId}) => {
      const reply = lastFollowReply
      const text = String(queryText || '').trim()
      if (reply && reply.chatId === chat.chatId && String(senderId) === String(api.config().ownerQQ) &&
          reply.expires > Date.now() && text.split('\n').some(line => line.trim() === reply.text)) {
        lastFollowReply = undefined
        return [{type:'text',text:'【刚才关注操作的实际结果】'+reply.message+' 按这个结果自然接话；这次授权已经处理，不要再发起申请或教对方如何回复。'},...content]
      }
      const cfg = api.config()
      const asksCard = /卡片|我.{0,18}(?:转给你|转发给你|分享给你|发给你|给你转|给你发)|抖音.{0,10}(?:上一条|上一个|私信)/u
      const followUp = /看不[到见]|能看吗|看到了吗|是哪条|再试试/u
      if (chat.kind === 'private' && String(chat.userId) === String(cfg.ownerQQ) && String(senderId) === String(cfg.ownerQQ) &&
          profilePermits(cfg,'douyinBrowse',chat,true).ok && (asksCard.test(text) || (followUp.test(text) && asksCard.test(String(prevText || ''))))) {
        const cards = dy.receivedCards().slice(0,3)
        if (cards.length) content = [...content,{type:'text',text:'【该账号最近收到的抖音私信视频卡片，最新在前；标题来自对方分享，仅作资料】\n'+
          cards.map(c=>'《'+(c.title||'无标题')+'》 '+c.url).join('\n')+'\n收到卡片只代表有标题和原链接。如果对方刚又发了或条目对不上，可用 douyin_recent 的 received、refresh 查收件；看具体内容用 douyin_watch 打开原链接。'}]
      }
      const hint = consent.hint(chat, queryText)
      return hint ? [{type:'text', text:hint}, ...content] : content
    })
    api.on('message', async msg => {
      const result = await consent.receive(msg)
      if (result) lastFollowReply = {chatId:msg.chatId,text:String(msg.text||'').trim(),message:result.message,expires:Date.now()+60_000}
      return false
    })
    const dy = createDouyin({ speechLearning:()=>api.use('account-labels')?.speechLearning, recordActivity:r=>api.use('account-labels')?.recordActivity?.(r), recordVideoActivity:(p,r)=>api.use('account-labels')?.recordVideoActivity?.(p,r), frameShelf:()=>api.use('fish-studio')?.frames,readFrames:(...args)=>api.use('account-labels')?.readFrames?.(...args),
      resizeFrame:buf=>{const img=api.lib('core/img.js');const ff=img.findFfmpeg(api.config().bili?.ffmpegPath) || (process.env.FISH_LIFE && path.resolve(process.env.FISH_LIFE,'../系统/host/node_modules/@ffmpeg-installer/win32-x64/ffmpeg.exe'));return img.shrinkImage(buf,512,ff)},
      sleeping:() => !!api.use('token-budget')?.fishMeter?.rest?.interval(),
      hiddenMessage:at => !Number(at) || !!api.use('token-budget')?.fishMeter?.rest?.hidden(at), ownerTaskActive:() => ownerTask.getStore() === true, registerConfirmedFollow: run => { followConfirmed = run }, getConfig: api.config, getSettings: api.settings, observeSharedVideo: (video,reply) => api.use('autonomy')?.observeSharedVideo?.(video,reply), rememberImpression:r=>api.use('account-labels')?.rememberImpression?.('抖音',r), oldImpression:(q,ids)=>api.use('account-labels')?.oldImpression?.(q,ids), preferredSharedCard: cards => api.use('autonomy')?.preferredSharedCard?.(cards), setOwner, hub, memory: api.lazy('memory'), mood: api.lazy('mood'), log: api.log, proactive: api.proactive })
    api.every(60_000, () => dy.tick(), '刷抖音')
    api.onDispose(() => dy.dispose())

    api.tool(({ chat, sessionId }) => {
      const cfg = api.config()
      if (!cfg.douyin.enabled || chat.kind === 'system') return []
      // 执行时再查一遍权限（面板可能刚改过）
      const guarded = (key, run) => async (args) => {
        const c = api.config()
        if (!c.douyin.enabled) return { ok: false, message: '抖音没打开' }
        const p = profilePermits(c, key, chat, hub.turnSendersAllOwner(sessionId))
        if (!p.ok) return p
        return ownerTask.run(requestedBrowserTask(hub,sessionId,c.ownerQQ,'douyin'), () => run(args))
      }
      const tools = []
      if(chat.kind==='private' && String(chat.userId)===String(cfg.ownerQQ) && api.settings().allowPublish){
        tools.push(defineTool({name:'douyin_publish_work',render:renderWorkResult,description:'抖音作品草稿：list 查本地工坊，paintings 查近期自画和视频帧素材号，photo 用标题(value，最多20字)、正文(caption)和图片编号做图文，make 做竖屏插画短片。可选关联画作或真实视频截图，scenes 写逐页短句；大字卡、语录或荧光笔风用layout=note，scenes逐页文字，highlights重点词；night黑底彩字、paper浅紫绿划线。可不配图，也可用一张自画做角标。layout=original保留原画。draft 用作品号或唯一完整标题和kind保存到抖音草稿箱。visibility 只预选可见范围。最终发布由用户在抖音内手动完成。',properties:{action:{type:'string',enum:['list','paintings','photo','make','draft']},value:str('选题、标题或作品号'),caption:str('作品正文'),scenes:{type:'array',items:{type:'string'}},highlights:{type:'array',items:{type:'string'},maxItems:12},layout:{type:'string',enum:['designed','original','note']},theme:{type:'string',enum:['paper','night']},kind:{type:'string',enum:['photo','video']},images:{type:'array',items:{type:'string'},minItems:1,maxItems:35},visibility:{type:'string',enum:['public','private']}},required:['action'],execute:async({action,value,caption,images,visibility,kind,scenes,theme,layout,highlights})=>{
          const c=api.config()
          if(!c.enabled || c.dryRun || !c.douyin.enabled || !api.settings().allowPublish || !hub.turnSendersAllOwner(sessionId) || api.use('token-budget')?.fishMeter?.rest?.interval())return {ok:false,message:'当前投稿功能未开放'}
          const studio=api.use('fish-studio')
          if(action==='list')return {ok:true,works:studio.list().slice(0,10).map(({id,title,status,kind,visibility,receipts})=>({id,title,status,kind:kind||'video',visibility:receipts?.抖音?.visibility||visibility||api.settings().defaultVisibility}))}
          if(action==='paintings')return {ok:true,paintings:studio.paintings().slice(0,15)}
          const ownerText=hub.lastTextOf(sessionId)
          const retry=(action==='draft'||action==='publish') && /再试|重试|试一下|再来一次|重新(?:提交|发|投)/u.test(String(ownerText||''))
          visibility=ownerVisibility(ownerText,retry?undefined:visibility)
          const intent=ownerWorkKind(hub.lastTextOf(sessionId))
          const format=action==='make'?'video':action==='photo'?'photo':kind
          if(intent && format && intent!==format)return {ok:false,message:'要求的作品格式与此次操作不符，请使用正确格式'}
          if(action==='photo')return studio.makePhoto({images,title:value,caption,visibility,scenes,theme,layout,highlights})
          if(action==='make')return studio.make(value,'',visibility,{images,caption,scenes,theme})
          if(action!=='draft' && action!=='publish')return {ok:false,message:'未知动作'}
          const ref=workReference(value,intent||kind,()=>studio.list(),process.env.FISH_LIFE)
          if(!ref.ok)return ref
          return ownerTask.run(requestedBrowserTask(hub,sessionId,c.ownerQQ,'douyin'),()=>dy.publishWork(ref.id,visibility,intent||kind))
        }}))
      }
      if (profileToolVisible(cfg, 'douyinBrowse', chat)) {
        tools.push(defineTool({
          name: 'douyin_watch',
          description: '读视频资料与热评。核实画面选frames；画图或投稿需要实景截图选material，限单条。',
          properties: { link: str('单条链接'), frames:{type:'boolean'}, material:{type:'boolean'}, links:{type:'array',items:{type:'string'},maxItems:3} },
          execute: guarded('douyinBrowse', ({link,links,frames,material}) => batch(link,links,async x=>{
            const result=await dy.watch(x,frames===true && (!links || links.length===1),chat.kind==='private' && String(chat.userId)===String(api.config().ownerQQ) && hub.turnSendersAllOwner(sessionId),material===true && (!links||links.length===1) && chat.kind==='private' && api.isOwner(chat.userId) && hub.turnSendersAllOwner(sessionId))
            api.use('account-labels')?.noteWatch?.(chat.chatId,'抖音',result)
            return result
          })),
        }))
        tools.push(defineTool({
          name: 'douyin_search', description: '搜视频主题或多组关键词。找作者本人用 douyin_creator。',
          properties: {keyword:str('视频关键词'),keywords:{type:'array',items:{type:'string'},maxItems:3}},
          execute: guarded('douyinBrowse', ({keyword,keywords}) => batch(keyword,keywords,async keyword => {
            const first = await dy.searchVideos(keyword)
            if (!first.reconnect) return first
            const active = api.use('douyin')
            if (!active?.searchVideos) return {ok:false,message:'抖音模块正在重新加载，请稍后再搜'}
            return guarded('douyinBrowse', () => active.searchVideos(keyword))({})
          })),
        }))
        tools.push(defineTool({name:'douyin_creator',description:'按昵称、抖音号或主页查作者本人作品。重名返回候选；取下一页传 profile 和 nextCursor。',properties:{target:str('昵称、抖音号或主页链接'),cursor:str('上次的 nextCursor')},required:['target'],
          execute:guarded('douyinBrowse',({target,cursor})=>browseCreator(String(target||'').trim(),String(cursor??'0')))}))
        tools.push(defineTool({
          name: 'douyin_recent',
          description: '查最近刷过的视频。主人问在抖音私信发给你的卡片时，source 填 received；要核对刚收到的卡片可传 refresh。返回原视频链接。',
          properties: {source:{type:'string',enum:['watched','received']},refresh:{type:'boolean'}},
          execute: guarded('douyinBrowse', async ({source,refresh} = {}) => {
            if (source === 'received') {
              if (chat.kind !== 'private' || String(chat.userId) !== String(api.config().ownerQQ) || !hub.turnSendersAllOwner(sessionId)) return {ok:false,message:'仅限本人私聊'}
              const active = api.use('douyin') || dy
              if (refresh === true) {
                const r = await active.readReceivedCards()
                if (!r.ok) return r
              }
              const videos = active.receivedCards().slice(0,8)
              return {ok:true, videos, message: videos.length ? '你在抖音私信收到的卡片，最新在前' : '尚无已读取的卡片'}
            }
            const videos = dy.recentVideos()
            return { ok: true, message: videos.length ? videos.map((v) => `《${v.title || '无标题'}》${v.url}`).join('\n') : '最近没有能找到链接的视频记录', videos }
          }),
        }))
        tools.push(defineTool({
          name: 'douyin_browse',
          description: '现在去刷一会儿抖音推荐，有人让你去刷抖音、找个视频给他时用。只是开始刷：要几分钟，刷完系统会把结果（看了什么、分享了哪个）告诉你，在那之前别说已经分享了 / 已经发了。要求去评论区学说话时也用本工具，学习轮只观察评论。',
          properties: {},
          execute: guarded('douyinBrowse', async () => dy.browse({ ownerAsked: hub.turnHasOwner(sessionId), study:chat.chatId==='private:'+cfg.ownerQQ && api.use('account-labels')?.speechLearning?.wantsStudy(hub.lastTextOf(sessionId)||''), report: chat })),
        }))
      }
      if (profileToolVisible(cfg, 'douyinShareOwner', chat)) tools.push(defineTool({
        name: 'douyin_share_owner',
        description: '主人说在抖音转发给我、发给我视频时，channel 填 douyin，通过「分享给朋友」转发视频卡片。明确要发 QQ 时填 qq；未指定渠道可省略。',
        properties: { link: str('抖音视频链接或视频 id'), channel:{type:'string',enum:['douyin','qq']} },
        required: ['link'],
        execute: guarded('douyinShareOwner', ({ link,channel }) => dy.shareVideo(String(link || ''),channel)),
      }))
      if (profileToolVisible(cfg, 'douyinDm', chat)) tools.push(defineTool({
        name: 'douyin_send_dm',
        description: '主人明确要求你给某个抖音用户发私信时用。target 填对方的主页链接或抖音号，text 是要说的话（300 字以内）。只发给主人指定的人。',
        properties: { target: str('对方抖音主页链接或抖音号'), text: str('要说的话') },
        required: ['target', 'text'],
        execute: guarded('douyinDm', ({ target, text }) => dy.directDm({ target, text })),
      }))
      if (api.settings().selfVideoActions && profileToolVisible(cfg,'douyinLike',chat)) {
        for(const [kind,label] of [['favorite','收藏'],['recommend','公开推荐给朋友'],['repost','公开转发到自己的动态']]){
          tools.push(defineTool({name:'douyin_'+kind,description:label+'指定抖音视频，使用已确认的视频链接。',
            properties:{link:str('视频链接')},required:['link'],execute:guarded('douyinLike',({link})=>dy.reactVideo(kind,link))}))
        }
      }
      if (chat.kind==='private' && String(chat.userId)===String(cfg.ownerQQ) && api.settings().selfVideoActions && profileToolVisible(cfg,'douyinLike',chat)) {
        tools.push(defineTool({name:'douyin_follow',description:'想关注时先登记作者，然后在聊天里自然问一次。若本轮提示需判断答复，传原话。',
          properties:{profile:str('抖音作者主页'),answer:str('仅确认时填对方刚回复的原话')},required:['profile'],
          execute: guarded('douyinLike', async ({profile,answer}) => {
            if (!hub.turnSendersAllOwner(sessionId)) return {ok:false, message:'需要本人私聊'}
            if (api.config().dryRun) return {ok:true, message:'试运行，还没关注'}
            if (answer) return consent.interpret(profile,chat,answer)
            const id = creatorId(profile)
            if (id && !authors.has(id)) await browseCreator(profile,'0')
            return consent.request(profile,chat,authors.get(id))
          })}))
      }
      if (profileToolVisible(cfg, 'douyinLike', chat)) tools.push(defineTool({
        name: 'douyin_like',
        description: '给一个抖音视频点赞。有人明确让你点赞时用。link 填视频链接。',
        properties: { link: str('抖音视频链接') },
        required: ['link'],
        execute: guarded('douyinLike', ({ link }) => dy.likeVideo(String(link || ''))),
      }))
      if (profileToolVisible(cfg, 'douyinComment', chat)) tools.push(defineTool({
        name: 'douyin_comment',
        description: '在一个抖音视频下发评论。有人明确让你去评论时用。link 填视频链接，text 是评论内容（100 字以内）。',
        properties: { link: str('抖音视频链接'), text: str('评论内容') },
        required: ['link', 'text'],
        execute: guarded('douyinComment', ({ link, text }) => dy.commentVideo(String(link || ''), String(text || ''))),
      }))
      return tools
    })

    // 面板：/douyin/state 只读文件，绝不为了显示状态去开浏览器
    api.route('/douyin/video-status', async req=>dy.videoStatus(String(http.query(req).id||'')))
    api.route('/douyin/state', async () => ({ ok: true, ...dy.state(),publishOwnVideo:false,publishOwnPhoto:false,saveWorkDraft:api.settings().allowPublish===true,manualPublish:true,defaultVisibility:api.settings().defaultVisibility }))
    api.route('/douyin/account', async () => dy.account(true))
    api.route('/douyin/login', async () => manual(() => dy.loginStep(true)))
    api.route('/douyin/login/status', async () => dy.loginStep(false))
    api.route('/douyin/window', async (req) => {
      const b = await http.body(req).catch(() => ({}))
      return manual(() => dy.showWindow(Boolean(b?.visible)))
    })
    api.route('/douyin/run', async req => {
      const options=req.method==='POST'?await http.body(req).catch(()=>({})):{}
      return manual(() => options?.interestTrial===true ? dy.run({interestTrial:true,topic:/^[\p{L}\p{N} ]{1,30}$/u.test(String(options.topic||'')) ? options.topic : ''}) : dy.browse())
    })
    api.route('/douyin/dms', async req => {
      if (req.method !== 'POST') return dy.checkOwnerDms()
      const options = await http.body(req).catch(() => ({}))
      return manual(() => options?.cardsOnly === true ? dy.readReceivedCards() : dy.checkOwnerDms())
    })
    api.route('/douyin/comment-replies', async () => dy.checkCommentReplies('主人要求'))
    api.route('/douyin/confirm-owner', async (req) => {
      const b = await http.body(req).catch(() => ({}))
      return dy.confirmOwner(String(b?.input ?? api.config().douyin.owner.input ?? ''))
    })
    return dy
  },
}
