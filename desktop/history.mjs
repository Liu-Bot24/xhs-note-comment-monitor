import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {Problem} from '../service/store.mjs'
import {historyWriter,checkHistory} from '../service/comment-history.mjs'

const required=['projects','tasks','project_tasks','items','notes','comments','image_files','images']
const normalized=['comments','comment_info','comment_sets','comment_members','capture_sets']
const optional=['events','writes','request_log','run_item_projects','plans','plan_projects','scope','scope_sources',
  'runs','seen','reviews','alerts','ai_attempts','ai_attempt_reviews','ai_keyword_scan','ai_output','entry_sources','entry_refs']
const counts=['projects','tasks','notes','comments','image_files','plans','reviews']

// Only transfer known data columns. Never attach user-supplied schema, triggers,
// model endpoints, browser state, login data or webhook configuration.
export async function importHistory(workspace,file){
  const {store,set}=workspace
  const {sql,transaction}=store
  if(sql('SELECT 1 FROM tasks LIMIT 1').get()||sql("SELECT 1 FROM projects WHERE project_id<>'default'").get())
    throw new Problem('请在尚未创建项目和任务的桌面库中导入历史数据。',409)
  let source,links
  try{
    source=new DatabaseSync(file,{readOnly:true,allowExtension:false})
    source.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    if(source.prepare('PRAGMA quick_check').get().quick_check!=='ok'||source.prepare('PRAGMA foreign_key_check').get())
      throw new Problem('备份完整性检查未通过，未导入。')
    const tables=new Set(source.prepare("SELECT name FROM pragma_table_list WHERE type='table' AND schema='main'").all().map(r=>r.name))
    if(required.some(t=>!tables.has(t)))throw new Problem('请选择本项目采集服务的 SQLite 备份。')
    const old=source.prepare('PRAGMA table_info(comments)').all().some(c=>c.name==='capture_id')
    if(!old&&normalized.some(t=>!tables.has(t)))throw new Problem('备份缺少评论关联，无法恢复原始轮次。')
    const summary={lockedLinks:0}
    if(tables.has('entry_sources')){
      const wrapped=tables.has('desktop_meta')?source.prepare("SELECT value FROM desktop_meta WHERE key='protectedKey'").get()?.value:null
      links=await workspace.sourceLinks(wrapped?JSON.parse(wrapped):null)
    }
    return transaction(()=>{
      if(sql('SELECT 1 FROM tasks LIMIT 1').get()||sql("SELECT 1 FROM projects WHERE project_id<>'default'").get())
        throw new Problem('工作台已有任务或项目，已取消迁移。',409)
      store.db.exec('PRAGMA defer_foreign_keys=ON')
      const list=[...required.slice(0,5),...(old?['comments']:normalized),'image_files','images','reused_images',...optional]
      for(const table of list){
        if(!tables.has(table))continue
        if(old&&table==='comments'){
          historyWriter(sql).legacy(source)
          continue
        }
        const cols=sql('PRAGMA table_info('+table+')').all().map(c=>c.name)
        const input=new Set(source.prepare('PRAGMA table_info('+table+')').all().map(c=>c.name))
        const names=cols.filter(k=>input.has(k))
        const insert=sql('INSERT INTO '+table+' ('+names.join()+') VALUES('+names.map(()=>'?').join()+')')
        for(const row of source.prepare('SELECT '+names.join()+' FROM '+table).iterate()){
          if(table==='projects'&&row.project_id==='default')continue
          if(table==='entry_sources'){
            try{row.sealed=links.rewrap(row.source_id,row.sealed)}
            catch{summary.lockedLinks++}
          }
          if(table==='image_files'&&createHash('sha256').update(row.bytes).digest('hex')!==row.sha256)
            throw new Problem('配图校验失败，未导入。')
          if(table==='plans'){row.enabled=0;row.next_at=null}
          if(table==='items'&&['queued','waiting_login','running'].includes(row.state)){
            row.state='blocked';row.reason='import_paused'
          }
          if(table==='ai_attempts'&&row.state==='working')row.state='interrupted'
          if(table==='writes'&&row.state==='writing')row.state='uncertain'
          if(table==='images'&&row.state==='pending')row.state='interrupted'
          if(table==='runs'&&!row.finished_at)row.deadline=null
          insert.run(...names.map(k=>row[k]))
        }
      }
      for(const table of counts){
        const query=table==='comments'?'SELECT count(*) n FROM capture_comments':'SELECT count(*) n FROM '+table
        const count=sql(query).get().n
        const sourceQuery=table!=='comments'?query:old?'SELECT count(*) n FROM comments':
          'SELECT count(*) n FROM capture_sets JOIN comment_members USING(set_id)'
        if(tables.has(table)&&count!==source.prepare(sourceQuery).get().n)throw new Problem('迁移数量不符，未导入。')
        summary[table]=count
      }
      checkHistory(store.db)
      summary.commentVersions=sql('SELECT count(*) n FROM comments').get().n
      const now=new Date().toISOString()
      sql('INSERT INTO desktop_sent SELECT review_id,? FROM reviews').run(now)
      set('noticeEvent',sql('SELECT coalesce(max(event_id),0) n FROM events').get().n)
      summary.held=sql("SELECT count(*) n FROM items WHERE state='blocked'").get().n
      set('history',{at:now,...summary})
      return summary
    })
  }catch(error){
    if(error instanceof Problem)throw error
    throw new Problem('无法读取此备份，请使用完整、兼容的 SQLite 备份文件。未覆盖本机数据。')
  }finally{links?.close();source?.close()}
}
