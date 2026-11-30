import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {paths, newFish, identity, read, backup, restore} from '../state.mjs'
import {prepare} from '../prepare.mjs'
import {relayEvidence} from '../modules/memory/contacts.mjs'

const system = fileURLToPath(new URL('../', import.meta.url))
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishpet-check-'))
try {
  const make = dir => {
    const root = path.join(temp, dir)
    fs.mkdirSync(root)
    fs.symlinkSync(system, path.join(root, '系统'), process.platform === 'win32' ? 'junction' : 'dir')
    return paths(root)
  }
  const first = make('第一条鱼')
  const second = make('另一条鱼')
  const id = newFish(first)
  assert.notEqual(newFish(second), id)
  assert.throws(() => newFish(first))
  // Save a newly born identity before installing the host.
  const snapshot = await backup(first)
  const restored = make('恢复测试')
  assert.equal(await restore(restored, snapshot), id)
  prepare(first)
  prepare(first)
  const config = read(path.join(first.aura, 'config.json'))
  assert.equal(identity(first), id)
  assert.equal(config.enabled, false)
  assert.equal(config.dryRun, true)
  assert.equal(Boolean(config.ownerQQ || config.botQQ || config.allow?.groups?.length), false)
  assert.equal(config.workspaceDir, path.join(first.life, '聊天工作区'))
  const installed = fs.readdirSync(path.join(first.aura,'modules')).sort()
  assert.deepEqual(installed, fs.readdirSync(path.join(system,'modules')).sort())
  const sender = {uid:'1', chatId:'private:1', who:'联系人', t:1}
  assert.equal(relayEvidence({...sender,text:'访客托我告诉你：下周见'},'1').name,'访客')
  assert.equal(relayEvidence({...sender,text:'这里没有转达'},'1'),undefined)
  console.log('通过：独立身份、空白账号、备份恢复、重复初始化、转达归属、'+installed.length+' 个模块安装。')
} finally {
  fs.rmSync(temp, {recursive:true,force:true})
}
