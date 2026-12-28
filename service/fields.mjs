// Only retain content fields. Session data, request headers and browsing state stay out of results.
export function mediaURL(value) {
  if(typeof value!=='string'||!value)return null
  try {
    const u=new URL(value.startsWith('//')?'https:'+value:value)
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port)return null
    u.protocol='https:'
    u.hash=''
    for(const k of [...u.searchParams.keys()]){
      if(/token|authorization|cookie|secret|signature|credential|xsec|session/i.test(k))u.searchParams.delete(k)
    }
    return u.href
  } catch {return null}
}

function person(u={}) {
  const id=u?.userId??u?.user_id??u?.id??null
  return {id,name:u?.nickname??u?.nickName??u?.name??null,
    avatar:mediaURL(u?.avatar??u?.image??u?.image_url),
    profile:id?'https://www.xiaohongshu.com/user/profile/'+encodeURIComponent(id):null}
}

function images(list) {
  return (Array.isArray(list)?list:[]).map(pic=>{
    const p=typeof pic==='string'?{url:pic}:pic??{}
    const variants=[p.urlDefault,p.url_default,p.url,p.urlPre,p.url_pre,
      ...(p.infoList??p.info_list??[]).map(x=>x.url)].map(mediaURL).filter(Boolean)
    return {url:variants[0]??null,variants:[...new Set(variants)],fileId:p.fileId??p.file_id??null,
      width:p.width??null,height:p.height??null,livePhoto:p.livePhoto??p.live_photo??null}
  })
}

function common(x,user) {
  const author=person(user)
  return {author:author.name,authorId:author.id,profile:author.profile,avatar:author.avatar,
    time:x.time??x.create_time??null,location:x.ipLocation??x.ip_location??null,
    mentions:(x.atUserList??x.at_users??x.at_user_list??[]).map(person),
    images:images(x.imageList??x.image_list??x.pictures??x.images)}
}

export function noteFields(n){
  const info=n.interactInfo??n.interact_info??{}
  const tracks=n.video?.media?.stream??{}
  return {...common(n,n.user),title:n.title??'',body:n.desc??'',type:n.type??null,
    updated:n.lastUpdateTime??n.last_update_time??null,reportedCount:info.commentCount??info.comment_count??null,
    likes:info.likedCount??info.liked_count??null,saves:info.collectedCount??info.collected_count??null,
    shares:info.shareCount??info.share_count??null,
    tags:(n.tagList??n.tag_list??[]).map(t=>({name:t.name,id:t.id,type:t.type})),
    videos:[...new Set(Object.values(tracks).flat().map(t=>mediaURL(t?.masterUrl??t?.master_url)).filter(Boolean))]}
}

export function commentFields(c) {
  const target=c.target_comment??c.targetComment
  return {...common(c,c.user_info??c.user),id:c.id,text:c.content??'',likes:c.like_count??null,
    deleted:c.content==='原评论已删除'||c.invalid===true,invalid:c.invalid??null,
    status:c.status??null,labels:(c.show_tags??[]).filter(s=>typeof s==='string'),
    replyTo:target?.id??null,replyUser:target?person(target.user_info??target.user):null,
    reportedReplies:c.sub_comment_count??null}
}
