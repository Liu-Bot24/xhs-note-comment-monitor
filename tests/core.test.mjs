import test from 'node:test'
import assert from 'node:assert/strict'
import {parseLinks,identify,plan,collectNote,discoverNotes,filterResults,toXlsx,toJSON,createRun,runQueue} from '../src/index.js'
import {unzipSync,strFromU8} from 'fflate'
import {site,id,direct,mobile,short} from './pages.mjs'
const instant={wait:async()=>{},loadingRounds:2,stallRounds:3}
const note={id:id(1),title:'=1+1',body:'正常的文字🌸 & <你好>',url:direct(1),commentCount:3}
const c=(n,depth=1)=>({id:id(n),author:'小树',body:'内容'+n,depth,rootId:depth===2?id(1):''})
const ready=(comments,extra={})=>({state:'ready',note,comments,more:0,...extra})

test('App 分享文字、长短链接、查询参数、ID 去重',()=>{
 const raw='来自 App 的标题\u200b '+short.replace(':','\\:')+' 。\n'+direct(1)+'\n'+mobile(1)+'?share=demo\n'+direct(2)
 const info=parseLinks(raw)
 assert.deepEqual(info.invalid,[])
 assert.equal(info.links.length,3)
 assert.equal(info.duplicates,1)
 assert.equal(info.links[1].line,2)
 assert(info.links[1].url.includes('?share=demo'))
 assert.equal(info.links[1].publicURL,direct(1))
 assert.equal(identify(site+'/search_result/'+id(1)).id,id(1))
 assert.equal(identify(site+'/user/profile/'+id(8)+'/'+id(3)).id,id(3))
})
test('来源校验阻止非小红书链接，200 条边界和错误行号',()=>{
 for(const x of ['file:///etc/passwd','http://user@www.xiaohongshu.com/explore/'+id(1),'https://www.xiaohongshu.com.invalid/explore/'+id(3),'https://xhslink.com:5555/abcd','https://localhost/a'])assert.equal(identify(x),null)
 const links=Array.from({length:200},(_,i)=>direct(i))
 assert.equal(plan({mode:'links',links}).links.length,200)
 assert.throws(()=>plan({mode:'links',links:[...links,direct(201)]}),/200/)
 assert.throws(()=>plan({mode:'links',links:[direct(1),'abc']}),/第 2 行/)
 assert.throws(()=>plan({mode:'links',links,limit:0}))
 assert.equal(plan({mode:'keyword',keyword:'春天 花市'}).listing.key,'春天 花市')
})
test('分页去重，楼中楼，实际限制',async()=>{
 let i=0
 const read=async({op})=>op==='more'?{state:'advanced'}:++i<2?ready([c(1)]):ready([c(1),c(2,2),c(3)],{end:true})
 const result=await collectNote(read,{},instant)
 assert.equal(result.status,'complete')
 assert.equal(result.comments.length,3)
 assert.equal((await collectNote(read,{limit:1},instant)).status,'limit')
 const roots=await collectNote(read,{replies:false},instant)
 assert.equal(roots.comments.length,2)
 assert.equal((await collectNote(read,{content:'notes'},instant)).comments.length,0)
})
test('不把验证页、未读全、无评论、页面切换算作完整',async()=>{
 const run=(v,ctl)=>collectNote(async()=>v,{},ctl||instant)
 assert.equal((await run({state:'blocked'})).status,'blocked')
 assert.equal((await run(ready([c(1)],{end:true}))).status,'partial')
 assert.equal((await run(ready([],{end:true,note:{...note,commentCount:0}}))).status,'empty')
 assert.equal((await run(ready([c(1)]),{...instant,expected:id(3)})).status,'failed')
 assert.equal((await run(ready([c(1)]))).status,'partial')
 assert.equal((await run(ready([]),{...instant,stopped:()=>true})).status,'stopped')
})
test('搜索列表去重，无法应用筛选时要求确认',async()=>{
 const r=await discoverNotes(async()=>({state:'list',hrefs:[direct(1),mobile(1),direct(2)],end:true}),{},instant)
 assert.equal(r.links.length,2)
 assert.equal((await filterResults(async()=>({state:'waiting'}),{type:'image'},instant)).state,'manual')
})
test('工作簿中的长 ID 和公式样文字安全，评论与笔记关联，JSON 精简内容',()=>{
 const data=[{status:'complete',note,comments:[c(1),c(2,2)]},{status:'failed',reason:'无权查看',comments:[]}]
 const files=unzipSync(toXlsx(data))
 const xml=i=>strFromU8(files['xl/worksheets/sheet'+i+'.xml'])
 assert.match(xml(1),/inlineStr".*?=1\+1/)
 assert.ok(!xml(1).includes('<f>'))
 assert.ok(xml(2).includes(id(1)))
 assert.ok(xml(3).includes('无权查看'))
 assert.equal(JSON.parse(toJSON(data,'comments')).results[0].note.body,undefined)
 assert.equal(JSON.parse(toJSON(data,'notes')).results[0].comments,undefined)
})
test('被限制后保留并可继续，不重复读已保存的上一条',async()=>{
 const run=createRun({mode:'links',links:[direct(1),direct(2)]})
 let gate=true
 const opened=[],records=[]
 const host={...instant,open:async e=>{opened.push(e.id);return async()=>e.id===id(2)&&gate?{state:'blocked',reason:'验证'}:ready([c(1),c(2),c(3)],{note:{...note,id:e.id}})},write:async(i,x)=>records[i]=x,read:i=>records[i]}
 const first=await runQueue(run,host)
 assert.equal(first.status,'blocked');assert.equal(first.notes,1)
 gate=false
 const next=await runQueue(run,host)
 assert.equal(next.status,'done');assert.equal(next.notes,2)
 assert.deepEqual(opened,[id(1),id(2),id(2)])
})
