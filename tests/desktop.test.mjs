import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,readdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {modelVault} from '../service/model-key.mjs'
import {workspace} from '../desktop/workspace.mjs'
import {browserProfile,installed} from '../desktop/browser.mjs'
import {importHistory} from '../desktop/history.mjs'
import {startDesktop} from '../desktop/app.mjs'
import {inspections} from '../service/inspection.mjs'
import {analysis} from '../service/ai.mjs'
import {notices} from '../desktop/notices.mjs'
import {archive} from '../service/images.mjs'
import {setTimeout as wait} from 'node:timers/promises'
import {worker} from '../service/session.mjs'

const memory=modelVault({memory:true})
const safeStorage={isEncryptionAvailable:()=>true,
  encryptString:t=>Buffer.from(memory.seal(t,'memory')),
  decryptString:b=>memory.open(b.toString(),'memory')}
const native={isAsyncEncryptionAvailable:async()=>true,
  encryptStringAsync:async t=>safeStorage.encryptString(t),
  decryptStringAsync:async b=>({result:safeStorage.decryptString(b),shouldReEncrypt:false})}
const temp=()=>mkdtempSync(join(tmpdir(),'xhs-desktop-'))
const id='e'.repeat(24),base='https://www.xiaohongshu.com/explore/'+id
const sample='sample-'+randomUUID()
const long=base+'?source='+sample
const rule=JSON.stringify({version:'review-1',model:'',groups:[{name:'配送',color:'blue',terms:['延误']}]})
function fixture(store,url=long,project='default'){
  const task=store.create(url,false,'live',project)
  const i=store.task(task).items[0]
  store.mark(i,'running')
  const capture=store.save(i,{id,title:'仅供离线测试',body:'原文',status:'ok',reportedCount:'2',
    comments:[{id:'a',text:'延误',replies:[{id:'b',replyTo:'a',text:'有更新吗'}]}]})
  store.mark(i,'ok')
  return {task,i,capture}
}

test('原始分享入口只以密文入库，跨重启和巡查保留，更新时核验 ID',()=>{
  const dir=temp()
  let w=workspace(dir,safeStorage)
  const {task,i}=fixture(w.store)
  const identity=w.identity
  assert.equal(w.store.sql('SELECT count(*) n FROM desktop_attempts').get().n,1)
  assert.equal(w.store.sql('SELECT actor_id FROM desktop_tasks').get().actor_id,identity.actorId)
  assert.ok(!JSON.stringify(w.store.task(task)).includes(sample))
  assert.ok(!JSON.stringify(w.store.detail(1)).includes(sample))
  w.store.close()
  for(const f of readdirSync(dir))assert.equal(readFileSync(join(dir,f)).includes(sample),false)
  w=workspace(dir,safeStorage)
  assert.deepEqual(w.identity,identity)
  const {store}=w
  const p=inspections(store,{submit:()=>{}})
  const plan=p.create({slots:[1],prompt:rule})
  const patrol=store.task(p.run(plan.plan_id)).items[0]
  assert.equal(store.link(patrol),long)
  assert.throws(()=>store.entries.replace(i.item_id,base.replace(id,'a'.repeat(24))),/另一篇/)
  store.entries.replace(patrol.item_id,long+'-new')
  assert.equal(store.link(i),long+'-new')
  assert.equal(store.link(patrol),long+'-new')
  store.sql("UPDATE entry_sources SET sealed='invalid'").run()
  assert.throws(()=>store.link(patrol),/link_locked/)
  store.close()
})
test('系统密钥不可用时不明文回退，整批导入回滚，普通链接可采集',()=>{
  const w=workspace(temp(),{isEncryptionAvailable:()=>false})
  assert.throws(()=>w.store.create(['https://xhslink.com/o/ABCD',long]),/加密/)
  assert.equal(w.store.recent().length,0)
  assert.ok(w.store.create(base))
  w.store.close()
})
test('系统异步密钥保护跨重启和备份迁移生效，解密失败保留密文',async()=>{
  const dir=temp()
  const options={dir,safeStorage:native,system:{autostart:()=>false}}
  const first=await startDesktop(options)
  const {task}=fixture(first.data.store)
  const existing=first.data.get('protectedKey')
  assert.ok(existing)
  const copy=first.data.backup()
  await first.close()
  const locked=await startDesktop({...options,safeStorage:{...native,decryptStringAsync:async()=>{throw Error()}}})
  assert.equal(locked.data.locked(),true)
  assert.equal(locked.data.get('protectedKey'),existing)
  assert.throws(()=>locked.data.store.link(locked.data.store.task(task).items[0]),/link_locked/)
  await locked.close()
  const second=await startDesktop(options)
  assert.equal(second.data.get('protectedKey'),existing)
  assert.equal(second.data.store.link(second.data.store.task(task).items[0]),long)
  await second.close()
  const migrated=await startDesktop({...options,dir:temp()})
  try{
    assert.notEqual(migrated.data.get('protectedKey'),existing)
    const result=await importHistory(migrated.data,copy)
    assert.equal(result.lockedLinks,0)
    assert.equal(migrated.data.store.link(migrated.data.store.task(task).items[0]),long)
  }finally{await migrated.close()}
})
test('错过多个时段合并补采，优先保留别人的预约，不重复派发',()=>{
  const w=workspace(temp(),safeStorage)
  const s=w.store
  fixture(s)
  let t=new Date('2026-12-10T00:01:00+08:00')
  const p=inspections(s,{status:()=>({paused:false}),submit:()=>{}},()=>t,{catchUp:true})
  const a=p.create({prompt:rule,slots:[2,4],enabled:true})
  const b=p.create({prompt:rule,slots:[6,8],enabled:true})
  t=new Date('2026-12-11T01:31:00+08:00')
  p.tick()
  assert.ok(p.plan(b.plan_id).active)
  assert.equal(p.plan(a.plan_id).active,null)
  assert.equal(p.plan(a.plan_id).gap.catchup_task,null)
  t=new Date('2026-12-11T01:46:00+08:00')
  p.tick()
  const resumed=p.plan(a.plan_id)
  assert.equal(resumed.active,resumed.gap.catchup_task)
  assert.ok(resumed.active)
  assert.equal(s.sql('SELECT deadline FROM runs WHERE task_id=?').get(resumed.active).deadline,'2026-12-10T18:00:00.000Z')
  p.tick()
  assert.equal(s.sql('SELECT count(*) n FROM runs WHERE plan_id=?').get(a.plan_id).n,1)
  t=new Date('2026-12-11T02:01:00+08:00')
  p.tick()
  assert.equal(p.plan(a.plan_id).active,null)
  assert.ok(p.plan(b.plan_id).active)
  s.close()
})
test('机器人仅在显式启用后发送脱敏摘要，扫码及同一评论的两种判断只提醒一次',async()=>{
  const dir=temp()
  const requests=[],native=[]
  const sys={notify:m=>native.push(m),request:async(url,init)=>{
    requests.push(JSON.parse(init.body))
    assert.equal(init.redirect,'error')
    return Response.json({code:0})
  }}
  const w=workspace(dir,safeStorage)
  const s=w.store
  const p=inspections(s,null)
  const ai=analysis(s,p,{vault:w.vault})
  const noticesFor=notices(w,sys)
  const {task}=fixture(s)
  assert.throws(()=>noticesFor.configure({native:true,feishu:true,hook:'https://example.invalid/hook'}),/飞书/)
  s.event('qr_ready',task)
  await noticesFor.tick()
  assert.equal(native.length,1)
  assert.equal(requests.length,0)
  const url='https://open.feishu.cn/open-apis/bot/v2/hook/'+randomUUID()
  noticesFor.configure({native:true,feishu:true,hook:url,sign:sample})
  assert.ok(!JSON.stringify(noticesFor.status()).includes(url))
  assert.ok(!JSON.stringify(noticesFor.status()).includes(sample))
  s.event('authenticated',task)
  s.event('login_required',task)
  s.event('qr_ready',task)
  await noticesFor.tick()
  assert.equal(requests.length,1)
  assert.ok(requests[0].sign)
  s.event('qr_ready',task)
  await noticesFor.tick()
  assert.equal(requests.length,1)
  p.create({prompt:rule,slots:[4],includeExisting:true})
  ai.tick()
  assert.equal(ai.status().used,0)
  await noticesFor.tick()
  assert.equal(requests.length,2)
  assert.match(requests[1].content.text,/关键词 1 条/)
  assert.doesNotMatch(requests[1].content.text,/延误|用户|原文|https|sample-|127\.0\.0\.1/)
  p.decide(1,{decision:'flag',reason:'模拟判断',evaluator:'local'})
  await noticesFor.tick()
  assert.equal(requests.length,2)
  const last=native.at(-1).run
  assert.equal(ai.report(last).counts.all,1)
  assert.equal(ai.report(last).counts.flag,1)
  assert.equal(ai.report(last).counts.keyword,1)
  await ai.close()
  await noticesFor.close()
  s.close()
  const reopened=workspace(dir,safeStorage)
  const next=notices(reopened,sys)
  await next.tick()
  assert.equal(requests.length,2)
  assert.equal(next.status().signed,true)
  await next.close()
  reopened.store.close()
})
test('数据库备份与历史导入保留任务 ID、主从评论、项目和判断，计划默认暂停',async()=>{
  const w=workspace(temp(),safeStorage)
  const {store}=w
  const other=store.addProject('另一个项目')
  const {task}=fixture(store,long,other.project_id)
  const p=inspections(store,null)
  const ai=analysis(store,p,{vault:w.vault})
  const plan=p.create({projectId:other.project_id,prompt:rule,slots:[1],enabled:true,includeExisting:true})
  ai.tick()
  ai.resolve(1,'handled')
  store.create('https://xhslink.com/o/abc')
  const file=w.backup()
  const result=await startDesktop({dir:temp(),safeStorage,system:{autostart:()=>false}})
  try{
    const r=await importHistory(result.data,file)
    assert.equal(r.held,1)
    assert.equal(r.tasks,2)
    assert.equal(r.comments,2)
    assert.equal(result.data.store.task(task).project_id,other.project_id)
    assert.equal(result.data.store.detail(1).comments[0].replies[0].parent_id,'a')
    assert.equal(result.app.patrol.plan(plan.plan_id).enabled,0)
    assert.equal(result.app.patrol.reservations().length,0)
    assert.equal(result.ai.report('base-'+plan.plan_id).items[0].resolution,'handled')
    assert.equal(result.data.store.link(result.data.store.task(task).items[0]),long)
    await assert.rejects(importHistory(result.data,file),/尚未创建/)
  }finally{await result.close();await ai.close();store.close()}
})
test('浏览器选择、持久化目录和未安装引导与个人资料隔离',async()=>{
  const w=workspace(temp(),safeStorage)
  const list=installed({platform:'darwin',exists:path=>path.includes('Google Chrome.app')})
  assert.equal(list[0].name,'Google Chrome')
  let launched
  const engine={launchPersistentContext:async(path,opts)=>{launched={path,...opts};return {pages:()=>[{}]}}}
  const profile=browserProfile(w,{browsers:()=>list,engine})
  await profile.launch()
  assert.equal(launched.executablePath,list[0].path)
  assert.equal(launched.path,join(w.dir,'browsers','chrome'))
  assert.equal(launched.headless,false)
  assert.equal(launched.serviceWorkers,undefined)
  assert.equal(launched.acceptDownloads,false)
  assert.throws(()=>profile.select('msedge'),/已安装/)
  await profile.remember()
  assert.equal(profile.session.read().value.channel,'chrome')
  assert.equal(profile.issue(Error('desktop_missing'),'launch').code,'desktop_missing')
  w.store.close()
})
test('本机随机端口只接收本次桌面会话，设置共享数据库且不回显敏感值',async()=>{
  const app=await startDesktop({dir:temp(),safeStorage,system:{autostart:()=>false,version:'fixture'}})
  try{
    const {home,results,headers}=app
    assert.equal((await fetch(home+'/api/status')).status,403)
    assert.equal((await fetch(results+'api/status')).status,403)
    const html=await (await fetch(home,{headers})).text()
    assert.ok(html.includes(results+'?settings=1'))
    assert.ok(!(html.includes(Object.values(headers)[0])))
    for(const path of ['api/status','api/import/template.xlsx','desktop.js','zip.js','api/desktop/settings'])
      assert.equal((await fetch(home+'/'+path,{headers})).status,200)
    assert.equal(app.allows('https://example.org'),false)
    assert.equal((await fetch(results+'api/status',{headers})).status,200)
    const status=await (await fetch(home+'/api/status',{headers})).json()
    assert.equal(status.desktop,true)
    assert.equal(status.auth,'signed_out')
    assert.equal(status.windowOpen,false)
  }finally{await app.close()}
})
test('临时断网最多补一次，连续失败暂停，同一授权被拒绝时不自动重试',async()=>{
  const w=workspace(temp(),safeStorage)
  const {store}=w
  const profile={session:{read:()=>({value:{channel:'mock'}})},name:()=>'mock',
    launch:async()=>({browser:()=>({isConnected:()=>true}),close:async()=>{}}),remember:async()=>true}
  const urls=['a','b','c','d'].map(k=>base.replace(id,k.repeat(24)))
  const task=store.create(urls,false)
  const calls=[]
  let next=0
  const read=async url=>{
    calls.push(url)
    const reason=['timeout','timeout','stalled','blocked'][next++]
    if(reason)return {status:reason,reason,metrics:{stage:'note'}}
    return {id:url.split('/').at(-1),comments:[],status:'ok'}
  }
  const queue=worker(store,{profile,read,retryDelay:1})
  async function finish(){
    for(let i=0;i<100&&queue.status().busy;i++)await wait(5)
    assert.equal(queue.status().busy,false)
  }
  try{
    queue.submit()
    await finish()
    assert.deepEqual(calls,[urls[0],urls[0],urls[1]])
    assert.equal(queue.status().paused,true)
    assert.equal(store.task(task).items[1].reason,'stalled')
    queue.resume()
    await finish()
    assert.equal(store.task(task).items[1].reason,'blocked')
    assert.equal(calls.length,4)
    assert.equal(queue.status().paused,true)
    queue.resume()
    await finish()
    assert.equal(queue.status().paused,false)
    assert.equal(store.task(task).items[3].state,'ok')
  }finally{await queue.close();store.close()}
})
test('同一张图按 URL 复用本地文件，归档遇到关机中断保留状态',async()=>{
  const {store:s}=workspace(temp(),safeStorage)
  let calls=0
  const png=Buffer.from('89504e470d0a1a0a','hex')
  const request=async()=>{calls++;return new Response(png)}
  const job=s.create(base,true)
  const item=s.task(job).items[0]
  item.save_images=1
  const row={status:'ok',id,images:[{url:'https://image.xhscdn.com/mock'}],comments:[]}
  const first=s.save(item,row)
  await archive(s,first,request)
  const second=s.save(item,row)
  await archive(s,second,request)
  assert.equal(calls,1)
  assert.equal(s.detail(first).images[0].sha256,s.detail(second).images[0].sha256)
  const third=s.save(item,row)
  await archive(s,third,request,AbortSignal.abort())
  assert.equal(s.detail(third).images[0].state,'interrupted')
  s.close()
})
