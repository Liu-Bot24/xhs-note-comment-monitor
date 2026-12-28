// Isolated end-to-end check: real dedicated Firefox, local pages and intercepted platform responses.
import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {service} from '../service/server.mjs'
import {openStore} from '../service/store.mjs'
import {launchSession} from '../service/session.mjs'

const id='a'.repeat(24)
const id2='b'.repeat(24)
const host='https://www.xiaohongshu.com'
const url=host+'/explore/'
const fixture='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const output='output/playwright/service'
await mkdir(output,{recursive:true})
const browser=(await launchSession()).browser()
let loginPage
const store=openStore(':memory:')
const app=service(store,{clock:()=>new Date('2026-12-28T00:00:00Z'),launch:async state=>{
  const ctx=await browser.newContext({storageState:state,serviceWorkers:'block'})
  await ctx.route('**/*',async route=>{
    const request=route.request(),u=new URL(request.url())
    if(u.origin!==host)return route.abort()
    const noteId=u.pathname.split('/').at(-1)
    const html=body=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8>'+body})
    if(u.pathname==='/explore'){
      loginPage=request.frame().page()
      return html('<div class="login-container"><img width="128" height="128" class="qrcode-img" src="data:image/png;base64,'+fixture+'"></div>')
    }
    if([id,id2].includes(noteId)){
      const note={noteId,title:'模拟笔记 '+noteId[0],desc:'模拟正文',user:{nickname:'模拟博主',userId:'demo'},
        imageList:[{urlDefault:'https://image.xhscdn.com/demo'}],interactInfo:{commentCount:'2'}}
      const json=JSON.stringify({note:{noteDetailMap:{[noteId]:{note}}}})
      const path='/api/sns/web/v2/comment/page?note_id='+noteId
      return html('<div class="comments-container"><button onclick="fetch(\''+path.replace('comment/page','comment/sub/page')+'&root_comment_id=root\')">展开1条回复</button></div><script>window.__INITIAL_STATE__='+json+';fetch("'+path+'")</script>')
    }
    const reply=u.pathname.includes('/sub/page')
    const record={id:reply?'child':'root',content:reply?'模拟回复':'模拟评论',note_id:u.searchParams.get('note_id'),
      user_info:{nickname:'模拟用户'},target_comment:reply?{id:'root'}:null,sub_comment_has_more:true,sub_comment_count:1}
    return route.fulfill({json:{success:true,data:{comments:[record],has_more:false}}})
  })
  return ctx
},idleMs:60000})
const base=await app.listen()
const ui=await browser.newPage()
const errors=[]
ui.on('pageerror',e=>errors.push(e.message))
await ui.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort())
ui.setDefaultTimeout(12000)
try{
  await ui.goto(base)
  await ui.locator('#code').waitFor({state:'visible'})
  await ui.locator('#code').evaluate(e=>e.decode())
  await loginPage.evaluate(()=>{document.body.innerHTML='<a href="/user/profile/demo">我</a>'})
  await ui.getByText('小红书已登录').waitFor()
  await ui.locator('#newProject').click()
  await ui.locator('#projectName').fill('演示项目 · 模拟数据')
  await ui.locator('#projectForm').getByText('新建项目').click()
  await ui.waitForFunction(()=>document.querySelector('#project').value!=='default')
  await ui.locator('#links').fill(url+id+'\n'+url+id2)
  await ui.locator('#images').uncheck()
  await ui.getByRole('button',{name:'开始采集',exact:true}).click()
  await ui.getByText('采集完成 · 2 篇').waitFor()
  const t=store.recent()[0]
  for(const i of t.items){
    const note=store.detail(i.capture_id)
    assert.equal(note.comments[0].replies[0].parent_id,'root')
    assert.equal(note.author,'模拟博主')
    assert.equal(note.images.length,1)
  }
  if(!await ui.locator('#tasks details').evaluate(el=>el.open))await ui.locator('#tasks summary').click()
  for(const width of [1366,2560,640,375]){
    await ui.setViewportSize({width,height:850})
    assert.ok(await ui.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await ui.screenshot({path:output+'/'+width+'.png',fullPage:true})
  }
  await ui.getByText('腾讯文档授权').first().click()
  await ui.locator('#bind').waitFor()
  await ui.locator('#cancel').click()
  await ui.setViewportSize({width:1366,height:850})
  await ui.locator('#schedule').click()
  await ui.locator('#prompt').fill('演示标准：标记明确提出退货、投诉的评论。')
  await ui.locator('#owner').fill('模拟预约人')
  const slots=ui.locator('#slots button')
  assert.equal(await slots.count(),96)
  for(const i of [36,37,38,60,61])await slots.nth(i).click()
  await ui.locator('[value="reserve"]').click()
  await ui.getByText('暂停并释放时段').waitFor()
  await ui.locator('#schedule').click()
  await ui.locator('#plan').waitFor()
  assert.equal(await ui.locator('#slots button:disabled').count(),5)
  for(const i of [48,49,50,51,74])await slots.nth(i).click()
  for(const width of [1366,375]){
    await ui.setViewportSize({width,height:850})
    assert.ok(await ui.locator('#plan').evaluate(e=>e.scrollWidth<=e.clientWidth))
    await ui.screenshot({path:output+'/plan-'+width+'.png'})
  }
  await ui.locator('#back').click()
  await ui.getByText('暂停并释放时段').click()
  await ui.getByText('启用巡查计划',{exact:true}).filter({visible:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log('OK: local QR, authenticated batch, expanded replies, ownership, responsive layout, export options')
} catch(e){
  console.log(store.recent(),app.queue.status(),errors)
  throw e
}finally{
  await app.close()
  await browser.close()
}
