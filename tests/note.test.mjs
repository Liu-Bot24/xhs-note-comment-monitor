import test from 'node:test'
import assert from 'node:assert/strict'
import {threads,readNote} from '../note.mjs'

const id='a'.repeat(24)
const url='https://edith.xiaohongshu.com/api/sns/web/v2/comment/page?note_id='+id
const sub=url.replace('/comment/page','/comment/sub/page')+'&root_comment_id=a'
const reply={id:'b',note_id:id,target_comment:{id:'a'},content:'回复'}
const root={id:'a',note_id:id,sub_comment_count:'2',sub_comments:[reply],sub_comment_has_more:true}
const page=(comments,has_more=false)=>({success:true,data:{comments,has_more}})

test('拒绝无关域名及多篇输入',async()=>{
  for(const input of ['https://example.org','https://xhslink.com/o/abc https://xhslink.com/o/def']){
    assert.equal((await readNote(input)).status,'invalid_link')
  }
})
test('翻页和楼中楼去重，保留回复对象',()=>{
  const t=threads(id)
  t.ingest(url,page([root],true))
  assert.equal(t.done,false)
  t.ingest(url,page([]))
  assert.equal(t.done,false)
  t.ingest(sub,page([reply,{...reply,id:'c',target_comment:{id:'b'}}]))
  assert.equal(t.done,true)
  assert.deepEqual(t.rows()[0].replies.map(r=>[r.id,r.replyTo]),[['b','a'],['c','b']])
})
test('拒绝串篇及错误响应',()=>{
  const t=threads(id)
  t.ingest(url+'f',page([root]))
  t.ingest(url,page([{...root,note_id:'other'}]))
  t.ingest(url,{success:false})
  assert.deepEqual(t.rows(),[])
  assert.equal(t.done,false)
})
test('已确认无评论',()=>{
  const t=threads(id)
  t.ingest(url,page([]))
  assert.equal(t.done,true)
})
