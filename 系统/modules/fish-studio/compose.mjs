import fs from 'node:fs'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const run=promisify(execFile)
export async function compose(project,out,script,ff) {
  const spec=JSON.parse(fs.readFileSync(path.join(project,'manifest.json'),'utf8').replace(/^\uFEFF/,''))
  if(!Array.isArray(spec.shots)||!spec.shots.length||spec.shots.length>100||!(Number(spec.total)>0&&Number(spec.total)<=3600))throw Error('分镜须有 1 至 100 项，成片时长须在一小时以内')
  const d=path.join(out,'source');fs.mkdirSync(d)
  const root=fs.realpathSync(project)
  let seq=0
  function stage(name){
    const full=fs.realpathSync(path.resolve(root,String(name)))
    const rel=path.relative(root,full)
    if(!rel||rel.startsWith('..'+path.sep)||rel==='..'||path.isAbsolute(rel)||!fs.statSync(full).isFile())throw Error('素材必须位于本来稿目录内')
    const target='source-'+(++seq)+path.extname(full)
    fs.copyFileSync(full,path.join(d,target));return target
  }
  const manifest={out:path.join(out,'draft.mp4'),total:Number(spec.total),fps:24,shots:spec.shots.map(s=>({file:stage(s.file)})),audio:(spec.audio||[]).map(s=>({file:stage(s.file),delay_ms:Math.max(0,Math.min(3600000,Number(s.delay_ms)||0))}))}
  if(spec.subtitles)manifest.subtitles=stage(spec.subtitles)
  fs.writeFileSync(path.join(d,'job.json'),JSON.stringify(manifest))
  const candidates=process.platform==='win32'?[['py','-3'],['python']]:[['python3']]
  let runner
  for(const candidate of candidates){
    try{await run(candidate[0],[...candidate.slice(1),'-c','import sys;sys.exit(sys.version_info < (3,8))'],{timeout:4000});runner=candidate;break}catch{}
  }
  if(!runner)throw Error('使用上游多镜头合成需要 Python 3.8 或以上版本。')
  const result=await run(runner[0],[...runner.slice(1),script,'job.json'],{cwd:d,timeout:3600000,maxBuffer:1024*1024,env:{...process.env,FFMPEG:ff,PYTHONUTF8:'1'}})
  if(spec.subtitles && result.stdout.includes('retry without subs'))throw Error('字幕烧录失败，请检查 SRT 后重试。')
  await run(ff,['-v','error','-nostdin','-xerror','-i',manifest.out,'-map','0:v:0','-f','null','-'],{timeout:3600000})
}
