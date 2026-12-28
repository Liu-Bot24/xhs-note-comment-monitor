import {parseLinks,MAX_LINKS} from '../src/sources.js'
import {Problem} from './store.mjs'
import {writeTables} from '../src/export.js'

export function importTemplate(){
  return writeTables([{name:'笔记导入',header:['项目名称','笔记链接'],widths:[32,85],rows:()=>[]}])
}

export function prepare(store,data){
  if(!['excel','tencent'].includes(data.source))throw new Problem('请选择导入来源')
  if(!Array.isArray(data.rows)||!data.rows.length||data.rows.length>5000)throw new Problem('请选择包含 1 至 5000 行数据的工作表')
  if(typeof data.projectId!=='string')throw new Problem('请先选择默认项目')
  const fallback=store.project(data.projectId)
  const projects=new Map(store.projects().map(p=>[p.name,p.project_id]))
  const groups=new Map(),errors=[],empty=[]
  let duplicates=0,valid=0,defaults=0
  for(const row of data.rows){
    if(!Number.isSafeInteger(row?.line)||row.line<1||typeof row.link!=='string'||typeof row.project!=='string')
      throw new Problem('表格行格式无效')
    const name=row.project.trim(),value=row.link.trim()
    if(!name&&!value){empty.push(row.line);continue}
    const fail=reason=>errors.push({line:row.line,reason})
    if(!value){fail('缺少笔记链接');continue}
    if(name.length>80){fail('项目名超过 80 字');continue}
    const {links,invalid}=parseLinks(value.replace(/\s+/g,' '))
    if(invalid.length||links.length!==1){fail('请填写一条有效的小红书笔记分享链接');continue}
    const project=name||fallback.name
    if(!groups.has(project))groups.set(project,{name:project,projectId:projects.get(project)??null,links:new Map(),duplicates:0})
    const g=groups.get(project)
    const entry=links[0]
    const key=entry.kind+':'+entry.key
    if(g.links.has(key)){
      const old=g.links.get(key)
      if(!old.includes('?')&&entry.url.includes('?'))g.links.set(key,entry.url)
      duplicates++
      g.duplicates++
      continue
    }
    g.links.set(key,entry.url)
    if(!name)defaults++
    valid++
  }
  const batches=[...groups.values()].map(g=>({...g,links:[...g.links.values()]}))
  const summary={valid,duplicates,defaults,blank:empty.length,errors,
    groups:batches.map(({name,projectId,links,duplicates})=>({name,projectId,count:links.length,duplicates,tasks:Math.ceil(links.length/MAX_LINKS)}))}
  return {summary,batches}
}

export function commitImport(store,data){
  if(data.confirm!==true||typeof data.saveImages!=='boolean')throw new Problem('请先确认导入预览')
  const {summary,batches}=prepare(store,data)
  if(!summary.valid)throw new Problem('没有可导入的链接')
  if(summary.errors.length&&data.skipInvalid!==true)throw new Problem('有无效行，请先修正或明确选择跳过')
  const tasks=store.importBatches(batches,data.saveImages,data.source)
  return {...summary,tasks}
}

function source(value){
  let url
  try{url=new URL(value)}catch{throw new Problem('请粘贴腾讯在线表格的完整分享链接')}
  const match=url.pathname.match(/^\/sheet\/D([a-zA-Z0-9_-]+={0,2})\/?$/)
  if(!match||!['http:','https:'].includes(url.protocol)||url.hostname!=='docs.qq.com'||url.username||url.password||url.port)
    throw new Problem('只支持腾讯文档在线表格，请使用 docs.qq.com/sheet/ 开头的链接')
  const file_id=Buffer.from(match[1],'base64url').toString('utf8')
  if(!/^[a-zA-Z0-9]{6,40}$/.test(file_id))throw new Problem('无法识别表格编号，请复制完整分享链接')
  return {file_id,tab:url.searchParams.get('tab')}
}

export async function sheets(url,call){
  const {file_id,tab}=source(url)
  const info=await call('sheet.get_sheet_info',{file_id})
  const list=(info.sheets??[]).filter(s=>s.sheet_id&&(!s.sheet_type||s.sheet_type==='worksheet')).map(s=>({
    id:String(s.sheet_id),name:s.sheet_name||String(s.sheet_id),
    rows:Number(s.used_range?.row_count||s.row_count||0),cols:Number(s.used_range?.col_count||s.col_count||0)
  }))
  if(!list.length)throw new Problem('没有可读取的普通工作表')
  return {sheets:list,selected:list.some(x=>x.id===tab)?tab:list[0].id}
}

export async function tencentRows(url,sheetId,call){
  const {file_id}=source(url)
  const {sheets:list}=await sheets(url,call)
  const sheet=list.find(x=>x.id===sheetId)
  if(!sheet)throw new Problem('工作表不存在，请重新读取')
  if(!Number.isSafeInteger(sheet.rows)||!Number.isSafeInteger(sheet.cols)||sheet.rows<=0||sheet.cols<=0)
    throw new Problem('工作表为空')
  if(sheet.rows>5001||sheet.cols>256)throw new Problem('请选择不超过 5001 行、256 列的工作表')
  const rows=new Map()
  let total=0
  const step=Math.max(10,Math.min(500,Math.floor(12000/sheet.cols)))
  for(let start=0;start<sheet.rows;start+=step){
    const end=Math.min(start+step,sheet.rows)-1
    const result=await call('sheet.get_cell_data',{file_id,sheet_id:sheetId,start_row:start,end_row:end,
      start_col:0,end_col:sheet.cols-1,return_csv:false})
    if(!Array.isArray(result.cells))throw new Problem('腾讯文档未返回结构化单元格，请确认表格读取权限',502)
    for(const c of result.cells){
      const line=Number(c.row)+1,col=Number(c.col)
      if(!Number.isInteger(line)||line<=start||line>end+1||!Number.isInteger(col)||col<0||col>=sheet.cols)continue
      const parts=Array.isArray(c.rich_string)?c.rich_string:[]
      const text=String(c.string_value||c.formatted_value||parts.map(p=>p.text).join('')||(c.number_value??c.value??'')).trim()
      const links=[...new Set([c.link_url,...parts.map(p=>p.link_url)].filter(v=>typeof v==='string'&&v.trim()))]
      if(!text&&!links.length)continue
      total+=text.length+links.join(' ').length
      if(total>4000000||text.length>32767)throw new Problem('表格内容过多，请拆分后读取')
      if(!rows.has(line))rows.set(line,{line,cells:{}})
      rows.get(line).cells[col]={text,link:links.join(' ')}
    }
  }
  return {rows:[...rows.values()].sort((a,b)=>a.line-b.line)}
}
