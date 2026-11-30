// The evidence IDs, attachments and every original text byte survive expansion.
// Use short dictionary IDs only when several *different* numbered blocks share prose.
const marker=/〔段\d+〕/u
function segments(text){
  return text.match(/[^\n。！？；]{18,240}(?:[。！？；])?|[\s\S]/gu) || []
}
export function packEvidence(parts){
  const count=new Map()
  for(const part of parts){
    if(part.type!=='text')continue
    if(marker.test(part.text))return parts
    for(const segment of segments(part.text))if(segment.length>=18&&!/〔共\d+〕|^\[\d+\]/u.test(segment))count.set(segment,(count.get(segment)||0)+1)
  }
  const candidates=[...count].filter(([s,n])=>n>=2&&(n-1)*s.length-(n+1)*6>50)
    .sort(([a,n],[b,m])=>(m-1)*b.length-(n-1)*a.length).slice(0,100)
  if(!candidates.length)return parts
  const keys=new Map(candidates.map(([s],i)=>[s,'〔段'+(i+1)+'〕']))
  const definitions=candidates.map(([s])=>keys.get(s)+' '+s)
  const result=[{type:'text',text:'原文短语索引，标记表示同行后方的逐字原文：\n'+definitions.join('\n')},...parts.map(p=>p.type==='text'?{...p,text:segments(p.text).map(s=>keys.get(s)||s).join('')}:p)]
  const length=arr=>arr.reduce((n,p)=>n+(p.text?.length||0),0)
  return length(result)+128<length(parts)?result:parts
}
