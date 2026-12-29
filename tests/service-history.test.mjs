import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {copyFileSync,mkdtempSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {openStore} from '../service/store.mjs'
import {inspections} from '../service/inspection.mjs'
import {analysis} from '../service/ai.mjs'
import {tables,excel} from '../service/tables.mjs'
import {checkHistory} from '../service/comment-history.mjs'
import {workspace} from '../desktop/workspace.mjs'
import {importHistory} from '../desktop/history.mjs'
import {unzipSync} from 'fflate'

const id='a'.repeat(24),link='https://www.xiaohongshu.com/explore/'
const temp=()=>mkdtempSync(join(tmpdir(),'xhs-versions-'))
const count=(s,t)=>s.sql('SELECT count(*) n FROM '+t).get().n
const rule=JSON.stringify({version:'review-1',model:'模拟判断',groups:[{name:'检查',terms:['变化'],color:'blue'}]})
const sample=(n=1)=>Array.from({length:n},(_,k)=>({
  id:'r'+k,text:'主评论 '+k,author:'楼主',likes:1,reportedReplies:1,
  replies:[{id:'c'+k,text:'回复 '+k,replyTo:'r'+k,author:'回复者',likes:2}]}))
function record(s,rows,note=id,task=s.create(link+note,false),status='ok'){
  const item=s.task(task).items[0]
  const capture=s.save(item,{id:note,title:'模拟笔记',status,comments:rows})
  s.mark(item,status)
  return {task,capture}
}
function setup(s){
  const p=inspections(s,{submit(){},status:()=>({paused:false})},()=>new Date('2026-01-02T02:00:00Z'))
  const plan=p.create({prompt:rule,slots:[0],enabled:true})
  const run=(rows,status)=>{
    const task=p.run(plan.plan_id)
    const r=record(s,rows,id,task,status)
    p.tick()
    return r
  }
  return {run,p,plan}
}
test('一百条评论五轮检查仍只存一百条原文，编辑一条和新增旧楼回复只入两条并送审两条',async()=>{
  const s=openStore(':memory:')
  const rows=sample(50)
  const base=record(s,rows)
  const {run,p}=setup(s)
  const requests=[]
  const ai=analysis(s,p,{request:async(url,options)=>{
    const body=JSON.parse(JSON.parse(options.body).messages[1].content)
    requests.push(body.comments.map(c=>c.目标评论))
    const results=body.comments.map(r=>({id:r.id,decision:'pass',reason:'模拟',category:'普通'}))
    return Response.json({choices:[{message:{content:JSON.stringify({results})}}]})
  }})
  try{
    ai.configure({url:'https://example.invalid/v1',key:'',model:'fixture',batchSize:10,auto:true,confirm:true,cap:50,protocol:'chat'})
    for(let i=0;i<5;i++){
      const r=run(rows)
      assert.equal(s.task(r.task).changes,0)
      assert.equal(s.detail(r.capture).comments.length,50)
      assert.equal(count(s,'comments'),100)
      assert.equal(count(s,'comment_info'),100)
      assert.equal(count(s,'comment_members'),100)
      assert.equal(count(s,'comment_sets'),1)
      assert.equal(count(s,'reviews'),0)
      ai.tick()
      assert.equal(requests.length,0)
    }
    rows.reverse()
    rows[0].likes=123
    const sorted=run(rows)
    assert.equal(count(s,'comments'),100)
    assert.equal(count(s,'reviews'),0)
    assert.equal(s.detail(sorted.capture).comments[0].likes,123)
    assert.equal(s.detail(base.capture).comments[0].likes,1)
    rows.at(-1).replies.push({id:'extra',text:'旧楼变化',replyTo:'c0'})
    rows[2].text='主评论变化'
    const changed=run(rows)
    assert.equal(s.task(changed.task).changes,2)
    assert.equal(count(s,'comments'),102)
    const pending=p.reviews()
    assert.deepEqual(pending.map(x=>x.change),['edited','new'])
    assert.equal(pending[0].previous_content,'主评论 47')
    assert.equal(pending[1].parent_content,'回复 0')
    assert.equal(pending[1].root_content,'主评论 0')
    ai.tick()
    for(let i=0;i<100&&ai.status().busy;i++)await new Promise(done=>setTimeout(done,5))
    const report=ai.report('run-'+changed.task)
    assert.equal(report.counts.keyword,2)
    assert.equal(report.counts.pass,2)
    assert.equal(report.items[1].parent_content,'回复 0')
    assert.equal(ai.note(changed.capture).comments.at(-1).replies[1].parent_author,'回复者')
    const again=run(rows)
    ai.tick()
    assert.deepEqual(requests,[['主评论变化','旧楼变化']])
    assert.equal(count(s,'ai_keyword_scan'),2)
    assert.equal(ai.report('run-'+again.task).items.length,0)
    assert.equal(count(s,'comments'),102)
    assert.equal(s.sql('SELECT count(*) n FROM ai_comments WHERE task_id=?').get(again.task).n,101)
    assert.equal(s.detail(base.capture).comments[47].text,'主评论 47')
    assert.equal(s.detail(changed.capture).comments[2].text,'主评论变化')
    checkHistory(s.db)
  }finally{await ai.close();s.close()}
})

test('可复用配图与历史快照，签名更新不送审，缺页不删除，恢复旧文字不重复存储',()=>{
  const s=openStore(':memory:')
  try{
    const rows=sample()
    const image={fileId:'p',url:'https://a.xhscdn.com/x.jpg?expires=1'}
    rows[0].replies[0].images=[image]
    const base=record(s,rows)
    const {run,p}=setup(s)
    const repeat=run(rows)
    assert.equal(count(s,'images'),1)
    assert.equal(s.task(repeat.task).items[0].image_count,1)
    assert.equal(s.detail(repeat.capture).comments[0].replies[0].images[0].capture_id,repeat.capture)
    assert.deepEqual(tables(s,s.task(repeat.task)).map(table=>Array.from(table.rows()).length),[1,2,1])
    const book=unzipSync(excel(s,s.task(repeat.task)))
    const data=Object.values(book).map(v=>Buffer.from(v).toString()).join('')
    assert.ok(data.includes('回复 0')&&data.includes('主评论 0')&&data.includes('expires=1'))
    image.url='https://a.xhscdn.com/x.jpg?expires=2'
    const changed=run(rows)
    assert.equal(count(s,'comments'),2)
    assert.equal(count(s,'reviews'),0)
    assert.equal(s.detail(base.capture).comments[0].replies[0].images[0].url.endsWith('=1'),true)
    assert.equal(s.detail(changed.capture).comments[0].replies[0].images[0].url.endsWith('=2'),true)
    run([{...rows[0],replies:[]}],'partial')
    run(rows)
    assert.equal(count(s,'reviews'),0)
    rows[0].replies[0].deleted=true
    run(rows)
    assert.equal(p.reviews()[0].change,'deleted')
    rows[0].replies[0].deleted=false
    run(rows)
    assert.equal(count(s,'comments'),3)
    assert.equal(p.reviews()[1].change,'edited')
    rows[0].replies[0].replyTo='hidden'
    run(rows)
    assert.equal(count(s,'comments'),4)
    assert.equal(p.reviews().at(-1).parent_content,null)
    record(s,rows,'b'.repeat(24))
    assert.equal(count(s,'comments'),6)
    checkHistory(s.db)
  }finally{s.close()}
})

test('只读旧库导入和本机升级保留历史评论、重复轮次、图片、判断及关联',async()=>{
  const dir=temp(),file=join(dir,'notes.sqlite')
  const s=openStore(file)
  const rows=sample()
  rows[0].images=[{url:'https://a.xhscdn.com/fixture.jpg'}]
  const base=record(s,rows)
  const {run,p}=setup(s)
  const again=run(rows)
  rows[0].replies[0].text='变化'
  const last=run(rows)
  p.decide(1,{decision:'flag',evaluator:'test',reason:'检查'})
  // Materialize an old-format backup: per-capture data and foreign key users.
  s.db.exec(`PRAGMA user_version=1; PRAGMA foreign_keys=OFF;
    CREATE TABLE legacy AS SELECT capture_id,comment_id,ordinal,kind,root_id,parent_id,author_id,author,content,deleted,details FROM capture_comments;
    DROP VIEW capture_comments; DROP VIEW capture_images; DROP VIEW ai_comments; DROP VIEW authors;
    DROP TRIGGER validate_seen_comment; DROP TRIGGER validate_review_comment; DROP TRIGGER validate_comment_image;
    DROP TABLE reused_images; DROP TABLE capture_sets; DROP TABLE comment_members; DROP TABLE comment_sets;
    DROP TABLE comment_info; DROP TABLE comments;
    ALTER TABLE legacy RENAME TO comments;
    CREATE UNIQUE INDEX old_pk ON comments(capture_id,comment_id);`)
  s.close()
  const w=workspace(dir,{})
  try{
    const oldFile=join(dir,readdirSync(dir).find(f=>f.startsWith('before-upgrade-')))
    const old=new DatabaseSync(oldFile,{readOnly:true})
    assert.equal(old.prepare('SELECT count(*) n FROM comments').get().n,6)
    old.close()
    const damaged=temp(),broken=join(damaged,'notes.sqlite')
    copyFileSync(oldFile,broken)
    const changed=new DatabaseSync(broken)
    changed.exec('UPDATE notes SET root_count=root_count+1 WHERE capture_id=2')
    changed.close()
    assert.throws(()=>workspace(damaged,{}),/Incomplete historical snapshot/)
    const restored=new DatabaseSync(broken,{readOnly:true})
    assert.equal(restored.prepare('SELECT count(*) n FROM comments WHERE capture_id>0').get().n,6)
    assert.equal(restored.prepare('PRAGMA user_version').get().user_version,1)
    assert.equal(restored.prepare('SELECT count(*) n FROM reviews').get().n,1)
    assert.equal(restored.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='comment_sets'").get().n,0)
    restored.close()
    assert.equal(count(w.store,'comments'),3)
    assert.equal(count(w.store,'capture_comments'),6)
    assert.equal(w.store.detail(base.capture).comments[0].replies[0].text,'回复 0')
    assert.equal(w.store.detail(again.capture).comments[0].replies[0].text,'回复 0')
    assert.equal(w.store.detail(last.capture).comments[0].replies[0].text,'变化')
    assert.equal(inspections(w.store,null).alerts(0)[0].content,'变化')
    assert.equal(w.store.sql('PRAGMA foreign_keys').get().foreign_keys,1)
    assert.deepEqual(w.store.sql('PRAGMA foreign_key_check').all(),[])
    const fresh=workspace(temp(),{})
    try{
      const out=await importHistory(fresh,oldFile)
      assert.equal(out.comments,6)
      assert.equal(out.commentVersions,3)
      assert.equal(count(fresh.store,'comments'),3)
      assert.equal(inspections(fresh.store,null).reviews('flag')[0].previous_content,'回复 0')
    }finally{fresh.store.close()}
  }finally{w.store.close()}
  const reopened=workspace(dir,{})
  try{
    assert.equal(count(reopened.store,'comments'),3)
    assert.equal(readdirSync(dir).filter(f=>f.startsWith('before-upgrade-')).length,1)
    checkHistory(reopened.store.db)
  }finally{reopened.store.close()}
})
