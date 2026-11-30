import {installThread} from './thread-install.mjs'
import fs from 'node:fs'
import {markMovedChats,patchResume} from './adapters.mjs'
import path from 'node:path'
import {read,put,identity} from './state.mjs'
export function prepare(p){
  identity(p)
  if(fs.existsSync(p.handoff)) throw Error('此主机已经交接，请在接任主机启动。')
  const sys=path.join(p.root,'系统'), host=path.join(sys,'host')
  const profile=path.join(p.home,'profiles','web'), pkgs=['dsh-aurabot-qq','dsh-video-pipeline']
  for(const dir of ['私人日记','来稿','素材','创作工坊','聊天工作区'])fs.mkdirSync(path.join(p.life,dir),{recursive:true})
  const ensureCopy=(from,to)=>{
    if(fs.existsSync(to))return
    fs.mkdirSync(path.dirname(to),{recursive:true})
    const tmp=fs.mkdtempSync(path.join(path.dirname(to),'.install-'))
    try{fs.cpSync(from,tmp,{recursive:true});fs.renameSync(tmp,to)}
    finally{fs.rmSync(tmp,{recursive:true,force:true})}
  }
  for(const name of pkgs)ensureCopy(path.join(host,'node_modules',name),path.join(profile,'node_modules',name))
  const vp=path.join(profile,'node_modules','dsh-video-pipeline','cordis.patch.yml')
  const patch=fs.readFileSync(vp,'utf8')
  if(!patch.includes('config: # fish-selected'))fs.writeFileSync(vp,patch.trimEnd()+'\n      config: # fish-selected\n        enabledSkills: [video-pipeline, video-compose, video-cover, media-verify, bilibili-upload, douyin-publish]\n')
  patchResume(profile)
  const meta=path.join(profile,'package.json')
  const j=fs.existsSync(meta)?read(meta):{name:'dsh-profile-web',private:true,dependencies:{},dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}
  for(const name of pkgs){
    j.dependencies[name]=read(path.join(profile,'node_modules',name,'package.json')).version
    if(!j.dsh.profile.bundles.includes(name))j.dsh.profile.bundles.push(name)
  }
  put(meta,j)
  for(const name of fs.readdirSync(path.join(sys,'modules')))ensureCopy(path.join(sys,'modules',name),path.join(p.aura,'modules',name))
  installThread(sys,profile,p.aura,{
    "douyin/index.mjs":"84b02d42af33511d3c0948c83c61053afc3e18737e1d7a75394b059d4ace30a3",
    "douyin/lib/duty.mjs": "9d9dc061b873d4aa408acbdbfe7aa1c074ffb2ea073be937af802ea0d5ed4300",
    "douyin/lib/site.mjs": "fa7d4f51701e71c03636a0ee95e28c0ab7400dda807a3d553be5d559b614336f",
    "fish-studio/index.mjs": "d83ad86cb0751f814e86d12a6c78fa9d5a56b312e6d1c918947e4f4232bedb16",
    "token-budget/index.mjs": "fa2bbb426b6db364fcbe3dd73f4f0c7c792bd6d1ddb437a8f0fd7a4fb68cbb71"
})
  const f=path.join(p.aura,'config.json')
  const cfg=fs.existsSync(f)?read(f):{
    enabled:false,dryRun:true,memory:{enabled:true},mood:{enabled:true},
    diary:{enabled:false},qzoneSocial:{enabled:false},speakUp:{enabled:false},
    bili:{enabled:false,autoBrowse:false,comment:false,like:false,shareToOwner:false,reply:false},
    douyin:{enabled:false,autoBrowse:false,ownerDm:false,shareTo:'qq'},
    security:{dangerConfirm:true},
    modules:{'group-admin':{enabled:false},'history-vault':{enabled:false},pet:{enabled:false},beliefs:{enabled:false}},
    ext:{autonomy:{enabled:false,maxWakesPerDay:0,grants:{model:false,phone:false}},'local-diary':{on:false,inject:false},purpose:{enabled:false}}
  }
  const ws=path.join(p.life,'聊天工作区'), studio=path.join(p.life,'创作工坊')
  markMovedChats(p,cfg.workspaceDir,ws)
  cfg.workspaceDir=ws
  cfg.ext??={};cfg.ext['local-diary']??={}
  cfg.ext['local-diary'].dir=path.join(p.life,'私人日记')
  cfg.files??={};cfg.files.dirs=[...(cfg.files.dirs||[]).filter(dir=>path.basename(dir)!=='创作工坊'),studio]
  put(f,cfg)
}
