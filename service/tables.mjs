import {writeTables} from '../src/export.js'

const date=v=>{
  if(v==null||v==='')return ''
  if(!/^\d{10,13}$/.test(String(v)))return String(v)
  return new Date((v<1e11?v*1000:Number(v))+8*3600000).toISOString().slice(0,19).replace('T',' ')
}
const pics=xs=>xs.map(x=>x.url).filter(Boolean).join('\n')
const states={ok:'采集完成',partial:'已部分采集',failed:'采集失败',waiting_login:'等待扫码',blocked:'已暂停',deferred:'待下轮续采',queued:'等待采集',running:'采集中'}
export function tables(store,task){
  function* notes(){
    for(const i of task.items){
      const n=i.capture_id?store.detail(i.capture_id):null
      yield [i.ordinal,n?.title,n?.author,n?.body,i.published_url,i.share_url,n?.note_id,n?.author_id,
        n?.profile,n?.type,date(n?.time),n?.location,n?.tags?.map(t=>t.name).join('、'),n?.likes,n?.saves,n?.shares,
        n?.reported_count,n?.root_count,n?.reply_count,n&&pics(n.images),states[i.state],i.reason,
        task.task_id,i.item_id,n?.captured_at,i.project??task.project,i.project_ids?.join('、')??task.project_id]
    }
  }
  function* comments(){
    for(const i of task.items){
      if(!i.capture_id)continue
      const n=store.detail(i.capture_id)
      const index=new Map(n.comments.flatMap(c=>[c,...c.replies]).map(c=>[c.comment_id,c]))
      for(const c of index.values()){
        const parent=index.get(c.parent_id)
        yield [i.ordinal,n.title,n.author,c.kind==='reply'?'楼中楼':'主评论',c.author,c.content,
          parent?.author??c.replyUser?.name,parent?.content,date(c.time),c.location,c.likes,c.deleted?'是':'否',
          pics(c.images),c.labels?.join('、'),c.author_id,c.profile,c.comment_id,c.root_id,c.parent_id,
          n.note_id,n.published_url,task.task_id,i.item_id,i.project??task.project,i.project_ids?.join('、')??task.project_id]
      }
    }
  }
  function* images(){
    for(const i of task.items){
      if(!i.capture_id)continue
      for(const p of store.sql(`SELECT a.*,
        (SELECT c.kind FROM capture_comments c WHERE c.capture_id=a.capture_id AND c.comment_id=a.comment_id) kind,
        (SELECT c.root_id FROM capture_comments c WHERE c.capture_id=a.capture_id AND c.comment_id=a.comment_id) root_id
        FROM capture_images a
        WHERE a.capture_id=? ORDER BY
          (SELECT c.ordinal FROM capture_comments c WHERE c.capture_id=a.capture_id AND c.comment_id=a.comment_id),
          a.ordinal,a.image_id`).iterate(i.capture_id)){
        yield [i.ordinal,i.title,!p.comment_id?'笔记':p.kind==='reply'?'楼中楼':'主评论',p.ordinal,p.url,p.width,p.height,
          p.state,p.image_id,p.comment_id,p.root_id,i.note_id,task.task_id,i.item_id,p.sha256,i.project??task.project,i.project_ids?.join('、')??task.project_id]
      }
    }
  }
  return [
    {name:'笔记',header:['序号','标题','博主','正文','发布链接','分享链接','笔记 ID','博主 ID','博主主页','类型','发布时间（北京）','IP 属地','话题','赞','收藏','分享','页面评论数','主评论数','楼中楼数','图片链接','采集状态','说明','采集任务 ID','采集条目 ID','采集时间 UTC','项目','项目 ID'],
      widths:[8,34,19,74,44,40,30,30,40,10,22,14,38,10,10,10,14,12,12,42,15,23,40,12,28,24,40],rows:notes},
    {name:'评论',header:['序号','所属笔记','博主','层级','评论者','评论内容','回复对象','直接回复的内容','发布时间（北京）','IP 属地','赞','已删除','图片链接','标记','评论者 ID','评论者主页','评论 ID','主评论 ID','直接回复 ID','笔记 ID','发布链接','采集任务 ID','采集条目 ID','项目','项目 ID'],
      widths:[8,32,18,12,19,55,18,39,22,13,9,10,40,20,29,42,29,29,29,29,42,40,12,24,40],rows:comments},
    {name:'图片',header:['序号','所属笔记','来源','图序','图片链接','宽','高','保存状态','图片 ID','评论 ID','主评论 ID','笔记 ID','采集任务 ID','采集条目 ID','文件 SHA256','项目','项目 ID'],
      widths:[8,32,12,8,65,9,9,18,12,29,29,29,40,12,68,24,40],rows:images}
  ]
}

export function excel(store,task){return writeTables(tables(store,task))}
