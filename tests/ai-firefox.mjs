import assert from 'node:assert/strict'
import {openStore} from '../service/store.mjs'
import {launchSession} from '../service/session.mjs'
import {service} from '../service/server.mjs'
import {aiServer} from '../service/ai-server.mjs'
import {mkdirSync,mkdtempSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const useChrome=process.argv.includes('--chrome')
const out=useChrome?'output/desktop-build/ai':'output/playwright/ai'
mkdirSync(out,{recursive:true})
const file=join(mkdtempSync(join(tmpdir(),'xhs-local-demo-')),'fixture.sqlite')
const s=openStore(file)
const project=s.addProject('模拟项目 · 口感调研')
const id='e'.repeat(24),link='https://www.xiaohongshu.com/explore/'+id
s.create(link,false,'live',project.project_id)
const item=s.next()
s.save(item,{status:'ok',title:'模拟笔记 · 试吃',id,body:'这是模拟数据',comments:[
  {id:'root',author:'模拟用户甲',text:'上次挺嫩，这次全是筋。',replies:[
    {id:'reply',author:'模拟用户乙',text:'你是笨蛋吗？',replyTo:'root'}]}]})
s.mark(item,'ok')
let calls=0
const primary=service(s,{direct:true,launch:async()=>({storageState:async()=>({}),browser:()=>({close:async()=>{}})}),login:async()=>{}})
const base=await primary.listen()
const ai=aiServer(openStore(file,{attach:true}),{home:base,request:async(url,req)=>{
  calls++
  const input=JSON.parse(JSON.parse(req.body).messages[1].content)
  const verdict=text=>text.includes('笨蛋')?{category:'人身攻击',reason:'辱骂对方',evidence:'笨蛋',decision:'flag'}:
      {category:'正常',reason:'正常表述',decision:'pass',evidence:''}
  const data=input.comments?{results:input.comments.map(c=>({...verdict(c.目标评论),id:c.id})).reverse()}:verdict(input.目标评论)
  return Response.json({choices:[{message:{content:JSON.stringify(data)}}]})
}})
const report=await ai.listen()
const ctx=useChrome?await (await (await import('playwright-core')).chromium.launch({channel:'chrome',headless:true})).newContext():await launchSession()
const p=await ctx.newPage()
await p.route('**/*',r=>[base,new URL(report).origin].includes(new URL(r.request().url()).origin)?r.continue():r.abort())
p.setDefaultTimeout(6000)
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
p.on('dialog',d=>d.accept())
const loc=id=>p.locator('#'+id)
try{
 await p.goto(base)
 await loc('project').selectOption(project.project_id)
 await loc('schedule').click()
 await loc('plan').waitFor()
 assert.equal(await p.locator('#colorFields > div').count(),1)
 await loc('prompt').fill('标记直接辱骂其他用户的内容。')
 await loc('name-violet').fill('体验反馈')
 await loc('terms-violet').fill('全是筋\n排了一个小时')
 await p.getByText('＋ 添加色组').click()
 await loc('name-blue').fill('口感认可')
 await loc('terms-blue').fill('挺嫩')
 await p.getByRole('button',{name:'体验反馈'}).click()
 assert.equal(await loc('terms-violet').inputValue(),'全是筋\n排了一个小时')
 await loc('existing').check()
 await p.locator('#slots button').nth(36).click()
 await p.locator('#slots button').nth(37).click()
 await p.setViewportSize({width:1366,height:1060})
 await p.screenshot({path:out+'/rules.png'})
 await p.locator('button[value=draft]').click()
 await loc('patrol').waitFor()
 const plan=primary.patrol.list()[0]
 ai.ai.tick()
 assert.equal(calls,0)
 await p.goto(report+'?plan='+plan.plan_id)
 await p.getByText('关键词命中 1',{exact:true}).click()
 assert.equal(await p.locator('.entry mark').count(),2)
 assert.equal(await p.locator('.note a').getAttribute('href'),link)
 await p.locator('.entry a').click()
 await p.locator('.focusComment').waitFor()
 await loc('back').click()
 await loc('setup').click()
 await loc('url').fill('http://127.0.0.1:18900/v1')
 await loc('model').fill('模拟模型')
 await loc('batchSize').fill('10')
 await loc('cap').fill('100')
 assert.match(await loc('capacity').textContent(),/1,000/)
 await loc('test').click()
 await p.getByText(/测试成功/).waitFor()
 await p.screenshot({path:out+'/settings.png'})
 await loc('saveConfig').click()
 await loc('configSaved').waitFor()
 assert.equal(p.url(),base+'/')
 await p.waitForFunction(id=>document.getElementById('project').value===id,project.project_id)
 await p.goto(report)
 await loc('analyze').click()
 await loc('manualCount').fill('2')
 await loc('manualSubmit').click()
 await p.getByRole('button',{name:'确认送审'}).click()
 await p.getByText('模型命中 1',{exact:true}).waitFor({timeout:12000})
 assert.equal(calls,2)
 assert.equal(ai.ai.status().submitted,2)
 await p.getByText('模型命中 1',{exact:true}).click()
 await p.locator('.entry a').click()
 await p.locator('.focusComment.nested').waitFor()
 assert.match(await loc('detail').innerText(),/笨蛋/)
 await loc('back').click()
 await p.getByRole('button',{name:'标为误报'}).click()
 await p.getByText('已标误报').waitFor()
 await p.reload()
 await p.getByText('已标误报').waitFor()
 assert.equal((await p.locator('.entry').count()),2)
 assert.deepEqual(errors,[])
 console.log('OK: rule forms → two SQLite connections → colored hits → local model fixture → original note & reply links → persisted resolution')
}catch(e){
 console.log(errors,await p.locator('body').innerText().then(v=>v.slice(0,800)))
 throw e
}finally{await ctx.browser().close();await ai.close();await primary.close()}
