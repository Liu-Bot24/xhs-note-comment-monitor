import assert from 'node:assert/strict'
import {mkdir} from 'node:fs/promises'
import {service} from '../service/server.mjs'
import {openStore} from '../service/store.mjs'
import {launchSession} from '../service/session.mjs'
import {writeTables} from '../src/export.js'
import {identify} from '../src/sources.js'

const store=openStore(':memory:')
const selected=store.addProject('模拟项目甲')
const url=i=>'https://www.xiaohongshu.com/explore/'+i.repeat(24)
const output='output/playwright/service'
await mkdir(output,{recursive:true})
const seen=[]
const app=service(store,{direct:true,token:'fixture',launch:async()=>({browser:()=>({close:async()=>{},isConnected:()=>true}),storageState:async()=>({})}),
  login:async()=>{},read:async u=>{
    seen.push(u)
    return {status:'ok',id:identify(u).id,body:'样例',comments:[],title:'模拟笔记'}
  },
  request:async(uri,{body})=>{
    const {name,arguments:args}=JSON.parse(body).params
    let result
    if(name==='sheet.get_sheet_info')result={sheets:[{sheet_id:'first',sheet_name:'空表',row_count:0,col_count:0},{sheet_id:'ideas',sheet_name:'模拟投放清单',row_count:4,col_count:6}]}
    else{
      assert.equal(name,'sheet.get_cell_data')
      assert.equal(args.sheet_id,'ideas')
      result={cells:[
        {row:0,col:0,string_value:'负责人'},{row:0,col:2,string_value:'品牌组别'},{row:0,col:5,string_value:'已发布地址'},
        {row:1,col:2,string_value:'模拟项目乙'},{row:1,col:5,rich_string:[{text:'点击查看',link_url:url('d')}]},
        {row:2,col:5,string_value:url('e')},{row:3,col:5,string_value:url('f')}]}
    }
    return Response.json({result:{structuredContent:result}})
  }})
const base=await app.listen()
const ctx=await launchSession(),p=await ctx.newPage()
const errors=[]
p.on('pageerror',e=>errors.push(e.message))
await p.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort())
const get=id=>p.locator('#'+id)
const show=async id=>get(id).waitFor({state:'visible'})
p.setDefaultTimeout(6000)
const upload=buffer=>get('xlsx').setInputFiles({name:'笔记.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:Buffer.from(buffer)})
try{
  await p.goto(base)
  await show('upload')
  await get('project').selectOption(selected.project_id)
  const response=await fetch(base+'/api/import/template.xlsx')
  assert.equal(response.status,200)
  await upload(await response.arrayBuffer())
  await show('mapping')
  assert.equal(await get('linkColumn').inputValue(),'1')
  assert.equal(await get('projectColumn').inputValue(),'0')
  await get('closeImport').click()
  await upload(writeTables([{name:'笔记导入',header:['项目名称','笔记链接'],widths:[32,85],rows:()=>[
    ['模拟项目乙',url('a')],['',url('b')],['模拟项目乙',url('a')],['',url('a')],['','无效链接']
  ]}]))
  await show('mapping')
  await get('previewImport').click()
  await show('overview')
  assert.match(await get('summary').textContent(),/2 个项目 · 3 条有效链接 · 2 条使用当前项目 · 合并重复 1 条/)
  assert.ok(await get('commitImport').isDisabled())
  assert.equal(store.projects().length,2)
  await get('skipInvalid').check()
  for(const width of [1366,375]){
    await p.setViewportSize({width,height:900})
    assert.ok(await get('importDialog').evaluate(n=>n.scrollWidth<=n.clientWidth))
    await p.screenshot({path:output+'/excel-'+width+'.png'})
  }
  await get('commitImport').click()
  await show('receipt')
  assert.equal(store.projects().length,3)
  assert.equal(store.recent(selected.project_id)[0].items.length,2)
  assert.equal(store.recent().length,2)
  await p.setViewportSize({width:1366,height:900})
  await get('readDocs').click()
  await get('sheetUrl').fill('https://docs.qq.com/sheet/D'+Buffer.from('ABC12345').toString('base64url')+'?tab=ideas')
  await get('readSheets').click()
  await show('mapping')
  assert.equal(await get('sheetName').inputValue(),'ideas')
  await get('projectColumn').selectOption('2')
  await get('linkColumn').selectOption('5')
  await get('previewImport').click()
  await show('overview')
  assert.match(await get('summary').textContent(),/2 个项目 · 3 条有效链接 · 2 条使用当前项目/)
  assert.ok(await get('skipLabel').isHidden())
  await p.screenshot({path:output+'/tencent.png'})
  await get('commitImport').click()
  await get('importDialog').waitFor({state:'hidden'})
  assert.ok(seen.includes(url('d')))
  assert.equal(store.recent(selected.project_id)[0].source,'tencent')
  assert.equal(store.recent(selected.project_id)[0].items.length,2)
  assert.equal(store.recent().length,4)
  await p.waitForFunction(()=>document.querySelectorAll('#project option').length===3)
  await p.screenshot({path:output+'/red-home.png',fullPage:true})
  await get('schedule').click()
  await show('plan')
  await p.getByLabel('模拟项目乙',{exact:true}).check()
  await p.getByLabel('模拟项目甲',{exact:true}).check()
  await p.getByText('2 个项目 · 去重后 5 篇笔记').waitFor()
  await get('prompt').fill('模拟标准：标记明确提出投诉或退货的评论。')
  await get('owner').fill('模拟预约人')
  await p.locator('#slots button').nth(41).click()
  await p.locator('#slots button').nth(42).click()
  await p.locator('#slots button').nth(65).click()
  for(const width of [1366,2560,640,375]){
    await p.setViewportSize({width,height:900})
    assert.ok(await get('plan').evaluate(n=>n.scrollWidth<=n.clientWidth))
    if(width===1366||width===375)await p.screenshot({path:output+'/red-plan-'+width+'.png'})
  }
  await p.setViewportSize({width:1366,height:900})
  await p.locator('button[value="draft"]').click()
  await get('plan').waitFor({state:'hidden'})
  await show('patrol')
  assert.equal(store.sql('SELECT count(*) AS n FROM plan_projects').get().n,2)
  for(const proj of store.projects().filter(p=>p.project_id!=='default')){
    await get('project').selectOption(proj.project_id)
    await p.waitForFunction(()=>document.querySelector('.projectList')?.textContent.includes('模拟项目甲'))
  }
  assert.deepEqual(errors,[])
  console.log('Verified template, Excel upload, default project, duplicate, invalid row, rich link, Tencent mapping and four tasks.')
}catch(e){
  console.log(errors,await get('importMessage').textContent(),await get('warning').textContent())
  throw e
}finally{
  await ctx.browser().close()
  await app.close()
}
