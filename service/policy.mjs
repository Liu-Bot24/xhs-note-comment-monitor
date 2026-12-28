// The plan's existing prompt column is the immutable rule snapshot. Old plain-text rules remain valid.
export function policy(input){
  const text=String(input??'').trim()
  if(!text.startsWith('{"version":"review-1",'))return {model:text,groups:[]}
  const rule=JSON.parse(text)
  if(typeof rule.model!=='string'||!Array.isArray(rule.groups)||rule.groups.length>4)throw Error('invalid policy')
  const used=new Set(),words=new Set()
  const groups=rule.groups.map(g=>{
    if(!['violet','blue','amber','teal'].includes(g.color)||used.has(g.color)||
       !Array.isArray(g.terms)||g.terms.length>100||typeof g.name!=='string'||g.name.length>22)throw Error('invalid group')
    used.add(g.color)
    const terms=g.terms.map(v=>{
      if(typeof v!=='string'||!v.trim()||v.length>100||words.has(v.trim()))throw Error('invalid keyword')
      words.add(v.trim())
      return v.trim()
    })
    return {color:g.color,name:g.name,terms}
  }).filter(g=>g.terms.length)
  if(!rule.model.trim()&&!groups.length)throw Error('empty policy')
  return {model:rule.model.trim(),groups}
}

export function matches(content,groups){
  const hits=[]
  for(const group of groups)for(const term of group.terms){
    if(content.includes(term))hits.push({color:group.color,name:group.name,term})
  }
  return hits
}
