// Open XML is parsed locally. Only the chosen project and link columns go to the service.
const all=(node,name)=>Array.from(node.getElementsByTagNameNS('*',name))
const value=(node,name)=>all(node,name)[0]?.textContent??''
function xml(bytes){
  const raw=new TextDecoder().decode(bytes)
  if(/<!DOCTYPE|<!ENTITY/i.test(raw))throw Error('文件含不支持的 XML 声明')
  const doc=new DOMParser().parseFromString(raw,'application/xml')
  if(all(doc,'parsererror').length)throw Error('工作簿内容损坏')
  return doc
}
function rels(bytes){
  return new Map(bytes?all(xml(bytes),'Relationship').map(n=>[n.getAttribute('Id'),n.getAttribute('Target')]):[])
}
function relId(n){return n.getAttribute('r:id')??Array.from(n.attributes).find(x=>x.localName==='id')?.value}
function column(ref){
  const m=/^([A-Z]+)\d+$/i.exec(ref?.replaceAll('$',''))
  if(!m)return -1
  return [...m[1].toUpperCase()].reduce((v,c)=>v*26+c.charCodeAt(0)-64,0)-1
}
function letters(index){
  let name=''
  for(let i=index+1;i;i=Math.floor((i-1)/26))name=String.fromCharCode(65+(i-1)%26)+name
  return name
}
async function zipReader(){
  if(!window.fflate)await new Promise((ok,fail)=>{
    const script=document.createElement('script')
    script.src='/zip.js'
    script.onload=ok
    script.onerror=()=>fail(Error('未能加载 Excel 读取组件'))
    document.head.append(script)
  })
  return window.fflate
}

export async function openExcel(file){
  if(!/\.xlsx$/i.test(file.name))throw Error('请先将文件另存为 .xlsx 格式')
  if(file.size>20*1024*1024)throw Error('文件超过 20 MiB，请仅保留需要导入的列')
  const zip=await zipReader()
  let size=0,files
  try{
    files=zip.unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:f=>{
      if(!/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/(_rels\/)?[^/]+\.xml(\.rels)?)$/.test(f.name))return false
      size+=f.originalSize
      if(size>32*1024*1024||f.originalSize>16*1024*1024)throw Error('oversize')
      return true
    }})
  }catch{throw Error('无法读取工作簿，请确认文件未加密、未损坏且表格大小合适')}
  if(!files['xl/workbook.xml'])throw Error('未找到 Excel 工作簿')
  const paths=rels(files['xl/_rels/workbook.xml.rels'])
  const sheets=all(xml(files['xl/workbook.xml']),'sheet').map(n=>{
    const target=paths.get(relId(n))??''
    const id=new URL(target,'https://book.invalid/xl/workbook.xml').pathname.slice(1)
    return {id,name:n.getAttribute('name')}
  }).filter(s=>files[s.id])
  if(!sheets.length)throw Error('没有可读取的工作表')
  const text=n=>all(n,'t').map(t=>t.textContent).join('').replace(/_x([\da-f]{4})_/ig,(_,x)=>String.fromCharCode(parseInt(x,16)))
  const strings=files['xl/sharedStrings.xml']?all(xml(files['xl/sharedStrings.xml']),'si').map(text):[]
  function read(id){
    const sheet=xml(files[id])
    const links=rels(files[id.replace(/([^/]+)$/,'_rels/$1.rels')])
    const rows=new Map()
    function add(line,col,content,link){
      if(!content&&!link)return
      if(!Number.isSafeInteger(line)||line<1||col<0||col>=16384)throw Error('单元格位置无效')
      if(!rows.has(line))rows.set(line,{line,cells:{}})
      if(rows.size>5001)throw Error('最多读取 5001 行，请拆分后重试')
      const cells=rows.get(line).cells
      cells[col]={text:content||cells[col]?.text||'',link:link||cells[col]?.link||''}
    }
    for(const [i,r] of all(sheet,'row').entries()){
      const line=Number(r.getAttribute('r')||i+1)
      for(const [j,c] of all(r,'c').entries()){
        const type=c.getAttribute('t'),v=value(c,'v')
        const str=type==='inlineStr'?text(c):type==='s'?(strings[Number(v)]??''):v
        const literal=/^(?:_xlfn\.)?HYPERLINK\s*\(\s*"([^"]+)"/i.exec(value(c,'f').trim())
        add(line,c.hasAttribute('r')?column(c.getAttribute('r')):j,str.trim(),literal?.[1])
      }
    }
    for(const h of all(sheet,'hyperlink')){
      const ref=h.getAttribute('ref')?.split(':')[0].replaceAll('$','')
      if(ref)add(Number(ref.match(/\d+$/)?.[0]),column(ref),'',links.get(relId(h)))
    }
    return [...rows.values()].sort((a,b)=>a.line-b.line)
  }
  return {sheets,read}
}

export function setup({el,api,element,warn,refresh,project,select}){
  const dlg=el('importDialog'),msg=el('importMessage')
  const names=el('projectColumn'),links=el('linkColumn'),header=el('headerRow'),tab=el('sheetName')
  let source,book,chosen,url,rows=[],payload,epoch=0
  const selectedName=()=>el('project').selectedOptions[0]?.textContent??''
  function inform(text='',error=false){msg.textContent=text;msg.className=error?'alert':''}
  function invalidate(){
    epoch++
    payload=null
    el('overview').hidden=true
    inform()
  }
  function reset(){
    invalidate()
    rows=[]
    el('sheetOptions').hidden=el('mapping').hidden=true
  }
  function start(kind,title){
    reset()
    book=null
    chosen={id:project(),name:selectedName()}
    source=kind
    el('importTitle').textContent=title
    dlg.scrollTop=0
    el('docsInput').hidden=kind!=='tencent'
    el('fallback').textContent='未指定项目列或项目名留空时，归入「'+chosen.name+'」。'
    el('importImages').checked=el('images').checked
    dlg.showModal()
  }
  function dataRows(){
    return rows.slice(header.checked?1:0).map(({line,cells})=>{
      const link=cells[links.value]
      return {line,project:cells[names.value]?.text??'',link:link?.link||link?.text||''}
    })
  }
  function sample(){
    invalidate()
    const root=el('sampleRows')
    root.replaceChildren()
    const table=element(root,'table')
    const tr=element(table,'tr')
    for(const h of ['原行号','项目名称','笔记链接（前 3 行）'])element(tr,'th',h)
    for(const r of dataRows().slice(0,3)){
      const row=element(table,'tr')
      element(row,'td',r.line)
      element(row,'td',r.project||chosen.name)
      element(row,'td',r.link.split('?')[0].slice(0,100)||'缺少链接')
    }
    if(rows.length<=(header.checked?1:0))inform('当前只有表头，请填写数据后重新导入。')
  }
  function mapping(){
    if(!rows.length)throw Error('工作表为空，请切换工作表')
    const columns=[...new Set(rows.flatMap(r=>Object.keys(r.cells)))].map(Number).sort((a,b)=>a-b)
    if(!columns.length)throw Error('没有可用列')
    const first=rows[0].cells
    const title=c=>(first[c]?.text??'').trim()
    const name=columns.find(c=>/^(项目名称|项目名|项目|所属项目|project)$/i.test(title(c)))
    const link=columns.find(c=>/^(笔记链接|笔记分享链接|小红书链接|链接|发布链接|分享链接|url)$/i.test(title(c)))
    const matches=c=>/xhslink\.com\/|xiaohongshu\.com\//i.test(first[c]?.link||title(c))
    header.checked=link!=null||!columns.some(matches)
    names.replaceChildren()
    links.replaceChildren()
    element(names,'option','不指定，使用当前项目').value=''
    for(const c of columns){
      const label=letters(c)+' 列'+(title(c)?' · '+title(c).split('?')[0].slice(0,35):'')
      for(const sel of [names,links])element(sel,'option',label).value=c
    }
    names.value=name??''
    links.value=link??columns.find(matches)??columns.find(c=>c!==name)??columns[0]
    el('mapping').hidden=false
    sample()
  }
  async function readTab(){
    invalidate()
    el('mapping').hidden=true
    const turn=epoch
    inform('正在读取单元格…')
    try{
      const result=source==='excel'?book.read(tab.value):(await api('import/tencent/rows',{url,sheetId:tab.value})).rows
      if(turn!==epoch)return
      rows=result
      mapping()
    }catch(e){if(turn===epoch)inform(e.message,true)}
  }
  function tabs(list,selected){
    tab.replaceChildren()
    for(const item of list)element(tab,'option',item.name).value=item.id
    if(selected)tab.value=selected
    el('sheetOptions').hidden=false
    return readTab()
  }
  tab.onchange=readTab
  el('upload').onclick=()=>el('xlsx').click()
  el('xlsx').onchange=async()=>{
    const file=el('xlsx').files[0]
    if(!file)return
    el('xlsx').value=''
    start('excel','从 Excel 导入')
    const turn=epoch
    inform('正在读取 '+file.name)
    try{
      const result=await openExcel(file)
      if(turn!==epoch)return
      book=result
      await tabs(result.sheets)
    }catch(e){if(turn===epoch)inform(e.message,true)}
  }
  el('readDocs').onclick=async()=>{
    if(!(await api('status')).tencent){el('bind').showModal();return}
    start('tencent','从腾讯文档导入')
  }
  el('sheetUrl').oninput=reset
  el('readSheets').onclick=async()=>{
    reset()
    const turn=epoch
    url=el('sheetUrl').value.trim()
    inform('正在读取工作表…')
    try{
      const result=await api('import/tencent/sheets',{url})
      if(turn===epoch)await tabs(result.sheets,result.selected)
    }catch(e){if(turn===epoch)inform(e.message,true)}
  }
  names.onchange=links.onchange=header.onchange=sample
  el('closeImport').onclick=()=>dlg.close()
  dlg.onclose=()=>{reset();book=null;url=null;el('sheetUrl').value=''}
  el('skipInvalid').onchange=()=>{el('commitImport').disabled=!payload||!el('skipInvalid').checked}
  el('previewImport').onclick=async()=>{
    invalidate()
    if(links.value===names.value)return inform('项目名称和笔记链接需要选择不同的列',true)
    const turn=epoch
    const data={source,projectId:chosen.id,rows:dataRows()}
    try{
      const r=await api('import/preview',data)
      if(turn!==epoch)return
      el('summary').textContent=r.groups.length+' 个项目 · '+r.valid+' 条有效链接 · '+r.defaults+' 条使用当前项目 · 合并重复 '+r.duplicates+' 条'
      el('groups').replaceChildren()
      for(const g of r.groups){
        const row=element(el('groups'),'div','','controls')
        element(row,'span',g.name+(g.projectId?'':'（将新建）'))
        element(row,'span',g.count+' 条 · '+g.tasks+' 个采集任务')
      }
      const errors=el('errors')
      errors.hidden=el('skipLabel').hidden=!r.errors.length
      errors.querySelector('summary').textContent=r.errors.length+' 行无效，查看原因'
      const list=errors.querySelector('div')
      list.replaceChildren()
      for(const e of r.errors)element(list,'div','第 '+e.line+' 行 · '+e.reason)
      errors.open=!!r.errors.length
      el('skipInvalid').checked=false
      if(r.valid)payload=data
      el('commitImport').disabled=!r.valid||!!r.errors.length
      el('overview').hidden=false
      el('commitImport').scrollIntoView({block:'nearest'})
    }catch(e){if(turn===epoch)inform(e.message,true)}
  }
  el('commitImport').onclick=async()=>{
    if(!payload||el('commitImport').disabled)return
    const b=el('commitImport')
    b.disabled=true
    const controls=Array.from(dlg.querySelectorAll('button,input,select')).filter(x=>!x.disabled)
    controls.forEach(x=>x.disabled=true)
    dlg.oncancel=e=>e.preventDefault()
    try{
      const r=await api('import/commit',{...payload,confirm:true,saveImages:el('importImages').checked,skipInvalid:el('skipInvalid').checked})
      const result=el('receipt')
      result.hidden=false
      result.replaceChildren()
      element(result,'strong','已提交 '+r.valid+' 条笔记，共 '+r.tasks.length+' 个采集任务。切换项目查看进度')
      const group=element(result,'div')
      const projects=new Map(r.tasks.map(t=>[t.project_id,t.project]))
      for(const [id,name] of projects){
        element(group,'button',name).onclick=()=>{select(id);refresh()}
      }
      dlg.close()
      select(projects.has(chosen.id)?chosen.id:r.tasks[0].project_id)
      warn('')
      await refresh()
    }catch(e){inform(e.message,true);b.disabled=false}
    finally{controls.forEach(x=>x.disabled=false);dlg.oncancel=null}
  }
  el('importTools').hidden=false
}
