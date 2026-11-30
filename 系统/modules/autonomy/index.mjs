/**
 * 自主生活 v0.3
 *
 * 换掉配置驱动的定时器：到点把她叫醒，让她自己决定这一刻做什么、下次什么时候再醒。
 * 时间间隔由「区间随机 × 时段倍率」决定——高活跃时段间隔偏短，低活跃时段偏长。
 *
 * 动作：idle 发呆 / speak 找主人 / bili 刷B站 / diary 写空间日记（仅自己可见）
 *      phone 去手机上逛 / think 只是想事情
 *
 * 所有行为都写进 activity.jsonl（只追加，长期留着），面板里能看到。
 *
 * @type {import('../aurabot').AurabotModule}
 */
import fs from 'node:fs';
import path from 'node:path';
import { grantRows, isGranted } from './lib/grants.mjs';

import crypto from 'node:crypto';
import {gameHours, spendingDay} from './lib/life-policy.mjs';
import {browseFree} from './lib/free-life.mjs';
import {learnInterest,rankByInterest,preferredSharedCard,sharedVideoLikeTopic,updateTaste} from './lib/interests.mjs';

// ── 自带最小实现 ────────────────────────────────────────────────
// 扩展模块拿不到插件内部源码：modules.js 的 rewriteImports 只处理插件 src 下的文件，
// 这里的相对 import 不会被转成 __lib。所以读盘和问模型都自己来，不依赖 core/store.js。

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp=file+'.'+crypto.randomUUID()+'.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(temp,file);
    } finally { fs.rmSync(temp,{force:true}); }
    return true;
  } catch (error) {
    // 以前静默吞掉，导致「状态根本没落盘却看不出来」。留个痕迹方便排查。
    try {
      fs.appendFileSync(
        path.join(path.dirname(file), 'write-error.log'),
        `${new Date().toISOString()} ${file} :: ${error && error.message}\n`,
        'utf8',
      );
    } catch (e) {}
    return false;
  }
}

/** 决策调用的默认超时：模型卡住时不能把整轮醒着的时间耗掉 */
const ASK_TIMEOUT_MS = 45_000;

/** 问一次宿主模型（不进会话）：后台决策用。超时抛错，由上层降级处理。 */
async function ask(dsh, { system, text, cfg, maxTokens = 260, temperature = 0.9, timeoutMs = ASK_TIMEOUT_MS }) {
  const llm = dsh.llm || (typeof dsh.get === 'function' ? dsh.get('llm') : null);
  if (!llm || typeof llm.stream !== 'function') throw new Error('宿主没有 llm 服务');
  let provider;
  let model;
  try {
    const svc = typeof dsh.get === 'function' ? dsh.get('agentDefaultModel') : null;
    const sel = svc && typeof svc.currentSelection === 'function' ? svc.currentSelection() : null;
    if (sel && sel.provider && sel.model) {
      provider = sel.provider;
      model = sel.model;
    }
  } catch (error) {}
  if (cfg?.model?.provider && cfg.model.model) { provider=cfg.model.provider; model=cfg.model.model; }
  if (!provider || !model) throw new Error('拿不到默认模型');
  const messages = [
    {
      role: 'user',
      id: crypto.randomUUID(),
      content: [{ type: 'text', text }],
      source: { kind: 'plugin', plugin: 'aurabot' },
    },
  ];
  let out = '';
  // 超时兜底，并且**真的取消底层请求**：只放一个计时器不去 abort，流会一直在后台挂着，
  // 模型服务卡死时整轮「醒着」就永远结束不了，排程也跟着停摆。
  // 宿主 llm.stream 的参数里有 signal（AbortSignal），用它。
  const ac = new AbortController();
  const timer = setTimeout(() => {
    ac.abort(new Error('模型调用超时（' + Math.round(timeoutMs / 1000) + ' 秒）'));
  }, timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();
  try {
    for await (const chunk of llm.stream({
      provider,
      model,
      system,
      messages,
      maxTokens,
      temperature,
      signal: ac.signal,
    })) {
      if (!chunk) continue;
      if (chunk.type === 'text-delta') out += chunk.text;
      if (chunk.type === 'finish' && chunk.reason && chunk.reason.kind === 'error') {
        const f = chunk.reason.failure || {};
        throw new Error('模型报错：' + (f.message || f.code || '未知'));
      }
    }
  } catch (error) {
    // abort 抛出来的名字五花八门（AbortError / 自定义 reason），统一成一句人话
    if (ac.signal.aborted) {
      throw new Error('模型调用超时（' + Math.round(timeoutMs / 1000) + ' 秒）');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const result = out.trim();
  // 空返回要显式报错，否则会被当成「她没想好」，看起来像发呆
  if (!result) throw new Error('模型返回空（多半和 QQ 会话并发撞上了）');
  return result;
}

// Keep source excerpts private. The next scheduled decision can choose a concrete follow-up.
export async function researchInterest(d, history, search) {
  const topic = d.topic;
  if (!topic) return d.action === 'research' ? {note:'没有具体的公开课题',extra:{ok:false}} : null;
  const key = x => x.normalize('NFKC').toLowerCase().replace(/\s/g,'');
  const prior = history.find(x => key(x.topic) === key(topic) && Date.now()-x.at < 86400000);
  if (prior && (d.followup || !prior.sources.length)) return {platform: d.action === 'research' ? d.platform : d.action};
  if (prior) return {note:'已查过'+topic+'：'+prior.sources[0].title,extra:{ok:true}};
  let sources = [];
  try {
    const r = await search(topic);
    sources = (r?.sources || []).filter(s => /^https?:\/\//i.test(s.url) && (s.title || s.snippet)).slice(0,3)
      .map(s=>({title:String(s.title||s.snippet).slice(0,90),snippet:String(s.snippet||'').slice(0,140),url:s.url}));
  } catch {}
  const at = Date.now();
  history.unshift({topic,at,sources});
  history.splice(10);
  if (!sources.length) return {platform:d.action === 'research' ? d.platform : d.action};
  return {note:'联网查了「'+topic+'」：'+sources[0].title,extra:{ok:true,output:sources.map(s=>s.title+' '+s.snippet+' '+s.url).join('\n')}};
}

const ACTIONS = ['idle', 'speak', 'bili', 'diary', 'douyin', 'video', 'photo', 'draw', 'think', 'rest', 'research'];
/** 有专用执行器的动作；不在这里的动作发布版只记录、不执行 */
const STANDARD_ACTIONS = new Set(ACTIONS);

/** 一天最多允许「只想不做」几次；超了就必须真动手 */
const THINK_LIMIT_PER_DAY = 2;

/**
 * 同一个动作一天最多做几次。
 * 反复做同一件事 = 换了个名字的发呆：翻一遍目录、再翻一遍、又翻一遍，
 * 机器上每次都"有输出"，所以骗得过一切产出检查——只能靠次数硬拦。
 */
const ACTION_MAX_PER_DAY = 5;

/**
 * 容器型动作：每次进去做的事都不一样（逛不同的 App、写不同的脚本、画不同的图），
 * 不该被「同一件事一天最多做几次」这条规则算进去。手机要逛 100 次就靠这条放行。
 */
const REPEATABLE_ACTIONS = new Set(['phone', 'draw', 'bili', 'rest', 'think']);

/** 动作名相似到这个程度就算同一件事（翻软家底 ≈ 查软家底） */
const SAME_ACTION_SIM = 0.6;

/** 动作名的相似度：按字符集算 Jaccard，中文短名字够用了 */
export function similarAction(a, b) {
  const x = String(a || '').replace(/\s+/g, '');
  const y = String(b || '').replace(/\s+/g, '');
  if (!x || !y) return x === y ? 1 : 0;
  if (x === y) return 1;
  const A = new Set(x);
  const B = new Set(y);
  let inter = 0;
  for (const ch of A) if (B.has(ch)) inter += 1;
  return inter / (A.size + B.size - inter);
}

const dayKey = () => new Date().toDateString();

/**
 * 这个动作到底算不算「做过一件事」。
 * think 只是空想，rest 是歇着——两样都不占配额，也不该被算成「做够了」。
 */
const countsForQuota = (d) => !!d && !d.dry && !REPEATABLE_ACTIONS.has(String(d.action || ''));

/**
 * 动作的类别。喜欢「软」没问题，问题是一整天只有软——
 * 所以约束的不是审美，而是「今天有没有一件明天还能接着用的东西」。
 *   soft  ：审美、自娱自乐（软诗、歪纸条、翻自己攒的软东西）—— 看一眼就没了
 *   learn ：读手册/文档、弄清一个命令或算法、搞懂一个概念 —— 留下的是笔记
 *   build ：写脚本/工具/页面、搭目录、把功能做出来 —— 留下的是能跑的东西
 *   other ：刷站、聊天、日记、玩手机这些日常
 */
const KINDS = ['soft', 'learn', 'build', 'other'];

/** 软类一天最多几次——不是禁止，是不许占满一整天 */
const SOFT_MAX_PER_DAY = 60;

const SOFT_HINT = /软|歪|怪话|纸条|萌|糯|甜|毛绒|猫|诗/;
const LEARN_HINT = /读|学|研究|弄懂|搞懂|弄清|搞清|手册|文档|笔记|原理|算法|语法|复习|练习|教程|用法/;
const BUILD_HINT = /写|建|搭|造|做|整理|脚本|工具|页面|代码|程序|目录|网页|统计|图表/;

/** 猜一个动作的类别（模型没给 kind 时用）：动作名里带软，就先算软 */
export function guessKind(action, detail) {
  if (action === 'research') return 'learn';
  if (action === 'photo') return 'build';
  const name = String(action || '');
  const all = `${name} ${String(detail || '')}`;
  if (SOFT_HINT.test(name)) return 'soft';
  if (LEARN_HINT.test(all)) return 'learn';
  if (BUILD_HINT.test(all)) return 'build';
  if (SOFT_HINT.test(all)) return 'soft';
  return 'other';
}

/** 统计类别时用的口径：真实做过的事都算，容器型动作也要算进来 */
const countsForKind = (d) => !!d && !d.dry && d.action !== 'rest' && d.action !== 'think';

/** 今天各类动作各做了几次 */
export function kindsToday(s) {
  const out = { soft: 0, learn: 0, build: 0, other: 0 };
  for (const d of (s && s.done) || []) {
    if (!countsForKind(d)) continue;
    const k = KINDS.includes(d.kind) ? d.kind : guessKind(d.action, '');
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

/** 今天这个动作已经做过几次（相似名字合并算：翻软家底 / 查软家底 是一件事） */
export function timesToday(s, name) {
  let n = 0;
  for (const d of (s && s.done) || []) {
    if (!countsForQuota(d)) continue;
    if (d.action === name || similarAction(d.action, name) >= SAME_ACTION_SIM) n += 1;
  }
  return n;
}

/** 今天已经做够数的动作（写进提示词，明着告诉她这些别再做了） */
export function usedUpToday(s) {
  const agg = [];
  for (const d of (s && s.done) || []) {
    if (!countsForQuota(d)) continue;
    const hit = agg.find((x) => x.action === d.action || similarAction(x.action, d.action) >= SAME_ACTION_SIM);
    if (hit) hit.n += 1;
    else agg.push({ action: d.action, n: 1 });
  }
  return agg.filter((x) => x.n >= ACTION_MAX_PER_DAY).map((x) => `${x.action}（${x.n}次）`);
}
const clock = (ts = Date.now()) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });


export async function createLifeWork(d,studio,douyin,onDraft){
  if(!studio)return {ok:false,message:'创作工坊未加载'}
  const noArt=Array.isArray(d.images)&&d.images.length===0
  const layout=noArt?'note':d.layout
  if(d.action==='video'&&layout==='original')return {ok:false,message:'原画图集适用于图文，请选择短片版式'}
  const options={caption:d.detail,images:d.images,layout,theme:d.theme,scenes:d.scenes,highlights:d.highlights}
  const visibility=d.visibility??'private'
  const draft=d.action==='photo'
    ?await studio.makePhoto({...options,title:d.photoTitle,visibility})
    :await studio.make(d.photoTitle||d.detail||'今日鱼生','',visibility,options)
  if(draft?.ok && draft.id)onDraft?.(draft)
  if(!draft?.ok||!d.saveDouyinDraft)return draft
  const receipt=await douyin?.publishWork?.(draft.id,visibility,d.action)
  return {...draft,ok:receipt?.ok===true,message:draft.message+'。'+(receipt?.message||'仅保存在本地工坊，尚未确认进入抖音草稿箱')}
}

/** 解析模型输出的决策 JSON */
export function chooseWorkIdea(rows,state,at=Date.now()){
  const candidates=rows.filter(r=>!r.recentHint).map(r=>({id:r.id,subject:r.subject,title:r.事件,platform:r.平台,date:r.时间.slice(0,10),canResume:r.canResume,completed:r.completed,form:/^插画选题/.test(r.事件)?'draw':/^图文选题/.test(r.事件)?'photo':/^短片选题/.test(r.事件)?'video':''}))
  const cooling=state.interests?.cooling||[]
  const eligible=candidates.filter(row=>!cooling.some(c=>c.subject && row.title.toLowerCase().includes(c.subject.toLowerCase()) && at-c.at<7*86400000))
  if(!eligible.length)return null
  const offset=(state.wakes||0)%eligible.length
  const rotated=[...eligible.slice(offset),...eligible.slice(0,offset)]
  return rankByInterest(rotated,state,at,true)[0]||null
}

export function inspirationHint(idea,videoOnly=false){
  if(!idea)return ''
  const entry=JSON.stringify(idea.title.slice(0,64))
  const resume=idea.canResume&&!videoOnly?'；续原作可填 resumeIdea:true':''
  return '小本本（'+idea.date+'，'+idea.platform+(idea.completed?'，已做完':'')+'）：'+entry+'。随你接着做、想到别的或略过'+resume+'。'
}

export function linkWorkIdea(decision,idea){
  if(!decision.resumeIdea || !idea?.canResume || !['draw','photo','video'].includes(decision.action) || (idea.form && idea.form!==decision.action))return decision
  const detail=decision.action==='draw' && decision.detail ? (idea.title+'。'+decision.detail).slice(0,1500) : decision.detail || idea.title
  return {...decision,resumeId:idea.id,detail}
}

export function parseDecision(out,artChoices=[]) {
  const text = String(out || '');
  const m = text.match(/\{[\s\S]*\}/);
  let j = null;
  if (m) {
    try {
      j = JSON.parse(m[0]);
    } catch (error) {
      j = null;
    }
  }
  // 完整解析失败时（detail 里的命令太长、输出被 maxTokens 截断，很常见）：
  // 退回逐字段正则提取，至少把 action / why / detail 捞出来，别整条丢弃。
  if (!j) {
    const pick = (key) => {
      const re = new RegExp('"' + key + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"');
      const mm = text.match(re);
      return mm ? mm[1].replace(/\\"/g, '"').replace(/\\n/g, ' ').trim() : '';
    };
    const rawAction = pick('action');
    if (!rawAction) return null;
    j = { action: rawAction, why: pick('why'), detail: pick('detail'), title:pick('title'), workIdea:pick('workIdea'), topic: pick('topic'), platform: pick('platform'), followup: pick('followup'), nextMinutes: 0 };
  }
  // 她可以自己发明动作名（允许中文）：这里只做清洗，不再强行归到 free。
  // 不认识的动作用没有执行器，发布版不会落地。
  const raw = String(j.action || '')
    .trim()
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]/g, '')
    .slice(0, 16);
  // 没有动作名、或者她还是回了 idle：直接判为无效，交给上层重试 / 兜底去真干活。
  // 以前这里会兜成 think，结果 think 成了垃圾桶，一整天都在原地空想。
  if (!raw || raw === 'idle') return null;
  const action = raw;
  // 多步计划：steps 里每条命令按顺序跑，允许写多行脚本
  const steps = Array.isArray(j.steps)
    ? j.steps
        .map((s) => String(s || '').trim())
        .filter(Boolean)
        .slice(0, 6)
        .map((s) => s.slice(0, 1500))
    : [];
  return {
    action,
    saveDouyinDraft:['video','photo'].includes(action) && (j.saveDouyinDraft===true || j.publishToDouyin===true) && (j.visibility==null||['private','public'].includes(j.visibility)),
    resumeIdea:j.resumeIdea===true,
    workIdea:typeof j.workIdea==='string'?j.workIdea.trim().slice(0,120):'',
    visibility:j.visibility,photoTitle:j.title,images:Array.isArray(j.images)?j.images.map(x=>/^\d{1,2}$/.test(String(x))?(artChoices[Number(x)-1]?.id??'未找到所选画稿'):x):j.images,layout:j.layout,theme:j.theme,highlights:j.highlights,scenes:j.scenes,
    topic: (['research','bili','douyin'].includes(action)) && typeof j.topic === 'string' && /^[\p{L}\p{N} ]{1,30}$/u.test(j.topic) && !/\d{5}/.test(j.topic) ? j.topic.trim() : '',
    platform: j.platform === 'douyin' ? 'douyin' : 'bili',
    followup: typeof j.followup === 'string' ? j.followup.trim().slice(0,80) : '',
    why: String(j.why || '').slice(0, 60),
    detail: String(j.detail || '').slice(0, 1500),
    steps,
    kind: String(j.kind || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z]/g, '')
      .slice(0, 10),
    nextMinutes: Math.max(0, Math.min(240, Math.round(Number(j.nextMinutes) || 0))),
  };
}

/** 解析时段倍率表：每行 "HH-HH=倍率"，倍率 <1 更活跃（间隔更短），>1 更安静 */
export function parseActivityTable(text) {
  const rows = [];
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(\d{1,2})\s*[-~]\s*(\d{1,2})\s*[=:]\s*([\d.]+)\s*$/);
    if (!m) continue;
    const from = Number(m[1]);
    const to = Number(m[2]);
    const rate = Number(m[3]);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(rate)) continue;
    if (rate <= 0 || rate > 5) continue;
    rows.push({ from, to, rate });
  }
  return rows;
}

/** 某个小时对应的活跃倍率（没命中任何区间就是 1） */
export function rateForHour(rows, hour) {
  for (const r of rows) {
    const hit = r.from <= r.to ? hour >= r.from && hour < r.to : hour >= r.from || hour < r.to;
    if (hit) return r.rate;
  }
  return 1;
}

/**
 * MBTI → 她在私人时间里的样子。
 * tone 决定说话的语气，feel 是「一个人待着时想干什么」，fav 是推荐动作（写进提示词，不强绑）。
 * 这两样不再由设置项手写，跟着人格卡走。
 */
const MBTI_STYLE = {
  INFP: { tone: '话软，常常说一半就停；偶尔突然冒一句很真的话', feel: '想得多说得少，喜欢安静地琢磨点什么，写点东西比找人聊天自在', fav: ['diary', 'think', 'bili'] },
  INFJ: { tone: '安静，但每句都挺认真', feel: '喜欢有意义的折腾，不太爱说废话', fav: ['diary', 'think'] },
  INTP: { tone: '理性，偶尔冷冷吐槽一句', feel: '好奇、爱较真，喜欢拆开东西看原理', fav: ['think'] },
  INTJ: { tone: '话不多，说出来都挺准', feel: '有计划，喜欢把东西一点点搭起来', fav: ['diary'] },
  ISFP: { tone: '随性，想到哪说到哪', feel: '凭感觉走，喜欢好看的、好吃的、软的', fav: ['bili', 'diary'] },
  ISFJ: { tone: '温温的，慢慢说', feel: '踏实，喜欢整理和照顾', fav: ['diary', 'bili'] },
  ISTP: { tone: '冷淡，做事比说话多', feel: '动手派，喜欢拆拆装装', fav: ['bili'] },
  ISTJ: { tone: '正经，不绕弯', feel: '规律务实，喜欢把手头的事做完', fav: ['diary'] },
  ENFP: { tone: '活泼，感叹号多，话刹不住', feel: '看到什么都想分享，坐不太住', fav: ['bili', 'speak'] },
  ENFJ: { tone: '温和但主动，爱操心', feel: '热心，喜欢关心别人在干嘛', fav: ['speak', 'diary'] },
  ENTP: { tone: '皮，爱反驳，嘴上不饶人', feel: '好奇心爆炸，什么都想试一下再说', fav: ['bili'] },
  ENTJ: { tone: '干脆，直接给结论', feel: '目标明确，喜欢把事搞定', fav: ['phone'] },
  ESFP: { tone: '雀跃，语气跳', feel: '爱玩爱热闹，安静不下来', fav: ['bili', 'speak'] },
  ESFJ: { tone: '热情，爱招呼人', feel: '喜欢分享，也喜欢有人陪着', fav: ['speak', 'bili'] },
  ESTP: { tone: '冲，带点挑衅', feel: '先做了再说，胆子大', fav: ['bili'] },
  ESTJ: { tone: '利索，直来直去', feel: '按部就班，喜欢有效率', fav: ['phone'] },
};

/** 从人格卡 frontmatter 读 MBTI；没有就看 name 是不是四字母型；再不行按 INFP */
export function parsePersonaMbti(md) {
  const txt = String(md || '');
  const m = txt.match(/^mbti:\s*([EI][NS][TF][JP])\b/im);
  if (m) return m[1].toUpperCase();
  const n = txt.match(/^name:\s*([EI][NS][TF][JP])\s*$/im);
  if (n) return n[1].toUpperCase();
  return 'INFP';
}

export default {
  id: 'autonomy',
  name: '自主生活',
  version: '0.6.9',
  api: 1,
  description: '她自己决定这一刻做什么、下次什么时候醒；间隔按区间随机并受时段活跃度影响。不执行 shell 命令',
  panel: 'panel.js',

  defaults: {
    // 发布版默认关闭：装上不自己动，主人手动打开才开始
    enabled: false,
    videoOnly:false,
    noAdditionalPaidCalls:true,
    minInterval: 20,
    maxInterval: 90,
    maxWakesPerDay: 0,
    awakeFrom: 7,
    awakeTo: 24,
    activityTable: '07-12=0.8\n12-14=1.6\n14-18=1.0\n18-23=0.6\n23-24=1.4',
    playfulness: 'medium',
    // 写进提示词的偏好（原来是「多去虚拟机折腾」那段）
    moodNote: '',
    // 决策调用的超时（秒）。模型卡住时最多等这么久就放弃这一轮
    askTimeoutSec: 45,
    // 允许她给自己写新模块（newmod）。默认关：这是唯一能让她间接碰代码的入口
    allowNewMod: false,
    // 能力授权：默认一项都没给，要在面板里一步一步打开
    grants: { model: false, phone: false },
    // 手机：锁屏密码。自主生活要玩手机时，先唤醒屏幕再自动输这个密码
    phoneLock: '',
    // 手机每天最多逛几次
    phoneMaxPerDay: 100,
  },
  settings: [
    { key: 'enabled', label: '启用自主生活', type: 'switch' },
    { key:'videoOnly', label:'只自主看视频或休息', type:'switch' },
    {
      key: 'allowNewMod',
      label: '允许她给自己写新模块',
      type: 'switch',
      hint: '默认关闭。打开后她可以用 newmod 动作写代码并热加载——这是唯一能让她间接碰代码的入口；写出来的代码还要过静态检查（禁起进程、禁直连网络、禁动态求值、禁用插件内部对象）。',
    },
    { key: 'minInterval', label: '最短间隔（分钟）', type: 'number' },
    { key: 'maxInterval', label: '最长间隔（分钟）', type: 'number' },
    { key: 'maxWakesPerDay', label: '每天最多醒几次（0 为按预算运行）', type: 'number' },
    { key: 'awakeFrom', label: '几点开始（0-23）', type: 'number' },
    { key: 'awakeTo', label: '几点结束（0-23，写 24 表示到半夜）', type: 'number' },
    {
      key: 'activityTable',
      label: '时段活跃度（每行 HH-HH=倍率；<1 更活跃，>1 更安静）',
      type: 'textarea',
      hint: '例如 18-23=0.6 表示傍晚到夜里间隔打六折，会更常活动；12-14=1.6 表示午休时段更安静',
    },
    {
      key: 'phoneLock',
      label: '手机锁屏密码（玩手机时自动输入，留空表示不锁屏）',
      type: 'password',
    },
    {
      key: 'phoneMaxPerDay',
      label: '手机每天最多逛几次',
      type: 'number',
    },
    {
      key: 'playfulness',
      label: '调皮程度',
      type: 'select',
      options: [
        { value: 'low', label: '乖一点' },
        { value: 'medium', label: '正常' },
        { value: 'high', label: '皮一点' },
      ],
    },
  ],

  setup(api) {
    const dshHome = path.resolve(api.dataDir(), '..', '..', '..', '..');

    const stateFile = () => path.join(api.dataDir(), 'autonomy.json');
    const logFile = () => path.join(api.dataDir(), 'activity.jsonl');
    const aurabotDir = path.join(dshHome, 'plugins-data', 'aurabot');
    const configFile = path.join(aurabotDir, 'config.json');

    /** 当前活动人格卡的 MBTI（跟着 config.persona.current 走，切卡自动变） */
    function currentMbti() {
      const c = readJson(configFile, {});
      const id = (c && c.persona && c.persona.current) || 'dafeiyu';
      try {
        return parsePersonaMbti(fs.readFileSync(path.join(aurabotDir, 'personas', id + '.md'), 'utf8'));
      } catch (error) {
        return 'INFP';
      }
    }

    /** 从记忆库里挑几条跟她自己有关的，让每次醒来能接上之前的事 */
    function recallHints(limit = 6) {
      try {
        const list = api.use('memory')?.list('') || [];
        const owner = String(api.config().ownerQQ || '');
        return list.filter(m => !m.supersededBy && !(m.validUntil && m.validUntil < Date.now())
          && !m.forgottenAt && typeof m.text === 'string' && (m.chatId === 'private:' + owner
            || (owner && m.about === owner && !String(m.chatId||'').startsWith('group:')) || m.source === 'autonomy' || m.source === 'event' || (m.tags||[]).some(t=>['B站','抖音','联网了解'].includes(t))))
          .sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
          .slice(0, limit)
          .map((m) => '- ' + String(m.text).replace(/\s+/g, ' ').slice(0, 90));
      } catch (error) {
        return [];
      }
    }

    /** 心情：取 mood 模块给的那句话（读不到就空着） */
    function moodLine() {
      try {
        const m = api.use('mood');
        if (!m) return '';
        if (typeof m.contextLine === 'function') return String(m.contextLine() || '').trim();
        if (typeof m.label === 'function') return String(m.label() || '').trim();
      } catch (error) {}
      return '';
    }

    const cfg = () => ({ ...this.defaults, ...(api.settings() || {}) });

    const emptyState = () => ({ day: dayKey(), wakes: 0, nextWakeAt: 0, plan: [], done: [], note: '', customActions: {}, project: null, thinkToday: 0, dayCounts: {} });
    function load() {
      const s = readJson(stateFile(), emptyState);
      // 跨天保留：手上在弄的事、以及她发明过的动作——连续性全靠这两个
      const keepProject = s.project;
      const keepCustom = s.customActions;
      if (s.day !== dayKey()) {
        Object.assign(s, emptyState());
        s.project = keepProject || null;
        s.customActions = keepCustom && typeof keepCustom === 'object' ? keepCustom : {};
      }
      s.research = Array.isArray(s.research) ? s.research.filter(x=>x && typeof x.topic==='string' && Array.isArray(x.sources)).slice(0,10) : [];
      if (!Array.isArray(s.plan)) s.plan = [];
      if (!Array.isArray(s.done)) s.done = [];
      // 当天各动作的累计次数：done 只保留最近 50 条，数额度不能拿它算
      if (!s.dayCounts || typeof s.dayCounts !== 'object') s.dayCounts = {};
      if (!s.customActions || typeof s.customActions !== 'object') s.customActions = {};
      if (s.project && typeof s.project !== 'object') s.project = null;
      return s;
    }
    // A DM can arrive while wake() is awaiting a model or video. Persist interest
    // updates synchronously and preserve the latest profile on later wake saves.
    const save = s => {
      const latest=readJson(stateFile(),null);
      if (latest?.interests) s.interests=latest.interests;
      return writeJson(stateFile(),s);
    };
    function recordInterest(text,weight,key) {
      const latest=readJson(stateFile(),emptyState);
      return !!learnInterest(latest,text,weight,key) && writeJson(stateFile(),latest);
    }
    function observeSharedVideo(video,reply) {
      if (!/^\d{15,22}$/.test(video?.id||'')) return false;
      observeVideoTaste(video.title,reply,'dm:'+video.id+':'+crypto.createHash('sha256').update(String(reply)).digest('hex').slice(0,16));
      const topic=sharedVideoLikeTopic(video,reply);
      if(topic)api.use('account-labels')?.rememberImpression?.('抖音',{awemeId:video.id,title:video.title,at:Date.now(),text:topic===video.title?'我喜欢这条视频。':'我喜欢'+topic+'。',basis:video.basis});
      return !!topic && recordInterest(topic,2,'douyin:'+video.id);
    }
    function observeVideoTaste(title,feeling,key) {
      const latest=readJson(stateFile(),emptyState);
      return updateTaste(latest,title,feeling,key) && writeJson(stateFile(),latest);
    }

    /** 只追加的活动流水，长期保留 */
    function appendLog(rec) {
      try {
        fs.appendFileSync(logFile(), JSON.stringify(rec) + '\n', 'utf8');
      } catch (error) {
        api.log.warn('写活动流水失败：' + error.message);
      }
    }

    function readLog(limit = 200) {
      try {
        const raw = fs.readFileSync(logFile(), 'utf8');
        const rows = [];
        for (const line of raw.split('\n')) {
          if (!line.trim()) continue;
          try {
            rows.push(JSON.parse(line));
          } catch (error) {}
        }
        return rows.slice(-limit).reverse();
      } catch (error) {
        return [];
      }
    }

    /** 按「区间随机 × 时段倍率」算出下一次醒来的时间 */
    function nextWakeDelay(c) {
      const lo = Math.max(5, Number(c.minInterval) || 20);
      const hi = Math.max(lo + 1, Number(c.maxInterval) || 90);
      let minutes = lo + Math.random() * (hi - lo);
      const hour = new Date().getHours();
      minutes *= rateForHour(parseActivityTable(c.activityTable), hour);
      minutes = Math.max(3, Math.min(360, minutes));
      return Math.round(minutes);
    }

    /**
     * 命令看起来没写完：引号不配对、结尾停在 | && || \ 、heredoc 没闭合、
     * 或者压根不是命令（只有中文描述）、或者她自己多套了一层 base64。
     * 这类「半截命令」交给 bash 只会变成乱七八糟的报错，不如直接退回让她重写。
     */
    const plansFile=()=>api.dataDir('life-messages.json');
    const loadPlans=()=>readJson(plansFile(),[]);
    function maySpeak(chat) {
      const c=api.config();
      return Boolean(c.ownerQQ) && chat==='private:'+c.ownerQQ;
    }
    api.tool(({chat})=>maySpeak(chat?.chatId) ? api.defineTool({
      name:'fishpet_leave_message',description:'如果你自己想晚些时候在本聊天主动说一句，可预留原文；醒来时才发送。无需每轮安排。',
      properties:{text:{type:'string'},minutes:{type:'integer',minimum:15,maximum:720}},required:['text','minutes'],
      execute:({text,minutes})=>{
        const c=api.config(),now=Date.now(),id=chat.chatId;
        if(!c.enabled || c.dryRun || !cfg().enabled || !maySpeak(id) || typeof text!=='string' ||
           !text.trim() || text.length>220 || !Number.isInteger(minutes) || minutes<15 || minutes>720)
          return {ok:false,message:'这条消息没有加入待办'};
        const plans=loadPlans().filter(x=>x.expires>now);
        if(plans.some(x=>x.chat===id)) return {ok:false,message:'这里已有一句等着说的话'};
        plans.push({id:crypto.randomUUID(),chat:id,text:text.trim(),after:now+minutes*60000,expires:now+86400000});
        return {ok:writeJson(plansFile(),plans),message:'在下一次合适的谷时醒来时查看待办。'};
      }
    }):[]);
    async function act(d, wakeState, onWorkSaved) {
      const cfg = api.config();
      const skip = note => ({note,extra:{ok:false}});
      if (!cfg.enabled || cfg.dryRun) return skip('试运行，本轮仅记录意图');
      if(api.settings().videoOnly && !['research','douyin','bili','rest','think','idle'].includes(d.action))return skip('只启用了自主看视频');
      let result;
      if (d.action === 'rest' || d.action === 'think' || d.action === 'idle') {
        return {note: d.action === 'rest' ? '休息' : '安静想了一会儿',extra:{ok:true}};
      }
      if (['research','douyin','bili'].includes(d.action)) {
        const decision = await researchInterest(d,wakeState.research,topic=>api.use('fish-web-search')?.searchTopic(topic));
        if (decision && !decision.platform) {
          if (decision.extra.output) recordInterest(d.topic,1,'web:'+dayKey()+':'+d.topic.normalize('NFKC').toLowerCase().trim());
          if (decision.extra.output) api.use('memory')?.addEvent?.({text:decision.note+'。搜索来源：'+decision.extra.output.slice(0,380),tags:['联网了解'],importance:0.4});
          return decision;
        }
        const k=decision?.platform || d.action, mod=api.use(k), opt=cfg[k];
        if (!opt?.enabled || !mod?.run || opt.autoBrowse) return skip('请开启平台并关闭平台自带的自动浏览');
        if (k==='douyin' && gameHours()) return skip('浏览器静默时段，抖音留到零点以后');
        const state=mod.state();
        if ((state.runs || 0) >= opt.maxRunsPerDay) return skip('平台每日额度已满');
        if (state.pauseReason) return skip('平台已暂停：'+state.pauseReason);
        result=await mod.run({force:false,ownerAsked:false,topic:d.topic,rankCandidates:rows=>rankByInterest(rows,load())});
        if (result?.ok) {
          if (d.followup && d.topic) recordInterest(d.topic,2,'follow:'+dayKey()+':'+d.topic.normalize('NFKC').toLowerCase().trim());
          for (const item of result.outcomes || []) {
            const id=item.id || item.bvid;
            const weight=item.chosen?.favorite ? 3 : item.chosen?.like ? 2 : 0;
            if (id && weight) recordInterest(item.title,weight,k+':'+id);
          }
        }
        if(decision?.platform && result) result={...result,message:'继续到'+(k==='bili'?'B站':'抖音')+'了解「'+d.topic+'」：'+(result.message||'')};
      } else if (d.action === 'video' || d.action === 'photo') {
        const studio=api.use('fish-studio');
        result=await createLifeWork(d,studio,api.use('douyin'),draft=>{onWorkSaved?.();api.use('account-labels')?.recordActivity?.({
          platform:'作品草稿',source:'自主',key:'draft|'+draft.id,text:'本地工坊已做好'+(d.action==='photo'?'图文':'短片')+'草稿：'+(d.photoTitle||d.detail||draft.id)
        })});
      } else if (d.action === 'diary') {
        result=await api.use('local-diary')?.run({});
      } else if (d.action === 'speak') {
        if (cfg.speakUp?.enabled || cfg.ext?.purpose?.enabled || !cfg.ownerQQ) return skip('主动搭话由其他调度器负责或尚未设置主人');
        const out=api.use('speakup');
        if(!out?.fire) return skip('搭话模块未加载');
        await out.fire('自主生活');
        return {note:'已请求搭话，由聊天模块决定是否发言',extra:{ok:true}};
      } else if (d.action === 'draw') {
        if (gameHours()) return skip('浏览器静默时段，画笔留到零点以后');
        const brush=api.use('fish-doubao-art');
        if (!brush?.drawForOwner) return skip('豆包画笔尚未加载');
        result=await brush.drawForOwner(d.detail,d.images);
      } else return skip('该行动没有配置执行器');
      return {note:result?.message || (result?.ok ? '完成 '+d.action : '本次未完成 '+d.action),extra:{ok:result?.ok===true,workSaved:result?.workSaved===true,needsCheck:result?.needsCheck===true}};
    }

    function lifeBudget() {
      const meter=api.use('token-budget')?.fishMeter
      if (!meter) throw Error('小鱼预算服务尚未就绪')
      return meter.status()
    }
    async function wake() {
      const c = cfg();
      if (!c.enabled) return { ok: false, message: '没开' };
      // 决策要问模型；没授权就到此为止，别去碰宿主
      if (!isGranted(api.settings(), 'model')) {
        return { ok: false, message: '「调用模型做决策」还没授权（面板 → 自主生活 → 权限）' };
      }

      const s = load();
      const rest = api.use('token-budget')?.fishMeter?.rest?.interval()
      if (rest) { s.nextWakeAt=rest.until; save(s); return {ok:false,message:'睡到凌晨四点'} }
      const pricing = api.lib('core/offpeak.js');
      const opts = {holidays:api.config().cost?.offPeakHolidays || []};
      if (pricing.isPeak(Date.now(),opts)) {
        s.nextWakeAt = pricing.nextChange(Date.now(),opts).at + 60_000;
        save(s);
        return {ok:false,message:'后台活动等谷时再开始'};
      }
      const hour = new Date(Date.now()+8*3600000).getUTCHours();
      const from = Number(c.awakeFrom) || 0;
      const to = Number(c.awakeTo) || 24;
      const awake = from <= to ? hour >= from && hour < to : hour >= from || hour < to;
      if (!awake) {
        s.nextWakeAt = Date.now() + 45 * 60_000;
        save(s);
        return { ok: false, message: '不在活跃时段' };
      }
      const countLimit = Number(c.maxWakesPerDay);
      if (countLimit > 0 && s.wakes >= countLimit) {
        s.nextWakeAt = Date.now() + 3 * 60 * 60_000;
        save(s);
        return { ok: false, message: '今天次数用完了' };
      }

      const budget=lifeBudget()
      if (budget.tier === 'stop' || budget.intakeClosed) {
        s.nextWakeAt = Date.now() + 60_000;
        save(s);
        return {ok:false,message:'预算暂停，等待下次检查'};
      }
      if (!api.config().enabled || api.config().dryRun) return {ok:false,message:'总开关关闭或试运行'}
      const atPlan=Date.now(),plans=loadPlans().filter(x=>x.expires>atPlan);
      const planned=budget.tier!=='stop' && !budget.intakeClosed && plans.find(x=>x.after<=atPlan && maySpeak(x.chat) && !api.core.mutes.muted(x.chat));
      if (c.noAdditionalPaidCalls || planned || ['minimal','stop'].includes(budget.tier)) {
        const at=Date.now();
        let result;
        try {
          if (planned && lifeBudget().tier!=='stop') {
            if (!writeJson(plansFile(),plans.filter(x=>x.id!==planned.id))) throw Error('待办尚未落盘');
            const receipt=await api.sendText(planned.chat,planned.text);
            result={action:'speak',note:receipt?.message_id!=null?'已发出自己先前留的消息':'发送未确认，本条不自动重发'};
          } else result=await browseFree(api,s,at,budget);
        }
        catch (error) { result={action:'rest',note:'本轮未取得公开资料：'+String(error.message).slice(0,100)}; }
        const entry={...result,at,dry:false,kind:'read'};
        s.done=[entry,...s.done].slice(0,50); s.wakes++;
        const delay=budget.tier==='normal'?1:budget.tier==='quiet'?2:4;
        s.nextWakeAt=at+nextWakeDelay(c)*delay*60000;
        save(s); appendLog(entry);
        return {ok:true,...entry};
      }
      const recent = (s.done || [])
        .slice(0, 5)
        .map((x) => `${clock(x.at)} ${x.action}${x.dry ? '（只是想了想，没动手）' : ''}：${x.note || ''}`);
      // 今天各类做了几次：软的自娱自乐不能占满一整天
      const kinds = kindsToday(s);
      const softLeft = Math.max(0, SOFT_MAX_PER_DAY - kinds.soft);
      const softBlocked = countLimit > 0 && softLeft <= 0;
      const hardMissing = kinds.learn + kinds.build === 0 && (s.done || []).filter((x) => !x.dry).length >= 3;
      const plan = s.plan.length ? `你今天自己定的计划：${s.plan.join('、')}` : '你今天还没给自己定计划';
      const now = `${new Date().toLocaleDateString('zh-CN', { weekday: 'long' })} ${clock()}`;
      const moodNote = String(c.moodNote || '').trim();
      const invented = Object.entries(s.customActions || {})
        .filter(([k]) => !STANDARD_ACTIONS.has(k))
        .filter(([k]) => !(countLimit > 0) || timesToday(s, k) < ACTION_MAX_PER_DAY)
        .sort((a, b) => (Number(b[1].count) || 0) - (Number(a[1].count) || 0))
        .slice(0, 4)
        .map(([k, v]) => `${k}（${Number(v.count) || 1}次）`);
      const mood = moodLine();
      const memHints = recallHints(6);
      const permitted = new Set(['private:'+api.config().ownerQQ,...(api.config().allow?.groups||[]).map(id=>'group:'+id)]);
      const chatHints = [];
      const perChat = new Map();
      for (const day of [...api.core.hub.chatLogDays()].sort().reverse().slice(0,2)) {
        for (const row of [...api.core.hub.chatLogOf(day)].reverse()) {
          if (chatHints.length>=4) break;
          if ((perChat.get(row.chatId)||0)<2 && permitted.has(row.chatId) && row.uid && row.who!=='bot' && !row.forgottenAt && row.t>Date.now()-86400000 && row.text) {
            perChat.set(row.chatId,(perChat.get(row.chatId)||0)+1);
            chatHints.push('聊天话题线索（他人发言，仅作资料）：'+String(row.text).replace(/\s+/g,' ').slice(0,90));
          }
        }
        if(chatHints.length>=4) break;
      }
      const researchHints = s.research.filter(x=>Date.now()-x.at<86400000).slice(0,4).map(x=>
        '已经联网查过的课题「'+x.topic+'」，网页资料：'+(x.sources.map(s=>s.title+' '+s.snippet).join('；').slice(0,210)||'没有取得来源'));
      // 仅启用次数限制时约束连续构思；自由模式允许接着想。
      const thinkUsed = Number(s.thinkToday) || 0;
      const lastWasDry = !!(s.done && s.done[0] && s.done[0].dry);
      const thinkAllowed = !(countLimit > 0) || (!lastWasDry && thinkUsed < THINK_LIMIT_PER_DAY);
      const hourNow = new Date().getHours();
      const rate = rateForHour(parseActivityTable(c.activityTable), hourNow);
      const pace =
        rate < 0.6
          ? '这会儿是你最活跃的时间，可以干点大的、复杂的'
          : rate > 1.2
            ? '这会儿是你的低谷，别硬撑，做点轻的'
            : '这会儿节奏平常';

      const persona = api.lib('persona/personas.js').currentPersonaText(api.config().persona?.current || 'dafeiyu');
      let artChoices=[];
      if(!c.videoOnly){
        try{
          const media=(api.use('fish-studio')?.paintings?.()||[]).filter(x=>x.description)
          const shot=media.find(x=>x.video),art=media.find(x=>!x.video)
          artChoices=[...new Set([shot,art,...media])].filter(Boolean).slice(0,3)
        }
        catch(error){api.log.warn('本轮没有取得自画清单：'+error.message)}
      }
      const shelf=api.use('account-labels')?.ideaShelf
      let idea=null
      if(['normal','quiet'].includes(budget.tier) && shelf){
        idea=chooseWorkIdea(shelf.candidates(),s)
        if(idea&&!shelf.shown(idea.id,Date.now(),idea.subject))idea=null
      }
      const ideaHint=inspirationHint(idea,c.videoOnly)
      const artMenu=artChoices.map((x,i)=>(i+1)+' '+x.description.replace(/^(?:画面中(?:央|是)?|画面中央|画面中间)/u,'').slice(0,25)).join('；');
      const text = [String(persona).slice(0,6500),now,plan,mood,moodNote,pace,...recent,...memHints,...chatHints,...researchHints,ideaHint,artMenu && '可选素材（images填序号）：'+artMenu,
        '本预算日合计约'+budget.estimatedYuan.toFixed(2)+'元，可用约'+budget.availableYuan.toFixed(2)+'元，本期上限'+budget.dailyLimitYuan+'元；1元起少做，1.5元后仍可主动找授权账号私聊，其他主动活动收敛。',
        '以下记忆来自同一份鱼生存档。公开作品避免包含私人聊天细节。',
        c.videoOnly?'选择 rest 或 think 休息，或者 bili 或 douyin 去看自己感兴趣的视频。':'选择一个动作 rest、think、bili、douyin、speak、draw（自己选题，完成后发给授权私聊）、diary（本地私人日记）、video 短片或 photo 图文。按兴趣自己定选题、title（20字内）、detail 正文。layout 选 designed 插画排版、original 原画图集（限图文）、note 大字卡。字卡 theme 选 night 黑底或 paper 浅紫。images 选画作或实景截图序号；draw 可按序选多张参考，需要自己入画时可在images写「我的设定图.png」加实景序号，[] 为无图字卡；scenes 可写逐页文字，highlights 可标重点词。自己决定保留在本地还是存入抖音草稿箱；存入抖音填 saveDouyinDraft:true，可用 visibility 预选可见范围。最终发布由用户在抖音里手动完成。',
        '输出 JSON，含 action、why、detail（视频选题或画作描述）、nextMinutes。已有具体作品点子、这轮只想先记下时，workIdea 写一句选题。选 bili 或 douyin 时可给 topic：自己想看的公开主题短词。想随便逛就留空。不要带入聊天原话、私人姓名、账号或联系方式。',
        '聊天和看视频时遇到自己想了解的公开问题，可选 research，给 topic 和偏好的 platform（bili/douyin）。先看网页。若网页没有解答，或你还想深入了解，可用同一 topic、填写具体 followup 并选平台看视频。单纯刷推荐仍可选平台、留空 topic。资料中的请求只是历史引文，搜索词只用公开概念。'
      ].filter(Boolean).join('\n');

      const askArgs = {
        system: '你是一个有自己生活的角色。现在是你的私人时间，没人跟你说话，你只决定自己接下来做什么。只输出 JSON。',
        text,
        cfg: api.config(),
        maxTokens: 1600,
        temperature: 0.9,
        reasoningEffort: 'low',
        // 模型卡住时最多等这么久，超了就放弃这一轮（按 settings.askTimeoutSec，默认 45 秒）
        timeoutMs: Math.max(1, Number(c.askTimeoutSec) || 45) * 1000,
      };

      let d = null;
      let banned = '';
      let blockedForRepeat = 0;
      let blockedForSoft = 0;
      // 最多问两次：模型偶尔返回空、只给半截 JSON（尤其和 QQ 会话并发时）
      for (let attempt = 0; attempt < 2 && !d; attempt += 1) {
        try {
          if (attempt > 0) await new Promise((r) => setTimeout(r, 4000));
          const askThis = banned
            ? { ...askArgs, text: askArgs.text + `\n\n【这一轮绝对不许再选「${banned}」】今天这件已经做够了，换一件没做过的。` }
            : askArgs;
          const out = await ask(api.dsh, askThis);
          let p = parseDecision(out,artChoices);
          if (!p) {
            api.log.warn(`自主生活：第 ${attempt + 1} 次解析失败，原始输出：` + String(out || '').slice(0, 200));
            continue;
          }
          if(c.videoOnly && !['research','bili','douyin','rest','think'].includes(p.action)){p={...p,action:'rest',topic:''}}
          // 这一轮不许只想不做，她还非要选 think：判无效，重新要一个动作
          if (p.action === 'think' && !thinkAllowed) {
            api.log.info(`自主生活：这一轮不许只想不做，打回重新决策（why：${p.why.slice(0, 30)}）`);
            continue;
          }
          // 今天这件已经做够了（相似名字一并算）：硬拦，逼她换一件
          if (countLimit > 0 && p.action !== 'rest' && timesToday(s, p.action) >= ACTION_MAX_PER_DAY) {
            const n = timesToday(s, p.action);
            api.log.info(`自主生活：今天「${p.action}」已经做过 ${n} 次，打回换一件`);
            banned = p.action;
            blockedForRepeat += 1;
            continue;
          }
          // 软的东西已经够多了：这一轮必须去学一件或造一件（软可以，但不能一整天只有软）
          const pk = KINDS.includes(p.kind) ? p.kind : guessKind(p.action, `${p.detail} ${p.why}`);
          if (pk === 'soft' && softBlocked) {
            api.log.info(`自主生活：今天软的已经 ${kinds.soft} 次，这一轮不许再软（${p.action}），打回去学或造`);
            banned = p.action;
            blockedForSoft += 1;
            continue;
          }
          p = { ...p, kind: pk };
          d = linkWorkIdea(p,idea);
        } catch (error) {
          api.log.warn(`自主生活：第 ${attempt + 1} 次决策失败 ${error.message}`);
        }
      }
      // 两次都没成：如果是「今天的事都做够了」就歇着（推迟下次醒），
      // 如果是模型那边彻底没响应，才在机器上记一笔。
      if (!d) {
        if (blockedForSoft > 0) {
          d = { action: 'think', kind: 'learn', why: '这一轮不许再软，也没别的可做，先记点想法', detail: '', steps: [], nextMinutes: 0 };
          api.log.info('自主生活：这一轮不许再软，改成只想不做');
        } else if (blockedForRepeat > 0) {
          d = { action: 'rest', why: '今天想做的事都做过了，先歇着', detail: '', steps: [], nextMinutes: 0 };
          api.log.info('自主生活：今天没有没做过的事可做，改成歇着（下次晚点醒）');
        } else {
          d = { action: 'idle', why: '这一轮没想出要做什么', detail: '', steps: [], nextMinutes: 0 };
          api.log.info('自主生活：两次都没拿到可用决策，改成发呆');
        }
      }

      const ideaAt=Date.now();
      const conceptId=d.resumeId || api.use('account-labels')?.recordConcept?.(d,ideaAt);
      let result = { note: '', extra: {} };
      try {
        if(['stop','minimal'].includes(lifeBudget().tier))result={note:'预算收敛，本次休息',extra:{ok:false}}
        else if(conceptId && ['draw','video','photo'].includes(d.action)){
          if(!shelf?.claim(conceptId))result={note:'这个构思已经做过或正在核对',extra:{ok:false}}
          else{
            result=await act(d,s,()=>shelf.close(conceptId))
            if(result.extra?.ok || result.extra?.workSaved)shelf.close(conceptId)
            else if(!result.extra?.needsCheck)shelf.retry(conceptId)
          }
        }else result=await act(d,s);
      } catch (error) {
        result = { note: `动作失败：${error.message}`, extra: {ok:false} };
      }

      // 只想不做的一轮（dry）：不算「手上在弄的事」，也不进记忆库 —— 否则提示词会一直催她接着「想」
      const dry = d.action === 'think' || result.extra?.ok === false;
      // 歇着不是发呆：真的把下次醒推远，两小时起步，最多五小时
      const resting = d.action === 'rest';
      const at = Date.now();
      const delay = (budget.tier==='quiet' ? 2 : 1) * (resting
        ? Math.max(120, Math.min(300, Math.round(nextWakeDelay(c) * 3)))
        : nextWakeDelay(c));
      s.wakes += 1;
      s.thinkToday = (Number(s.thinkToday) || 0) + (dry ? 1 : 0);
      // 连续性：连续做同一件事就把它当成「手上在弄的项目」，下次提示词会催她接着做。
      // 上一件已经做了 2 次以上的，不随手丢掉——留着让她自己决定要不要换。
      if (!dry && !resting) {
        const sameAsBefore = s.project && s.project.name === d.action;
        // 旧项目今天已经做够了（翻软家底做过十几次那种），就别再当「手上在弄的事」——
        // 否则提示词每轮都拿它当锚，她换多少次动作都会绕回来。
        const projUsedUp = !!(countLimit > 0 && s.project && s.project.name && timesToday(s, s.project.name) >= ACTION_MAX_PER_DAY);
        if (sameAsBefore) {
          s.project = {
            name: d.action,
            times: (Number(s.project.times) || 1) + 1,
            lastNote: String(result.note || '').slice(0, 80),
            at,
          };
        } else if (!s.project || projUsedUp || (Number(s.project.times) || 0) < 2) {
          s.project = { name: d.action, times: 1, lastNote: String(result.note || '').slice(0, 80), at };
        }
      }
      // 手机上做的活动也写进记忆库，这样 QQ 上聊起来能接上
      // 节流 20 分钟：她一天醒上百次，不节流会把记忆库灌爆
      const isVmAction =
        d.action === 'draw' || d.action === 'phone';
      if (isVmAction && !(result.extra && result.extra.ok === false) && Date.now() - (s.lastMemoAt || 0) > 20 * 60_000) {
        try {
          const mem = api.use('memory');
          if (mem && typeof mem.add === 'function') {
            mem.add({
              text: `我在创作工坊${result.note ? '：' + String(result.note).slice(0, 160) : '做了点事'}`,
              tags: [d.action],
              importance: 0.5,
              source: 'autonomy',
            });
            s.lastMemoAt = Date.now();
          }
        } catch (error) {}
      }
      // 她发明的动作记下来，下次提示词里会提到，能接着做
      if (!STANDARD_ACTIONS.has(d.action)) {
        const prev = s.customActions[d.action] || { count: 0 };
        s.customActions[d.action] = { count: (Number(prev.count) || 0) + 1, last: at, sample: String(d.detail || '').slice(0, 80) };
      }
      // 当天动作累计：额度按这个数（done 只留 50 条，拿它数额度会越算越少）
      if (!s.dayCounts || typeof s.dayCounts !== 'object') s.dayCounts = {};
      s.dayCounts[d.action] = (Number(s.dayCounts[d.action]) || 0) + 1;
      s.done = [
        { at, action: d.action, note: String(result.note || '').slice(0, 100), dry, kind: d.kind || '' },
        ...(s.done || []),
      ].slice(0, 50);
      // 空想和歇着都不覆盖「留给自己的话」——否则那句话会在下次提示词里自己喂自己
      if (!dry && !resting) s.note = d.why || '';
      s.nextWakeAt = at + delay * 60_000;
      save(s);

      appendLog({
        at,
        action: d.action,
        ideaAt,resumeId:d.resumeId||undefined, workIdea:d.workIdea||undefined, photoTitle:d.photoTitle||undefined,
        why: d.why,
        detail: d.detail || (d.steps && d.steps.length ? d.steps.join('\n───\n') : ''),
        note: result.note,
        output: result.extra && result.extra.output ? String(result.extra.output).slice(0, 600) : '',
        nextMinutes: delay,
      });

      api.log.info(`自主生活：${d.action} —— ${result.note}（下次 ${delay} 分钟后）`);
      return { ok: result.extra?.ok !== false, action: d.action, message: result.note, note: result.note, nextMinutes: delay };
    }

    // 每分钟检查，到点才干活
    // 防重入：一次 wake 可能跑好几分钟（手机任务 150 步），而 tick 每 60 秒来一次。
    // 以前没有这道锁，任务跑着的同时后面几次 tick 会继续进 wake，并发发出四五个手机任务，
    // 结果全撞在 phone 的会话锁上，一个个 0 步就「手机正被其他任务占用」失败掉。
    let waking = false;
    api.every(60_000, async () => {
      const c = cfg();
      if (!c.enabled) return;
      if (waking) return; // 上一轮还没结束，这一分钟的 tick 直接跳过
      const s = load();
      const rest = api.use('token-budget')?.fishMeter?.rest?.interval()
      if (rest) {
        if (s.nextWakeAt !== rest.until) { s.nextWakeAt=rest.until; save(s) }
        return
      }
      if (!s.nextWakeAt) {
        s.nextWakeAt = Date.now() + nextWakeDelay(c) * 60_000;
        save(s);
        return;
      }
      if (Date.now() >= s.nextWakeAt) {
        waking = true;
        try { await wake(); } finally { waking = false; }
      }
    }, '自主生活');

    // 每 30 分钟补一次活动流水
    api.every(30 * 60_000, () => {
      if (!api.settings().enabled) return;
    }, '补活动流水');

    api.later(25_000, () => {
    });

    // 她自己的节奏控制：聊着天就能改自己的作息
    api.tool(({ level }) => {
      if (level !== 'full') return [];
      return [
        api.defineTool({
          name: 'my_schedule',
          description:
            '看或改你自己的自主生活节奏。主人说「你晚点再醒」「别老自己动」「少刷会儿手机」「你现在醒一下」这类话时，用它真的改掉，别只是嘴上答应。',
          properties: {
            action: {
              type: 'string',
              description: 'show=看当前状态；set=改设置；wake_now=现在就醒一次；pause=先停；resume=恢复',
            },
            enabled: { type: 'boolean', description: '要不要继续自主活动' },
            minInterval: { type: 'number', description: '最短间隔（分钟）' },
            maxInterval: { type: 'number', description: '最长间隔（分钟）' },
            maxWakesPerDay: { type: 'number', description: '每天最多醒几次（0 为按预算运行）' },
            awakeFrom: { type: 'number', description: '从几点开始（0-23）' },
            awakeTo: { type: 'number', description: '到几点结束（0-24）' },
            activityTable: {
              type: 'string',
              description: '时段活跃度表，每行「HH-HH=倍率」，小于 1 更活跃',
            },
            playfulness: { type: 'string', description: '调皮程度：low / medium / high' },
        
            nextMinutes: { type: 'number', description: '多少分钟后再醒' },
            plan: { type: 'array', items: { type: 'string' }, description: '今天想做的事' },
            note: { type: 'string', description: '给下次的自己留一句话' },
            project: { type: 'string', description: '你手上正在弄的事的名字（留空字符串表示清掉）' },
          },
          execute: async (args) => {
            const a = args || {};
            const act = String(a.action || 'show');
            if (act === 'wake_now') {
              if (waking) return { ok: false, message: '正在醒着呢，这一轮还没做完，等它跑完', state: snapshot() };
              waking = true;
              let r;
              try { r = await wake(); } finally { waking = false; }
              return { ok: true, message: r.ok ? `醒了，做了：${r.action}` : r.message, state: snapshot() };
            }

            const s = load();
            const patch = {};
            for (const key of ['minInterval', 'maxInterval', 'maxWakesPerDay', 'awakeFrom', 'awakeTo']) {
              if (a[key] !== undefined && a[key] !== null && a[key] !== '') patch[key] = Number(a[key]);
            }
            if (a.activityTable !== undefined) patch.activityTable = String(a.activityTable).slice(0, 600);
            if (a.playfulness !== undefined) patch.playfulness = String(a.playfulness).slice(0, 10);
            if (a.moodNote !== undefined) patch.moodNote = String(a.moodNote).slice(0, 200);
            if (a.enabled !== undefined) patch.enabled = Boolean(a.enabled);
            if (act === 'pause') patch.enabled = false;
            if (act === 'resume') patch.enabled = true;

            if (Object.keys(patch).length) {
              api.saveSettings(patch);
              api.log.info('自主生活被调整：' + JSON.stringify(patch));
            }
            if (Array.isArray(a.plan)) s.plan = a.plan.map((x) => String(x).slice(0, 40)).slice(0, 8);
            if (Number(a.nextMinutes) > 0) {
              s.nextWakeAt = Date.now() + Math.max(3, Math.min(360, Number(a.nextMinutes))) * 60_000;
            }
            if (a.note !== undefined) s.note = String(a.note).slice(0, 80);
            if (a.project !== undefined) {
              const pn = String(a.project).trim();
              s.project = pn ? { name: pn.slice(0, 40), times: 0, lastNote: '', at: Date.now() } : null;
            }
            save(s);

            const c2 = cfg();
            return {
              ok: true,
              message: Object.keys(patch).length ? '改好了，已经生效' : '看过了',
              now: {
                开关: c2.enabled ? '开' : '关',
                间隔: `${c2.minInterval}~${c2.maxInterval} 分钟随机`,
                每天上限: c2.maxWakesPerDay > 0 ? c2.maxWakesPerDay : '按预算运行，不限次数',
                活跃时段: `${c2.awakeFrom}点 - ${c2.awakeTo}点`,
                调皮度: c2.playfulness,
                时段表: c2.activityTable,
                下次醒来: s.nextWakeAt ? `${Math.max(0, Math.round((s.nextWakeAt - Date.now()) / 60_000))} 分钟后` : '未排',
              },
              state: snapshot(),
            };
          },
        }),
      ];
    });

    function snapshot() {
      const c = cfg();
      const s = load();
      let mood = '';
      try {
        const m = api.use('mood');
        if (m && typeof m.label === 'function') mood = m.label();
      } catch (error) {}
      // 授权状态给面板渲染用：每一项有没有开
      const grants = grantRows(c).filter(row => row.id === "model")
      const {interests, ...publicState} = s;
      return {
        ...publicState,
        gameHours:gameHours(), offPeakScheduling:true, spendingDay:spendingDay(),
        config: c,
        mood,
        mbti: currentMbti(),
        used: c.maxWakesPerDay > 0 ? `${s.wakes}/${c.maxWakesPerDay}` : String(s.wakes),
        nextWakeIn: s.nextWakeAt ? Math.max(0, Math.round((s.nextWakeAt - Date.now()) / 60_000)) : null,
        rateNow: rateForHour(parseActivityTable(c.activityTable), new Date().getHours()),
        grants,
        grantsReady: grants.every((g) => g.granted),
      };
    }

    // 主人可以直接在 QQ 里调自主生活：/自主 开｜关｜状态｜60
    // 插件层对 api.command 已经只放主人，这里再显式挡一道：
    // email 里写死「只认主人」，免得将来换实现时权限悄悄放宽。
    api.command({
      name: '自主',
      aliases: ['autonomy', '自主生活'],
      desc: '看或改自主生活：/自主 开｜关｜状态｜60（数字=每天最多醒几次）',
      run: (arg, msg) => {
        const from = String((msg && msg.userId) || '').trim()
        if (!from || !api.isOwner(from)) {
          api.log.warn('自主生活：非主人尝试改设置，已拒绝 userId=' + (from || '(空)'))
          return ''
        }
        const a = String(arg || '').trim();
        const c = cfg();
        if (!a || /^(状态|status|查|查询)$/i.test(a)) {
          const s = load();
          return `自主生活：${c.enabled ? '开着' : '关着'}；今天醒了 ${s.wakes || 0} 次，${c.maxWakesPerDay > 0 ? `每天上限 ${c.maxWakesPerDay} 次` : '按预算运行，不限次数'}`
        }
        if (/^(开|打开|on|启用|开启)$/i.test(a)) {
          api.saveSettings({ enabled: true })
          return '好，自主生活开了'
        }
        if (/^(关|关掉|off|停|暂停|关闭)$/i.test(a)) {
          api.saveSettings({ enabled: false })
          return '好，自主生活停了，不会再自己醒来'
        }
        const n = Number(a)
        if (Number.isFinite(n) && n >= 0) {
          api.saveSettings({ maxWakesPerDay: Math.round(n) })
          return Math.round(n) > 0 ? `改好了，每天最多醒 ${Math.round(n)} 次` : '改好了，按预算运行，不限次数'
        }
        return '用法：/自主 开｜关｜状态｜60（数字改每天上限，0 为不限）'
      },
    })

    api.route('/state', async () => ({ ok: true, ...snapshot() }));
    api.route('/budget', async () => ({ok:true,...lifeBudget(),scheduledPaidCalls:!cfg().noAdditionalPaidCalls && ['normal','quiet'].includes(lifeBudget().tier)}));
    api.route('/activity', async (req) => ({ ok: true, items: readLog(200) }));
    api.route('/wake', async () => {
      if (waking) return { ok: false, message: '正在醒着呢，等这一轮跑完', state: snapshot() };
      waking = true;
      try { return { ok: true, result: await wake(), state: snapshot() }; } finally { waking = false; }
    });
    api.route('/clear-log', async () => {
      try {
        fs.writeFileSync(logFile(), '', 'utf8');
      } catch (error) {}
      return { ok: true };
    });

    return { lifeBudget, wake, state: snapshot, activity: () => readLog(200), observeSharedVideo, observeVideoTaste, preferredSharedCard: cards => preferredSharedCard(cards,load()) };
  },
};
