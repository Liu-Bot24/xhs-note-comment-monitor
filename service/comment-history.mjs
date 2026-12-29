import {createHash} from 'node:crypto'

const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')

// Keep the pre-upgrade fingerprint byte-for-byte compatible with existing plan baselines.
function fingerprint(row,info){
  const images=(info.images??[]).map(p=>p.fileId||p.url?.split('?')[0]||null)
  return digest([row.content,row.root_id,row.parent_id,row.deleted,images])
}

export function historyWriter(sql){
  const find=sql('SELECT version_id FROM comments WHERE note_id=? AND comment_id=? AND fingerprint=?')
  const add=sql(`INSERT INTO comments(note_id,comment_id,kind,root_id,parent_id,content,deleted,fingerprint)
    VALUES(?,?,?,?,?,?,?,?)`)
  const findInfo=sql('SELECT info_id FROM comment_info WHERE version_id=? AND digest=?')
  const addInfo=sql('INSERT INTO comment_info(version_id,author_id,author,details,digest) VALUES(?,?,?,?,?)')
  const findSet=sql('SELECT set_id FROM comment_sets WHERE note_id=? AND digest=?')
  const addSet=sql('INSERT INTO comment_sets(note_id,digest) VALUES(?,?)')
  const member=sql('INSERT INTO comment_members(set_id,comment_id,ordinal,root_id,info_id) VALUES(?,?,?,?,?)')
  const connect=sql('INSERT INTO capture_sets(capture_id,set_id) VALUES(?,?)')
  function save(capture,noteId,rows){
    const entries=[]
    let created=0
    for(const row of rows){
      const info=typeof row.details==='string'?JSON.parse(row.details):{...row.details}
      const key=fingerprint(row,info)
      let version=find.get(noteId,row.comment_id,key)?.version_id
      if(!version){
        version=add.run(noteId,row.comment_id,row.kind,row.root_id,row.parent_id,row.content,row.deleted,key).lastInsertRowid
        created++
      }
      // Changes to likes, tags, authors and signed URLs must not duplicate the text.
      delete info.text
      const meta=digest([row.author_id,row.author,info])
      const infoId=findInfo.get(version,meta)?.info_id??
        addInfo.run(version,row.author_id,row.author,JSON.stringify(info),meta).lastInsertRowid
      entries.push([row.comment_id,row.ordinal,row.root_id,infoId])
    }
    const key=digest(entries)
    let set=findSet.get(noteId,key)?.set_id
    if(!set){
      set=addSet.run(noteId,key).lastInsertRowid
      for(const entry of entries)member.run(set,...entry)
    }
    connect.run(capture,set)
    return created
  }
  function legacy(source,table='comments'){
    const read=source.prepare('SELECT * FROM '+table+' WHERE capture_id=? ORDER BY ordinal')
    for(const row of source.prepare('SELECT capture_id,note_id,root_count,reply_count FROM notes ORDER BY capture_id').iterate()){
      const entries=read.all(row.capture_id)
      if(entries.length!==row.root_count+row.reply_count||entries.filter(c=>c.kind==='comment').length!==row.root_count)
        throw Error('Incomplete historical snapshot')
      save(row.capture_id,row.note_id,entries)
    }
  }
  return {save,legacy}
}

// Use the same checks after a service upgrade and after copying a standalone backup.
export function checkHistory(db){
  const invalid=[
    `SELECT 1 FROM notes n LEFT JOIN capture_sets l USING(capture_id)
      LEFT JOIN comment_sets s USING(set_id) WHERE s.note_id IS NULL OR s.note_id<>n.note_id
      OR n.root_count+n.reply_count<>(SELECT count(*) FROM comment_members WHERE set_id=l.set_id) LIMIT 1`,
    `SELECT 1 FROM comment_members m JOIN comment_info i USING(info_id) JOIN comments c USING(version_id)
      JOIN comment_sets s USING(set_id) WHERE m.comment_id<>c.comment_id OR m.root_id<>c.root_id OR s.note_id<>c.note_id LIMIT 1`,
    `SELECT 1 FROM reviews a WHERE a.previous_capture IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM capture_sets s JOIN comment_members m USING(set_id)
      WHERE s.capture_id=a.previous_capture AND m.comment_id=a.comment_id) LIMIT 1`,
    ...['images','reviews','seen'].map(t=>`SELECT 1 FROM ${t} a WHERE a.comment_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM capture_sets s JOIN comment_members m USING(set_id)
      WHERE s.capture_id=a.capture_id AND m.comment_id=a.comment_id) LIMIT 1`),
    `SELECT 1 FROM reused_images r JOIN images i USING(image_id) JOIN notes n ON n.capture_id=r.capture_id
      JOIN notes o ON o.capture_id=i.capture_id WHERE n.note_id<>o.note_id OR (i.comment_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM capture_sets s JOIN comment_members m USING(set_id)
        WHERE s.capture_id=r.capture_id AND m.comment_id=i.comment_id)) LIMIT 1`,
    'PRAGMA foreign_key_check'
  ]
  for(const query of invalid)if(db.prepare(query).get())throw Error('Invalid comment history')
}

export function initializeHistory(db,sql,schema,path,backupMade){
  const legacy=sql('PRAGMA table_info(comments)').all().some(c=>c.name==='capture_id')
  if(!legacy){db.exec(schema);return}
  if(!backupMade&&path!==':memory:'){
    db.prepare('VACUUM INTO ?').run(path+'.before-comment-upgrade-'+Date.now()+'.sqlite')
  }
  db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=OFF; PRAGMA legacy_alter_table=ON; BEGIN IMMEDIATE')
  try{
    // Keep external references (alerts, model history, settings) pointed at their
    // original table names. All replacement tables are built in one transaction.
    db.exec(`DROP VIEW IF EXISTS ai_comments; DROP VIEW IF EXISTS authors;
      DROP INDEX IF EXISTS by_root; DROP INDEX IF EXISTS by_parent;
      DROP INDEX IF EXISTS by_owner; DROP INDEX IF EXISTS reusable_image;
      DROP INDEX IF EXISTS by_decision; DROP INDEX IF EXISTS by_plan;`)
    for(const t of ['comments','images','seen','reviews'])db.exec('ALTER TABLE '+t+' RENAME TO old_'+t)
    db.exec(schema.replace(/^PRAGMA [^;]+;/gm,''))
    historyWriter(sql).legacy(db,'old_comments')
    for(const t of ['images','seen','reviews'])db.exec('INSERT INTO '+t+' SELECT * FROM old_'+t)
    for(const t of ['images','seen','reviews','comments'])db.exec('DROP TABLE old_'+t)
    checkHistory(db)
    db.exec('COMMIT')
  }catch(error){
    db.exec('ROLLBACK')
    throw error
  }finally{db.exec('PRAGMA legacy_alter_table=OFF; PRAGMA foreign_keys=ON')}
}
