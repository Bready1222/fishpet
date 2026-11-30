import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

function installFile(file, source, oldHash, newFile=false) {
  const next=fs.readFileSync(source)
  if(fs.existsSync(file)){
    const old=fs.readFileSync(file)
    if(old.equals(next))return
    if(!oldHash || createHash('sha256').update(old).digest('hex')!==oldHash)
      throw Error('文件中有其他版本的改动，已保留。请核对 '+file)
  }else if(!newFile)throw Error('需要更新的文件缺失：'+file)
  const tmp=file+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(tmp,next)
  fs.renameSync(tmp,file)
}

// 只升级随包代码。接受原版指纹和已安装的新文件，停电后也可以重新启动。
export function installThread(sys,profile,aura,moduleVersions) {
  const host=path.join(profile,'node_modules','dsh-aurabot-qq','src')
  const overlay=path.join(sys,'overrides')
  const sources=JSON.parse(fs.readFileSync(path.join(overlay,'original.json'),'utf8'))
  installFile(path.join(host,'chat','owner-thread.js'),path.join(sys,'owner-thread.mjs'),null,true)
  for(const [relative,hash] of Object.entries(sources)){
    installFile(path.join(host,relative),path.join(overlay,relative),hash)
  }
  for(const [relative,hash] of Object.entries(moduleVersions)){
    installFile(path.join(aura,'modules',relative),path.join(sys,'modules',relative),hash)
  }
}
