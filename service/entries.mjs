import {identify,parseLinks} from '../src/sources.js'
import {Problem} from './store.mjs'

// The user-visible URL never contains temporary share parameters. A patrol item
// follows the original source, so a replacement also applies to future runs.
export function privateEntries({db,sql},vault){
  db.exec(`CREATE TABLE IF NOT EXISTS entry_sources(
    source_id INTEGER PRIMARY KEY REFERENCES items, sealed TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS entry_refs(
    item_id INTEGER PRIMARY KEY REFERENCES items, source_id INTEGER NOT NULL REFERENCES items
  ) STRICT`)
  const source=id=>sql('SELECT source_id FROM entry_refs WHERE item_id=?').get(id)?.source_id??id
  function save(id,url){
    try{
      const key='share/'+id
      const sealed=vault.seal(url,key)
      if(vault.open(sealed,key)!==url)throw Error()
      sql('INSERT OR REPLACE INTO entry_sources VALUES(?,?)').run(id,sealed)
    }catch{throw new Problem('无法加密保存原始分享链接，任务未提交。请检查系统密钥存储。',500)}
  }
  function link(item){
    const id=source(item.item_id)
    const row=sql('SELECT sealed FROM entry_sources WHERE source_id=?').get(id)
    if(!row)return item.share_url
    try{
      const url=vault.open(row.sealed,'share/'+id)
      const entry=identify(url)
      if(!['note','short'].includes(entry?.kind)||entry.id&&item.expected_id&&entry.id!==item.expected_id)throw Error()
      return entry.url
    }catch{throw new Problem('link_locked',409)}
  }
  function replace(itemId,input){
    if(!Number.isSafeInteger(itemId)||typeof input!=='string')throw new Problem('链接或任务条目无效')
    const id=source(itemId)
    const old=sql('SELECT i.*,n.note_id FROM items i LEFT JOIN latest n USING(item_id) WHERE i.item_id=?').get(id)
    const expected=old?.note_id??old?.expected_id
    if(!expected)throw new Problem('原笔记 ID 尚未确认，请用新链接重新提交采集。')
    const {links,invalid}=parseLinks(input)
    if(invalid.length||links.length!==1)throw new Problem('请提供一条新的笔记分享链接')
    if(links[0].id&&links[0].id!==expected)throw new Problem('链接指向另一篇笔记，未更新。')
    if(sql("SELECT 1 FROM items i LEFT JOIN entry_refs r USING(item_id) WHERE coalesce(r.source_id,i.item_id)=? AND i.state='running'").get(id))
      throw new Problem('正在读取该笔记，请等待本次读取完成。',409)
    save(id,links[0].url)
    return {updated:true}
  }
  return {save,link,replace,
    inherit:(item,id)=>sql('INSERT INTO entry_refs VALUES(?,?)').run(item,source(id))}
}
