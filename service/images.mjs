import {mediaURL} from './fields.mjs'

const maxFile=12*1024*1024, maxNote=96*1024*1024
function type(b) {
  if(b.subarray(0,3).equals(Buffer.from([255,216,255])))return 'image/jpeg'
  if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png'
  if(/^GIF8[79]a/.test(b.toString('ascii',0,6)))return 'image/gif'
  if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp'
  if(['ftypavif','ftypavis'].includes(b.toString('ascii',4,12)))return 'image/avif'
}

export async function download(url,request=fetch,limit=maxFile,signal){
  const safe=mediaURL(url)
  if(!safe||!/(^|\.)(xhscdn\.com|xiaohongshu\.com)$/.test(new URL(safe).hostname))
    return {state:'unsupported_host'}
  try{
    const timeout=AbortSignal.timeout(10000)
    const res=await request(safe,{redirect:'error',signal:signal?AbortSignal.any([signal,timeout]):timeout,
      headers:{Referer:'https://www.xiaohongshu.com/'}})
    if(!res.ok||Number(res.headers.get('content-length'))>limit){
      await res.body?.cancel()
      return {state:res.ok?'too_large':'http_'+res.status}
    }
    const parts=[]
    let size=0
    for await(const part of res.body){
      size+=part.byteLength
      if(size>limit)return {state:'too_large'}
      parts.push(part)
    }
    const bytes=Buffer.concat(parts),mime=type(bytes)
    return mime?{bytes,mime,state:'saved'}:{state:'invalid_type'}
  }catch{return {state:'unavailable'}}
}

export async function archive(store,capture,request=fetch,signal) {
  let budget=maxNote
  const until=Date.now()+90000
  const rows=store.sql("SELECT * FROM images WHERE capture_id=? AND state='pending'").all(capture)
  for(const row of rows){
    if(signal?.aborted){
      store.sql("UPDATE images SET state='interrupted' WHERE capture_id=? AND state='pending'").run(capture)
      break
    }
    const existing=store.sql("SELECT sha256 FROM images WHERE url=? AND state='saved' AND sha256 IS NOT NULL LIMIT 1").get(row.url)
    if(existing){
      store.sql("UPDATE images SET state='saved',sha256=? WHERE image_id=?").run(existing.sha256,row.image_id)
      continue
    }
    let result={state:'budget'}
    const variants=JSON.parse(row.details).variants??[row.url]
    for(const url of variants.slice(0,3)){
      if(budget<=0||Date.now()>until||signal?.aborted)break
      result=await download(url,request,Math.min(budget,maxFile),signal)
      if(result.bytes){budget-=result.bytes.length;break}
      if(['http_429','http_403'].includes(result.state))break
    }
    store.imageResult(row.image_id,result)
  }
}
