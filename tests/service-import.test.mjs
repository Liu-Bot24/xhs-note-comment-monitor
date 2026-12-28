import test from 'node:test'
import assert from 'node:assert/strict'
import {openStore} from '../service/store.mjs'
import {prepare,commitImport,tencentRows,sheets} from '../service/imports.mjs'

const link=i=>'https://xhslink.com/o/test'+i
const format=(line,project,url)=>({line,project,link:url})
test('同项目去重，跨项目保留，空项目回退，非法行必须明确跳过',t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const p=s.addProject('预算组')
  const data={source:'excel',projectId:p.project_id,rows:[
    format(2,'',link(1)),format(3,' 预算组 ',link(1)),format(4,'新组',link(1)),format(5,'','错误'),
    format(6,'新组',''),format(7,'',' '),format(8,'','分享内容\n'+link(2)+' 复制到小红书'),
    format(9,'新组',link(2)+' '+link(3))
  ]}
  const {summary:r}=prepare(s,data)
  assert.deepEqual([r.valid,r.duplicates,r.defaults,r.blank],[3,1,2,1])
  assert.deepEqual(r.errors.map(x=>x.line),[5,6,9])
  assert.equal(s.projects().length,2)
  assert.equal(s.recent().length,0)
  assert.throws(()=>commitImport(s,{...data,confirm:true,saveImages:false}),/跳过/)
  const result=commitImport(s,{...data,confirm:true,saveImages:false,skipInvalid:true})
  assert.equal(result.tasks.length,2)
  assert.equal(s.recent(p.project_id)[0].items.length,2)
  assert.equal(s.recent(p.project_id)[0].duplicates,1)
  assert.equal(s.projects().length,3)
})
test('超过单批上限自动分批，跨项目事务失败完整回滚',t=>{
  const s=openStore(':memory:')
  t.after(()=>s.close())
  const rows=Array.from({length:201},(_,i)=>format(i+2,'',link(i)))
  const data={source:'tencent',projectId:'default',rows,confirm:true,saveImages:false}
  const r=commitImport(s,data)
  assert.deepEqual(r.tasks.map(t=>t.count),[200,1])
  assert.throws(()=>s.importBatches([{name:'模拟项目',links:[link(42)],duplicates:0},{name:'另一个',links:['not-a-link'],duplicates:0}],false,'excel'))
  assert.equal(s.projects().length,1)
  assert.equal(s.recent().length,2)
})
test('腾讯文档只读指定表，保留原行号和富文本链接，并拒绝无关域名',async()=>{
  const u='https://docs.qq.com/sheet/D'+Buffer.from('sample777').toString('base64url')+'?tab=tab2'
  let calls=0
  const call=async (name,args)=>{
    calls++
    if(name==='sheet.get_sheet_info')return {sheets:[{sheet_id:'tab1'},{sheet_id:'tab2',row_count:501,col_count:8}]}
    assert.equal(name,'sheet.get_cell_data')
    assert.equal(args.sheet_id,'tab2')
    return {cells:[{row:args.start_row,col:7,string_value:'',rich_string:[{text:'点击',link_url:link(args.start_row)}]}]}
  }
  await assert.rejects(sheets(u.replace('docs.qq.com','unrelated.invalid'),call))
  assert.equal(calls,0)
  assert.equal((await sheets(u,call)).selected,'tab2')
  const {rows}=await tencentRows(u,'tab2',call)
  assert.equal(rows[1].line,501)
  assert.equal(rows[1].cells[7].link,link(500))
  assert.equal(rows[1].cells[7].text,'点击')
})
