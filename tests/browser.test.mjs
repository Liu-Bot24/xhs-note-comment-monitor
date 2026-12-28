import {test,before,after} from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {collectNote,collectBatch,filterResults,discoverNotes} from '../src/index.js'
import {fixture,short,direct,site,note,id} from './pages.mjs'

let browser,ctx,page,requests
const fast={wait:ms=>page.waitForTimeout(Math.min(ms,30))}
before(async()=>{
  browser=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true,args:['--disable-background-networking']})
  ctx=await browser.newContext({offline:true,serviceWorkers:'block'})
  requests=await fixture(ctx,{resolve:u=>u.pathname.endsWith(id(7))?note(7,{gateOnScroll:true}):undefined})
  page=await ctx.newPage()
})
after(async()=>{await browser?.close()})
test('真实 DOM 读取正文、图片、时间、长 ID，展开回复与追加主评论',async()=>{
  await page.goto(direct(1)+'?from=sample')
  const r=await collectNote(page,{},fast)
  assert.equal(r.status,'complete',r.reason)
  assert.equal(r.note.body,'天气很好，出发！\n第二行 #周末 🌸')
  assert.equal(r.note.author,'小苔')
  assert.equal(r.note.time,'2026-12-20')
  assert.equal(r.note.location,'浙江')
  assert.equal(r.note.saves,346)
  assert.equal(r.note.likes,12000)
  assert.equal(r.note.images[0],'https://sns-webpic-qc.xhscdn.com/example/sample')
  assert.equal(r.comments.length,5)
  assert.equal(r.comments.find(x=>x.id===id(101)).authorReply,true)
  const sub=r.comments.find(x=>x.id===id(102))
  assert.equal(sub.depth,2);assert.equal(sub.parentId,id(101));assert.equal(sub.rootId,id(100))
  assert.equal(sub.location,'浙江');assert.equal(sub.replyTo,'小苔')
  assert.ok(!JSON.stringify(r).includes('from='))
  assert.equal(await page.locator('body').getAttribute('data-sent'),null)
})
test('只导出已加载内容，或只取主评论',async()=>{
  await page.goto(direct(1))
  const v=await collectNote(page,{loadMore:false},fast)
  assert.equal(v.status,'visible')
  assert.equal(v.comments.length,2)
  const r=await collectNote(page,{replies:false},fast)
  assert.equal(r.comments.length,2)
  assert.ok(r.comments.every(c=>c.depth===1))
})
test('评论数为零、删除、验证及加载中途提示登录',async()=>{
  for(const [i,s] of [[2,'empty'],[4,'blocked'],[5,'failed'],[6,'blocked']]){
    await page.goto(direct(i))
    const r=await collectNote(page,{},fast)
    assert.equal(r.status,s)
  }
  await page.goto(direct(7))
  const r=await collectNote(page,{},fast)
  assert.equal(r.status,'blocked')
  assert.ok(r.comments.length>=2)
})
test('列表、筛选和短链重定向，批量去重与异常记录',async()=>{
  await page.goto(site+'/search_result?keyword=demo')
  const res=await filterResults(page,{sort:'time',type:'image'},fast)
  assert.equal(res.state,'ready');assert.equal(await page.locator('button.active').count(),2)
  assert.equal((await discoverNotes(page,{},fast)).links.length,3)
  const got=await collectBatch(ctx,{mode:'links',links:[short,direct(1),direct(5)],content:'notes'})
  assert.equal(got.summary.notes,1)
  assert.equal(got.summary.duplicates,1)
  assert.equal(got.results[2].status,'failed')
  assert.equal(ctx.pages().length,1)
  assert(!JSON.stringify(got).includes('demo=hidden'))
})
