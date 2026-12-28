export const HOME = 'https://www.xiaohongshu.com'
export const MAIN = new Set(['www.xiaohongshu.com','xiaohongshu.com'])
export const SHORT = new Set(['xhslink.com','www.xhslink.com'])
export const MAX_LINKS = 200
export const MAX_COMMENTS = 10000
export const MAX_LIST = 200
export const DEFAULTS = Object.freeze({content:'both', limit:100, replies:true, loadMore:true, count:100, type:'all', sort:'general'})
export const TYPES = Object.freeze({all:'全部', image:'图文', video:'视频'})
export const SORTS = Object.freeze({general:'综合', time:'最新', hot:'最热'})

function safeURL(value) {
  if (typeof value !== 'string' || value.length > 4096) return
  let u
  try { u = new URL(value) } catch { return }
  if (!['http:','https:'].includes(u.protocol) || u.port || u.username || u.password) return
  if (!MAIN.has(u.hostname) && !SHORT.has(u.hostname)) return
  u.protocol='https:'
  u.hash=''
  return u
}

export function identify(raw) {
  const u = safeURL(raw)
  if (!u) return null
  if (SHORT.has(u.hostname)) {
    if (!/^\/(?:[a-z0-9_-]+\/)?[a-z0-9_-]{3,160}\/?$/i.test(u.pathname)) return null
    return {kind:'short',key:u.pathname,url:u.href,publicURL:u.origin+u.pathname}
  }
  const note = u.pathname.match(/^\/(?:explore|discovery\/item|search_result|user\/profile\/[a-z0-9_-]+)\/([0-9a-f]{24})\/?$/i)
  if (note) {
    const id = note[1].toLowerCase()
    return {kind:'note', id, key:id, url:u.href, publicURL:HOME+'/explore/'+id}
  }
  if (/^\/board\/[\w-]+\/?$/.test(u.pathname)) return {kind:'board',key:u.pathname,url:u.href,publicURL:u.origin+u.pathname}
  if (/^\/search_result\/?$/.test(u.pathname)) return {kind:'search',key:u.searchParams.get('keyword')||'',url:u.href,publicURL:u.origin+u.pathname}
  if (/^\/explore\/?$/.test(u.pathname)) return {kind:'feed',key:'home',url:u.href,publicURL:u.origin+u.pathname}
  return null
}

export function parseLinks(input) {
  const rows = Array.isArray(input) ? input : String(input ?? '').split(/\r?\n/)
  const links=[], invalid=[], seen=new Set()
  let duplicates=0
  rows.forEach((row,index)=>{
    const value=String(row).trim().replace(/(https?)\\:/ig,'$1:').replaceAll('\u200b','')
    if (!value) return
    const matches=value.match(/https?:\/\/[^\s"'<>《》「」【】（）\u3000-\u9fff，。；！？、]+/ig) || []
    if (!matches.length) invalid.push(index+1)
    for (const m of matches) {
      const entry=identify(m.replace(/[.!?:;,\])}]+$/g,''))
      if (!entry || !['note','short'].includes(entry.kind)) { invalid.push(index+1); continue }
      entry.line=index+1
      const key=entry.kind+':'+entry.key
      if (seen.has(key)) {
        duplicates++
        const old=links.find(x=>x.key===entry.key && x.kind===entry.kind)
        if (old && !old.url.includes('?') && entry.url.includes('?')) old.url=entry.url
        continue
      }
      seen.add(key)
      links.push(entry)
    }
  })
  return { links, duplicates, invalid:[...new Set(invalid)] }
}

export function options(raw = {}) {
  const o={...DEFAULTS,...raw}
  if (!['both','notes','comments'].includes(o.content)) throw Error('请选择要导出的内容')
  if (!Object.hasOwn(TYPES,o.type) || !Object.hasOwn(SORTS,o.sort)) throw Error('搜索条件无效')
  if (!Number.isInteger(o.count) || o.count<1 || o.count>MAX_LIST) throw Error('笔记数量请填 1 至 '+MAX_LIST)
  if (!Number.isInteger(o.limit) || o.limit<1 || o.limit>MAX_COMMENTS) throw Error('每篇评论数请填 1 至 '+MAX_COMMENTS)
  return {content:o.content,limit:o.limit,replies:o.replies!==false,loadMore:o.loadMore!==false,count:o.count,type:o.type,sort:o.sort}
}

export function plan(input) {
  const opts=options(input)
  const mode=input.mode || 'current'
  const base={mode,opts,links:[],duplicates:0}
  if (mode==='links') {
    const {links,duplicates,invalid}=parseLinks(input.links)
    if (invalid.length) throw Error('请检查第 '+invalid.slice(0,5).join('、')+' 行，只支持小红书笔记链接')
    if (!links.length) throw Error('请粘贴小红书分享文字或笔记链接')
    if (links.length>MAX_LINKS) throw Error('一次最多 '+MAX_LINKS+' 篇，请分批导出')
    return {...base,links,duplicates,label:'批量链接'}
  }
  if (mode==='keyword') {
    const keyword=String(input.keyword??'').trim()
    if (!keyword || keyword.length>100) throw Error('请填写 1 至 100 个字的关键词')
    const u=new URL('/search_result',HOME)
    u.searchParams.set('keyword',keyword)
    u.searchParams.set('source','web_explore_feed')
    return {...base,keyword,listing:identify(u.href),label:keyword}
  }
  const cur=identify(input.url)
  if (mode==='board') {
    if (cur?.kind!=='board') throw Error('请粘贴小红书专辑链接，或打开专辑后选择「当前页」')
    return {...base,listing:cur,label:'专辑'}
  }
  if(mode!=='current')throw Error('请选择采集来源')
  if (!cur || cur.kind==='short') throw Error('请在小红书打开笔记、搜索结果或专辑，或切换到「粘贴链接」')
  if (cur.kind==='note')return {...base,links:[cur],label:'当前笔记'}
  return {...base,listing:cur,label:cur.kind==='board'?'当前专辑':cur.kind==='search'?'搜索结果':'当前列表'}
}
