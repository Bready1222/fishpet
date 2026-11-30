import {createHash} from 'node:crypto'
const uidPattern=/^[1-9]\d{0,15}$/
const bvPattern=/^BV[0-9A-Za-z]{10}$/
export function spaceId(target) {
  const text=String(target??'').trim()
  if(uidPattern.test(text)) return text
  return /^https:\/\/space\.bilibili\.com\/([1-9]\d{0,15})(?:\/upload\/video)?\/?(?:[?#].*)?$/.exec(text)?.[1]||''
}

export function createCreatorClient({config,sign,request=fetch,store}) {
  const pages=new Map()
  const accountKey=()=>createHash('sha256').update(config().bili.cookie||'').digest('hex')
  let account=accountKey()
  const saved=store?.load()
  let pausedUntil=Number(saved?.pausedUntil)||0
  if(saved?.account===account) for(const row of (saved.pages||[]).slice(-64)){
    if(spaceId(row.mid) && Array.isArray(row.videos))pages.set(row.mid+'/'+row.page,row)
  }
  const save=()=>store?.save({account,pausedUntil,pages:[...pages.values()]})
  async function call(path,cookie,form,referrer='https://space.bilibili.com/') {
    const response=await request('https://api.bilibili.com'+path,{
      method:form?'POST':'GET',headers:{cookie,referer:referrer},
      body:form?new URLSearchParams(form):undefined,redirect:'error',signal:AbortSignal.timeout(15000)})
    if(!response.ok) throw Object.assign(Error('B站 HTTP '+response.status),{code:response.status})
    const reply=await response.json()
    if(reply.code!==0) throw Object.assign(Error('B站：'+reply.code+' '+reply.message),{code:reply.code})
    return reply.data
  }
  const cookie=()=>config().bili.cookie
  async function readUploads(mid,page,auth) {
    const referrer='https://space.bilibili.com/'+mid+'/upload/video'
    const nav=await call('/x/web-interface/nav',auth,undefined,referrer)
    const key=url=>new URL(url).pathname.split('/').pop().split('.')[0]
    const query=sign({mid,pn:page,ps:25,order:'pubdate'},key(nav.wbi_img.img_url),key(nav.wbi_img.sub_url))
    const data=await call('/x/space/wbi/arc/search?'+query,auth,undefined,referrer)
    if(!Array.isArray(data?.list?.vlist)) throw Error('B站没有返回投稿列表')
    const videos=data.list.vlist.filter(v=>String(v.mid)===mid && bvPattern.test(v.bvid))
      .map(v=>({bvid:v.bvid,title:String(v.title||'').slice(0,160),author:String(v.author||''),authorMid:mid}))
    return {mid,profile:'https://space.bilibili.com/'+mid,name:videos[0]?.author||'',page,
      hasMore:page*25<Number(data.page?.count),videos}
  }
  function rememberVideo(video) {
    const mid=spaceId(video?.authorMid), key=mid+'/1'
    if(!mid || !bvPattern.test(video?.bvid) || !video.title) return
    if(account!==accountKey()){pages.clear();account=accountKey()}
    const old=pages.get(key)
    if(old && !old.partial) return
    if(old?.videos.some(v=>v.bvid===video.bvid))return
    const row={bvid:video.bvid,title:String(video.title).slice(0,160),author:String(video.author||''),authorMid:mid}
    pages.set(key,{mid,profile:'https://space.bilibili.com/'+mid,name:row.author,page:1,hasMore:false,
      partial:true,videos:[row,...(old?.videos||[])].slice(0,25),at:Date.now()})
    if(pages.size>64)pages.delete(pages.keys().next().value)
    save()
  }
  async function uploads(target,page=1) {
    const mid=spaceId(target),auth=cookie()
    if(!mid || !Number.isSafeInteger(page) || page<1) throw Error('需要准确的UP主UID或主页和有效页码')
    if(account!==accountKey()){pages.clear();account=accountKey()}
    const key=mid+'/'+page, cached=pages.get(key)
    const recent=cached && Date.now()-cached.at<7*86400_000
    if(cached && !cached.partial && Date.now()-cached.at<30*60_000) return {...cached,cached:true}
    if(Date.now()<pausedUntil) {
      if(recent)return {...cached,cached:true,limited:true}
      throw Error('B站暂时限制读取投稿，没有这位UP主的缓存，稍后再看')
    }
    try {
      const result={...await readUploads(mid,page,auth),at:Date.now()}
      if(cookie()!==auth) throw Error('登录账号已变化')
      pages.set(key,result)
      if(pages.size>64)pages.delete(pages.keys().next().value)
      save()
      return result
    }catch(e){
      if([412,-412,429,-352,-509].includes(e.code)){
        pausedUntil=Date.now()+30*60_000
        save()
        if(recent)return {...cached,cached:true,limited:true}
      }
      throw e
    }
  }
  async function series(bvid,page=1) {
    if(!bvPattern.test(bvid) || !Number.isSafeInteger(page) || page<1) throw Error('看合集目录需要其中一条视频的BV号和有效页码')
    const data=await call('/x/web-interface/view?bvid='+bvid,cookie(),undefined,'https://www.bilibili.com/video/'+bvid)
    if(data?.bvid!==bvid) throw Error('视频身份未核实')
    const collection=data.ugc_season
    const episodes=(collection?.sections||[]).flatMap(section=>(section.episodes||[]).filter(ep=>bvPattern.test(ep.bvid)).map(ep=>({bvid:ep.bvid,title:String(ep.title||''),section:String(section.title||'')})))
    if(!episodes.length) throw Error('这条视频没有公开合集目录')
    const size=10, start=(page-1)*size
    const videos=episodes.slice(start,start+size).map((v,i)=>({...v,position:start+i+1}))
    return {ok:true,title:collection.title,page,total:episodes.length,hasMore:start+size<episodes.length,videos,
      message:'《'+collection.title+'》官方合集顺序，共'+episodes.length+'条，第'+page+'页。\n'+videos.map(v=>v.position+'. '+v.title+' '+v.bvid).join('\n')}
  }
  async function relation(mid,auth) {
    const r=await call('/x/relation?fid='+mid,auth)
    if(r?.attribute===0 && r.mid===0) return false
    if(String(r?.mid)!==mid || ![0,1,2,6].includes(r.attribute)) throw Error('未确认这位UP主的关注状态')
    return r.attribute!==0
  }
  async function proposal(target) {
    const mid=spaceId(target)
    if(!mid) throw Error('需要准确的UP主UID')
    const auth=cookie(),nav=await call('/x/web-interface/nav',auth)
    if(!nav?.isLogin || !nav.mid || String(nav.mid)===mid) throw Error('请检查登录账号和UP主身份')
    return {mid,account:String(nav.mid),already:await relation(mid,auth)}
  }
  async function followAfterConsent(proposed,allowed) {
    if(!allowed()) throw Error('当前未开启关注')
    const auth=cookie(),current=await proposal(proposed.mid)
    if(current.account!==proposed.account || auth!==cookie()) throw Error('登录账号已变化，需要重新询问')
    if(current.already) return {ok:true,already:true}
    const csrf=/(?:^|;\s*)bili_jct=([^;]+)/.exec(auth)?.[1]
    if(!csrf || !allowed()) throw Error('授权或登录已失效')
    await call('/x/relation/modify',auth,{fid:proposed.mid,act:'1',re_src:'11',csrf})
    if(!await relation(proposed.mid,auth)) throw Error('B站尚未确认关注成功')
    return {ok:true}
  }
  return {uploads,rememberVideo,series,proposal,followAfterConsent}
}

export function chooseUpload(videos,seen,source,rank=rows=>rows) {
  const available=videos.filter(v=>!seen.has(v.bvid) && v.bvid!==source.bvid)
  const words=[...new Intl.Segmenter('zh-CN',{granularity:'word'}).segment(source.title||'')]
    .filter(w=>w.isWordLike && w.segment.length>=2).map(w=>w.segment.toLowerCase())
  const score=v=>words.filter(word=>v.title.toLowerCase().includes(word)).length
  return rank(available.sort((a,b)=>score(b)-score(a)))[0]
}
