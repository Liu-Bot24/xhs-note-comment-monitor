import {modelVault} from './model-key.mjs'
import {Problem} from './store.mjs'
import {deflateRawSync,inflateRawSync} from 'node:zlib'

const scopes={xiaohongshu:'https://www.xiaohongshu.com',tencent:'https://docs.qq.com/openapi/mcp'}
export function credentials(store,vault){
  vault??=modelVault({memory:!store.sql('PRAGMA database_list').get().file,purpose:'session'})
  store.db.exec(`CREATE TABLE IF NOT EXISTS service_credentials(
    provider TEXT PRIMARY KEY, sealed TEXT NOT NULL, updated_at TEXT NOT NULL
  ) STRICT`)
  function read(provider){
    const record=store.sql('SELECT sealed FROM service_credentials WHERE provider=?').get(provider)
    if(!record)return {value:null,locked:false}
    try{
      const clear=vault.open(record.sealed,scopes[provider])
      const value=JSON.parse(inflateRawSync(Buffer.from(clear,'base64'),{maxOutputLength:32*1024*1024}))
      if(provider==='xiaohongshu'&&(!Array.isArray(value.cookies)||!Array.isArray(value.origins)))throw Error()
      if(provider==='tencent'&&(typeof value!=='string'||!value))throw Error()
      return {value,locked:false}
    }catch{return {value:null,locked:true}}
  }
  function save(provider,value){
    try{
      const data=Buffer.from(JSON.stringify(value))
      if(!data.length||data.length>32*1024*1024)throw Error()
      const input=deflateRawSync(data).toString('base64')
      const sealed=vault.seal(input,scopes[provider])
      if(vault.open(sealed,scopes[provider])!==input)throw Error()
      store.sql('INSERT OR REPLACE INTO service_credentials VALUES (?,?,?)').run(provider,sealed,new Date().toISOString())
    }catch{throw new Problem('无法加密保存授权。请检查服务账号、系统密钥存储和磁盘空间。原有授权未覆盖。',500)}
  }
  function clear(provider){store.sql('DELETE FROM service_credentials WHERE provider=?').run(provider)}
  return {read,save,clear}
}

export function xhsState(snapshot){
  const allowed=host=>typeof host==='string'&&/(^|\.)xiaohongshu\.com$/i.test(host)
  return {
    cookies:snapshot.cookies.filter(c=>allowed(c.domain)),
    origins:snapshot.origins.filter(o=>{
      try{const u=new URL(o.origin);return u.protocol==='https:'&&allowed(u.hostname)}
      catch{return false}
    })
  }
}

export function tencentAccess(storage,injected,request,client){
  const saved=storage.read('tencent')
  let token=saved.value??injected??''
  let locked=saved.locked,stored=!!saved.value,expired=false
  if(locked)token=''
  function status(){return {tencent:!!token&&!expired,tencentStored:stored,tencentLocked:locked,tencentExpired:expired}}
  function configure(value){
    if(typeof value!=='string'||value.length>8192||/[\r\n]/.test(value))throw new Problem('腾讯文档 Token 格式无效')
    const next=value.trim()
    if(next)storage.save('tencent',next)
    else storage.clear('tencent')
    token=next
    stored=!!next
    locked=expired=false
    return {configured:!!token,...status()}
  }
  function connect(){
    if(locked)throw new Problem('无法解密腾讯文档 Token，请检查服务账号。',409)
    if(expired)throw new Problem('腾讯文档 Token 已失效，请更新授权。',401)
    const active=token
    const call=client(active,request)
    return async(name,args)=>{
      try{return await call(name,args)}
      catch(e){
        if(e instanceof Problem&&e.status===401&&token===active)expired=true
        throw e
      }
    }
  }
  return {configure,connect,status}
}
