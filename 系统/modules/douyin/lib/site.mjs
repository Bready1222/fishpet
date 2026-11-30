import {samplePlayer} from './video-frames.mjs'
// 抖音网页上的具体操作。数据都走抖音网页自己的接口（在页面里 fetch，签名由页面脚本自动加），
// 按需抽帧时只取目标播放器画面；点赞 / 评论在视频页上真点按钮，再等接口返回确认成没成功。

import {creatorPages} from './creators.mjs'
import { reactToVideo } from './social.mjs?receipts=241'
import { setTimeout as sleep } from 'node:timers/promises'

const HOME = 'https://www.douyin.com/'
export const videoLink = (id) => `https://www.douyin.com/video/${id}`

// 网页端接口的公共参数（和网页自己发的一样）
const BASE = { device_platform: 'webapp', aid: '6383', channel: 'channel_pc_web', pc_client_type: '1', version_code: '290100', version_name: '29.1.0', cookie_enabled: 'true', platform: 'PC', downlink: '10' }
// 这些业务码说明没登录
const NOT_LOGIN = new Set([8, 2190008])

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const clean = (t, max = 300) => [...String(t ?? '').replace(/\s+/g, ' ').trim()].slice(0, max).join('')

/** 编辑器可能把 emoji 显示成图片；比较可见文字时保留标点，不能把半句话当完整。 */
export function dmComparable(text) {
  return String(text || '').normalize('NFC').replace(/[\s\u00a0\u200b\u200d\ufe0f]|\p{Extended_Pictographic}|\p{Emoji_Modifier}/gu, '')
}

function dmEqual(actual, expected) {
  const target = dmComparable(expected)
  return target ? dmComparable(actual) === target : String(actual || '').trim() === String(expected || '').trim()
}

/** 从一段文字里认视频：完整链接 / modal_id / 图文 note / v.douyin.com 短链。 */
export function findAwemeId(text) {
  const s = String(text || '')
  const m = s.match(/douyin\.com\/(?:video|note)\/(\d{15,})/) || s.match(/[?&]modal_id=(\d{15,})/) || s.match(/iesdouyin\.com\/share\/(?:video|note)\/(\d{15,})/)
  if (m) return { awemeId: m[1] }
  const short = s.match(/https?:\/\/v\.douyin\.com\/[A-Za-z0-9_-]+\/?/)
  if (short) return { short: short[0] }
  if (/^\d{15,}$/.test(s.trim())) return { awemeId: s.trim() }
  return null
}

/** 短链跳一下，拿到真实视频 id。 */
export async function resolveShort(url, fetchImpl = fetch) {
  let cur = url
  for (let i = 0; i < 4; i++) {
    const r = await fetchImpl(cur, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36' }, signal: AbortSignal.timeout(10000) })
    const loc = r.headers.get('location')
    if (!loc) break
    cur = new URL(loc, cur).toString()
    const id = findAwemeId(cur)
    if (id?.awemeId) return id.awemeId
  }
  return ''
}

/** 接口里的一条视频整理成她看的样子；广告 / 直播 / 没 id 的返回 null。 */
export function normalizeAweme(raw) {
  const a = raw?.aweme_info || raw?.aweme_detail || raw
  if (!a || typeof a !== 'object') return null
  const id = String(a.aweme_id || '')
  if (!id || a.is_ads || a.cell_room || a.is_live || a.live_reason) return null
  const st = a.statistics || {}
  const au = a.author || {}
  const desc = clean(a.desc, 300)
  return {
    awemeId: id,
    title: clean(a.item_title, 80) || desc.replace(/#\S+/g, '').trim().slice(0, 80),
    desc,
    author: clean(au.nickname, 40),
    authorSecUid: String(au.sec_uid || ''),
    likes: num(st.digg_count),
    comments: num(st.comment_count),
    shares: num(st.share_count),
    collects: num(st.collect_count),
    duration: Math.round(num(a.video?.duration || a.duration) / 1000),
    tags: (a.text_extra || []).map((t) => t?.hashtag_name).filter(Boolean).slice(0, 8),
    category: (a.video_tag || []).map((t) => t?.tag_name).filter(Boolean),
    summary: clean(a.chapter_abstract, 600), // 抖音自己生成的内容摘要，长一点的视频常有
    chapters: (a.chapter_list || []).map((c) => clean([c.desc, c.detail].filter(Boolean).join('：'), 120)).filter(Boolean).slice(0, 8),
    music: a.music?.title ? clean(`${a.music.title}${a.music.author ? ' - ' + a.music.author : ''}`, 60) : '',
    isImages: Array.isArray(a.images) && a.images.length > 0,
    createdAt: num(a.create_time) * 1000,
  }
}

/** 评论接口 → 按赞数排的热评 [{name, text, likes}]。 */
export function parseComments(json, max = 8) {
  return (json?.comments || [])
    .map((c) => ({ name: clean(c.user?.nickname, 20), text: clean(c.text, 120), likes: num(c.digg_count) }))
    .filter((c) => c.text)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, max)
}

/**
 * 某条评论的回复列表接口（/comment/list/reply/）→ 从旧到新 [{id, uid, nickname, text, replyId, replyToReplyId, at, likes}]。
 * 只看有 cid 和正文的；时间用毫秒，方便和「只接最近多久」比较。
 */
export function parseReplies(json, max = 20) {
  return (json?.comments || [])
    .map((c) => ({
      id: String(c.cid || ''),
      uid: String(c.user?.uid || ''),
      secUid: String(c.user?.sec_uid || ''),
      nickname: clean(c.user?.nickname, 40),
      text: clean(c.text, 300),
      replyId: String(c.reply_id || ''),
      replyToReplyId: String(c.reply_to_reply_id || ''),
      at: num(c.create_time) * 1000,
      likes: num(c.digg_count),
    }))
    .filter((c) => c.id && c.text)
    .sort((a, b) => a.at - b.at)
    .slice(-max)
}

const wan = (n) => (n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + '万' : String(n))

/** 一个视频交给她看的样子：标题、作者、数据、分类、摘要 / 章节、文案、音乐、热评。 */
export function digestOf(v, comments = []) {
  return [
    `《${v.title || '（无标题）'}》 作者：${v.author || '?'}${v.pageOnly ? '' : '  赞 '+wan(v.likes)+'  评论 '+wan(v.comments)}${v.duration ? '  ' + v.duration + ' 秒' : ''}${v.isImages ? '  图文' : ''}`,
    v.category.length ? `分类：${v.category.join(' / ')}` : '',
    v.summary ? `内容摘要：${v.summary}` : '',
    v.chapters.length ? '分段：\n' + v.chapters.map((c) => '  - ' + c).join('\n') : '',
    v.desc && v.desc !== v.title ? `文案：${v.desc}` : '',
    v.music ? `配乐：${v.music}` : '',
    comments.length ? '热评：\n' + comments.map((c) => `  ${c.name}：${c.text}（${wan(c.likes)} 赞）`).join('\n') : '',
  ].filter(Boolean).join('\n')
}

/** 页面上现在有没有看得见的验证码 / 滑块。每次现查，不留标记（以前查到一次就永久「要验证」）。 */
export const VERIFY_PROBE = `(() => {
  const big = (n) => { const r = n.getBoundingClientRect(); const s = getComputedStyle(n); return r.width > 200 && r.height > 150 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.1 }
  const nodes = [...document.querySelectorAll('#captcha_container, .captcha_verify_container, [id^=captcha], iframe[src*="verifycenter"], iframe[src*="captcha"]')]
  const hit = nodes.find(big)
  if (!hit) return ''
  const t = (hit.innerText || '').slice(0, 60)
  return t || '页面弹了验证码'
})()`

export function createSite({ browser, log }) {
  const b = browser

  /** 浏览器连上并停在抖音域名下（接口要同源才带登录态）。 */
  async function ensure() {
    const r = await b.open()
    if (!r.ok) return r
    const href = String(await b.evaluate('location.href').catch(() => ''))
    if (!/^https:\/\/www\.douyin\.com\//.test(href)) {
      await b.goto(HOME)
      await sleep(1500)
    }
    return { ok: true }
  }

  /** 在页面里调网页端 GET 接口。没登录 / 业务出错会抛带 code 的错。 */
  async function api(path, params = {}) {
    const u = new URL(path, HOME)
    for (const [k, v] of Object.entries({ ...BASE, ...params })) u.searchParams.set(k, String(v))
    const r = await b.evaluate(`fetch(${JSON.stringify(u.toString())}, { credentials: 'include' }).then(async (r) => ({ status: r.status, text: await r.text() }))`)
    if (!r || r.status !== 200) throw Object.assign(new Error(`抖音接口返回 ${r?.status || '空'}`), { code: r?.status })
    if (!r.text) throw Object.assign(new Error('抖音接口返回空内容（可能被风控了）'), { code: 'empty' })
    let json
    try { json = JSON.parse(r.text) } catch (error) { throw Object.assign(new Error('抖音接口返回的不是 JSON'), { code: 'bad' }) }
    const code = Number(json.status_code || 0)
    if (NOT_LOGIN.has(code)) throw Object.assign(new Error('抖音还没登录'), { code: 'login' })
    if (code) throw Object.assign(new Error(json.status_msg || `抖音接口出错（${code}）`), { code })
    return json
  }

  /** 当前登录的号；没登录返回 null。 */
  async function self() {
    try {
      const j = await api('/aweme/v1/web/user/profile/self/', { publish_video_strategy_type: 2, source: 'channel_pc_web', personal_center_strategy: 1 })
      const u = j.user || {}
      return u.sec_uid ? { secUid: String(u.sec_uid), nickname: clean(u.nickname, 40), uid: String(u.uid || '') } : null
    } catch (error) {
      if (error.code === 'login') return null
      throw error
    }
  }

  /** 推荐流一页。 */
  async function feed(refreshIndex = 1) {
    const j = await api('/aweme/v1/web/tab/feed/', { count: 10, refresh_index: refreshIndex, video_type_select: 1, aweme_pc_rec_raw_data: '{}', globalwid: '', pull_type: refreshIndex > 1 ? 2 : 0, min_window: 0, free_right: 0 })
    return (j.aweme_list || []).map(normalizeAweme).filter(Boolean)
  }

  async function searchVideos(query) {
    const page = new URL('https://www.douyin.com/search/' + encodeURIComponent(query))
    page.searchParams.set('type','video')
    await b.goto(page.href)
    for (let i=0;i<12;i++) {
      const challenge = await verify()
      if (challenge) throw Object.assign(Error('抖音搜索页要求人工验证：' + challenge), {code:'verify'})
      const videos = await b.evaluate(`(() => {
        const seen = new Set(), results = []
        for (const a of document.querySelectorAll('a[href]')) {
          const u = new URL(a.href, location.href)
          if (u.hostname !== 'www.douyin.com') continue
          const id = u.pathname.match(/^\\/video\\/(\\d+)$/)?.[1] || u.searchParams.get('modal_id')
          if (!id || !/^\\d+$/.test(id) || seen.has(id)) continue
          const title = (a.innerText || a.getAttribute('aria-label') || a.querySelector('img')?.alt || a.parentElement?.innerText || '').trim().replace(/\\s+/g,' ').slice(0,105)
          if (title.length < 3) continue
          seen.add(id); results.push({title, url:'https://www.douyin.com/video/'+id})
          if (results.length === 5) break
        }
        return results
      })()`)
      if (videos?.length) return videos
      await sleep(650)
    }
    throw Error('抖音搜索页没有返回可读取的视频结果')
  }

  async function detail(id) {
    const v = normalizeAweme((await api('/aweme/v1/web/aweme/detail/', { aweme_id: id })).aweme_detail)
    if (!v) throw new Error('这个视频打不开（删了、私密或者是直播）')
    return v
  }

  async function watchDetail(id) {
    try { return await detail(id) } catch (error) {
      if (error.message !== '抖音接口返回的不是 JSON') throw error
    }
    await openVideo(id)
    const selector = scope(id)
    await b.waitFor(selector+' [data-e2e="video-desc"]',5000)
    const item = await b.evaluate('('+function(sel) {
      const player = document.querySelector(sel)
      const desc = player?.querySelector('[data-e2e="video-desc"]')?.innerText.trim()
      if (!desc) return null
      const author = player.querySelector('[data-e2e="feed-video-nickname"]')?.innerText.trim().replace(/^@/,'') || ''
      return {desc:desc.slice(0,600),title:desc.split('\n')[0].slice(0,80),author}
    }.toString()+')('+JSON.stringify(selector)+')')
    if (!item) throw Error('播放器没有显示这条视频的简介')
    return {...item,awemeId:String(id),category:[],chapters:[],pageOnly:true}
  }

  async function comments(id,observed) {
    const raw=await api('/aweme/v1/web/comment/list/', { aweme_id: id, cursor: 0, count: 20, item_type: 0 })
    observed?.(parseReplies(raw))
    return parseComments(raw)
  }

  /** 某条评论下面的回复（含主人回复她的那条）。接口用 item_id，评论列表接口用 aweme_id，名字不一样。 */
  async function replies(id, commentId, { cursor = 0, count = 20 } = {}) {
    return parseReplies(await api('/aweme/v1/web/comment/list/reply/', { item_id: id, comment_id: commentId, cursor, count, item_type: 0 }), count)
  }

  /** 现在有没有验证码；有就返回原因。 */
  const verify = () => b.evaluate(VERIFY_PROBE).catch(() => '')

  /**
   * 点赞 / 评论的接口回应：只有明确返回 status_code 0 才算成功。
   * 账号被要求身份验证时，抖音回 200 + 空内容，响应头里带 x-tt-verify-passport-decision（以前把这种当成了成功）。
   */
  function checkWrite(r, what) {
    if (!r) throw Object.assign(new Error(`${what}已尝试，未收到成功回执`), {code:'unconfirmed'})
    const h = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]))
    if (h['x-tt-verify-passport-decision']) throw Object.assign(new Error(`抖音拦下了${what}并返回账号验证标记，网页不一定会显示验证码。请在手机抖音检查账号安全或实名状态，再在面板显示专用浏览器窗口核对；未确认前不要反复重试`), { code: 'verify' })
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error(`抖音拒绝${what}（HTTP ${r.status}）`), {code:'verify'})
    if (!r.json || r.status !== 200) throw Object.assign(new Error(`${what}已尝试，抖音未返回可确认的结果`), {code:'unconfirmed'})
    if (r.json.status_code !== 0) throw Object.assign(new Error(r.json.status_msg || `${what}失败（${r.json.status_code}）`), { code: r.json.status_code })
  }

  // 弹层播放器里正在播的那个视频（带着视频 id），点赞 / 评论按钮都只在它里面找，不会点到别的视频上
  const scope = (id) => `[data-e2e="feed-active-video"][data-e2e-vid="${id}"]`
  const EDITOR = '.comment-input-inner-container [contenteditable="true"]'

  /**
   * 用弹层播放器打开视频（和网页上点开一个视频一样；她真的在看，抖音那边也记成看过）。
   * 视频详情页那排按钮没有稳定的标记，弹层播放器的有。正在播的已经是它就不重开
   * （弹层开着「连播」，播完会自己跳到下一个，网址却不一定变，所以按正在播的视频判断）。
   */
  async function captureFrames(id,resize) {
    await openVideo(id)
    return samplePlayer(b,scope(id),resize)
  }

  async function openVideo(id) {
    if (!/^\d{15,}$/.test(String(id))) throw new Error('视频 id 不对')
    if (!(await b.evaluate(`Boolean(document.querySelector(${JSON.stringify(scope(id))}))`).catch(() => false))) {
      try {await b.goto(`${HOME}jingxuan?modal_id=${id}`)} catch(error) {
        // 导航回执偶尔超时；仅在同一视频的播放器实际出现时继续。
        if(!await b.waitFor(scope(id),3000,{nearest:true})) throw error
      }
    }
    const why = await verify()
    if (why) throw Object.assign(new Error('要验证：' + why), { code: 'verify' })
    if (!(await b.waitFor(scope(id), 12000,{nearest:true}))) {
      if(await verify()) throw Object.assign(Error('抖音要求验证'),{code:'verify'})
      throw Error('目标视频播放器未就绪，已停止本次操作')
    }
    const guide='[data-e2e="recommend-guide-mask"]'
    const hasTip=await b.evaluate('('+function(selector){
      const mask=document.querySelector(selector)
      if(!mask || !mask.getBoundingClientRect().width)return false
      const button=[...mask.querySelectorAll('button')].find(n=>n.innerText.trim()==='我知道了')
      if(!button)return false
      button.setAttribute('data-fishpet-dismiss-guide','1')
      return true
    }.toString()+')('+JSON.stringify(guide)+')')
    if(hasTip){
      await b.press(guide+' button[data-fishpet-dismiss-guide="1"]')
      for(let i=0;i<12;i++){if(!await b.evaluate('!!document.querySelector('+JSON.stringify(guide)+')?.getBoundingClientRect().width'))break;await sleep(100)}
    }
  }

  /** 看一个视频 ms 毫秒（静音播放）。 */
  async function watch(id, ms) {
    await openVideo(id)
    await b.evaluate(`document.querySelectorAll(${JSON.stringify(scope(id) + ' video')}).forEach((v) => { v.muted = true; v.play && v.play().catch(() => {}) })`).catch(() => {})
    await sleep(ms)
  }

  async function videoStatus(id) {
    await openVideo(id)
    return b.evaluate('('+function(selector){
      const root=document.querySelector(selector)
      if(!root)return []
      return Array.from(root.querySelectorAll('[data-e2e]')).filter(n=>/digg|collect|favou?rite|recommend|repost|share/.test(n.dataset.e2e))
        .map(n=>{const box=n.getBoundingClientRect();const center=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);return {reachable:!!center&&n.contains(center),key:n.dataset.e2e,state:n.getAttribute('data-e2e-state'),label:n.getAttribute('aria-label'),title:n.title,pressed:n.getAttribute('aria-pressed'),nested:n.querySelector('[aria-label]')?.getAttribute('aria-label'),hint:n.getAttribute('data-state'),text:n.innerText?.slice(0,25)}}).slice(0,16)
    }.toString()+')('+JSON.stringify(scope(id))+')')
  }
  // 缺回执时只读核对。重新打开同一视频，避免使用刚点击时的临时动画或下一条视频的状态。
  async function confirmedReaction(id, kind) {
    const key = kind === 'like' ? 'video-player-digg' : 'video-player-collect'
    const wanted = kind === 'like' ? /^(?:video-player-)?(?:is-)?digged$/ : /^(?:video-player-)?(?:is-)?collected$/
    try {
      await b.goto(HOME+'jingxuan?modal_id='+id)
      const button=await b.waitFor(scope(id)+' [data-e2e="'+key+'"]',7000,{nearest:true})
      if(await verify()) throw Object.assign(Error('抖音要求验证'),{code:'verify'})
      return !!button && (wanted.test(button.state || '') || button.pressed==='true')
    } catch(error) {
      if(error.code==='verify' || error.code==='login') throw error
      return false
    }
  }

  /** 点赞：已经赞过就不点（再点会变成取消）；点完等接口确认。 */
  async function like(id) {
    await openVideo(id)
    const sel = `${scope(id)} [data-e2e="video-player-digg"]`
    const btn = await b.waitFor(sel, 10000,{nearest:true})
    if (!btn) throw new Error('页面上找不到点赞按钮')
    if (/^(?:video-player-)?(?:is-)?digged$/.test(btn.state) || btn.pressed==='true') return { ok: true, already: true }
    if (!/^(?:video-player-)?(?:no-digged|not-digged|undigged)$/.test(btn.state) && btn.pressed!=='false') throw Error('点赞按钮状态不明确，已跳过')
    const resp = b.waitResponse(/\/aweme\/v\d+\/web\/commit\/item\/digg(?:\/|\?|$)/, 10000)
    if(!await b.press(sel,{checkHit:true})) throw Error('点赞按钮当前不可点，已跳过')
    const r = await resp
    try { checkWrite(r, '点赞') } catch(error) {
      if(error.code!=='unconfirmed' || !await confirmedReaction(id,'like')) throw error
    }
    return { ok: true }
  }

  /** 评论框里的文字；清空评论框。 */
  const editorText = () => b.evaluate(`(document.querySelector(${JSON.stringify(EDITOR)}) || {}).innerText || ''`).catch(() => '')
  const clearEditor = () => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(EDITOR)}); if (!e) return; e.focus(); document.execCommand('selectAll'); document.execCommand('delete') })()`).catch(() => {})

  /** 打开评论面板，把光标放进评论框（评论框空着时编辑器要点一下才出来）。 */
  async function focusEditor(id) {
    // 评论按钮是开 / 关切换：右边面板留在别的标签页时，第一下可能是把它关上，没出来就再点一下
    // （面板加载慢，等够了再点第二下，不然会把刚打开的又关上）
    for (let i = 0; i < 2 && !(await b.evaluate(`Boolean(document.querySelector('.comment-input-inner-container'))`)); i++) {
      if (!(await b.press(`${scope(id)} [data-e2e="feed-comment-icon"]`,{checkHit:true}))) throw new Error('页面上找不到评论按钮')
      await b.waitFor('.comment-input-inner-container', 7000)
    }
    if (!(await b.evaluate(`Boolean(document.querySelector('.comment-input-inner-container'))`))) throw new Error('评论框没打开')
    for (let i = 0; i < 4; i++) {
      await b.press('.comment-input-inner-container')
      await sleep(300)
      const ok = await b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(EDITOR)}); if (!e) return false; e.focus(); return document.activeElement === e })()`)
      if (ok) return
    }
    throw new Error('评论框点不进去')
  }

  /**
   * 在评论框里真·@一个人：打「@昵称」，从弹出的候选里按 sec_uid / uid 认出这个人点选，
   * 再确认编辑器里出现了抖音的提及标记（douyin_mention_word）。认不出就清空评论框，不发假 @。
   */
  async function mention(who) {
    await b.type('@' + who.nickname)
    const want = JSON.stringify({ secUid: who.secUid, uid: who.uid })
    let picked = null
    for (let i = 0; i < 12 && !picked?.ok; i++) {
      await sleep(500)
      picked = await b.evaluate(`(() => {
        const want = ${want}
        const of = (n) => {
          const k = Object.keys(n).find((x) => x.startsWith('__reactFiber$'))
          for (let f = k && n[k], j = 0; f && j < 4; f = f.return, j++) {
            const m = f.memoizedProps && f.memoizedProps.mention
            if (m && (m.secUid || m.sec_uid || m.uid)) return { sec: String(m.secUid || m.sec_uid || ''), uid: String(m.uid || '') }
          }
          return null
        }
        const box = document.querySelector('.atBox-inner-container')
        if (!box) return { ok: false }
        const hit = [...box.querySelectorAll('div')].reverse().find((n) => { const m = of(n); return m && ((want.secUid && m.sec === want.secUid) || (want.uid && m.uid === want.uid)) })
        if (!hit) return { ok: false, listed: true }
        for (const t of ['mouseover', 'mouseenter', 'mousedown', 'mouseup', 'click']) hit.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, button: 0 }))
        return { ok: true }
      })()`).catch(() => null)
    }
    await sleep(400)
    const tagged = await b.evaluate(`[...document.querySelectorAll(${JSON.stringify(EDITOR + ' .douyin_mention_word')})].some((n) => n.innerText.trim() === ${JSON.stringify('@' + who.nickname)})`).catch(() => false)
    if (picked?.ok && tagged) return true
    await clearEditor()
    throw Object.assign(new Error(picked?.listed ? '@ 候选里没找到主人（可能互相没关注）' : '@ 候选没弹出来'), { code: 'mention' })
  }

  async function findOwnComment(id, text, at, since) {
    const me = await self()
    if (!me) return null
    const json = await api('/aweme/v1/web/comment/list/', {aweme_id:id,cursor:0,count:30,item_type:0})
    const expected = text.trim()
    return (json.comments || []).find(c => {
      if (!c.cid || (c.aweme_id && String(c.aweme_id)!==String(id)) || Number(c.create_time)*1000 < since-2000) return false
      if (!Number.isFinite(Number(c.create_time)) || (c.user?.sec_uid !== me.secUid && !(me.uid && String(c.user?.uid) === me.uid))) return false
      const body = String(c.text || '').trim()
      if (at) {
        const tagged = (c.text_extra || []).some(x=>(at.secUid && x.sec_uid===at.secUid) || (at.uid && String(x.user_id)===String(at.uid)))
        return tagged && (body===expected || (body.startsWith('@'+at.nickname) && body.slice(at.nickname.length+1).trim()===expected))
      }
      return body===expected
    }) || null
  }

  /**
   * 发评论：打开评论面板、点输入框，要 @ 人就先真·@，再像人一样打字、回车，等发评论接口返回成功。
   * at = { secUid, uid, nickname }：发出去以后再核对一遍，返回里被 @ 的确实是这个人。
   */
  async function comment(id, text, { at, beforeSubmit } = {}) {
    await openVideo(id)
    await focusEditor(id)
    if ((await editorText()).trim()) await clearEditor() // 上次没发出去的残留
    if (at) await mention(at)
    await b.type(text)
    await sleep(500 + Math.random() * 800)
    // 发送：点评论框右边的红色箭头（打了字才出现，是那一排图标里最右边的一个）。页面看不见时回车不管用，所以不靠回车
    const marked = await b.evaluate(`(() => {
      const bar = document.querySelector('.comment-input-inner-container')?.closest('.comment-input-container')
      const controls = bar ? [...bar.querySelectorAll('button,[role="button"],[data-e2e],[title],[aria-label]')] : []
      const buttons = controls.filter(n=>n.getBoundingClientRect().width && (['comment-send','comment-submit','comment-input-submit'].includes(n.dataset.e2e) || [n.title,n.getAttribute('aria-label'),n.innerText?.trim()].some(s=>s==='发送'||s==='发布评论')))
      document.querySelectorAll('[data-aurabot="send"]').forEach(n=>n.removeAttribute('data-aurabot'))
      // 当前网页未给发送按钮命名；仅认输入区内已点亮的红圆白色向上箭头。
      const arrows = bar ? [...bar.querySelectorAll('svg[viewBox="0 0 36 36"]')].filter(svg=>
        svg.getBoundingClientRect().width && svg.querySelector('path[fill="#FE2C55" i][d^="M17.5 30C"]') &&
        svg.querySelector('path[fill="#fff" i][d^="M12.34 16.117"]')) : []
      const send = buttons.length===1 ? buttons[0] : !buttons.length && arrows.length===1 ? arrows[0].closest('button,[role="button"],span') : null
      if (send) send.setAttribute('data-aurabot', 'send')
      return Boolean(send)
    })()`).catch(() => false)
    if (!await b.evaluate(`!!document.querySelector(${JSON.stringify(scope(id))})`) || !(await editorText()).trim().endsWith(text.trim())) throw Error('视频或评论草稿已变化，已停止提交')
    const since = Date.now()
    if (!marked && !await b.evaluate(`(() => { const e=document.querySelector(${JSON.stringify(EDITOR)}); e?.focus(); return !!e && document.activeElement===e })()`)) throw Error('评论框没有焦点，已停止提交')
    beforeSubmit?.(since)
    const resp = b.waitResponse(/\/aweme\/v\d+\/web\/comment\/publish(?:\/|\?|$)/, 12000)
    if (marked) { if(!await b.press('[data-aurabot="send"]',{checkHit:true})) throw Object.assign(Error('评论发送按钮不可点，已停止提交'),{code:'not_sent'}) }
    else await b.pressEnter()
    const r = await resp
    try {
      checkWrite(r, '评论')
      if(!r.json?.comment?.cid || (r.json.comment.aweme_id && String(r.json.comment.aweme_id)!==String(id))) throw Object.assign(Error('评论回执缺少本条评论的编号'),{code:'unconfirmed'})
    } catch (error) {
      if(error.code==='unconfirmed') {
        if(await verify()) throw Object.assign(Error('抖音要求验证'),{code:'verify'})
        let found
        try { found=await findOwnComment(id,text,at,since) } catch(readError) { if(['verify','login'].includes(readError.code)) throw readError }
        if(found) return {ok:true,cid:String(found.cid),atOwner:Boolean(at)}
      }
      // 没发出去的字别留在评论框里（下次会接在后面，或者被当成草稿）
      await b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(EDITOR)}); e && e.focus() })()`).catch(() => {})
      await b.clearFocused().catch(() => {})
      throw error
    }
    const c = r.json?.comment || {}
    const atOwner = Boolean(at) && (c.text_extra || []).some((x) => (at.secUid && x.sec_uid === at.secUid) || (at.uid && String(x.user_id) === String(at.uid)))
    return { ok: true, cid: String(c.cid || ''), atOwner }
  }

  /**
   * 在抖音里把视频私信分享给一个人（视频卡片）：打开视频的「分享」面板，在「分享给朋友」里按 sec_uid 认出这个人
   * （最近联系人里没有就用面板的搜索框搜昵称），点他那一行的「分享」，等私信接口发送成功才算数。认不出就不发。
   * 这一页里分享过的，那一行按钮会变成「捎句话」，就不再点（换页面后这个状态会丢，去重靠 duty 自己记）。
   * 卡片确认后，调用方按面板设置决定是否附上一句感想。
   * who = { secUid, nickname }；返回 { ok, already }
   */
  async function share(id, who) {
    await openVideo(id)
    const panel = scope(id)+' [data-e2e="video-share-container"]'
    const findRow = () => b.evaluate('('+function(selector, target) {
      const box = document.querySelector(selector)
      if (!box || !target) return {found:false}
      const visible = n => n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().height > 0
      const labels = ['分享','捎句话','已分享']
      const buttons = [...box.querySelectorAll('button,span,div')].filter(n=>
        visible(n) && !n.children.length && labels.includes(n.textContent.trim()))
      const matches = buttons.filter(btn=>{
        const key=Object.keys(btn).find(k=>k.startsWith('__reactFiber$'))
        for(let f=key && btn[key],i=0;f && i<16;f=f.return,i++){
          const u=f.memoizedProps?.user
          if(u?.sec_uid || u?.secUid)return String(u.sec_uid || u.secUid)===target
        }
        const row=btn.closest('[data-sec-uid]')
        return !!row && row.getAttribute('data-sec-uid')===target
      })
      if(matches.length!==1)return {found:false}
      box.querySelectorAll('[data-aurabot="share-to"]').forEach(n=>n.removeAttribute('data-aurabot'))
      const button=matches[0]
      button.setAttribute('data-aurabot','share-to')
      return {found:true,done:button.textContent.trim()!=='分享'}
    }.toString()+')('+JSON.stringify(panel)+','+JSON.stringify(who.secUid)+')')
    const search = panel+' input[placeholder="搜索"]'
    let hit=await findRow()
    if(!hit.found){
      if(!await b.evaluate('!!document.querySelector('+JSON.stringify(search)+')?.getBoundingClientRect().width')){
        if(!await b.press(scope(id)+' [data-e2e="video-player-share"]'))throw Error('页面上找不到分享按钮')
      }
      await b.waitFor(search,4000)
      hit=await findRow()
      if(!hit.found && who.nickname){
        const focused=await b.evaluate('('+function(selector){
          const box=document.querySelector(selector)
          if(!box?.getBoundingClientRect().width)return false
          box.focus();box.select()
          return document.activeElement===box
        }.toString()+')('+JSON.stringify(search)+')')
        if(focused){
          await b.type(who.nickname)
          for(let i=0;i<12 && !hit.found;i++){await sleep(350);hit=await findRow()}
        }
      }
    }
    if(!hit.found)throw Error('分享面板里没有找到已绑定的收件人，未转发视频卡片')
    const sent = /\/v1\/message\/send/
    const already = Boolean(hit.done) // 这个视频之前就分享给他过了，不再重复分享
    if (!already) {
      const resp = b.waitResponse(sent, 12000)
      await b.press(panel+' [data-aurabot="share-to"]')
      const r = await resp
      if (!r) throw new Error('点了分享，但没等到抖音私信的回应')
      if (r.status !== 200) throw new Error(`抖音私信没发出去（HTTP ${r.status}）`)
      for(let n=0;n<10;n++){if((await findRow()).done)return {ok:true,already:false};await sleep(350)}
      throw new Error('私信分享尚未在收件人行确认')
    }
    return { ok: true, already }
  }

  // ---------- 私信（独立聊天页 douyin.com/chat） ----------
  const CHAT = `${HOME}chat?isPopup=1`
  const DM_EDIT = '[data-aurabot="dm-edit"]'

  /** 打开和某人的私信会话：会话 id 是「0:1:双方 uid」，按 uid 认人。页面在后台时列表要十几秒才出来。 */
  let chatPeer = ''
  async function openChat(uid, { secUid = '' } = {}) {
    chatPeer = ''
    if (!String(await b.evaluate('location.href').catch(() => '')).startsWith(CHAT)) await b.goto(CHAT)
    let found = false
    for (let i = 0; i < 40 && !found; i++) {
      found = await b.evaluate(`(() => {
        const want = ${JSON.stringify(String(uid))}
        // 外层容器和里面那一行都能对上会话 id，点击要落在最里层那一行上才会打开会话
        let hit = null
        for (const n of document.querySelectorAll('div')) {
          const r = n.getBoundingClientRect()
          if (!(r.height > 40 && r.height < 120 && r.x < 450)) continue
          const k = Object.keys(n).find((x) => x.startsWith('__reactFiber$')); if (!k) continue
          let match = false
          for (let f = n[k], j = 0; f && j < 3 && !match; f = f.return, j++) {
            for (const v of Object.values(f.memoizedProps || {})) {
              if (!v || typeof v !== 'object') continue
              let id = ''
              try { id = String(v.conversationId || v.id || '') } catch (e) {}
              if (/^0:1:/.test(id) && id.split(':').includes(want)) { match = true; break }
            }
          }
          if (match && (!hit || hit.contains(n))) hit = n
        }
        if (!hit) return false
        document.querySelectorAll('[data-aurabot="conv"]').forEach((x) => x.removeAttribute('data-aurabot'))
        hit.setAttribute('data-aurabot', 'conv')
        return true
      })()`).catch(() => false)
      if (!found) await sleep(1000)
    }
    // 列表里没有：用主页的「私信」按钮开一个新会话（陌生人也能主动发起）
    if (!found && secUid) found = await openFromProfile(secUid)
    if (!found) throw Object.assign(new Error('私信列表里没找到这个人，主页也没有可用的「私信」入口（可能对方关闭了私信）'), { code: 'dm' })
    await b.press('[data-aurabot="conv"]')
    await sleep(1500)
    chatPeer = String(uid)
  }

  /** 打开某人的主页，点「私信」发起会话（列表里还没有的陌生人）。只打开会话，不发消息。 */
  async function openFromProfile(secUid) {
    const id = String(secUid || '')
    if (!/^MS4w[\w-]+$/.test(id)) return false
    await b.goto(`https://www.douyin.com/user/${id}`)
    const marked = await (async () => {
      for (let i = 0; i < 25; i++) {
        const ok = await b.evaluate(`(() => {
          // 「私信」可能在 button 里，也可能是个 div / span；取可见元素里最小（最像按钮）的那个
          const nodes = [...document.querySelectorAll('button,[role="button"],div,span,a,[data-e2e]')]
            .filter((n) => (n.innerText || '').trim() === '私信')
            .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 10 && r.height > 10 })
          if (!nodes.length) return false
          nodes.sort((a, c) => (a.getBoundingClientRect().width * a.getBoundingClientRect().height) - (c.getBoundingClientRect().width * c.getBoundingClientRect().height))
          const hit = nodes[0]
          document.querySelectorAll('[data-aurabot="dm-open"]').forEach((x) => x.removeAttribute('data-aurabot'))
          hit.setAttribute('data-aurabot', 'dm-open')
          return true
        })()`).catch(() => false)
        if (ok) return true
        await sleep(1000)
      }
      return false
    })()
    if (!marked) return false
    await b.press('[data-aurabot="dm-open"]')
    // 点完可能停在私信页，也可能弹出会话：等到输入框出现，再按 uid 核对一次会话
    for (let i = 0; i < 20; i++) {
      await sleep(1000)
      const href = String(await b.evaluate('location.href').catch(() => ''))
      // URL 可能不带 isPopup 参数，按域名 + 路径判断，再看输入框是否真的出现
      if (/^https:\/\/www\.douyin\.com\/chat/.test(href) && await b.evaluate(`Boolean(document.querySelector('.editor-kit-container[contenteditable="true"]'))`).catch(() => false)) return true
    }
    return false
  }

  /** 当前会话里的消息（从旧到新）：{ id, uid, text, at, card }；card = 分享的视频 { awemeId, title }。 */
  async function readChat() {
    const list = await b.evaluate(`(() => {
      const out = [], seen = new Set()
      for (const n of document.querySelectorAll('div')) {
        const k = Object.keys(n).find((x) => x.startsWith('__reactFiber$')); if (!k) continue
        let m = null
        for (let f = n[k], j = 0; f && j < 3 && !m; f = f.return, j++) { const v = f.memoizedProps && f.memoizedProps.message; if (v && typeof v === 'object' && 'isMyMessage' in v) m = v }
        if (!m) continue
        const peer = ${JSON.stringify(chatPeer)}
        const participants = String(m.conversationId || '').split(':').slice(-2)
        const sender = String(m.sender || '')
        if (!peer || participants.length !== 2 || !participants.includes(peer) || !participants.includes(sender)) continue
        const id = String(m.serverId ?? '')
        if (!id || seen.has(id)) continue
        seen.add(id)
        const p = m.parsedContent || {}
        const at = m.createdAt instanceof Date ? m.createdAt.getTime() : Number(m.createdAt) || 0
        out.push({ id, uid: String(m.sender ?? ''), mine: sender !== peer, text: String(p.text || ''), at, card: p.itemId ? { awemeId: String(p.itemId), title: String(p.content_title || '').slice(0, 80) } : null })
      }
      return out.sort((a, c) => a.at - c.at)
    })()`).catch(() => [])
    return Array.isArray(list) ? list : []
  }

  /** 和这个人的私信：打开会话、读最近的消息（页面在后台时消息要过一会儿才加载出来，等一等）。 */
  async function dms(uid, { secUid = '' } = {}) {
    await openChat(uid, { secUid })
    let list = []
    for (let i = 0; i < 15 && !list.length; i++) {
      list = await readChat()
      if (!list.length) await sleep(1000)
    }
    return list
  }

  /**
   * 给一个已经核对过的人发一条纯文字私信：先按 uid 打开会话（列表里没有就从主页发起），再发。
   * 和 dms() 分开是为了让调用方看清「这是发给谁的」，不会误发到当前打开的会话里。
   * text 为空直接拒绝；返回 sendDm() 的结果（不确定时抛 code=dm_uncertain）。
   */
  async function dm(uid, text, { secUid = '' } = {}) {
    const want = String(uid || '')
    const say = String(text ?? '').trim()
    if (!want) throw new Error('要发给谁？没有核对过对方的抖音 uid')
    if (!say) throw new Error('私信内容是空的')
    await openChat(want, { secUid })
    return sendDm(say)
  }

  /** 在当前打开的会话里发一条私信：清空输入框、打字、回车（页面在后台时按键照样送得到），等私信接口发送成功。 */
  async function sendDm(text) {
    const ok = await b.evaluate(`(() => {
      // 按输入框自己的样子认（占位文字「发送消息」），别按位置：窗口宽窄不同，会话列表的宽度也不同
      const e = document.querySelector('.editor-kit-container[contenteditable="true"]') || [...document.querySelectorAll('[contenteditable="true"]')].find((x) => /发送消息/.test(x.getAttribute('data-placeholder') || x.getAttribute('placeholder') || ''))
      if (!e) return false
      e.setAttribute('data-aurabot', 'dm-edit')
      e.focus()
      return document.activeElement === e
    })()`).catch(() => false)
    if (!ok) throw new Error('私信输入框点不进去')
    // 打完字先核对框里是不是完整的这句（遇到过只发出去半句的），不对就清掉重打一次
    const inBox = () => b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(DM_EDIT)}); return e ? e.innerText : '' })()`).catch(() => '')
    for (let tries = 0; ; tries++) {
      await b.clearFocused()
      await b.type(text)
      await sleep(400 + Math.random() * 600)
      const typed = await inBox()
      if (dmEqual(typed, text)) break
      if (tries >= 1) { await b.clearFocused().catch(() => {}); throw new Error('私信输入框里的字对不上，没发') }
    }
    const startedAt = Date.now()
    const sent = /\/v1\/message\/send/
    let resp = b.waitResponse(sent, 8000)
    await b.pressEnter()
    let r = await resp
    // 没等到回执不代表失败，不能再点一次发送（IM 可能自动重发）。
    // 只认本账号、发送开始之后的新消息；不能拿主人说过的同一句当成功。
    if (!r) {
      await sleep(1500)
      const mine = (await readChat()).some((m) => m.mine && m.at >= startedAt - 2000 && dmEqual(m.text, text))
      if (mine) return { ok: true }
      const remaining = await inBox()
      // 仍完整留在输入框，且没有新消息：回车没触发发送，可安全点击一次按钮。
      if (dmEqual(remaining, text)) {
        const marked = await b.evaluate(`(() => { const s = document.querySelector('[class*="publishBtn"]'); if (!s) return false; s.setAttribute('data-aurabot', 'dm-send'); return true })()`).catch(() => false)
        if (marked) {
          const response = b.waitResponse(sent, 8000)
          await b.press('[data-aurabot="dm-send"]')
          r = await response
          if (!r) {
            await sleep(1500)
            const confirmed = (await readChat()).some((m) => m.mine && m.at >= startedAt - 2000 && dmEqual(m.text, text))
            if (confirmed) return { ok: true }
          }
        }
      }
      if (!r) throw Object.assign(new Error('私信发送状态不确定，已暂停重试，避免重复发送'), { code: 'dm_uncertain' })
    }
    if (r.status !== 200) {
      await b.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(DM_EDIT)}); e && e.focus() })()`).catch(() => {})
      await b.clearFocused().catch(() => {}) // 没发出去的字别留在框里，免得下次接在后面
      throw new Error(`私信没发出去（HTTP ${r.status}）`)
    }
    return { ok: true }
  }

  /** 按 sec_uid 查一个人（@ 之前拿最新昵称；核对主人用）。 */
  async function user(secUid) {
    const u = (await api('/aweme/v1/web/user/profile/other/', { sec_user_id: secUid, source: 'channel_pc_web' })).user || {}
    if (!u.sec_uid) throw new Error('找不到这个抖音号')
    return { secUid: String(u.sec_uid), uid: String(u.uid || ''), nickname: clean(u.nickname, 40), douyinId: String(u.unique_id || u.short_id || '') }
  }

  /**
   * 认一个人：主页链接 / secUid 直接查；v.douyin.com 短链先在浏览器里跳一下取主页；
   * 其余当抖音号搜。找不到会抛错。
   */
  async function profileOf(link) {
    const s = String(link || '').trim()
    if (!s) throw new Error('没给抖音主页链接或抖音号')
    const direct = s.match(/douyin\.com\/user\/(MS4w[\w-]+)/)?.[1] || (/^MS4w[\w-]+$/.test(s) ? s : '')
    if (direct) return user(direct)
    if (/^https?:\/\//i.test(s)) {
      await b.goto(s)
      for (let i = 0; i < 10; i++) {
        const href = String(await b.evaluate('location.href').catch(() => ''))
        const sec = href.match(/douyin\.com\/user\/(MS4w[\w-]+)/)?.[1]
        if (sec) return user(sec)
        await sleep(1000)
      }
      throw new Error('这个链接不是抖音主页（或者没跳过去）')
    }
    return findByDouyinId(s.replace(/^@/, ''))
  }

  /** 按抖音号搜人，只认抖音号完全一样的。 */
  async function findByDouyinId(douyinId) {
    const j = await api('/aweme/v1/web/discover/search/', { keyword: douyinId, search_channel: 'aweme_user_web', search_source: 'normal_search', query_correct_type: 1, is_filter_search: 0, offset: 0, count: 10 })
    const hit = (j.user_list || []).map((x) => x.user_info || {}).find((u) => [u.unique_id, u.short_id].map(String).includes(String(douyinId)))
    if (!hit?.sec_uid) throw new Error('按抖音号没搜到这个人，换成主页链接试试')
    return user(hit.sec_uid)
  }

  /** 截登录弹窗（二维码、扫完待确认、二次验证都在里面）；弹窗不在就截整页。 */
  async function loginShot() {
    const box = await b.evaluate(`(() => {
      const n = document.querySelector('#login-panel-new') || document.querySelector('#douyin_login_comp_flat_panel')
      if (!n) return null
      const r = n.getBoundingClientRect()
      return r.width > 0 ? { x: r.x, y: r.y, width: r.width, height: r.height } : null
    })()`).catch(() => null)
    return b.screenshot(box || undefined).catch(() => '')
  }

  /** 开始扫码登录：已登录直接返回；否则点右上角「登录」，等二维码出来。 */
  async function loginStart() {
    const ok = await ensure()
    if (!ok.ok) return ok
    const me = await self()
    if (me) {
      const why = await b.evaluate(VERIFY_PROBE)
      if (typeof why !== 'string') throw new Error('无法确认抖音验证状态')
      return why ? { ok: true, loggedIn: false, shot: await loginShot() } : { ok: true, loggedIn: true, me }
    }
    // 右上角「登录」：先做个记号再点（页面看不见时也点得到）
    const marked = await b.evaluate(`(() => {
      const all = [...document.querySelectorAll('button,div,span,a,p')].filter((n) => (n.innerText || '').trim() === '登录' && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().top < 120)
      const n = all.sort((a, c) => a.getBoundingClientRect().width - c.getBoundingClientRect().width)[0]
      if (n) n.setAttribute('data-aurabot', 'login')
      return Boolean(n)
    })()`).catch(() => false)
    if (marked) await b.press('[data-aurabot="login"]')
    await b.waitFor('#douyin_login_comp_scan_code img, #douyin_login_comp_scan_code canvas', 12000)
    return { ok: true, loggedIn: false, shot: await loginShot() }
  }

  /** 扫码中途看一眼：登上了就返回号，没登上就给最新的弹窗截图。 */
  async function loginPoll() {
    if (!b.connected()) return { ok: true, loggedIn: false, shot: '' }
    // 扫码后仍可能需要短信或安全验证，主人处理完再算登录完成。
    const why = await b.evaluate(VERIFY_PROBE)
    if (typeof why !== 'string') throw new Error('无法确认抖音验证状态')
    if (why) return { ok: true, loggedIn: false, shot: await loginShot() }
    const me = await self().catch(() => null)
    if (me) return { ok: true, loggedIn: true, me }
    return { ok: true, loggedIn: false, shot: await loginShot() }
  }

  const react=(id,kind)=>reactToVideo({browser:b,scope,openVideo,verify,confirmedReaction},id,kind)
  const creators=creatorPages({browser:b,api,verify})
  return { captureFrames, creatorWorks:creators.works, followCreator:creators.follow, videoStatus, react, ensure, self, user, profileOf, findByDouyinId, feed, searchVideos, detail, comments, replies, verify, watch, watchDetail, like, comment, share, dms, dm, sendDm, screenshot: () => b.screenshot().catch(() => ''), loginStart, loginPoll, show: (v) => b.show(v), connected: () => b.connected() }
}
