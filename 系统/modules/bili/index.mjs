import builtin from './platform.mjs'
import {videoActions} from './actions.mjs'
export default {
  id:'bili', name:'B站', version:'1.3.2', api:1, tab:'bili',
  defaults:{allowFavorite:false},
  settings:[{key:'allowFavorite',label:'允许收藏视频',type:'switch'}],
  setup(api) {
    const service=builtin.setup(api)
    const site=api.lib('bili/api.js').createBiliApi({getCookie:()=>api.config().bili.cookie, log:api.log})
    const reactions=videoActions(api.config,site)
    api.tool(({chat,sessionId})=>chat.kind!=='private' || String(chat.userId)!==String(api.config().ownerQQ) || !api.config().bili.enabled?[]:
      [['bili_like','点赞','likeVideo'],['bili_favorite','收藏到默认收藏夹','favoriteVideo']].map(([name,desc,key])=>api.defineTool({
        name,description:'把指定B站视频'+desc+'；已完成就保留原状态。',
        properties:{bvid:{type:'string'}},required:['bvid'],execute:async({bvid})=>{
          const cfg=api.config()
          if(!api.core.hub.turnSendersAllOwner(sessionId)||!cfg.enabled||!cfg.bili.enabled||cfg.dryRun||service.state().pauseReason||
             !(key==='likeVideo'?cfg.bili.like:cfg.ext?.bili?.allowFavorite))return {ok:false,message:'当前未开放该操作'}
          if(!/^BV[0-9A-Za-z]{10}$/.test(bvid||''))return {ok:false,message:'缺少有效的视频BV号'}
          try{const v=await site.view({bvid});return {...await reactions[key](v.aid),title:v.title}}
          catch(e){return {ok:false,message:e.message}}
        }
      })))
    api.tool(({chat})=>!api.config().bili.enabled || chat.kind==='system' ? [] : api.defineTool({
      name:'bili_search', description:'用自己感兴趣的关键词搜索 B 站，返回标题、作者、BV号。挑选后用 bili_watch 看。',
      properties:{keyword:{type:'string'}},required:['keyword'],
      execute:async({keyword})=>{
        const q=String(keyword||'').trim().slice(0,64)
        if(!q || !api.config().bili.enabled) return {ok:false,message:'需要开启 B 站并提供关键词'}
        try {
          const videos=(await site.search(q)).filter(v=>/^BV[a-zA-Z0-9]{10}$/.test(v.bvid)).slice(0,5)
            .map(({title,author,bvid})=>({title,author,bvid}))
          api.use('account-labels')?.recordActivity?.({platform:'B站',source:chat.kind==='group'?'群聊中':'私聊中',text:'搜索「'+q+'」，返回 '+videos.length+' 条候选视频'})
          const message=videos.length ? videos.map(({title,author,bvid},i)=>`${i+1}. ${title} · ${author} · ${bvid}`).join('\n') : '没有找到视频'
          return {ok:true,videos,message}
        } catch(e){return {ok:false,message:'B站搜索失败：'+e.message}}
      }
    }))
    api.tool(({chat,sessionId})=>{
      if(!api.config().bili.enabled || chat.kind==='system') return []
      const tools=[api.defineTool({name:'bili_creator',description:'看UP主投稿；想从第一集看或查合集顺序，传其中一条BV号和list=series。页码从1起。',
        properties:{target:{type:'string'},page:{type:'integer'},list:{type:'string',enum:['uploads','series']}},required:['target'],execute:async({target,page=1,list})=>{
          try{
            if(list==='series')return await service.series(target,page)
            const result=await service.space(target,page)
            const note=result.partial?'主页投稿列表暂不可读。以下是已核实属于这位UP主的部分作品，查看合集顺序可用其中一条BV号和list=series。':result.cached?'以下是已缓存的主页投稿。':''
            return {ok:true,...result,...(note?{message:note+'\n'+result.videos.map(v=>v.title+' '+v.bvid).join('\n')}:{})}
          }catch(e){return {ok:false,message:e.message}}
        }})]
      return tools
    })
    return service
  }
}
