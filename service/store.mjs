import {DatabaseSync} from 'node:sqlite'
import {randomUUID,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {parseLinks,MAX_LINKS} from '../src/sources.js'
import {privateEntries} from './entries.mjs'
import {historyWriter,initializeHistory} from './comment-history.mjs'

const now=()=>new Date().toISOString()
export class Problem extends Error {
  constructor(message,status=400){super(message); this.status=status}
}

export function openStore(path,{attach=false,linkVault,onAttempt,backupMade=false}={}) {
  const db=new DatabaseSync(path)
  const statements=new Map()
  const sql=text=>{
    if(!statements.has(text))statements.set(text,db.prepare(text))
    return statements.get(text)
  }
  try{
    if(attach){
      db.exec('PRAGMA foreign_keys=ON;PRAGMA busy_timeout=3000;')
      if(!sql("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='capture_comments'").get())
        throw new Problem('请先启动新版采集服务，完成历史评论升级。')
    }
    else initializeHistory(db,sql,readFileSync(new URL('./schema.sql',import.meta.url),'utf8'),path,backupMade)
  }catch(error){db.close();throw error}
  const history=historyWriter(sql)
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value=action()
      db.exec('COMMIT')
      return value
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  const pendingLinks=new Map()
  const entriesVault=linkVault?privateEntries({db,sql},linkVault):null
  function recover(){
    db.exec("UPDATE items SET state='queued',reason='interrupted' WHERE state='running';"+
      "UPDATE writes SET state='uncertain',reason='interrupted' WHERE state='writing';"+
      "UPDATE images SET state='interrupted' WHERE state='pending'")
  }
  function project(id){
    const p=sql('SELECT * FROM projects WHERE project_id=?').get(id)
    if(!p)throw new Problem('项目不存在',404)
    return p
  }
  function addProject(value){
    const name=typeof value==='string'?value.trim():''
    if(!name||name.length>80)throw new Problem('请输入 1 至 80 字的项目名称')
    const id=randomUUID()
    if(!sql('INSERT OR IGNORE INTO projects VALUES(?,?,?)').run(id,name,now()).changes)throw new Problem('该项目已经存在',409)
    return project(id)
  }
  function projects(){
    return sql('SELECT * FROM projects ORDER BY rowid').all()
  }
  function projectNotes(id){
    project(id)
    return sql(`WITH ranked AS (
      SELECT n.item_id,n.note_id,n.title,n.task_id,n.author,n.capture_id,
             row_number() OVER(PARTITION BY n.note_id ORDER BY n.capture_id DESC) AS position
      FROM latest n JOIN project_tasks p USING(task_id) JOIN tasks t USING(task_id)
      WHERE p.project_id=? AND t.source<>'inspection')
      SELECT item_id,note_id,title,task_id,author,capture_id FROM ranked WHERE position=1 ORDER BY item_id`).all(id)
  }
  function assign(id,projectId){
    return transaction(()=>{
      const t=task(id)
      project(projectId)
      if(t.project_id!=='default'||projectId==='default'||t.source==='inspection'||
        !['ok','partial','failed'].includes(t.state))throw new Problem('只能归类已结束的未分组采集任务',409)
      if(sql('SELECT 1 FROM scope_sources JOIN items USING(item_id) WHERE task_id=?').get(id))
        throw new Problem('该任务已关联巡查，请保留原分组',409)
      sql('UPDATE project_tasks SET project_id=? WHERE task_id=?').run(projectId,id)
      return task(id)
    })
  }
  function insertTask(input,saveImages,source,projectId,entries,merged=0){
    project(projectId)
    if(!(typeof input==='string'||(Array.isArray(input)&&input.every(x=>typeof x==='string'))))
      throw new Problem('请输入笔记分享链接')
    const {links,invalid,duplicates}=parseLinks(input)
    if(invalid.length)throw new Problem('无法识别第 '+invalid.slice(0,10).join('、')+' 行链接')
    if(!links.length||links.length>MAX_LINKS)throw new Problem('每批可提交 1 至 '+MAX_LINKS+' 条链接')
    const task=randomUUID(),at=now()
    sql('INSERT INTO tasks VALUES(?,?,?,?,?)').run(task,at,source,Number(saveImages),duplicates+merged)
    sql('INSERT INTO project_tasks VALUES(?,?)').run(task,projectId)
    for(const [index,l] of links.entries()){
      const row=sql("INSERT INTO items(task_id,ordinal,share_url,expected_id,state,updated_at) VALUES (?,?,?,?,'queued',?)")
        .run(task,index+1,l.publicURL,l.id??null,at)
      if(l.publicURL!==l.url){
        if(entriesVault)entriesVault.save(row.lastInsertRowid,l.url)
        else entries.push([row.lastInsertRowid,l.url])
      }
    }
    return task
  }
  function create(input,saveImages=true,source='live',projectId='default'){
    const entries=[]
    const task=transaction(()=>insertTask(input,saveImages,source,projectId,entries))
    for(const [id,url] of entries)pendingLinks.set(id,url)
    return task
  }
  function importBatches(batches,saveImages,source){
    const entries=[]
    const tasks=transaction(()=>{
      const created=[]
      for(const group of batches){
        const id=group.projectId??addProject(group.name).project_id
        for(let i=0;i<group.links.length;i+=MAX_LINKS){
          const links=group.links.slice(i,i+MAX_LINKS)
          const task_id=insertTask(links,saveImages,source,id,entries,i===0?group.duplicates:0)
          created.push({project_id:id,project:group.name,task_id,count:links.length})
        }
      }
      return created
    })
    for(const [id,url] of entries)pendingLinks.set(id,url)
    return tasks
  }
  function recordRequest(item,metrics){
    sql('INSERT INTO request_log(item_id,at,metrics) VALUES(?,?,?)').run(item.item_id,now(),JSON.stringify(metrics))
  }
  function memberships(itemId){
    const projects=sql('SELECT p.project_id,p.name FROM item_projects m JOIN projects p USING(project_id) WHERE item_id=? ORDER BY p.rowid').all(itemId)
    return {projects,project_ids:projects.map(p=>p.project_id),project_id:projects[0]?.project_id,project:projects.map(p=>p.name).join('、')}
  }
  function task(id){
    const t=sql('SELECT t.*,p.project_id,j.name AS project FROM tasks t JOIN project_tasks p USING(task_id) JOIN projects j USING(project_id) WHERE task_id=?').get(id)
    if(!t)throw new Problem('任务不存在',404)
    if(t.source==='inspection'){
      const run=sql('SELECT changes,finished_at FROM runs WHERE task_id=?').get(id)
      if(run?.finished_at)t.changes=run.changes
    }
    const items=sql(`SELECT i.*,n.capture_id,n.note_id,n.published_url,n.title,n.author,n.reported_count,n.root_count,n.reply_count,
      ((SELECT count(*) FROM images WHERE capture_id=n.capture_id)+
       (SELECT count(*) FROM reused_images WHERE capture_id=n.capture_id)) AS image_count,
      ((SELECT count(*) FROM images WHERE capture_id=n.capture_id AND state='saved')+
       (SELECT count(*) FROM reused_images r JOIN images a USING(image_id) WHERE r.capture_id=n.capture_id AND a.state='saved')) AS saved_images
      FROM items i LEFT JOIN latest n ON n.item_id=i.item_id WHERE i.task_id=? ORDER BY i.ordinal`).all(id)
    const selected=sql('SELECT p.project_id,p.name FROM runs r JOIN plan_projects m USING(plan_id) JOIN projects p USING(project_id) WHERE r.task_id=? ORDER BY p.rowid').all(id)
    t.projects=selected.length?selected:[{project_id:t.project_id,name:t.project}]
    t.project_ids=t.projects.map(p=>p.project_id)
    t.project=t.projects.map(p=>p.name).join('、')
    for(const item of items){
      if(selected.length)Object.assign(item,memberships(item.item_id))
      const row=sql('SELECT metrics FROM request_log WHERE item_id=? ORDER BY request_id DESC LIMIT 1').get(item.item_id)
      if(row)item.request=JSON.parse(row.metrics)
    }
    const states=items.map(x=>x.state)
    const state=['waiting_login','blocked','running','queued'].find(s=>states.includes(s))??
      (states.every(s=>s==='ok')?'ok':items.some(i=>i.capture_id)?'partial':'failed')
    const write=sql('SELECT * FROM writes WHERE task_id=?').get(id)??null
    return {...t,state,items,write}
  }
  function next(at=now()){
    return sql(`SELECT i.*,t.save_images FROM items i JOIN tasks t USING(task_id)
      LEFT JOIN runs r ON r.task_id=t.task_id
      WHERE i.state='queued' AND (r.deadline IS NULL OR r.deadline>?)
      ORDER BY r.deadline IS NULL,r.deadline,i.item_id LIMIT 1`).get(at)
  }
  function mark(item,state,reason=null,time=now()) {
    function update(){
      sql("UPDATE items SET state=?,reason=?,updated_at=?,attempts=attempts+(?='running') WHERE item_id=?")
        .run(state,reason,time,state,item.item_id)
      if(state==='running')onAttempt?.(sql,item,time)
    }
    if(onAttempt&&state==='running')transaction(update)
    else update()
    if(!['running','waiting_login','blocked','queued'].includes(state))pendingLinks.delete(item.item_id)
  }
  function save(item,result,at=now()){
    const {id,status,reason,comments,...details}=result
    if(!/^[0-9a-f]{24}$/.test(id)||item.expected_id&&item.expected_id!==id)throw new Problem('id_mismatch')
    if(!Array.isArray(comments)||!['partial','ok'].includes(status))throw new Problem('invalid_capture')
    const rootCount=comments.length
    const replyCount=comments.reduce((n,x)=>n+(x.replies?.length??0),0)
    if(status==='ok'&&/^\d+$/.test(result.reportedCount)&&Number(result.reportedCount)!==rootCount+replyCount)
      throw new Problem('count_mismatch')
    return transaction(()=>{
      const capture=sql(`INSERT INTO notes(item_id,note_id,published_url,captured_at,status,reason,author_id,author,title,body,
        reported_count,root_count,reply_count,details) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          item.item_id,id,'https://www.xiaohongshu.com/explore/'+id,at,status,reason??null,
          result.authorId??null,result.author??null,result.title??'',result.body??'',result.reportedCount??null,
          rootCount,replyCount,JSON.stringify(details)).lastInsertRowid
      function pictures(pics,comment=null){
        for(const [index,p] of (pics??[]).entries()){
          const encoded=JSON.stringify(p)
          if(!item.save_images){
            const previous=sql(`SELECT a.image_id FROM images a JOIN notes n USING(capture_id)
              WHERE n.note_id=? AND a.comment_id IS ? AND a.ordinal=? AND a.url IS ? AND a.details=?
              AND a.state IN ('link','missing','saved') ORDER BY a.state='saved' DESC,a.image_id LIMIT 1`)
              .get(id,comment,index+1,p.url??null,encoded)
            if(previous){
              sql('INSERT INTO reused_images VALUES(?,?)').run(capture,previous.image_id)
              continue
            }
          }
          sql(`INSERT INTO images(capture_id,comment_id,ordinal,url,width,height,state,details) VALUES(?,?,?,?,?,?,?,?)`)
            .run(capture,comment,index+1,p.url??null,p.width??null,p.height??null,
              !p.url?'missing':item.save_images?'pending':'link',encoded)
        }
      }
      pictures(details.images)
      const rows=[]
      function put({replies,...c},root=null){
        if(!c.id)throw new Problem('missing_comment_id')
        rows.push({comment_id:c.id,ordinal:rows.length+1,kind:root?'reply':'comment',
          root_id:root??c.id,parent_id:root?c.replyTo??null:null,author_id:c.authorId??null,
          author:c.author??null,content:c.text??'',deleted:Number(c.deleted??(c.text==='原评论已删除')),details:c})
      }
      for(const c of comments){
        put(c)
        for(const r of c.replies??[])put(r,c.id)
      }
      history.save(capture,id,rows)
      for(const row of rows)pictures(row.details.images,row.comment_id)
      return capture
    })
  }
  function imageResult(id,{state,mime,bytes}){
    transaction(()=>{
      const hash=bytes?createHash('sha256').update(bytes).digest('hex'):null
      if(bytes)sql('INSERT OR IGNORE INTO image_files VALUES(?,?,?)').run(hash,mime,bytes)
      sql('UPDATE images SET state=?,sha256=? WHERE image_id=?').run(state,hash,id)
    })
  }
  function detail(capture){
    const note=sql(`SELECT n.*,i.share_url,i.task_id,p.project_id,j.name AS project FROM notes n JOIN items i USING(item_id) JOIN project_tasks p USING(task_id) JOIN projects j USING(project_id) WHERE capture_id=?`).get(capture)
    if(!note)throw new Problem('记录不存在',404)
    const {details,...fields}=note
    const pics=new Map()
    for(const {details,...p} of sql('SELECT * FROM capture_images WHERE capture_id=? ORDER BY ordinal,image_id').iterate(capture)){
      if(!pics.has(p.comment_id))pics.set(p.comment_id,[])
      pics.get(p.comment_id).push({...JSON.parse(details),...p,path:p.sha256?'/api/images/'+p.image_id:null})
    }
    const roots=new Map()
    for(const {details,fingerprint,version_id,...c} of sql('SELECT * FROM capture_comments WHERE capture_id=? ORDER BY ordinal').iterate(capture)){
      const row={...JSON.parse(details),...c,images:pics.get(c.comment_id)??[]}
      if(c.kind==='comment')roots.set(c.comment_id,{...row,replies:[]})
      else roots.get(c.root_id).replies.push(row)
    }
    return {...JSON.parse(details),...fields,...memberships(note.item_id),images:pics.get(null)??[],comments:[...roots.values()]}
  }
  function event(type,task=null){
    sql('INSERT INTO events(at,type,task_id) VALUES(?,?,?)').run(now(),type,task)
  }
  return {db,sql,task,create,importBatches,assign,recordRequest,projects,project,projectNotes,addProject,transaction,recover,detail,save,imageResult,next,mark,event,
    entries:entriesVault,
    link:item=>entriesVault?entriesVault.link(item):pendingLinks.get(item.item_id)??item.share_url,
    recent:(id=null)=>sql(`SELECT task_id FROM project_tasks WHERE ? IS NULL OR project_id=? OR task_id IN
        (SELECT r.task_id FROM runs r JOIN plan_projects m USING(plan_id) WHERE m.project_id=?)
        ORDER BY rowid DESC LIMIT 30`).all(id,id,id).map(r=>task(r.task_id)),
    close:()=>db.close()}
}
