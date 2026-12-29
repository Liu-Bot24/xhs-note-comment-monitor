import {randomUUID,randomBytes} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {openStore} from '../service/store.mjs'
import {modelVault} from '../service/model-key.mjs'

export const protocolVersion=1
const revision=2

// Keep each ciphertext tied to its type and original owner, even in a copied database.
function vaultFor(safeStorage,purpose,keys){
  const cipher=()=>{
    if(!keys.key)throw Error('Key store unavailable')
    return modelVault({managedKey:keys.key,purpose:'desktop/'+purpose})
  }
  return {
    seal(value,key){
      if(safeStorage.isAsyncEncryptionAvailable)return 'native2:'+cipher().seal(value,key)
      if(!safeStorage.isEncryptionAvailable())throw Error('Key store unavailable')
      const wrapped=safeStorage.encryptString(JSON.stringify([purpose,key,value]))
      return 'native1:'+wrapped.toString('base64')
    },
    open(sealed,key){
      if(sealed.startsWith('native2:'))return cipher().open(sealed.slice(8),key)
      if(!safeStorage.isEncryptionAvailable()||!sealed.startsWith('native1:'))throw Error('Key store unavailable')
      const [type,scope,value]=JSON.parse(safeStorage.decryptString(Buffer.from(sealed.slice(8),'base64')))
      if(type!==purpose||scope!==key||typeof value!=='string')throw Error('Invalid credential scope')
      return value
    }
  }
}

export function backupTo(db,path){
  if(existsSync(path))throw Error('A backup with this name already exists')
  db.prepare('VACUUM INTO ?').run(path)
  const copy=new DatabaseSync(path,{readOnly:true})
  try{
    if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok'||copy.prepare('PRAGMA foreign_key_check').get())
      throw Error('Invalid backup')
  }finally{copy.close()}
  return path
}

export function workspace(dir,safeStorage){
  mkdirSync(dir,{recursive:true,mode:0o700})
  const path=join(dir,'notes.sqlite')
  let backupMade=false
  if(existsSync(path)){
    const db=new DatabaseSync(path,{readOnly:true})
    try{
      const v=db.prepare('PRAGMA user_version').get().user_version
      if(v>revision)throw Error('数据库来自较新版本，请更新笔记巡查后打开。')
      if(v<revision){backupTo(db,join(dir,'before-upgrade-'+Date.now()+'.sqlite'));backupMade=true}
    }finally{db.close()}
  }
  const identity={protocolVersion}
  const keys={}
  const store=openStore(path,{backupMade,linkVault:vaultFor(safeStorage,'link',keys),onAttempt(sql,item,at){
    sql(`INSERT INTO desktop_attempts(attempt_id,item_id,attempt,device_id,started_at)
       SELECT ?,item_id,attempts,?,? FROM items WHERE item_id=?`).run(randomUUID(),identity.deviceId,at,item.item_id)
  }})
  const {db,sql,transaction}=store
  function get(name,fallback=null){
    const row=sql('SELECT value FROM desktop_meta WHERE key=?').get(name)
    return row?JSON.parse(row.value):fallback
  }
  function set(name,value){
    sql('INSERT OR REPLACE INTO desktop_meta VALUES(?,?)').run(name,JSON.stringify(value))
  }
  // Unlock once. A batch containing hundreds of share links must not block the
  // main process on hundreds of synchronous keychain operations.
  async function unlock(){
    if(!safeStorage?.isAsyncEncryptionAvailable||keys.key)return
    try{
      if(!await safeStorage.isAsyncEncryptionAvailable())throw Error()
      const wrapped=get('protectedKey')
      const material=wrapped?await safeStorage.decryptStringAsync(Buffer.from(wrapped,'base64')):
        {result:randomBytes(32).toString('base64'),shouldReEncrypt:true}
      const key=Buffer.from(material.result,'base64')
      if(key.length!==32||key.toString('base64')!==material.result)throw Error()
      if(material.shouldReEncrypt){
        const next=await safeStorage.encryptStringAsync(material.result)
        if((await safeStorage.decryptStringAsync(next)).result!==material.result)throw Error()
        set('protectedKey',next.toString('base64'))
      }
      keys.key=key
      keys.locked=false
    }catch{keys.locked=true}
  }
  async function sourceLinks(protectedKey){
    const sourceKeys={}
    if(protectedKey&&safeStorage?.decryptStringAsync){
      try{
        const prior=await safeStorage.decryptStringAsync(Buffer.from(protectedKey,'base64'))
        const value=Buffer.from(prior.result,'base64')
        if(value.length===32)sourceKeys.key=value
      }catch{/* An inaccessible original link will be reported separately. */}
    }
    const from=vaultFor(safeStorage,'link',sourceKeys)
    const to=vaultFor(safeStorage,'link',keys)
    return {rewrap(id,text){
      const key='share/'+id
      const value=from.open(text,key)
      const out=to.seal(value,key)
      if(to.open(out,key)!==value)throw Error()
      return out
    },close:()=>sourceKeys.key?.fill(0)}
  }
  try{
    transaction(()=>{
      db.exec(`CREATE TABLE IF NOT EXISTS desktop_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
        CREATE TABLE IF NOT EXISTS desktop_attempts(
          attempt_id TEXT PRIMARY KEY,item_id INTEGER NOT NULL REFERENCES items,attempt INTEGER NOT NULL,
          device_id TEXT NOT NULL,started_at TEXT NOT NULL,UNIQUE(item_id,attempt)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS desktop_attempt_times ON desktop_attempts(started_at);
        CREATE TABLE IF NOT EXISTS desktop_sent(
          review_id INTEGER PRIMARY KEY REFERENCES reviews,at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS desktop_tasks(
          task_id TEXT PRIMARY KEY REFERENCES tasks,workspace_id TEXT NOT NULL,actor_id TEXT NOT NULL
        ) STRICT;`)
      for(const key of ['workspaceId','deviceId','actorId']){
        if(!get(key))set(key,randomUUID())
        identity[key]=get(key)
      }
      db.exec(`CREATE TRIGGER IF NOT EXISTS track_desktop_tasks AFTER INSERT ON tasks BEGIN
        INSERT INTO desktop_tasks VALUES(new.task_id,
        (SELECT json_extract(value,'$') FROM desktop_meta WHERE key='workspaceId'),
        (SELECT json_extract(value,'$') FROM desktop_meta WHERE key='actorId'));
      END;
      PRAGMA user_version=${revision};`)
      sql('INSERT OR IGNORE INTO desktop_tasks SELECT task_id,?,? FROM tasks').run(identity.workspaceId,identity.actorId)
    })
    return {dir,path,store,get,set,identity,unlock,sourceLinks,
      locked:()=>!!keys.locked,lock:()=>{keys.key?.fill(0);keys.key=undefined},
      vault:vaultFor(safeStorage,'model',keys),credentialVault:vaultFor(safeStorage,'session',keys),
      webhookVault:vaultFor(safeStorage,'notice',keys),
      backup:()=>backupTo(db,join(dir,'notes-backup-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite'))}
  }catch(e){store.close();throw e}
}
