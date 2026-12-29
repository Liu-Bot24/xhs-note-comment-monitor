import {createHash,randomUUID} from 'node:crypto'
import {Problem} from './store.mjs'

const quarter=900000, day=96*quarter
const midnight=date=>Math.floor((date.getTime()+8*3600000)/day)*day-8*3600000
function windows(slots,base){
  const ranges=[]
  for(const i of slots){
    const start=base+i*quarter
    if(ranges.at(-1)?.end===start)ranges.at(-1).end+=quarter
    else ranges.push({start,end:start+quarter})
  }
  return ranges
}
export function nextTime(p,date,includeCurrent=false){
  const now=date.getTime()
  const ranges=windows(p.slots,midnight(date))
  const range=ranges.find(w=>includeCurrent?w.end>now:w.start>now)
  return new Date(range?.start??ranges[0].start+day).toISOString()
}

function fingerprint(c){
  const images=JSON.parse(c.details).images??[]
  // Signed URL rotation and like counts do not change the text being evaluated.
  const keys=images.map(i=>i.fileId||i.url?.split('?')[0]||null)
  return createHash('sha256').update(JSON.stringify([c.content,c.root_id,c.parent_id,c.deleted,keys])).digest('hex')
}

export function inspections(store,queue,clock=()=>new Date(),{catchUp=false}={}){
  const {sql,transaction}=store
  if(catchUp)store.db.exec(`CREATE TABLE IF NOT EXISTS patrol_gaps(
    plan_id TEXT PRIMARY KEY REFERENCES plans,missed_at TEXT NOT NULL,noticed_at TEXT NOT NULL,
    catchup_task TEXT REFERENCES tasks
  ) STRICT;`)
  const now=()=>clock().toISOString()
  function grouped(rows){
    const notes=new Map()
    for(const i of rows){
      const existing=notes.get(i.note_id)
      const projects=existing?.projects??[]
      if(!projects.some(p=>p.project_id===i.project_id))projects.push({project_id:i.project_id,name:i.project})
      if(!existing||existing.capture_id<i.capture_id)notes.set(i.note_id,{...i,projects})
    }
    return [...notes.values()]
  }
  function sources(projects){
    return projects.flatMap(p=>store.projectNotes(p.project_id).map(i=>({...i,project_id:p.project_id,project:p.name})))
  }
  function plan(id){
    const p=sql(`SELECT p.*,
      (SELECT task_id FROM runs WHERE plan_id=p.plan_id AND finished_at IS NULL) AS active,
      (SELECT count(*) FROM reviews WHERE plan_id=p.plan_id AND decision IS NULL) AS pending,
      (SELECT count(*) FROM reviews WHERE plan_id=p.plan_id AND decision='flag') AS flagged
      FROM plans p WHERE plan_id=?`).get(id)
    if(!p)throw new Problem('巡查计划不存在',404)
    p.slots=JSON.parse(p.slots)
    p.projects=sql('SELECT p.project_id,p.name FROM plan_projects m JOIN projects p USING(project_id) WHERE plan_id=? ORDER BY m.rowid').all(id)
    p.projectIds=p.projects.map(j=>j.project_id)
    p.project=p.projects.map(j=>j.name).join('、')
    if(catchUp)p.gap=sql('SELECT missed_at,noticed_at,catchup_task FROM patrol_gaps WHERE plan_id=?').get(id)??null
    const selected=p.whole?sources(p.projects):sql(`SELECT s.item_id,n.note_id,n.title,n.capture_id,p.project_id,j.name AS project
      FROM scope_sources s JOIN latest n USING(item_id) JOIN project_tasks p USING(task_id)
      JOIN projects j USING(project_id) WHERE plan_id=? ORDER BY s.item_id`).all(id)
    p.items=grouped(selected)
    return p
  }

  function compare(id,note,baseline=false){
    let changes=0
    const at=now()
    const seen=sql('SELECT * FROM seen WHERE plan_id=? AND note_id=? AND comment_id=?')
    const update=sql(`INSERT INTO seen VALUES(?,?,?,?,?) ON CONFLICT(plan_id,note_id,comment_id)
      DO UPDATE SET fingerprint=excluded.fingerprint,capture_id=excluded.capture_id`)
    for(const c of sql('SELECT * FROM comments WHERE capture_id=? ORDER BY ordinal').iterate(note.capture_id)){
      const before=seen.get(id,note.note_id,c.comment_id)
      const hash=fingerprint(c)
      if(before?.fingerprint===hash)continue
      update.run(id,note.note_id,c.comment_id,hash,note.capture_id)
      if(baseline)continue
      const kind=c.deleted?'deleted':before?'edited':'new'
      sql(`INSERT INTO reviews(plan_id,capture_id,comment_id,change,previous_capture,created_at)
        VALUES(?,?,?,?,?,?)`).run(id,note.capture_id,c.comment_id,kind,before?.capture_id??null,at)
      changes++
    }
    return changes
  }
  function create(data){
    const projectIds=data.projectIds??[data.projectId??'default']
    if(!Array.isArray(projectIds)||!projectIds.length||projectIds.some(id=>typeof id!=='string')||
        new Set(projectIds).size!==projectIds.length)throw new Problem('请选择至少一个项目且不要重复')
    const projects=projectIds.map(store.project)
    const owner=typeof data.owner==='string'?data.owner.trim():''
    if(owner.length>60)throw new Problem('预约人最多 60 字')
    const prompt=typeof data.prompt==='string'?data.prompt.trim():''
    if(!prompt||prompt.length>12000)throw new Problem('请填写判断标准，最多 12000 字')
    const ids=data.itemIds
    const all=sources(projects)
    if(!all.length)throw new Problem('请先添加已采集的笔记')
    if(ids!=null&&(!Array.isArray(ids)||!ids.length||!ids.every(Number.isSafeInteger)))throw new Problem('请选择巡查范围')
    const selected=ids?all.filter(i=>ids.includes(i.item_id)):all
    if(ids&&(selected.length!==ids.length||projects.some(p=>!selected.some(i=>i.project_id===p.project_id))))throw new Problem('请选择同一巡查范围内的笔记，每个项目至少选择一篇')
    if(!Array.isArray(data.slots)||!data.slots.length||!data.slots.every(x=>Number.isInteger(x)&&x>=0&&x<96))
      throw new Problem('请选择有效时间')
    const slots=[...new Set(data.slots)].sort((a,b)=>a-b)
    const id=randomUUID()
    return transaction(()=>{
      sql('INSERT INTO plans(plan_id,project_id,owner,whole,prompt,slots,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(id,projectIds[0],owner,Number(!ids),prompt,JSON.stringify(slots),now())
      for(const projectId of projectIds)sql('INSERT INTO plan_projects VALUES(?,?)').run(id,projectId)
      for(const i of selected)sql('INSERT INTO scope_sources VALUES(?,?)').run(id,i.item_id)
      for(const i of grouped(selected)){
        sql('INSERT INTO scope VALUES(?,?,?)').run(id,i.item_id,i.note_id)
        compare(id,i,data.includeExisting!==true)
      }
      return data.enabled===true?reserve(id,true):plan(id)
    })
  }
  function reserve(id,enabled){
    const p=plan(id)
    if(typeof enabled!=='boolean')throw new Problem('请指定是否启用')
    if(Boolean(p.enabled)===enabled)return p
    if(enabled){
      for(const slot of p.slots){
        const result=sql('INSERT OR IGNORE INTO reservations VALUES(?,?)').run(slot,id)
        if(!result.changes)throw new Problem('所选时段已被其他巡查计划占用，请重新选择',409)
      }
    }else{
      sql('DELETE FROM reservations WHERE plan_id=?').run(id)
      if(catchUp)sql('DELETE FROM patrol_gaps WHERE plan_id=? AND catchup_task IS NULL').run(id)
      sql("UPDATE runs SET deadline=? WHERE plan_id=? AND finished_at IS NULL AND deadline IS NOT NULL").run(now(),id)
    }
    sql('UPDATE plans SET enabled=?,next_at=? WHERE plan_id=?').run(Number(enabled),enabled?nextTime(p,clock(),true):null,id)
    return plan(id)
  }
  function enable(id,enabled){return transaction(()=>reserve(id,enabled))}
  function run(id,deadline=null){
    const p=plan(id)
    if(p.active)throw new Problem('本轮正在执行，未重复提交',409)
    if(!deadline){
      const current=Math.floor((clock().getTime()-midnight(clock()))/quarter)
      const occupied=sql('SELECT plan_id FROM reservations WHERE slot=?').get(current)
      if(occupied)throw new Problem('当前时段已预约，请稍后巡查',409)
    }
    const index=p.items.findIndex(x=>x.note_id===p.resume_note)
    if(index>0)p.items.push(...p.items.splice(0,index))
    const task=randomUUID(),at=now()
    transaction(()=>{
      sql("INSERT INTO tasks VALUES(?,?,'inspection',0,0)").run(task,at)
      sql('INSERT INTO project_tasks VALUES(?,?)').run(task,p.project_id)
      sql('INSERT INTO runs(task_id,plan_id,started_at,deadline) VALUES(?,?,?,?)').run(task,id,at,deadline)
      for(const [index,i] of p.items.entries()){
        const inserted=sql(`INSERT INTO items(task_id,ordinal,share_url,expected_id,state,updated_at)
          SELECT ?,?,share_url,?,'queued',? FROM items WHERE item_id=?`).run(task,index+1,i.note_id,at,i.item_id)
        store.entries?.inherit(inserted.lastInsertRowid,i.item_id)
        for(const project of i.projects)sql('INSERT INTO run_item_projects VALUES(?,?)').run(inserted.lastInsertRowid,project.project_id)
      }
      if(p.enabled&&deadline)sql('UPDATE plans SET next_at=? WHERE plan_id=?').run(nextTime(p,clock()),id)
      if(catchUp&&p.gap&&!p.gap.catchup_task){
        sql('UPDATE patrol_gaps SET catchup_task=? WHERE plan_id=?').run(task,id)
        store.event('catchup_started',task)
      }
    })
    queue.submit()
    return task
  }
  function tick(){
    for(const r of sql('SELECT * FROM runs WHERE finished_at IS NULL').all()){
      if(r.deadline&&r.deadline<=now()){
        sql("UPDATE items SET state='deferred',reason='slot_end',updated_at=? WHERE task_id=? AND state IN ('queued','waiting_login')").run(now(),r.task_id)
      }
      const task=store.task(r.task_id)
      if(!['ok','partial','failed'].includes(task.state))continue
      transaction(()=>{
        let changes=0
        for(const i of task.items)if(i.capture_id)changes+=compare(r.plan_id,i)
        sql('UPDATE runs SET finished_at=?,changes=? WHERE task_id=?').run(now(),changes,r.task_id)
        if(changes)store.event('reviews_ready',r.task_id)
        if(r.deadline){
          const left=task.items.find(i=>i.state==='deferred')
          sql('UPDATE plans SET resume_note=? WHERE plan_id=?').run(left?.expected_id??null,r.plan_id)
        }
      })
    }
    if(queue.status().paused)return
    for(const p of sql('SELECT plan_id,next_at FROM plans WHERE enabled=1 AND next_at<=?').all(now())){
      const current=plan(p.plan_id)
      if(current.active)continue
      const time=clock()
      const window=windows(current.slots,midnight(time)).find(w=>w.start<=time&&time<w.end)
      if(catchUp&&(!window||new Date(p.next_at).getTime()<window.start)){
        sql(`INSERT INTO patrol_gaps VALUES(?,?,?,NULL) ON CONFLICT(plan_id) DO UPDATE SET
          missed_at=excluded.missed_at,noticed_at=excluded.noticed_at,catchup_task=NULL WHERE catchup_task IS NOT NULL`)
          .run(p.plan_id,p.next_at,now())
      }
      if(window)run(p.plan_id,new Date(window.end).toISOString())
      else sql('UPDATE plans SET next_at=? WHERE plan_id=?').run(nextTime(current,time),p.plan_id)
    }
    if(catchUp)fillGap()
  }
  function fillGap(){
    if(sql('SELECT 1 FROM runs WHERE finished_at IS NULL').get())return
    const missed=sql(`SELECT g.plan_id FROM patrol_gaps g JOIN plans p USING(plan_id)
      WHERE p.enabled=1 AND g.catchup_task IS NULL ORDER BY g.missed_at,g.plan_id LIMIT 1`).get()
    if(!missed)return
    const time=clock(),start=midnight(time),slot=Math.floor((time.getTime()-start)/quarter)
    const reserved=sql('SELECT slot FROM reservations WHERE slot>=? ORDER BY slot LIMIT 1').get(slot)
    if(reserved?.slot===slot)return
    // Coalesce any number of missed windows into a single read of current data.
    run(missed.plan_id,new Date(start+(reserved?.slot??96)*quarter).toISOString())
  }
  function reviewProjects(row){
    const projects=sql(`SELECT DISTINCT p.project_id,p.name FROM notes n
      JOIN items i USING(item_id)
      JOIN item_projects ip ON ip.item_id=i.item_id
      JOIN projects p ON p.project_id=ip.project_id
      WHERE n.capture_id=? AND EXISTS (SELECT 1 FROM runs WHERE task_id=i.task_id)
      UNION SELECT DISTINCT p.project_id,p.name FROM scope_sources s JOIN latest l ON s.item_id=l.item_id
      JOIN project_tasks pt ON pt.task_id=l.task_id JOIN projects p ON p.project_id=pt.project_id
      WHERE s.plan_id=? AND l.note_id=? AND NOT EXISTS (SELECT 1 FROM notes n JOIN items i USING(item_id)
        JOIN runs r USING(task_id) WHERE n.capture_id=?)`).all(row.capture_id,row.plan_id,row.note_id,row.capture_id)
    return {...row,project_id:projects[0]?.project_id??row.project_id,projects,project_ids:projects.map(p=>p.project_id)}
  }
  function reviews(filter='pending',after=0,limit=50){
    if(!['pending','pass','flag','uncertain'].includes(filter)||!Number.isSafeInteger(after)||after<0)
      throw new Problem('筛选参数无效')
    return sql(`SELECT r.*,p.project_id,p.prompt,i.task_id,n.note_id,n.title,n.body,n.author AS blogger,n.published_url,
      c.kind,c.root_id,c.parent_id,c.content,c.author,c.deleted,root.content AS root_content,
      parent.content AS parent_content,old.content AS previous_content,
      (SELECT json_group_array(image_id) FROM images a WHERE a.capture_id=c.capture_id AND a.comment_id=c.comment_id) AS images
      FROM reviews r JOIN plans p USING(plan_id)
      JOIN comments c ON c.capture_id=r.capture_id AND c.comment_id=r.comment_id
      JOIN notes n ON n.capture_id=c.capture_id JOIN items i ON i.item_id=n.item_id
      JOIN comments root ON root.capture_id=c.capture_id AND root.comment_id=c.root_id
      LEFT JOIN comments parent ON parent.capture_id=c.capture_id AND parent.comment_id=c.parent_id
      LEFT JOIN comments old ON old.capture_id=r.previous_capture AND old.comment_id=c.comment_id
      WHERE coalesce(r.decision,'pending')=? AND r.review_id>? ORDER BY r.review_id LIMIT ?`).all(filter,after,limit)
      .map(row=>reviewProjects({...row,images:JSON.parse(row.images)}))
  }
  function decide(id,{decision,reason,evaluator},inTransaction=false){
    if(!['pass','flag','uncertain'].includes(decision)||typeof reason!=='string'||!reason.trim()||reason.length>4000||
      typeof evaluator!=='string'||!evaluator.trim()||evaluator.length>160)throw new Problem('请提供判断、依据和判断来源')
    const write=()=>{
      const saved=sql(`UPDATE reviews SET decision=?,reason=?,evaluator=?,decided_at=? WHERE review_id=? AND decision IS NULL`)
        .run(decision,reason,evaluator,now(),id)
      if(!saved.changes)throw new Problem('结果已存在或巡查记录无效',409)
      if(decision==='flag')sql('INSERT INTO alerts(review_id,created_at) VALUES(?,?)').run(id,now())
      return {review_id:id,decision}
    }
    return inTransaction?write():transaction(write)
  }
  return {create,plan,enable,run,tick,reviews,decide,reviewProjects,
    reservations:()=>sql(`SELECT slot,r.plan_id,p.project_id,p.owner,group_concat(j.name,'、') AS name
      FROM reservations r JOIN plans p USING(plan_id) JOIN plan_projects x USING(plan_id)
      JOIN projects j ON j.project_id=x.project_id GROUP BY slot ORDER BY slot`).all(),
    list:()=>sql('SELECT plan_id FROM plans ORDER BY rowid DESC').all().map(r=>plan(r.plan_id)),
    alerts(after){
      if(!Number.isSafeInteger(after)||after<0)throw new Problem('游标无效')
      return sql(`SELECT a.*,p.project_id,r.plan_id,r.capture_id,r.comment_id,r.reason,n.note_id,n.published_url,c.content
        FROM alerts a JOIN reviews r USING(review_id) JOIN plans p USING(plan_id) JOIN notes n ON n.capture_id=r.capture_id
        JOIN comments c ON c.capture_id=r.capture_id AND c.comment_id=r.comment_id
        WHERE a.alert_id>? ORDER BY a.alert_id LIMIT 100`).all(after).map(reviewProjects)
    }}
}
