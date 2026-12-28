import {Zip,ZipDeflate,strToU8} from 'fflate'
import {STATES} from './collect.js'

const schema='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const envelope='http://schemas.openxmlformats.org/package/2006/relationships'
const xmlPrefix='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
function safeString(value){
  const s=String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'').replace(/_x([A-Fa-f0-9]{4})_/g,'_x005F_x$1_')
  // Text is always an inline string, so spreadsheet formula prefixes remain plain text.
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\r/g,'&#13;')
}
function column(n){
  let s=''
  for(;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s
  return s
}
function css(){
  const borders='<left/><right/><top/><bottom/><diagonal/>'
  return '<styleSheet xmlns="'+schema+'"><fonts count="2"><font><sz val="10"/><name val="Microsoft YaHei"/></font>'+
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/></font></fonts>'+
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+
    ['234A98','F3F7FF','FFEFE2'].map(c=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+c+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+
    '</fills><borders count="1"><border>'+borders+'</border></borders>'+
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
    '<cellXfs count="5">'+[0,2,0,3,4].map((fill,i)=>
      '<xf numFmtId="0" fontId="'+(i===1?1:0)+'" fillId="'+fill+'" borderId="0" xfId="0" applyAlignment="1" applyFont="1" applyFill="1"><alignment vertical="center" wrapText="1" horizontal="'+(i===1?'center':'left')+'"/></xf>').join('')+
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
}
const joinPics=x=>Array.isArray(x)?x.join('\n'):''
const report=r=>[r.reason,...(r.warnings||[])].filter(Boolean).join('；')
export function rowStats(r){
  const count=r.comments?.length||0
  const replies=r.comments?.reduce((n,c)=>n+Number(c.depth>1),0)||0
  return {count,roots:count-replies,replies}
}
function* notes(results){
  for(const r of results){
    if(!r.note)continue
    const n=r.note,x=rowStats(r)
    yield [n.title,n.body,n.url,n.id,n.type,n.author,n.authorURL,n.time,n.location,n.tags,n.likes,n.saves,n.commentCount,
      n.approx?'估算':'',x.count,x.roots,x.replies,joinPics(n.images),STATES[r.status]||r.status,report(r),r.at]
  }
}
function* comments(results){
  for(const r of results){
    if(!r.note)continue
    let index=0
    for(const c of r.comments||[]){
      const n=r.note
      yield [n.title,c.body,c.depth>1?'回复':'主评论',c.author,c.replyTo,c.time,c.location,c.likes,c.authorReply?'作者':'',
        n.url,n.id,c.id,c.depth>1?c.rootId:c.id,c.parentId,c.authorURL,joinPics(c.images),++index,r.at]
    }
  }
}
function* logRows(results){
  let index=0
  for(const r of results)yield [++index,r.line,r.note?.url||r.source||'',STATES[r.status]||r.status,
    r.note?.title,r.note?.commentCount,r.comments?.length||0,report(r),r.at]
}
function layout(content) {
  const sheets=[]
  if(content!=='comments')sheets.push({name:'笔记',widths:[31,58,40,29,10,19,34,21,15,32,12,12,15,12,15,13,13,42,14,36,26],
    header:['标题','笔记正文','笔记链接','笔记 ID','类型','作者','作者主页','发布时间（原文）','地点（原文）','话题','点赞数','收藏数','页面评论数','评论数口径','实际读取评论数','主评论数','回复数','图片地址（可见）','读取状态','说明','采集时间 UTC'],rows:notes})
  if(content!=='notes')sheets.push({name:'评论',widths:[27,51,11,18,18,20,15,11,11,38,29,29,29,29,38,37,11,26],
    header:['所属笔记','评论内容','层级','评论者','回复对象','时间（原文）','地点（原文）','点赞数','作者标记','笔记链接','笔记 ID','评论 ID','主楼 ID','直接回复 ID','评论者主页','评论图片地址','篇内顺序','采集时间 UTC'],rows:comments})
  sheets.push({name:'导出记录',widths:[8,10,44,16,34,16,15,56,26],
    header:['序号','输入行号','来源','读取状态','笔记标题','页面评论数','实际读取数','说明','采集时间 UTC'],rows:logRows})
  return sheets
}

export function toJSON(results,content='both'){
  return JSON.stringify({version:1,exportedAt:new Date().toISOString(),content,results:results.map(r=>{
    const {note,comments,status,reason,warnings,at,line,source}=r
    const item=content==='comments'&&note?{id:note.id,url:note.url,title:note.title,commentCount:note.commentCount}:note
    return {note:item,comments:content==='notes'?undefined:comments,status,reason,warnings,at,line,source}
  })},null,2)
}

function openSheet(file,tab){
  const n=tab.header.length,w=tab.widths
  file.push(strToU8(xmlPrefix+'<worksheet xmlns="'+schema+'"><sheetViews><sheetView workbookViewId="0">'+
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    '<sheetFormatPr defaultRowHeight="21"/><cols>'+w.map((v,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+v+'" customWidth="1"/>').join('')+'</cols><sheetData>'))
  const letters=Array.from({length:n},(_,i)=>column(i+1))
  let row=0,chunk=''
  return {
    write(values){
      row++
      let cells='',lines=1
      for(let i=0;i<n;i++){
        let v=values[i]
        if(v==null||v==='')continue
        const numeric=typeof v==='number'&&Number.isFinite(v)
        if(!numeric){
          v=String(v)
          lines=Math.max(lines,Math.ceil(v.length*1.5/w[i]),v.split('\n').length)
        }
        const warn=tab.name==='导出记录'&&i===3&&['部分结果','需要处理','未能读取','已停止'].includes(v)
        const style=row===1?1:warn?4:row%2===0?2:3
        const start='<c r="'+letters[i]+row+'" s="'+style+'"'
        cells+=numeric?start+'><v>'+v+'</v></c>':start+' t="inlineStr"><is><t xml:space="preserve">'+safeString(v)+'</t></is></c>'
      }
      const ht=row===1?32:Math.max(27,Math.min(128,lines*16+6))
      chunk+='<row r="'+row+'" ht="'+ht+'" customHeight="1">'+cells+'</row>'
      if(chunk.length>95000){file.push(strToU8(chunk),false);chunk=''}
    },
    end(){
      file.push(strToU8(chunk+'</sheetData><autoFilter ref="A1:'+letters.at(-1)+row+'"/></worksheet>'),true)
    }
  }
}

function writer(){
  const parts=[]
  const zip=new Zip((err,chunk)=>{if(err)throw err;parts.push(chunk)})
  const entry=name=>{const z=new ZipDeflate(name,{level:2});zip.add(z);return z}
  const write=(key,body)=>entry(key).push(strToU8(xmlPrefix+body),true)
  return {entry,finish(tabs){
    write('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'+
      tabs.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>')
    const link=(type,id,target)=>'<Relationship Id="rId'+id+'" Type="'+rel+'/'+type+'" Target="'+target+'"/>'
    const rels=body=>'<Relationships xmlns="'+envelope+'">'+body+'</Relationships>'
    write('_rels/.rels',rels(link('officeDocument',1,'xl/workbook.xml')))
    write('xl/workbook.xml','<workbook xmlns="'+schema+'" xmlns:r="'+rel+'"><sheets>'+
      tabs.map((tab,i)=>'<sheet name="'+tab+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>')
    write('xl/_rels/workbook.xml.rels',rels(tabs.map((_,i)=>link('worksheet',i+1,'worksheets/sheet'+(i+1)+'.xml')).join('')+link('styles',tabs.length+1,'styles.xml')))
    write('xl/styles.xml',css())
    zip.end()
    const out=new Uint8Array(parts.reduce((len,b)=>len+b.byteLength,0))
    let offset=0
    for(const block of parts){out.set(block,offset);offset+=block.byteLength}
    return out
  }}
}

/** Lengthy text continues in a separate sheet. Never coerce IDs to numbers. */
export function toXlsx(results,content='both'){
  return writeTables(layout(content),results)
}

export function writeTables(specs,results){
  const out=writer(),tabs=[],long=[]
  for(const spec of specs){
    let file,n=0,part=0
    const open=()=>{
      tabs.push(spec.name+(part++?String(part):''))
      file=openSheet(out.entry('xl/worksheets/sheet'+tabs.length+'.xml'),spec)
      file.write(spec.header)
      n=1
    }
    open()
    for(const cells of spec.rows(results)){
      if(n>=1048576){file.end();open()}
      cells.forEach((val,i)=>{
        if(typeof val!=='string'||val.length<32000)return
        const ref=tabs.at(-1)+'!'+column(i+1)+(n+1)
        let part=0
        for(let j=0;j<val.length;){
          let end=Math.min(val.length,j+30000)
          if(/[\ud800-\udbff]/.test(val[end-1]))end--
          long.push([ref,++part,val.slice(j,end)])
          j=end
        }
        cells[i]=val.slice(0,1800)+'…（全文见「长文本」 '+ref+'）'
      })
      file.write(cells)
      n++
    }
    file.end()
  }
  if(long.length){
    tabs.push('长文本')
    const more={header:['来源单元格','分段序号','完整内容（按顺序拼接）'],widths:[24,12,80]}
    const file=openSheet(out.entry('xl/worksheets/sheet'+tabs.length+'.xml'),more)
    file.write(more.header)
    for(const row of long)file.write(row)
    file.end()
  }
  return out.finish(tabs)
}
