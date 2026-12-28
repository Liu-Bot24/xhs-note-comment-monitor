import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {unzipSync,strFromU8} from 'fflate'
import {openStore} from '../service/store.mjs'
import {service} from '../service/server.mjs'
import {client,publish} from '../service/tencent.mjs'
import {archive,download} from '../service/images.mjs'
import {noteFields,commentFields} from '../service/fields.mjs'
import {threads} from '../note.mjs'

const id='a'.repeat(24),second='b'.repeat(24)
const url='https://www.xiaohongshu.com/explore/'+id
const url2=url.replace(id,second)
const pic='https://image.xhscdn.com/test.jpg'
const sample=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const image=async()=>new Response(sample)
function fixture(note=id){
  const n=noteFields({user:{userId:'author',nickname:'博主'},title:'模拟笔记',desc:'=1+1',time:1700000000000,
    interactInfo:{commentCount:'3',likedCount:'15'},tagList:[{name:'话题'}],imageList:[{urlDefault:pic,width:1,height:1}]})
  const common={note_id:note,id:'root',user_info:{user_id:'u1',nickname:'评论者'},content:'主评论',pictures:[{url:pic}]}
  const child={...common,id:'r1',target_comment:{id:'root'},content:'一层回复',pictures:[]}
  const nested={...common,id:'r2',content:'回复第一条回复',target_comment:{id:'r1'}}
  const t=threads(note)
  t.ingest('https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id='+note,{success:true,data:{comments:[
    {...common,sub_comment_count:2,sub_comment_has_more:false,sub_comments:[child,nested]}],has_more:false}})
  return {status:'ok',id:note,...n,comments:t.rows()}
}
function seed(s){
  const task=s.create(url+'?xsec_token=NEVER')
  const item=s.next()
  const capture=s.save(item,fixture())
  s.mark(item,'ok')
  return {task,capture}
}
async function until(predicate){
  for(let i=0;i<160;i++){if(await predicate())return;await wait(20)}
  assert.fail('timeout')
}
function fake(){
  const calls=[]
  const launch=async state=>{
    calls.push(state?'reuse':'fresh')
    return {storageState:async()=>({cookies:[],origins:[]}),browser:()=>({close:async()=>calls.push('closed'),isConnected:()=>true})}
  }
  return {launch,calls}
}
test('保留每次采集及图片，直接回复与楼主分别可查，不串任务',async t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const {task,capture}=seed(s)
  await archive(s,capture,image)
  assert.equal(s.task(task).items[0].share_url,url)
  const n=s.detail(capture)
  assert.equal(n.author_id,'author')
  assert.equal(n.comments[0].replies[1].parent_id,'r1')
  assert.equal(n.comments[0].replies[1].root_id,'root')
  assert.equal(n.comments[0].replies[1].images[0].comment_id,'r2')
  assert.equal(s.sql('SELECT count(*) n FROM image_files').get().n,1)
  assert.equal(s.task(task).items[0].saved_images,3)
  const ai=s.sql("SELECT * FROM ai_comments WHERE comment_id='r2'").get()
  assert.equal(ai.root_content,'主评论')
  assert.equal(ai.parent_content,'一层回复')
  assert.equal(ai.task_id,task)
  assert.equal(ai.blogger,'博主')
  const other=seed(s)
  assert.notEqual(other.task,task)
  assert.equal(s.sql('SELECT count(*) n FROM ai_comments').get().n,6)
  assert.deepEqual(s.sql('PRAGMA foreign_key_check').all(),[])
  assert.doesNotMatch(JSON.stringify(n),/NEVER/)
})
test('缺失父对象保留原 ID，重复记录回滚，重启保留进行中任务',t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  s.create(url)
  const item=s.next()
  s.mark(item,'running')
  const result=fixture()
  assert.throws(()=>s.save(item,fixture(second)),/mismatch/)
  result.comments[0].replies[1].id='r1'
  assert.throws(()=>s.save(item,result))
  assert.equal(s.sql('SELECT count(*) n FROM notes').get().n,0)
  result.comments[0].replies[1].id='r2'
  result.comments[0].replies[1].replyTo='hidden'
  s.save(item,result)
  assert.equal(s.sql("SELECT parent_id FROM ai_comments WHERE comment_id='r2'").get().parent_id,'hidden')
  s.recover()
  assert.equal(s.next().item_id,item.item_id)
})
test('拒绝非站点图片、过大文件和伪装内容；不保留登录字段',async()=>{
  assert.equal((await download('http://127.0.0.1/a',image)).state,'unsupported_host')
  assert.equal((await download(pic,image,1)).state,'too_large')
  assert.equal((await download(pic,async()=>new Response('<html>'))).state,'invalid_type')
  const c=commentFields({id:'1',pictures:[{url:pic+'?xsec_token=NEVER'}],user_info:{session:'NEVER'},xsec_token:'NEVER'})
  assert.doesNotMatch(JSON.stringify(c),/NEVER/)
})
test('HTTP 批量、扫码、掉线续跑、回收与复用、图片、Excel、事件、注销',async t=>{
  const s=openStore(':memory:')
  let resume,reads=0
  const f=fake()
  const app=service(s,{...f,idleMs:30,verifyLogin:async()=>'expired',login:async(context,onCode)=>{
    onCode(sample)
    await new Promise(ok=>{resume=ok})
  },read:async link=>{
    reads++
    const note=fixture(link===url?id:second)
    if(reads===2)return {...note,status:'partial',reason:'login_required',comments:[]}
    return note
  },pictures:(s,id)=>archive(s,id,image)})
  const base=await app.listen()
  t.after(()=>app.close())
  const req=(path,body)=>fetch(base+'/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  assert.equal((await fetch(base+'/api/status',{headers:{Origin:'https://example.com'}})).status,403)
  assert.equal((await req('tasks',{links:['http://localhost/']})).status,400)
  const a=await (await req('tasks',{links:[url,url,url2]})).json()
  assert.equal(a.items.length,2)
  assert.equal(a.duplicates,1)
  assert.equal((await req('qr.png')).status,200)
  resume()
  await until(()=>reads===2&&app.queue.status().hasCode)
  assert.equal(s.task(a.task_id).state,'waiting_login')
  resume()
  await until(()=>s.task(a.task_id).state==='ok')
  assert.equal(reads,3)
  const data=await (await req('tasks/'+a.task_id+'/data')).json()
  assert.equal(data.items[1].note.comments[0].replies[1].images.length,1)
  assert.deepEqual(Buffer.from(await (await fetch(base+data.items[1].note.images[0].path)).arrayBuffer()),sample)
  assert.equal(s.sql('SELECT count(*) n FROM notes').get().n,3)
  assert.equal((await req('qr.png')).status,404)
  const events=await (await req('events?after=1')).json()
  assert.deepEqual(events.map(e=>e.type),['authenticated','login_required','qr_ready','authenticated'])
  const workbook=unzipSync(new Uint8Array(await (await req('tasks/'+a.task_id+'/excel')).arrayBuffer()))
  const sheet=n=>strFromU8(workbook['xl/worksheets/sheet'+n+'.xml'])
  assert.match(sheet(1),/=1\+1/)
  assert.doesNotMatch(sheet(1),/<f>/)
  assert.match(sheet(2),/楼中楼/)
  assert.match(sheet(3),/xhscdn/)
  assert.equal((await req('tasks/'+a.task_id+'/tencent',{confirm:true})).status,401)
  await until(()=>f.calls.filter(x=>x==='closed').length===2)
  const b=await(await req('tasks',{links:url2,saveImages:false})).json()
  await until(()=>s.task(b.task_id).state==='ok')
  assert.equal(f.calls.at(-1),'reuse')
  await req('logout',{})
  assert.equal(app.queue.status().auth,'signed_out')
})
test('拦截时停止全队列，不当作掉线；手动恢复后继续',async t=>{
  let reads=0
  const s=openStore(':memory:')
  const app=service(s,{...fake(),login:async()=>{},read:async link=>++reads===1?{status:'blocked'}:fixture(link===url?id:second)})
  t.after(()=>app.close())
  await app.listen()
  const job=s.create([url,url2],false)
  app.queue.submit()
  await until(()=>app.queue.status().paused)
  assert.equal(reads,1)
  assert.equal(s.task(job).state,'blocked')
  app.queue.resume()
  await until(()=>s.task(job).state==='ok')
  assert.equal(reads,3)
})
test('腾讯文档模拟 MCP，检查私有权限、字符串、分块、重复写入保护',async t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const {task}=seed(s)
  const sheets=[{sheet_id:'s',row_count:1,col_count:1}]
  const cells=[]
  const tools=[]
  const call=client('mock',async(u,{body,headers})=>{
    assert.equal(u,'https://docs.qq.com/openapi/mcp')
    assert.equal(headers.Authorization,'mock')
    const {name,arguments:a}=JSON.parse(body).params
    tools.push(name)
    let out={}
    if(name==='manage.create_file')out={file_id:'abc'}
    if(name==='manage.get_privilege')out={policy:0}
    if(name==='sheet.add_sheet')sheets.push({sheet_id:a.name,sheet_name:a.name,row_count:10,col_count:36})
    if(name==='sheet.get_sheet_info')out={sheets}
    if(name==='sheet.set_range_value'){
      assert.ok(a.values.length<=300)
      cells.push(...a.values)
    }
    return new Response('event: message\ndata: '+JSON.stringify({result:{structuredContent:out}})+'\n\n')
  })
  const result=await publish(s,s.task(task),call)
  assert.equal(result.state,'done')
  assert.equal(result.cells,cells.length)
  assert.deepEqual(tools.slice(0,2),['manage.create_file','manage.get_privilege'])
  assert.ok(cells.some(c=>c.string_value==='=1+1'&&c.value_type==='STRING'))
  assert.ok(cells.some(c=>c.string_value==='回复第一条回复'))
  await publish(s,s.task(task),call)
  assert.equal(tools.filter(n=>n==='manage.create_file').length,1)
})
test('非私有表格不传数据；授权失效或写入中断不冒充成功',async t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const {task}=seed(s)
  const bad=client('mock',async()=>new Response('400006',{status:401}))
  await assert.rejects(publish(s,s.task(task),bad),/失效/)
  const ops=[]
  await assert.rejects(publish(s,s.task(task),async n=>{ops.push(n);return {file_id:'x',policy:3}}),/仅自己/)
  assert.deepEqual(ops,['manage.create_file','manage.get_privilege'])
  assert.equal(s.task(task).write.state,'uncertain')
  await assert.rejects(publish(s,s.task(task),bad),/重复/)
})

test('巡查按北京时间触发，基线去重，修改和新增送评，不把缺页当删除',async t=>{
  const s=openStore(':memory:')
  const {task}=seed(s)
  const original=s.task(task).items[0]
  let at=new Date('2026-12-28T00:59:59.000Z'),calls=0
  const app=service(s,{...fake(),clock:()=>at,login:async()=>{},read:async()=>{
    calls++
    const n=fixture()
    n.comments[0].likes=calls
    n.comments[0].images[0].url+='?expires='+calls
    if(calls===2){
      n.comments[0].replies[1].text='编辑后'
      n.comments.push({id:'added',text:'新增',replies:[]})
      n.reportedCount=4
    }
    if(calls===3){
      n.comments[0].replies=[]
      n.status='partial'
      n.reason='stalled'
    }
    return n
  }})
  const base=await app.listen()
  t.after(()=>app.close())
  const api=async(path,body)=>{
    const res=await fetch(base+'/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
    const d=await res.json()
    if(!res.ok)throw Error(d.error)
    return d
  }
  const input={projectId:'default',itemIds:[original.item_id],slots:[36],prompt:'模拟规则'}
  await assert.rejects(api('plans',{...input,itemIds:[9999]}),/同一/)
  await assert.rejects(api('plans',{...input,prompt:' '}),/标准/)
  await assert.rejects(api('plans',{...input,slots:[96]}),/时间/)
  const p=await api('plans',input)
  assert.equal(p.enabled,0)
  assert.equal(p.pending,0)
  const path='plans/'+p.plan_id
  assert.equal((await api(path+'/enable',{enabled:true})).next_at,'2026-12-28T01:00:00.000Z')
  app.patrol.tick()
  assert.equal(calls,0)
  at=new Date('2026-12-28T01:00:00.000Z')
  app.patrol.tick()
  await until(()=>!app.queue.status().busy)
  app.patrol.tick()
  assert.equal(calls,1)
  assert.equal((await api('reviews')).length,0)
  at=new Date('2026-12-29T01:00:00.000Z')
  app.patrol.tick()
  await until(()=>!app.queue.status().busy)
  await assert.rejects(api(path+'/run',{}),/本轮/)
  app.patrol.tick()
  const items=await api('reviews')
  assert.deepEqual(items.map(x=>x.change),['edited','new'])
  assert.equal(items[0].previous_content,'回复第一条回复')
  assert.equal(items[0].parent_content,'一层回复')
  assert.equal(items[0].prompt,input.prompt)
  assert.equal(items[0].images.length,1)
  const output={decision:'flag',reason:'模拟依据',evaluator:'fixture'}
  await api('reviews/'+items[0].review_id,output)
  await assert.rejects(api('reviews/'+items[0].review_id,output),/已存在/)
  assert.equal((await api('alerts')).length,1)
  assert.equal((await api('alerts?after=1')).length,0)
  await api(path+'/enable',{enabled:false})
  at=new Date('2026-12-30T01:00:00.000Z')
  app.patrol.tick()
  assert.equal(calls,2)
  await api(path+'/run',{})
  await until(()=>!app.queue.status().busy)
  app.patrol.tick()
  assert.equal((await api('reviews')).length,1)
  assert.equal(s.sql('SELECT count(*) n FROM seen').get().n,4)
  assert.equal((await api('plans',{...input,includeExisting:true})).pending,3)
  assert.deepEqual(s.sql('PRAGMA foreign_key_check').all(),[])
})

function addNote(s,project,link,noteId){
  const task=s.create(link,false,'live',project)
  const item=s.task(task).items[0]
  s.save(item,fixture(noteId))
  s.mark(item,'ok')
  return task
}
test('共享预约原子冲突，项目跨批次动态扩展，时段收尾后从余下笔记续跑',async t=>{
  const s=openStore(':memory:')
  let date=new Date('2026-12-28T00:59:00Z')
  const calls=[]
  const app=service(s,{...fake(),clock:()=>date,login:async()=>{},read:async link=>{
    calls.push(link)
    if(calls.length===1)date=new Date('2026-12-28T01:30:01Z')
    return fixture(link===url?id:second)
  }})
  const base=await app.listen()
  t.after(()=>app.close())
  const a=s.addProject('甲组').project_id,b=s.addProject('乙组').project_id
  addNote(s,a,url,id)
  addNote(s,b,url,id)
  const book=(projectId,slots)=>fetch(base+'/api/plans',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({projectId,prompt:'模拟标准',slots,enabled:true,owner:'模拟预约人'})})
  const responses=await Promise.all([book(a,[36,37,40]),book(b,[35,36])])
  assert.deepEqual(responses.map(r=>r.status).sort(),[201,409])
  const plan=await responses[0].json()
  if(responses[0].status!==201){
    const alt=await responses[1].json()
    app.patrol.enable(alt.plan_id,false)
    Object.assign(plan,await (await book(a,[36,37,40])).json())
  }
  assert.deepEqual(app.patrol.reservations().map(x=>x.slot),[36,37,40])
  addNote(s,a,url2,second)
  addNote(s,a,url,id)
  assert.equal(s.projectNotes(a).length,2)
  assert.equal(s.projectNotes(b).length,1)
  assert.equal(app.patrol.plan(plan.plan_id).items.length,2)
  date=new Date('2026-12-28T01:00:00Z')
  app.patrol.tick()
  await until(()=>!app.queue.status().busy)
  app.patrol.tick()
  assert.equal(calls.length,1)
  assert.equal(s.recent(a)[0].items[1].state,'deferred')
  assert.equal(app.patrol.plan(plan.plan_id).next_at,'2026-12-28T02:00:00.000Z')
  date=new Date('2026-12-28T02:00:02Z')
  app.patrol.tick()
  await until(()=>!app.queue.status().busy)
  app.patrol.tick()
  assert.equal(calls.length,3)
  assert.notEqual(calls[1],calls[0])
  assert.equal(app.patrol.plan(plan.plan_id).pending,3)
  app.patrol.enable(plan.plan_id,false)
  assert.equal((await book(b,[36])).status,201)
  assert.equal(s.sql('SELECT count(*) n FROM ai_comments WHERE project_id=?').get(b).n,3)
})
test('共享补登录页只允许有时效的票据取码，模拟群通知只有一条，登录后不再返回二维码',async t=>{
  const s=openStore(':memory:')
  const sent=[]
  let finish
  const app=service(s,{...fake(),login:async(ctx,show)=>{
    show(sample)
    await new Promise(ok=>{finish=ok})
  },read:async()=>fixture(),webhook:'https://open.feishu.cn/open-apis/bot/v2/hook/fixture',
    assistOrigin:'https://assist.example.org',notifyRequest:async(_,req)=>{
      sent.push(JSON.parse(req.body));return Response.json({code:0})
    }})
  const base=await app.listen()
  t.after(()=>app.close())
  const check=async(ticket)=>fetch(base+'/assist/check',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket})})
  s.create(url,false)
  app.queue.submit()
  await until(()=>sent.length===1)
  app.queue.login()
  const ticket=sent[0].content.text.split('#')[1]
  assert.ok(ticket.length>=40)
  assert.equal((await check('wrong')).status,403)
  const a=await (await check(ticket)).json()
  const b=await (await check(ticket)).json()
  assert.equal(a.qr,sample.toString('base64'))
  assert.equal(b.qr,a.qr)
  finish()
  await until(()=>!app.queue.status().busy)
  assert.deepEqual(await (await check(ticket)).json(),{auth:'ready'})
  assert.equal(sent.length,1)
  assert.equal(JSON.stringify(s.sql('SELECT * FROM events').all()).includes(ticket),false)
})

test('历史任务可一次性归入项目，保留 ID、评论和图片关联',t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const {task,capture}=seed(s)
  const id=s.addProject('新项目').project_id
  const result=s.assign(task,id)
  assert.equal(result.task_id,task)
  assert.equal(s.detail(capture).project_id,id)
  assert.equal(s.recent('default').length,0)
  assert.equal(s.sql('SELECT count(*) n FROM ai_comments WHERE project_id=?').get(id).n,3)
  assert.equal(s.task(task).items[0].image_count,3)
  assert.throws(()=>s.assign(task,id))
})

test('一份预约巡查多个项目，共有笔记只读一次并保留各自归属',async t=>{
  const s=openStore(':memory:')
  const third='c'.repeat(24)
  const a=s.addProject('示例甲').project_id,b=s.addProject('示例乙').project_id
  const calls=[]
  const app=service(s,{...fake(),read:async link=>{
    calls.push(link)
    const r=fixture(link.split('/').at(-1))
    r.comments[0].text='模拟编辑'
    return r
  },login:async()=>{}})
  await app.listen()
  t.after(()=>app.close())
  const jobA=addNote(s,a,url,id)
  const jobB=addNote(s,b,url,id)
  addNote(s,a,url2,second)
  const input={projectIds:[a,b],prompt:'识别投诉，仅模拟',slots:[35,36],includeExisting:true}
  const p=app.patrol.create(input)
  assert.equal(p.items.length,2)
  assert.equal(p.pending,6)
  assert.deepEqual(p.projectIds,[a,b])
  assert.equal(p.items.find(i=>i.note_id===id).projects.length,2)
  const first=app.patrol.reviews().find(r=>r.note_id===id)
  assert.deepEqual(new Set(first.project_ids),new Set([a,b]))
  addNote(s,b,url.replace(id,third),third)
  const task=app.patrol.run(p.plan_id)
  await until(()=>!app.queue.status().busy)
  app.patrol.tick()
  assert.equal(calls.length,3)
  assert.equal(new Set(calls).size,3)
  assert.equal(s.recent(a)[0].task_id,task)
  assert.equal(s.recent(b)[0].task_id,task)
  const result=s.task(task)
  assert.equal(result.projects.length,2)
  const shared=result.items.find(i=>i.note_id===id)
  assert.equal(shared.projects.length,2)
  assert.equal(result.items.find(i=>i.note_id===third).project_id,b)
  assert.deepEqual(new Set(s.detail(shared.capture_id).project_ids),new Set([a,b]))
  const ai=s.sql('SELECT * FROM ai_comments WHERE task_id=? AND note_id=?').all(task,id)
  assert.equal(ai.length,3)
  assert.deepEqual(new Set(JSON.parse(ai[0].project_ids)),new Set([a,b]))
  const changed=app.patrol.reviews().find(r=>r.task_id===task&&r.note_id===id)
  assert.equal(changed.change,'edited')
  assert.deepEqual(new Set(changed.project_ids),new Set([a,b]))
  app.patrol.decide(changed.review_id,{decision:'flag',reason:'模拟',evaluator:'fixture'})
  assert.equal(app.patrol.alerts(0)[0].projects.length,2)
  const {tables}=await import('../service/tables.mjs')
  const exported=[...tables(s,result)[1].rows()]
  assert.equal(exported.length,9)
  assert.equal(exported.filter(row=>row[23]==='示例甲、示例乙').length,3)
  const fixed=app.patrol.create({...input,slots:[20],itemIds:[s.task(jobA).items[0].item_id,s.task(jobB).items[0].item_id],enabled:true})
  assert.equal(fixed.items.length,1)
  assert.equal(fixed.items[0].projects.length,2)
  assert.equal(app.patrol.reservations().length,1)
  assert.match(app.patrol.reservations()[0].name,/示例甲/)
  assert.match(app.patrol.reservations()[0].name,/示例乙/)
  assert.throws(()=>app.patrol.create({...input,projectIds:[]}),/至少/)
  assert.deepEqual(s.sql('PRAGMA foreign_key_check').all(),[])
})
