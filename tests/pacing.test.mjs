import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {defaults,pacing,validatePacing} from '../desktop/pacing.mjs'
import {workspace} from '../desktop/workspace.mjs'
import {startDesktop} from '../desktop/app.mjs'
import {inspections} from '../service/inspection.mjs'
import {worker} from '../service/session.mjs'

const temp=()=>mkdtempSync(join(tmpdir(),'xhs-rate-'))
const url=n=>'https://www.xiaohongshu.com/explore/'+String(n).padStart(24,'0')
const ok=link=>({id:link.split('/').pop(),status:'ok',comments:[]})
const t0=Date.parse('2026-12-29T10:00:00+08:00')
function synthetic(time=t0,dir=temp(),random=()=>0){
  let ms=time
  const clock=()=>new Date(ms)
  const data=workspace(dir,{})
  const {store}=data
  const pace=pacing(data,{clock,random})
  function attempt(n,seconds=0){
    const task=store.create(url(n),false)
    const item=store.task(task).items[0]
    store.mark(item,'running',null,clock().toISOString())
    ms+=seconds*1000
    store.mark(item,'failed','mock',clock().toISOString())
    pace.finish()
    return item
  }
  function seed(n){
    const task=store.create(url(n),false)
    const item=store.task(task).items[0]
    store.save(item,ok(url(n)))
    store.mark(item,'ok')
    return task
  }
  return {data,store,pace,attempt,seed,clock,add:seconds=>{ms+=seconds*1000},
    set:instant=>{ms=Date.parse(instant)},dir}
}
function mockWorker(ctx,read,optional={}){
  const profile={session:{read:()=>({value:{channel:'mock'}})},name:()=>'mock',
    launch:async()=>({browser:()=>({isConnected:()=>true}),close:async()=>{}}),
    issue:e=>({message:e.message}),remember:async()=>true}
  return worker(ctx.store,{profile,read,clock:ctx.clock,pace:ctx.pace,...optional})
}
async function settled(queue){
  for(let i=0;i<300&&queue.status().busy;i++)await wait(5)
  assert.equal(queue.status().busy,false)
  assert.equal(queue.status().loginIssue,null)
}

test('九项频率参数校验，拒绝空值、非整数和倒置范围',()=>{
  assert.equal(Object.keys(defaults).length,9)
  assert.deepEqual(validatePacing(defaults),defaults)
  for(const key of Object.keys(defaults)){
    for(const bad of [undefined,NaN,-1,1.5,'30',null,Infinity,100001]){
      assert.throws(()=>validatePacing({...defaults,[key]:bad}))
    }
  }
  for(const bad of [{minSeconds:16},{retryMaxSeconds:9},{retries:4},{hourly:0},{daily:0},{batchSize:0}])
    assert.throws(()=>validatePacing({...defaults,...bad}))
  assert.equal(validatePacing({...defaults,retries:0,restSeconds:0}).retries,0)
})

test('随机间隔两端都能取到，读取结束后计时，满批额外休息，读状态不重新抽取',()=>{
  const draws=[0,0.99999,0.5]
  const c=synthetic(t0,temp(),()=>draws.shift())
  try{
    c.pace.configure({...defaults,batchSize:2})
    c.attempt(1,4)
    const first=c.pace.status()
    assert.equal(first.interval,8)
    assert.equal(first.until,t0+12000)
    assert.equal(first.batchCount,1)
    assert.deepEqual(c.pace.status(),first)
    c.pace.finish()
    assert.equal(draws.length,2)
    c.add(8)
    assert.equal(c.pace.status().until,0)
    c.attempt(2,5)
    const batch=c.pace.status()
    assert.equal(batch.interval,15)
    assert.equal(batch.reason,'batch')
    assert.equal(batch.until,t0+152000)
    assert.equal(batch.batchCount,0)
    c.add(134.9)
    assert.equal(c.pace.status().reason,'batch')
    c.add(0.1)
    assert.equal(c.pace.status().reason,null)
    c.attempt(3)
    assert.equal(c.pace.status().interval,12)
    assert.equal(c.pace.status().batchCount,1)
    assert.equal(draws.length,0)
  }finally{c.store.close()}
})

test('每小时为滑动窗口，降低上限时等到足够多的旧记录移出窗口',()=>{
  const c=synthetic()
  try{
    c.attempt(1)
    c.add(60)
    c.attempt(2)
    c.add(60)
    c.attempt(3)
    c.pace.configure({...defaults,hourly:2})
    assert.equal(c.pace.status().until,t0+3660000)
    c.add(3480)
    assert.equal(c.pace.status().hourUsed,2)
    assert.equal(c.pace.status().reason,'hourly')
    c.add(60)
    assert.equal(c.pace.status().hourUsed,1)
    assert.equal(c.pace.status().reason,null)
  }finally{c.store.close()}
})

test('北京时间零点重置日配额，小时与篇间限制仍继续执行',()=>{
  const c=synthetic(Date.parse('2026-12-29T23:59:56+08:00'))
  try{
    c.pace.configure({...defaults,daily:1})
    c.attempt(1)
    assert.equal(c.pace.status().dayUsed,1)
    assert.equal(c.pace.status().reason,'interval')
    c.add(4)
    assert.equal(c.pace.status().dayUsed,0)
    assert.equal(c.pace.status().hourUsed,1)
    assert.equal(c.pace.status().reason,'interval')
    c.add(5)
    c.attempt(2)
    c.add(10)
    assert.equal(c.pace.status().reason,'daily')
    assert.equal(new Date(c.pace.status().until).toISOString(),'2026-12-30T16:00:00.000Z')
  }finally{c.store.close()}
})

test('关闭重启仍按原批次、原等待时间和已用额度执行，改配置只调整剩余等待',()=>{
  const a=synthetic()
  a.pace.configure({...defaults,batchSize:2,restSeconds:75})
  a.attempt(1,2)
  const before=a.pace.status()
  a.store.close()
  const b=synthetic(t0+3000,a.dir,()=>0.999999)
  try{
    assert.equal(b.pace.status().until,before.until)
    assert.equal(b.pace.status().dayUsed,1)
    assert.equal(b.pace.status().batchCount,1)
    b.add(7)
    b.attempt(2)
    const next=b.pace.status()
    assert.equal(next.reason,'batch')
    assert.equal(next.until,t0+100000)
    b.add(4)
    b.pace.configure({...defaults,batchSize:2,restSeconds:10})
    assert.equal(b.pace.status().until,t0+35000)
    assert.equal(b.pace.status().dayUsed,2)
  }finally{b.store.close()}
})

test('意外结束的读取也占额度，恢复不会给同一份中断记录重复计数',()=>{
  const a=synthetic()
  const first=a.store.task(a.store.create(url(1),false)).items[0]
  a.store.mark(first,'running',null,a.clock().toISOString())
  a.store.close()
  const b=synthetic(t0+60000,a.dir)
  assert.equal(b.pace.status().until,t0+68000)
  b.store.recover()
  b.store.close()
  const c=synthetic(t0+64000,a.dir)
  try{
    assert.equal(c.pace.status().until,t0+68000)
    assert.equal(c.pace.status().dayUsed,1)
    assert.equal(c.pace.status().batchCount,1)
  }finally{c.store.close()}
})

test('多项目手动导入与到点巡查共享间隔、小时和批次配额，窗口到期时不抢跑',async()=>{
  const c=synthetic(t0-3000)
  const visits=[]
  const queue=mockWorker(c,async link=>{visits.push(link);return ok(link)})
  try{
    const {store:s,pace}=c
    c.seed(1)
    const project=s.addProject('其他项目')
    const p=inspections(s,queue,c.clock,{catchUp:true})
    const plan=p.create({slots:[40],prompt:'模拟',enabled:true})
    pace.configure({...defaults,hourly:2,batchSize:2})
    const manual=s.importBatches([{projectId:project.project_id,links:[url(2),url(3)]}],false,'excel')[0]
    queue.submit()
    await settled(queue)
    assert.deepEqual(visits,[url(2)])
    c.add(3)
    p.tick()
    const run=p.plan(plan.plan_id).active
    assert.ok(run)
    assert.equal(s.task(run).items[0].state,'queued')
    queue.submit()
    await settled(queue)
    assert.equal(visits.length,1)
    c.add(5)
    queue.recheck()
    await settled(queue)
    assert.deepEqual(visits,[url(2),url(1)])
    assert.equal(s.task(run).state,'ok')
    assert.equal(pace.status().reason,'hourly')
    assert.equal(pace.status().rest,120)
    assert.equal(pace.status().dayUsed,2)
    assert.equal(s.task(manual.task_id).items[1].state,'queued')
    c.add(3592)
    p.tick()
    queue.recheck()
    await settled(queue)
    assert.deepEqual(visits,[url(2),url(1),url(3)])
    assert.equal(s.task(manual.task_id).state,'ok')
  }finally{await queue.close();c.store.close()}
})

test('调度时段结束仍在等待，记录待续采，到下个已预约窗口再采',async()=>{
  const c=synthetic()
  const visits=[]
  const queue=mockWorker(c,async link=>{visits.push(link);return ok(link)})
  try{
    c.seed(1)
    c.seed(2)
    c.pace.configure({...defaults,hourly:1})
    const p=inspections(c.store,queue,c.clock,{catchUp:true})
    const plan=p.create({slots:[40,44],prompt:'模拟',enabled:true})
    p.tick()
    await settled(queue)
    const first=p.plan(plan.plan_id).active
    c.add(900)
    p.tick()
    assert.equal(c.store.task(first).items[1].state,'deferred')
    c.add(2699)
    queue.recheck()
    assert.deepEqual(visits,[url(1)])
    c.add(1)
    p.tick()
    await settled(queue)
    assert.deepEqual(visits,[url(1),url(2)])
  }finally{await queue.close();c.store.close()}
})

test('启动浏览器期间过了预约截止时间，不开始读取也不消耗篇数',async()=>{
  const c=synthetic(t0+899000)
  const visits=[]
  const queue=mockWorker(c,async link=>{visits.push(link);return ok(link)},{launch:async()=>{
    c.add(3)
    return {browser:()=>({isConnected:()=>true}),close:async()=>{}}
  }})
  try{
    c.seed(1)
    const p=inspections(c.store,queue,c.clock)
    const plan=p.create({slots:[40],prompt:'模拟',enabled:true})
    p.tick()
    const task=p.plan(plan.plan_id).active
    await settled(queue)
    p.tick()
    assert.deepEqual(visits,[])
    assert.equal(c.store.task(task).items[0].state,'deferred')
    assert.equal(c.pace.status().dayUsed,0)
  }finally{await queue.close();c.store.close()}
})

test('重试可以关闭也可以限定次数和范围，不重试访问拒绝、已有响应和部分读取',async()=>{
  const c=synthetic()
  c.pace.configure({...defaults,retries:2,retryMinSeconds:7,retryMaxSeconds:20})
  assert.equal(c.pace.retryDelay(1),7000)
  c.pace.clearRetry()
  assert.equal(c.pace.retryDelay(3),0)
  const other=pacing(c.data,{clock:c.clock,random:()=>0.99999})
  assert.equal(other.retryDelay(2),20000)
  const visits=[]
  const queue=mockWorker(c,async link=>{
    visits.push(link)
    if(link===url(1))return {status:'timeout',reason:'timeout'}
    if(link===url(2))return {status:'timeout',reason:'timeout',metrics:{http:406}}
    if(link===url(3))return {...ok(link),status:'partial',reason:'timeout'}
    return {status:'blocked',reason:'blocked'}
  })
  try{
    c.pace.configure({...defaults,retries:0})
    c.store.create([url(1),url(2),url(3),url(4)],false)
    queue.submit()
    await settled(queue)
    assert.equal(visits.length,1)
    c.pace.configure(defaults)
    c.add(10)
    queue.recheck()
    await settled(queue)
    assert.equal(visits.length,2)
    assert.equal(queue.status().paused,true)
    c.add(10)
    queue.resume()
    await settled(queue)
    assert.equal(visits.length,3)
    c.add(10)
    queue.recheck()
    await settled(queue)
    assert.equal(visits.length,4)
    assert.equal(queue.status().paused,true)
    assert.equal(c.pace.status().retry,null)
  }finally{await queue.close();c.store.close()}
})

test('等待到期自动推进，网络补试与同一次开始只扣一篇',async()=>{
  const c=synthetic()
  const pace=pacing(c.data)
  pace.configure({...defaults,minSeconds:1,maxSeconds:1,retryMinSeconds:1,retryMaxSeconds:1})
  const times=[]
  const queue=mockWorker(c,async link=>{
    times.push(Date.now())
    if(times.length===1)return {status:'network_offline',reason:'network_offline'}
    return ok(link)
  },{pace,clock:()=>new Date()})
  try{
    const id=c.store.create([url(1),url(2)],false)
    queue.submit()
    for(let i=0;i<220&&times.length<3;i++)await wait(20)
    await settled(queue)
    assert.equal(c.store.task(id).state,'ok')
    assert.equal(times.length,3)
    assert.ok(times[1]-times[0]>=995)
    assert.ok(times[2]-times[1]>=1000)
    assert.equal(pace.status().dayUsed,2)
  }finally{await queue.close();c.store.close()}
})

test('错误设置不覆盖已保存值，新进程通过桌面 API 取得同一份设置',async()=>{
  const options={dir:temp(),safeStorage:{},system:{autostart:()=>false,version:'fixture'}}
  let a=await startDesktop(options)
  async function send(pacing){
    return fetch(a.home+'/api/desktop/settings',{headers:{...a.headers,'Content-Type':'application/json'},
      method:'POST',body:JSON.stringify({background:true,autostart:false,native:true,feishu:false,
        channel:a.profile.channel(),pacing})})
  }
  try{
    const value={...defaults,daily:125,hourly:25,batchSize:10,maxSeconds:45}
    assert.equal((await send(value)).status,200)
    assert.equal((await send({...value,minSeconds:50})).status,400)
    await a.close()
    a=await startDesktop(options)
    const prefs=await (await fetch(a.home+'/api/desktop/settings',{headers:a.headers})).json()
    const status=await (await fetch(a.home+'/api/status',{headers:a.headers})).json()
    assert.deepEqual(prefs.pacing,value)
    assert.deepEqual(prefs.pacingDefaults,defaults)
    assert.deepEqual(status.activity.pacing.settings,value)
  }finally{await a.close()}
})
