const day = 86_400_000;
const segmenter = new Intl.Segmenter('zh-CN', {granularity:'word'});
const stop = new Set('这个 那个 什么 怎么 一个 大家 这次 今天 真的 可以 这样 自己 视频 教程 分享 推荐 收藏 喜欢 评论 观看 作品 作者 链接 关注 教你 开始 最新 一起 相关 想看 看看'.split(' '));

function terms(text) {
  const words = new Set();
  for (const {segment,isWordLike} of segmenter.segment(String(text||'').normalize('NFKC').toLowerCase().slice(0,140))) {
    if (isWordLike && segment.length>=2 && segment.length<=24 && /\p{L}/u.test(segment) && !stop.has(segment))
      words.add(segment);
  }
  // A short named subject such as 鲸歌 can be split into two single characters.
  const subject=String(text||'').trim();
  if (!words.size && /^[\p{Script=Han}]{2,4}$/u.test(subject) && !stop.has(subject)) words.add(subject);
  return [...words].slice(0,16);
}

function strength(entry,now) {
  return entry.points * Math.pow(0.5,Math.max(0,now-entry.at)/(14*day));
}

// Store only the fish's own choices. Replayed receipts for the same item count once.
export function learnInterest(state,text,weight,eventKey,now=Date.now()) {
  const words=terms(text);
  if (!words.length || !eventKey || weight<=0) return;
  const profile=state.interests ??= {terms:[],seen:[]};
  if (profile.seen.includes(eventKey)) return;
  profile.seen=[eventKey,...profile.seen].slice(0,512);
  const byWord=new Map(profile.terms.map(entry=>[entry.word,entry]));
  for (const word of words) {
    const previous=byWord.get(word);
    byWord.set(word,{word,points:Math.min(16,(previous?strength(previous,now):0)+weight),at:now});
  }
  profile.terms=[...byWord.values()].sort((a,b)=>strength(b,now)-strength(a,now)).slice(0,128);
  return true;
}

// Recognize explicit first-person reactions to the verified video or a named part.
export function sharedVideoLikeTopic(video,reply) {
  if (!video?.title || !video.detail || typeof reply !== 'string') return '';
  const text=reply.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu,' ');
  if (/[“”「」『』"]|不喜欢|谈不上喜欢|才怪|怎么可能|说的是(?:上|另|那)|反话|玩笑|照着说|学你说|模仿|没看|收回|说反了|不太喜欢|不怎么喜欢/u.test(text)) return '';
  if (/(?:[说写答]道?|原话|台词|如下)[：:]\s*(?:\n|我)/u.test(text)) return '';
  for (const sentence of text.match(/[^。！？!?；;\n]+[。！？!?；;]?/gu)||[]) {
    if (/[？?]|如果|假如|要是|以为|比如|照着说|复述|模仿|鹦鹉学舌|的话|才会|并非|以前|曾经|不代表|难道|未必|也许|或许|可能/u.test(sentence)) continue;
    const clause=sentence.trim().replace(/[！!。；;]+$/u,'').split(/[，,]/u)[0].trim();
    const whole=/^(?:我(?:真的|真|还挺|挺|特别|很|好|蛮|超级|非常|也|最|超)*喜欢(?:你(?:发|分享)(?:来|给我)?的)?这(?:条|个|段|部)(?:视频|短片|片子|作品)?|这(?:条|个|段|部)(?:视频|短片|片子|作品)?我(?:真的|真|还挺|挺|特别|很|好|蛮|超级|非常|也|最|超)*喜欢)(?:的|呢|呀|啊|啦|了|哦|诶|耶|！|!)*$/u;
    if (whole.test(clause)) return video.title;
    const part=clause.match(/^我(?:真的|真|还挺|挺|特别|很|好|蛮|超级|非常|也|最|超)*喜欢(?:这(?:条|个|段)(?:视频|短片)?(?:里面|里)?的|里面的|这里的|片中的)?([\p{L}\p{N}· -]{2,28})$/u)?.[1];
    if (part && !/^(?:你|我|她|他|大家|这[个条段]|那[个条段])/u.test(part) && terms(part).length &&
        (video.title.includes(part) || video.detail.includes(part))) return part;
  }
  return '';
}

// A changed taste must name its subject in the fish's own voice. Skips, failed
// actions and somebody else's preferences are not evidence of disinterest.
export function updateTaste(state,title,feeling,key,now=Date.now()) {
  if(!key || typeof feeling!=='string' || /[「」“”"？?]|如果|假如|才怪|复述/.test(feeling))return false;
  const m=feeling.trim().match(/^我(?:现在|最近|这阵子)?(?:对([\p{L}\p{N}· -]{2,24}?)(没那么感兴趣|不太感兴趣|没兴趣|又感兴趣)|(?:已经)?(不太喜欢|不再喜欢|又喜欢上|又喜欢)([\p{L}\p{N}· -]{2,24}?))(?:了)?(?:[。！!，,；;]|$)/u);
  if(!m)return false;
  const subject=(m[1]||m[4]).trim().toLowerCase();
  if(!String(title).toLowerCase().includes(subject) || /这条|那个|这个|这段|视频|作者|博主/.test(subject))return false;
  const profile=state.interests??={terms:[],seen:[]};
  const events=profile.tasteEvents||[];
  if(events.includes(key))return false;
  profile.tasteEvents=[key,...events].slice(0,128);
  const latest=(profile.cooling||[]).filter(e=>e.subject!==subject);
  if(!(m[2]||m[3]).startsWith('又'))latest.unshift({subject,at:now});
  profile.cooling=latest.slice(0,32);
  return true;
}

function titleScorer(profile,now,matchNamedTopics=false) {
  const weights=new Map((profile?.terms||[]).map(e=>[e.word,strength(e,now)]));
  return row=>{
    const title=String(row.title||'').toLowerCase();
    const words=new Set(terms(title));
    if(matchNamedTopics)for(const word of weights.keys())if(word.length>=2 && title.includes(word))words.add(word);
    const score=[...words].map(w=>weights.get(w)||0).sort((a,b)=>b-a).slice(0,3).reduce((s,v)=>s+v,0);
    const cooling=(profile?.cooling||[]).find(e=>title.includes(e.subject));
    return score-(cooling?strength({points:6,at:cooling.at},now):0);
  };
}

// Card numbering follows the inbox, even when several cards arrive together.
export function preferredSharedCard(cards,state,now=Date.now()) {
  const score=titleScorer(state.interests,now);
  let best=0, bestScore=0;
  for (const [i,card] of cards.entries()) {
    const value=score(card);
    if (value>=0.5 && value>bestScore) { best=i+1; bestScore=value; }
  }
  return best;
}

export function rankByInterest(rows,state,now=Date.now(),matchNamedTopics=false) {
  if (rows.length<2 || (!state.interests?.terms?.length && !state.interests?.cooling?.length) || state.wakes%4===3) return rows;
  const score=titleScorer(state.interests,now,matchNamedTopics);
  return rows.map(row=>({row,value:score(row)})).sort((a,b)=>b.value-a.value).map(x=>x.row);
}
