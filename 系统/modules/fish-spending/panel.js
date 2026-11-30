const {useState,useEffect}=React
const tasks={summary:'聊天摘要',session:'会话推理',background:'后台调用',mood:'心情判断',memory:'记忆整理',profile:'人物印象','private-impression':'私聊印象',diary:'日记','bedtime-diary':'睡前日记',search:'联网搜索',fetch:'网页读取',other:'其他后台任务','trial-summary':'隔离摘要测试','public-summary':'资料摘要','visual-observation':'画面观察','qq-summary':'QQ 聊天摘要','memory-merge':'记忆合并','self-growth':'自我认识',beliefs:'形成看法','belief-selection':'回忆相关看法'}
const cn=at=>new Date(at).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
const yuan=m=>'¥'+(m/1000000).toFixed(6)
return function Spending({toast}){
 const [day,D]=useState(''),[ledger,L]=useState('dsh'),[page,P]=useState(0),[tick,T]=useState(0),[r,R]=useState(null),[err,E]=useState('')
 useEffect(()=>{let live=true;E('');R(null);call('/report?day='+day+'&ledger='+ledger+'&page='+page).then(x=>{if(x?.ok===false||!Array.isArray(x?.rows))throw Error(x?.message||'账本格式错误');if(live)R(x)}).catch(e=>{if(live)E(e.message)});return()=>{live=false}},[day,ledger,page,tick])
 const btn=(txt,fn,disabled=false)=>h('button',{className:'ab-btn',onClick:fn,disabled},txt)
 const choose=k=>{L(k);P(0)}
 const tokens=x=>{
   if(x.totalTokens==null)return '未记录'
   const t=x.tokens
   if(!t)return String(x.totalTokens)
   return h('details',null,h('summary',null,String(x.totalTokens)),h('div',{className:'ab-muted ab-small'},'输入 '+(t.inputTokens??'—')+' · 缓存读 '+(t.cacheReadTokens??'—')+' · 缓存写 '+(t.cacheWriteTokens??'—')+' · 输出 '+(t.outputTokens??'—')))
 }
 const field=(txt)=>h('td',{style:{padding:'6px 8px',whiteSpace:'nowrap'}},txt)
 return h(ui.Card,{title:'消费明细',desc:'北京时间 04:00 换日 · 小鱼专属调用'},
  h('div',{className:'ab-flex',style:{gap:8,flexWrap:'wrap'}},
   h('select',{className:'ab-input',value:day,onChange:e=>{D(e.target.value);P(0)}},h('option',{value:''},'本期'),...(r?.days||[day].filter(Boolean)).map(d=>h('option',{key:d,value:d},d))),
   btn('DSH 人民币',()=>choose('dsh'),ledger==='dsh'),btn('CodeBuddy 积分',()=>choose('buddy'),ledger==='buddy'),btn('刷新',()=>T(tick+1))),
  err?h('p',null,err):!r?h('p',null,'读取账本中…'):h('div',null,
   h('p',null,'DSH '+(r.hasLedger?yuan(r.dshMicros):'无账本')+' · 在途 '+yuan(r.held)+'　｜　CodeBuddy '+r.credits+' 积分'+(r.unknown?' · '+r.unknown+' 笔未确认':'')),
   h('p',{className:'ab-muted ab-small'},'有回执的调用共 '+r.totals.tokens.toLocaleString('zh-CN')+' token'+(r.totals.missing?' · '+r.totals.missing+' 笔缺少 token 明细':'')+'。点开每行的 token 可看输入、输出与缓存。'),
   ledger==='dsh'&&r.openingCount>0?h('p',{className:'ab-muted ab-small'},'包含期初汇总 '+yuan(r.opening)+'（'+r.openingCount+' 次，旧版未拆单）。'):null,
   h('div',{style:{overflowX:'auto'}},h('table',{style:{width:'100%',textAlign:'left'}},h('thead',null,h('tr',null,...['开始时间','任务','模型','Token','金额 / 积分','状态'].map(x=>h('th',{key:x},x)))),
    h('tbody',null,...r.rows.map(x=>h('tr',{key:x.id,title:x.matched?'已按时间、调用类型与金额匹配本地会话回执 · '+x.id:x.id},field(cn(x.at)),field(tasks[x.task]||x.task),field((x.model||'未记录')+(ledger==='buddy'&&x.rate!=null?' · '+x.rate+'×':'')),field(tokens(x)),field(ledger==='buddy'?(x.credits==null?'待确认':x.credits+' 积分'):x.micros==null?'—':yuan(x.micros)),field(x.status)))))),
   !r.count?h('p',{className:'ab-muted'},'本期没有该渠道的调用记录。'):null,
   h('div',{className:'ab-flex',style:{gap:8,marginTop:8}},btn('上一页',()=>P(page-1),page===0),h('span',null,(page+1)+' / '+Math.max(1,Math.ceil(r.count/30))+' 页 · '+r.count+' 笔'),btn('下一页',()=>P(page+1),(page+1)*30>=r.count))))
}
