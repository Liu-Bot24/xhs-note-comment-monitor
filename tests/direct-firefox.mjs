// This test never loads a real note or uses a user account.
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'
import {launchSession} from '../service/session.mjs'
import {openStore} from '../service/store.mjs'
import {service} from '../service/server.mjs'

const origin='https://www.xiaohongshu.com', api='https://edith.xiaohongshu.com'
const img='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const ids=['a'.repeat(24),'b'.repeat(24)]
const documents=[],calls=[],urls=ids.map(id=>origin+'/explore/'+id)
const store=openStore(':memory:')
let page,ctx,pages=0
const app=service(store,{direct:true,idleMs:30000,launch:async()=>{
  ctx=await launchSession()
  const realRequest=ctx.request
  Object.defineProperty(ctx,'request',{value:{get:async (url,opts)=>{
    assert.equal(url,'https://xhslink.com/o/mock123')
    assert.equal(opts.maxRedirects,0)
    return {status:()=>302,headers:()=>({location:urls[0]}),dispose:async()=>{}}
  },dispose:()=>realRequest.dispose()}})
  ctx.on('page',p=>{page=p;pages++})
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url())
    if(req.resourceType()==='document')documents.push(u.href)
    if(u.href===origin+'/explore'){
      return route.fulfill({contentType:'text/html',body:'<meta charset=utf-8><div class="login-container"><img class="qrcode-img" width="128" height="128" src="data:image/png;base64,'+img+'"></div>'})
    }
    if(u.origin!==api)return route.abort()
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true',
      'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST, GET, OPTIONS'}
    if(req.method()==='OPTIONS')return route.fulfill({headers,status:204})
    const id=req.method()==='POST'?req.postDataJSON().source_note_id:u.searchParams.get('note_id')
    calls.push([id,u.pathname])
    const data=req.method()==='POST'?{items:[{id,note_card:{note_id:id,title:'模拟 '+id[0],desc:'正文',user:{nickname:'示例'},interact_info:{comment_count:'2'}}}]}:
      {comments:[{id:'root',note_id:id,content:'评论',sub_comment_count:'1',sub_comment_has_more:false,
        sub_comments:[{id:'sub',note_id:id,content:'回复',target_comment:{id:'root'}}]}],has_more:false}
    await route.fulfill({headers,json:{code:0,success:true,data}})
  })
  return ctx
}})
const base=await app.listen()
async function until(fn){
  for(let i=0;i<240;i++){if(fn())return;await wait(50)}
  throw Error('timeout '+JSON.stringify(app.queue.status()))
}
try{
  const res=await fetch(base+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({links:['https://xhslink.com/o/mock123',urls[1]],saveImages:false})})
  const t=await res.json()
  await until(()=>app.queue.status().hasCode)
  await page.evaluate(()=>{document.body.innerHTML='<a href="/user/profile/demo">我</a>'})
  await until(()=>!app.queue.status().busy)
  const job=await (await fetch(base+'/api/tasks/'+t.task_id+'/data')).json()
  assert.equal(job.state,'ok',JSON.stringify(job.items.map(x=>[x.state,x.reason,x.request])))
  assert.equal(job.items[0].request.shortHttp,302)
  assert.equal(pages,1)
  assert.deepEqual(documents,[origin+'/explore'])
  assert.equal(calls.length,4)
  for(const [i,item] of job.items.entries()){
    assert.equal(item.note.note_id,ids[i])
    assert.equal(item.note.comments[0].replies[0].parent_id,'root')
    assert.equal(item.request.index,i+1)
    assert.equal(item.request.detailPages,0)
    assert.equal(item.request.http,200)
  }
  const viewer=await ctx.browser().newPage()
  try{
    await viewer.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort())
    await viewer.goto(base)
    await viewer.locator('#directMode').waitFor({timeout:5000})
    await viewer.getByText(/本页面第 2 篇.*详情页 0 次/).waitFor({timeout:5000})
  }finally{await viewer.close()}
  assert.deepEqual(store.sql('PRAGMA foreign_key_check').all(),[])
  console.log('Fixture: one login, two notes, four data calls, '+pages+' page; only document: '+documents[0])
}finally{await app.close()}
