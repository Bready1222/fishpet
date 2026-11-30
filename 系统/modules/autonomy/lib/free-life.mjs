import { gameHours } from './life-policy.mjs'
import { rankByInterest } from './interests.mjs'

// Each returned activity uses read-only platform HTTP or the existing browser.
// No classifier, vision, LLM, automatic reactions or model-backed search here.
export async function browseFree(api,state,at,budget) {
  if (budget.tier==='stop') return {action:'rest',note:'可核对的用量已达今日上限。'}
  const learned=(state.interests?.terms || []).filter(x=>typeof x.word==='string' && /^[\p{L}]{2,16}$/u.test(x.word)).slice(0,5)
  const topic=(state.research || []).find(x=>x.topic && at-x.at<86400000)?.topic ||
    (learned.length ? learned[state.wakes%learned.length].word : '')
  const prefer=rows=>rankByInterest(rows,state,at)
  if (topic && !state.done?.some(x=>x.action==='research' && x.at>at-4*3600000)) {
    const sources=await api.use('fish-web-search')?.freeSources?.(topic)
    const item=sources?.[0]
    if (item) return {action:'research',note:'查阅「'+topic+'」的公开来源：'+item.title,source:item.url}
  }
  if (budget.tier==='minimal') return {action:'rest',note:'今天先留出对话预算。'}
  if (topic && !gameHours(at) && api.config().douyin?.enabled && state.wakes%3===2) {
    const result = await api.use('douyin')?.searchVideos?.(topic)
    const item = prefer(result?.videos || [])[0]
    if (item) return {action:'douyin',note:'在抖音浏览了视频标题《'+item.title+'》',source:item.url}
  }
  if (api.config().bili?.enabled) {
    const site=api.lib('bili/api.js').createBiliApi({getCookie:()=>api.config().bili.cookie,log:api.log})
    const rows=topic ? await site.search(topic) : await site.popular({ps:12})
    const seen = new Set((state.done || []).map(x=>x.source))
    const item=prefer(rows).find(x=>/^BV[0-9A-Za-z]{10}$/.test(x.bvid) && !seen.has('https://www.bilibili.com/video/'+x.bvid))
    if (item) return {action:'bili',note:'浏览了B站视频标题《'+String(item.title).slice(0,100)+'》',source:'https://www.bilibili.com/video/'+item.bvid}
  }
  return {action:'rest',note:'这次没找到想继续看的内容。'}
}
