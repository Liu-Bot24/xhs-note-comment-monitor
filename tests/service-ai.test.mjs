import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {createServer} from 'node:http'
import {openStore} from '../service/store.mjs'
import {inspections} from '../service/inspection.mjs'
import {analysis,evaluate} from '../service/ai.mjs'
import {aiServer} from '../service/ai-server.mjs'
import {policy,matches} from '../service/policy.mjs'

const groups=[{color:'violet',name:'体验反馈',terms:['排队','全是筋']},{color:'blue',name:'认可',terms:['挺嫩']}]
const rule=model=>JSON.stringify({version:'review-1',model,groups})
const config={model:'simulated',cap:5,key:'fixture-only',url:'https://example.invalid/v1',auto:true,confirm:true}
const response=value=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]})
const result={decision:'flag',category:'攻击',reason:'直接针对对方',evidence:'笨蛋'}
const id='a'.repeat(24)
function setup(){
 const store=openStore(':memory:')
 const task=store.create('https://www.xiaohongshu.com/explore/'+id,false)
 const item=store.next()
 store.save(item,{id,status:'ok',title:'模拟标题',body:'模拟正文',author:'不发送昵称',comments:[
   {id:'a',author:'不发送昵称',text:'笨蛋，上次挺嫩，这次全是筋。',replies:[
     {id:'b',text:'挺嫩，挺嫩。',replyTo:'a',author:'用户B'}]}]})
 store.mark(item,'ok')
 const patrol=inspections(store,{submit(){},status(){return {paused:false}}})
 function plan(model,slot=20){
   return patrol.create({projectIds:['default'],prompt:rule(model),enabled:true,slots:[slot],includeExisting:true})
 }
 return {store,patrol,plan,task}
}
async function idle(ai){
 for(let i=0;i<100&&ai.status().busy;i++)await wait(10)
 assert.equal(ai.status().busy,false)
}
test('纯关键词无需模型；相同词重复出现只计一次且不同色组独立',async t=>{
 const {store,patrol,plan}=setup()
 const ai=analysis(store,patrol,{request:()=>assert.fail()})
 t.after(async()=>{await ai.close();store.close()})
 ai.configure(config)
 const p=plan('')
 ai.tick()
 await idle(ai)
 const r=ai.report('base-'+p.plan_id)
 assert.equal(r.counts.off,2)
 assert.equal(r.counts.keyword,2)
 assert.equal(r.counts.pending,0)
 assert.equal(r.items[0].hits.length,2)
 assert.equal(r.items[1].hits.length,1)
 assert.equal(ai.status().used,0)
 assert.throws(()=>ai.manual({id:r.id,count:1,confirm:true}),/没有/)
 assert.equal(ai.resolve(r.items[0].review_id,'handled').resolution,'handled')
 assert.equal(ai.report(r.id).items[0].resolution,'handled')
 assert.deepEqual(policy('原有标准'),{model:'原有标准',groups:[]})
 assert.deepEqual(matches('普通评论',groups),[])
})
test('自动模型分析与关键词并行，真实证据、结果和快照可按评论定位',async t=>{
 const {store,patrol,plan}=setup()
 let calls=0
 const ai=analysis(store,patrol,{request:async(url,req)=>{
   assert.equal(url,config.url+'/chat/completions')
   assert.equal(req.headers.Authorization,'Bearer '+config.key)
   assert.ok(!req.body.includes('不发送昵称'))
   assert.ok(!req.body.includes('体验反馈'))
   calls++
   return response(calls===1?result:{decision:'pass',reason:'无攻击',category:'正常',evidence:''})
 }})
 t.after(async()=>{await ai.close();store.close()})
 ai.configure(config)
 const p=plan('识别人身攻击')
 ai.tick()
 await idle(ai)
 assert.equal(calls,2)
 ai.tick()
 assert.equal(ai.status().busy,false)
 const r=ai.report('base-'+p.plan_id)
 assert.deepEqual([r.counts.all,r.counts.keyword,r.counts.flag,r.counts.pass,r.affected],[2,2,1,1,1])
 assert.equal(r.items[0].evidence,'笨蛋')
 assert.equal(r.items[1].parent_content,r.items[0].content)
 assert.equal(ai.note(r.items[0].capture_id).comments[0].replies[0].parent_author,'不发送昵称')
 assert.equal(patrol.alerts(0).length,1)
 assert.ok(!JSON.stringify(ai.status()).includes(config.key))
 assert.ok(!JSON.stringify(store.sql('SELECT * FROM ai_config').all()).includes(config.key))
 assert.throws(()=>ai.configure({...config,key:'',url:'https://new.invalid/v1'}),/重新填写/)
 assert.throws(()=>ai.configure({...config,url:'http://remote.invalid/'}),/HTTPS/)
})
test('模型引用错误时暂停，关键词仍展示，未调用的评论保持待处理',async t=>{
 const {store,patrol,plan}=setup()
 const ai=analysis(store,patrol,{request:async()=>response({...result,evidence:'没有出现的词'})})
 t.after(async()=>{await ai.close();store.close()})
 ai.configure(config)
 const p=plan('标准')
 ai.tick()
 await idle(ai)
 assert.equal(ai.status().auto,false)
 assert.match(ai.status().error,/证据/)
 assert.equal(ai.status().used,1)
 assert.equal(ai.report('base-'+p.plan_id).counts.pending,2)
 assert.equal(patrol.alerts(0).length,0)
 await assert.rejects(evaluate(config,'',{},async()=>new Response('private',{status:401})),/401/)
})
test('本机 HTTP 模拟模型，手动调用、每日上限、结果处理和跨站拒绝',async t=>{
 const {store,plan}=setup()
 const p=plan('检测侮辱')
 const model=createServer(async(req,res)=>{
   let body=''
   for await(const chunk of req)body+=chunk
   assert.equal(req.url,'/v1/chat/completions')
   assert.equal(JSON.parse(body).model,'simulated')
   res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}))
 })
 await new Promise(ok=>model.listen(0,'127.0.0.1',ok))
 const app=aiServer(store)
 const base=await app.listen()
 t.after(async()=>{await app.close();model.close()})
 const api=(path,data)=>fetch(base+'api/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
 const cfg={...config,url:'http://127.0.0.1:'+model.address().port+'/v1',key:'',cap:1}
 assert.equal((await api('config',cfg)).status,200)
 app.ai.tick()
 assert.equal(app.ai.status().used,0)
 const id='base-'+p.plan_id
 assert.equal((await api('analyze',{id,count:2,confirm:true})).status,202)
 await idle(app.ai)
 assert.equal(app.ai.status().available,0)
 const r=await (await api('report?id='+id)).json()
 assert.equal(r.counts.flag,1)
 assert.equal(r.counts.pending,1)
 assert.equal((await api('analyze',{id,count:1,confirm:true})).status,409)
 assert.equal((await api('resolve',{id:r.items[0].review_id,resolution:'dismissed'})).status,200)
 assert.equal((await fetch(base+'api/status',{headers:{Origin:'https://other.invalid'}})).status,403)
})

test('Responses 接口使用独立的路径和结构，并拒绝未完成输出',async t=>{
 const {store,patrol}=setup()
 const ai=analysis(store,patrol)
 t.after(async()=>{await ai.close();store.close()})
 const state=ai.configure({...config,protocol:'responses',url:config.url+'/responses',auto:false})
 assert.equal(state.url,config.url)
 assert.equal(store.sql('SELECT protocol FROM ai_config').get().protocol,'responses')
 const entry={prompt:'判断攻击',content:'笨蛋'}
 const answer=await evaluate(state,'',entry,async(url,request)=>{
  assert.equal(url,config.url+'/responses')
  const body=JSON.parse(request.body)
  assert.equal(body.store,false)
  assert.equal(body.messages,undefined)
  assert.equal(JSON.parse(body.input).目标评论,entry.content)
  assert.ok(body.instructions.includes(entry.prompt))
  return Response.json({status:'completed',output:[{type:'reasoning'},{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(result)}]}]})
 })
 assert.equal(answer.decision,'flag')
 for(const body of [{status:'incomplete',output_text:JSON.stringify(result)},{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'refusal'}]}]}]){
  await assert.rejects(evaluate(state,'',entry,async()=>Response.json(body)),/结构化/)
 }
})

test('一批两条评论仅扣一次调用，乱序返回按编号写入并计入 Token',async t=>{
 const {store,patrol,plan}=setup()
 const ai=analysis(store,patrol,{request:async(url,req)=>{
   const input=JSON.parse(JSON.parse(req.body).messages[1].content)
   assert.equal(input.comments.length,2)
   assert.equal(input.comments[1].直接回复对象,input.comments[0].目标评论)
   assert.equal(input.笔记正文,'模拟正文')
   assert.ok(!req.body.includes('不发送昵称'))
   const results=[{...result,id:input.comments[0].id},{decision:'pass',reason:'无攻击',category:'正常',evidence:'',id:input.comments[1].id}]
   return Response.json({usage:{prompt_tokens:58,completion_tokens:42,total_tokens:100},choices:[{message:{content:JSON.stringify({results:results.reverse()})}}]})
 }})
 t.after(async()=>{await ai.close();store.close()})
 ai.configure({...config,batchSize:10,cap:1})
 const p=plan('批量判断')
 ai.tick()
 await idle(ai)
 const r=ai.report('base-'+p.plan_id)
 assert.equal(r.counts.pending,0)
 assert.equal(r.items[0].decision,'flag')
 assert.equal(r.items[1].decision,'pass')
 assert.equal(ai.status().used,1)
 assert.equal(ai.status().submitted,2)
 assert.equal(ai.status().judged,2)
 assert.equal(ai.status().tokens,100)
 assert.equal(ai.status().available,0)
 assert.equal(patrol.alerts(0).length,1)
})

test('混入错误编号、重复编号、缺少结果或引用其他评论时整批拒绝，不重试',async t=>{
 for(const bad of [[1,3],[1,1],[1],[1,2]]){
   const {store,patrol,plan}=setup()
   const ai=analysis(store,patrol,{request:async()=>response({results:bad.map(id=>({...result,id}))})})
   t.after(async()=>{await ai.close();store.close()})
   ai.configure({...config,batchSize:30})
   const p=plan('检查侮辱')
   ai.tick()
   await idle(ai)
   ai.tick()
   assert.equal(ai.report('base-'+p.plan_id).counts.pending,2)
   assert.equal(patrol.alerts(0).length,0)
   assert.equal(ai.status().auto,false)
   assert.equal(ai.status().failed,1)
   assert.equal(ai.status().used,1)
 }
})

test('每日送审上限独立于接口上限，测试只扣一次接口',async t=>{
 const {store,patrol,plan}=setup()
 const ai=analysis(store,patrol,{request:async()=>response({decision:'pass',category:'正常',reason:'未命中',evidence:''})})
 t.after(async()=>{await ai.close();store.close()})
 const options={...config,batchSize:5,commentCap:1}
 ai.configure(options)
 const p=plan('标准')
 await ai.test(options)
 ai.tick()
 await idle(ai)
 ai.tick()
 assert.equal(ai.status().testCalls,1)
 assert.equal(ai.status().submitted,1)
 assert.equal(ai.status().used,2)
 assert.equal(ai.status().available,3)
 assert.equal(ai.report('base-'+p.plan_id).counts.pending,1)
 assert.throws(()=>ai.manual({id:'base-'+p.plan_id,count:1,confirm:true}),/送审/)
})

test('50 篇各 20 条，同一篇每批 10 条，100 次完成 1000 条且不串篇',async t=>{
 const store=openStore(':memory:')
 const patrol=inspections(store,{submit(){},status:()=>({paused:false})})
 const calls=[]
 const ai=analysis(store,patrol,{request:async(url,req)=>{
   assert.equal(url,config.url+'/responses')
   const input=JSON.parse(JSON.parse(req.body).input)
   calls.push(input.笔记标题)
   assert.equal(input.comments.length,10)
   assert.ok(input.comments.every(c=>c.目标评论.startsWith(input.笔记标题+'-')))
   const results=input.comments.map(c=>({id:c.id,decision:'pass',reason:'正常表达',category:'正常',evidence:''}))
   return Response.json({status:'completed',output_text:JSON.stringify({results}),usage:{input_tokens:120,output_tokens:180}})
 }})
 t.after(async()=>{await ai.close();store.close()})
 const ids=Array.from({length:50},(_,i)=>String(i+1).padStart(24,'0'))
 const task=store.create(ids.map(id=>'https://www.xiaohongshu.com/explore/'+id),false)
 for(const item of store.task(task).items){
   const title='模拟笔记'+item.ordinal
   store.save(item,{id:item.expected_id,title,body:'正文',status:'ok',comments:Array.from({length:20},(_,n)=>({
     id:'c'+n,text:title+'-'+n,replies:[]}))})
   store.mark(item,'ok')
 }
 const p=patrol.create({projectIds:['default'],prompt:'测试用规则',slots:[1],includeExisting:true})
 const run='base-'+p.plan_id
 ai.configure({...config,protocol:'responses',batchSize:10,cap:100,auto:false})
 const plan=ai.manual({id:run,count:1000},true)
 assert.deepEqual(plan,{count:1000,calls:100})
 assert.equal(ai.status().used,0)
 ai.manual({id:run,count:1000,maxCalls:plan.calls,confirm:true})
 await idle(ai)
 assert.equal(calls.length,100)
 assert.equal(new Set(calls).size,50)
 assert.equal(ai.status().submitted,1000)
 assert.equal(ai.status().judged,1000)
 assert.equal(ai.status().tokens,30000)
 assert.equal(ai.status().available,0)
 assert.equal(ai.report(run).counts.pending,0)
})

test('升级旧版的设置和当天用量时保留单条请求模式及计数',async t=>{
 const store=openStore(':memory:')
 store.db.exec(`
 CREATE TABLE ai_config(id INTEGER PRIMARY KEY,url TEXT,model TEXT,cap INTEGER,protocol TEXT);
 INSERT INTO ai_config VALUES(1,'https://example.invalid/v1','fake',100,'chat');
 CREATE TABLE ai_attempts(id INTEGER PRIMARY KEY,review_id INTEGER,model TEXT,day TEXT,at TEXT,state TEXT,error TEXT);
 INSERT INTO ai_attempts VALUES(1,1,'fake',date('now','+8 hours'),'','done',NULL);
 INSERT INTO ai_attempts VALUES(2,NULL,'fake',date('now','+8 hours'),'','failed',NULL);`)
 const ai=analysis(store,inspections(store,null))
 t.after(async()=>{await ai.close();store.close()})
 const s=ai.status()
 assert.deepEqual([s.cap,s.used,s.batchSize,s.testCalls,s.submitted,s.judged,s.failed,s.tokens],[100,2,1,1,1,1,1,null])
 assert.equal(s.auto,false)
})
