import test from 'node:test'
import assert from 'node:assert/strict'
import {collectDirect,readDirect} from '../service/direct.mjs'
import {openStore} from '../service/store.mjs'
import {worker} from '../service/session.mjs'
import {setTimeout as wait} from 'node:timers/promises'

const id='a'.repeat(24)
const url=new URL('https://www.xiaohongshu.com/explore/'+id+'?xsec_token=fixture')
const ok=data=>({http:200,body:{code:0,success:true,data}})
const feed=count=>ok({items:[{id,note_card:{note_id:id,title:'测试',desc:'正文',interact_info:{comment_count:count}}}]})
const row=(k,extra={})=>({id:k,note_id:id,content:k,sub_comment_has_more:false,sub_comment_count:'0',...extra})

test('接口分页并保留回复的直接对象，绝不导出分享参数',async()=>{
  const calls=[]
  const r=await collectDirect(url,async(kind,args)=>{
    calls.push(kind)
    assert.equal(args.xsec_token,'fixture')
    if(kind==='note')return feed(5)
    if(kind==='comments'){
      if(args.cursor==='next')return ok({comments:[row('b')],has_more:false})
      return ok({comments:[row('a',{sub_comment_count:'3',sub_comment_cursor:'one',
        sub_comment_has_more:true,sub_comments:[row('r1',{target_comment:{id:'a'}})]})],has_more:true,cursor:'next'})
    }
    assert.equal(args.root_comment_id,'a')
    return args.cursor==='one'?ok({comments:[row('r2',{target_comment:{id:'r1'}})],has_more:true,cursor:'two'}):
      ok({comments:[row('r3')],has_more:false})
  })
  assert.equal(r.status,'ok')
  assert.equal(r.comments[0].replies[1].replyTo,'r1')
  assert.deepEqual(r.counts,{comments:2,replies:3})
  assert.deepEqual(calls,['note','comments','comments','replies','replies'])
  assert.doesNotMatch(JSON.stringify(r),/fixture/)
})
test('短链只读 Location，拦截站外目标和错误 ID，不打开页面',async()=>{
  const session={request:{get:async(u,opts)=>{
    assert.equal(opts.maxRedirects,0)
    return {status:()=>302,headers:()=>({location:'https://other.invalid/x'}),dispose:async()=>{}}
  }}}
  assert.equal((await readDirect('https://xhslink.com/o/share',{session})).status,'unresolved_link')
  assert.equal((await readDirect(url.href,{session,expectedId:'wrong'})).status,'id_mismatch')
})
test('401、406、缺页、总数不符和重复游标均不算完整',async()=>{
  for(const [http,status] of [[401,'login_required'],[406,'blocked'],[429,'blocked']]){
    const r=await collectDirect(url,async()=>({http,body:{success:false,code:-1}}))
    assert.equal(r.status,status)
    assert.equal(r.metrics.http,http)
  }
  for(const [data,reason] of [[{comments:[],has_more:true},'cursor_missing'],
    [{comments:[],has_more:true,cursor:'x'},'cursor_repeated'],
    [{comments:[],has_more:false},'count_mismatch'],
    [{comments:[row('a',{note_id:'other'})],has_more:false},'id_mismatch']]){
    const r=await collectDirect(url,async kind=>kind==='note'?feed(1):ok(data))
    assert.equal(r.status,'partial')
    assert.equal(r.reason,reason)
  }
  const empty=await collectDirect(url,async kind=>kind==='note'?feed(0):ok({comments:[],has_more:false}))
  assert.equal(empty.status,'ok')
})
test('第一条被拒后保留诊断，队列停止，不会自动开网页重试',async t=>{
  const store=openStore(':memory:')
  let calls=0
  const q=worker(store,{direct:true,launch:async()=>({storageState:async()=>({}),browser:()=>({close:async()=>{}})}),
    login:async()=>{},read:async()=>{calls++;return collectDirect(url,async()=>({http:406,body:{success:false,code:-1}}))}})
  t.after(async()=>{await q.close();store.close()})
  const task=store.create([url.href,url.href.replace(id,'b'.repeat(24))],false)
  q.submit()
  for(let i=0;i<30&&q.status().busy;i++)await wait(10)
  assert.equal(q.status().paused,true)
  assert.equal(calls,1)
  const items=store.task(task).items
  assert.equal(items[0].request.http,406)
  assert.equal(items[1].state,'queued')
})
