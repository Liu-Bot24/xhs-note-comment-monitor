/**
 * Runs in a browser's isolated world. Keep this function self-contained so the
 * exact same reader works with Chrome scripting, page.evaluate and local HTML.
 * No page globals, session storage, cookies, intercepted traffic or site APIs.
 */
export function pageAction(command={op:'read'}) {
  const {op}=command
  const one=(root,s)=>root?.querySelector(s)
  const many=(root,s)=>[...(root?.querySelectorAll(s) || [])]
  const clean=value=>String(value??'').replace(/[\u200b\ufeff]/g,'').replace(/\u00a0/g,' ').trim()
  const text=(el,selector)=>clean((selector?one(el,selector):el)?.textContent)
  const lines=el=>{
    if(!el)return ''
    const copy=el.cloneNode(true)
    for(const tag of many(copy,'script, style, button, .translate, .translate-btn, [aria-hidden="true"]'))tag.remove()
    for(const br of many(copy,'br'))br.replaceWith('\n')
    for(const img of many(copy,'img'))img.replaceWith(img.alt||'')
    for(const p of many(copy,'div,p'))p.after('\n')
    return clean(copy.textContent).replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n')
  }
  const visible=el=>!!el && !el.closest('[hidden], [aria-hidden=true]') &&
    (typeof el.getClientRects!=='function'||!!el.getClientRects().length) && getComputedStyle(el).visibility!=='hidden'
  const findShown=(root,sel)=>many(root,sel).find(visible)
  const safe=(value,media=false)=>{
    if(!value)return ''
    try{
      const u=new URL(value,document.baseURI)
      if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port)return ''
      if(!/(^|\.)xiaohongshu\.com$/.test(u.hostname)&&!(media&&/(^|\.)xhscdn\.(com|net)$/.test(u.hostname)))return ''
      return u.origin+u.pathname
    }catch{return ''}
  }
  const attr=(el,...names)=>names.map(k=>el?.getAttribute(k)).find(Boolean)||''
  const meta=name=>attr(one(document,'meta[property="'+name+'"],meta[name="'+name+'"]'),'content')
  const linkId=link=>(String(link||'').match(/\/(?:explore|discovery\/item|search_result|user\/profile\/[\w-]+)\/([a-f0-9]{24})(?:[/?#]|$)/i)?.[1]||'').toLowerCase()
  const url=location.href
  const currentId=linkId(location.pathname)
  const doc=document
  const container=findShown(doc,'#noteContainer, .note-detail-mask .note-container, .note-detail-wrapper .note-container, .note-container, [data-note-detail]')
  const main=container||doc
  const get=(s)=>one(main,s)
  const countValue=v=>{
    const s=clean(v).replace(/[,，\s]/g,'')
    const m=s.match(/(\d+(?:\.\d+)?)([万亿千kwKMW]?)(\+)?/)
    if(!m)return null
    const number=Number(m[1])*({万:10000,亿:1e8,千:1000,k:1000,K:1000,W:10000,w:10000,M:1e6}[m[2]]||1)
    return Number.isFinite(number)?Math.round(number):null
  }
  const roots=main===doc?doc:container
  const txt=clean(doc.body?.innerText).slice(0,3200)
  const wallText=clean(findShown(doc,'.login-container,.login-modal,.login-mask,.login-modal-container,.reds-alert, [role="alertdialog"], .captcha-box, #captcha, .verify-container, .error-page, .note-not-found')?.innerText)
  const msg=(wallText+' '+(!container||txt.length<360&&!get('#detail-desc,.desc')?txt:'')).trim()
  const respond=(state,reason)=>({state,reason})
  if (/安全限制|当前网络存在风险|安全验证|访问频繁|请完成验证|访问异常|验证后继续|操作频繁|滑动滑块|验证身份|遇到一点问题|请勿频繁/.test(msg)
    ||findShown(doc,'#captcha, #captchaMask, .captcha-box, iframe[src*="captcha"]'))return respond('blocked','小红书要求验证或限制了访问')
  if (/登录后查看|扫码登录|登录后继续|请先登录|请登录后|手机号登录|登录查看更多|登录后浏览/.test(msg)
    || findShown(doc,'.login-container,.login-mask,.login-modal,.login-modal-container'))return respond('blocked','请先在小红书登录')
  if(/当前笔记暂时无法浏览|该笔记已被删除|笔记不存在|笔记已删除|笔记已失效|内容不可见|作者已设置隐私|内容无法展示|暂时无法查看|笔记已被删除|该内容暂无法查看|看不到这篇笔记/.test(msg))
    return respond('unavailable','笔记已删除、不可见或链接失效')
  if(/^\/(?:website-login|login|security|captcha|404\/auth)(?:\/|$)/.test(location.pathname))
    return respond('blocked','小红书要求登录或验证')
  if(command.expected && currentId && currentId!==command.expected)return respond('moved','页面已经切换，请核对链接')
  function scrollable(el){
    let panel
    for(let node=el;node&&node!==doc.body;node=node.parentElement){
      if(!/auto|scroll|overlay/.test(getComputedStyle(node).overflowY))continue
      if(node.scrollHeight>node.clientHeight+3)return node
      if(!panel&&node.matches('.note-scroller,.comments-container,.interaction-container,.feeds-container'))panel=node
    }
    return panel||doc.scrollingElement||doc.documentElement
  }
  function forward(origin){
    const box=scrollable(origin)
    const before=box.scrollTop
    const delta=Math.max(320,Math.round(box.clientHeight*.84))
    box.scrollTop=Math.min(box.scrollHeight,before+delta)
    if(box.scrollTop===before)box.dispatchEvent(new Event('scroll'))
    return {state:'advanced',moved:box.scrollTop!==before,bottom:box.scrollTop+box.clientHeight>=box.scrollHeight-4}
  }
  if(op==='filter'){
    if(!location.pathname.startsWith('/search_result'))return respond('waiting','搜索页尚未加载')
    const allowed=['全部','图文','视频','最新','最热','最多点赞','综合']
    const terms=(command.terms||[]).filter(x=>allowed.includes(x))
    if(!terms.length)return respond('unsupported','筛选条件有误')
    const targets=many(doc,'.filter-panel .filters-item,.filter-panel .filter-item,.filter-panel .tag,.filters .filter-item,.filter-panel button,.filter-panel span,.filter-panel div,.search-filter .filter-item,.search-filter button,.search-layout .channel,.reds-tabs-list .reds-tab-item,.filter-container [role=option],.filter-container [role=tab],.filter-menu [role=menuitem],.filter-wrapper .filter-item,.filters .filters-item')
    const match=targets.find(e=>visible(e)&&terms.includes(text(e))&&e.childElementCount<3&&!e.closest('a,form,[disabled]'))
    if(match){
      if(!match.matches('.active,.selected,.is-active,[aria-selected=true],[aria-pressed=true]'))match.click()
      return {state:'chosen',label:text(match)}
    }
    const trigger=many(doc,'.filter-container .filter,.filter-wrapper .filter,.filter-container .filter-text,.filter-box,.filter-trigger,.filter,button')
      .find(e=>visible(e)&&text(e)==='筛选'&&!e.closest('form,a'))
    if(trigger&&command.open){
      trigger.dispatchEvent(new MouseEvent('mouseenter',{bubbles:true}))
      trigger.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}))
      if(!findShown(doc,'.filter-panel,.filter-menu,.filters'))trigger.click()
    }
    return respond('waiting','没有找到该筛选项')
  }
  if(op==='list'||op==='listMore'){
    if(currentId)return respond('moved','列表已切换到笔记')
    const scope=findShown(doc,'.feeds-container,.feeds-page,.notes-container,.board-container,.note-list,.search-layout,main')||doc
    const selector='a[href*="/explore/"],a[href*="/discovery/item/"],a[href*="/search_result/"],a[href*="/user/profile/"]'
    const anchors=many(scope,selector).filter(el=>el.href && linkId(el.href) && visible(el))
    if(op==='listMore')return forward(anchors.at(-1)||one(scope,'.note-item')||scope.body||scope)
    const hrefs=[...new Set(anchors.map(a=>a.href))]
    const isEnd=!!findShown(scope,'.end-container,.no-more,.no-data,.empty-container,.end-of-list')||
      /没有更多了|暂时没有找到|没找到相关|暂无相关笔记|已经到底了/.test(clean(doc.body?.innerText).slice(-300))
    return {state:'list',hrefs,end:isEnd}
  }
  const commentsEl=get('.comments-container,.comments-el,.comment-list,[data-comments]')
  const hasNote=!!container||!!get('#detail-title,#detail-desc,.note-content')||!!(currentId && (meta('og:title')||meta('og:description')))
  if(!hasNote)return respond('waiting','还没有找到笔记正文')
  const noteId=currentId||linkId(one(doc,'link[rel=canonical]')?.href)||linkId(meta('og:url'))||command.expected
  if(!noteId)return respond('waiting','还没有找到笔记编号')
  const titleEl=get('#detail-title,.note-content .title,.note-title,[data-note-title]')
  const bodyEl=get('#detail-desc,.note-content .desc,.note-desc,.note-content [itemprop=articleBody],[data-note-body]')
  const title=text(titleEl)||(!container&&clean(meta('og:title')).replace(/\s*[-_]\s*小红书.*$/,''))||''
  const body=lines(bodyEl)||(!container&&clean(meta('og:description')||meta('description')))||''
  const authorEl=get('.author-wrapper .author .name,.author-container .author .name,.author-wrapper .name,.author-wrapper a[href*="/user/profile/"],.note-author .name,[data-note-author]')
  const authorLink=authorEl?.closest('a')||get('.author-wrapper a[href*="/user/profile/"],.note-author a[href*="/user/profile/"]')
  const commentItems=many(commentsEl||main,'.comment-item, [data-comment-id]').filter(el=>
    visible(el)&&!el.parentElement?.closest('.comment-item[data-comment-id] .comment-item [data-comment-id]')&&
    (el.matches('.comment-item')||!el.querySelector('.comment-item')&&!el.parentElement?.closest('.comment-item')))
  const totalEl=one(commentsEl,'.total,.comments-count,.comment-count,.comments-title')||get('.interact-container .chat-wrapper .count,.engage-bar .chat-wrapper .count,.interact-container .comment-wrapper .count,[data-note-comments]')
  const totalText=text(totalEl)||meta('og:xhs:note_comment')||''
  const total=countValue(totalText)
  const approx=/[万亿千kKwW+]/.test(totalText)
  const empty=/暂无评论|还没有评论|还没有人评论|暂时还没有评论|抢首评/.test(text(commentsEl))
  const noteMeta=get('.note-content .date,.note-content .publish-time,.note-date,.note-content time')
  function dateParts(node){
    if(!node)return {time:'',location:''}
    const spans=many(node,'span,time').filter(s=>s.parentElement===node).map(el=>text(el)).filter(Boolean)
    const copy=node.cloneNode(true)
    for(const s of many(copy,'svg,button,.action,.more-options'))s.remove()
    const flat=clean(copy.textContent)
    const locEl=one(node,'.location,.ip-location,.address')
    const datePart=spans[0]
    let location=text(locEl)||spans[1]||''
    let time=attr(node,'datetime')||datePart||flat
    if(!location){
      const pieces=flat.match(/^((?:(?:发布于|编辑于)\s*)?(?:(?:\d{4}[-./年])?\d{1,2}[-./月]\d{1,2}日?|刚刚|今天|昨天|前天|\d+\s*(?:分钟|小时|天|周|个月|秒)前)(?:\s+\d{1,2}:\d{2})?)\s+([\u4e00-\u9fff·]{2,14})$/)
      if(pieces){time=pieces[1];location=pieces[2]}
    }
    if(location && time.endsWith(location)) time=clean(time.slice(0,-location.length))
    return {time,location}
  }
  const tags=[...new Set(many(bodyEl,'.tag,a[href*="keyword="],a[href*="/search_result"],[data-topic]').map(x=>text(x)).filter(v=>v.startsWith('#')))]
  const gallery=many(main,'.note-slider-img,.note-slider img,.swiper-slide img,.media-container img, .note-image img')
    .map(x=>safe(attr(x,'data-src','src')||x.currentSrc,true)).filter(Boolean)
  const at=dateParts(noteMeta)
  const note={id:noteId,url:'https://www.xiaohongshu.com/explore/'+noteId,title,body,author:text(authorEl)||meta('author'),
    authorURL:safe(authorLink?.href),time:at.time,location:at.location,tags:tags.join(' '),
    type:get('.media-container video,video.note-video,.note-video,.video-player')||meta('og:type').includes('video')?'视频':gallery.length||bodyEl?'图文':'',
    likes:countValue(text(get('.interact-container .like-wrapper .count,.engage-bar .like-wrapper .count,[data-note-likes]'))||meta('og:xhs:note_like')),
    saves:countValue(text(get('.interact-container .collect-wrapper .count,.engage-bar .collect-wrapper .count,[data-note-saves]'))||meta('og:xhs:note_collect')),
    commentCount:empty&&!total?0:total,approx,images:[...new Set(gallery.length?gallery:[safe(meta('og:image'),true)].filter(Boolean))],
    preview:!container&&!bodyEl}
  if(!title&&!body&&!gallery.length&&!get('video')&&!commentItems.length)return respond('waiting','没有识别到笔记内容')
  if(note.preview&&/小红书|发现真实|标记我的生活|登录|验证码|访问受限/.test(title)&&!bodyEl&&!commentItems.length)return respond('waiting','只看到了小红书的通用页面')
  const candidate=commentsEl||main
  const moreButtons=many(candidate,'.show-more, .more-replies, .show-more-replies, .view-more, .more-reply, .reply-more, .show-more-container, .open-more, [data-more-replies], button, [role=button], .reply-container > div')
    .filter(el=>visible(el)&&!el.closest('a,form,[contenteditable=true],.reply-input')&&
      /^(?:展开|查看|加载|显示)(?:(?:其余|更多|剩余|全部|其他)?(?:\d+(?:\.\d+)?[万+]?)?条?)?(?:评论|回复)(?:\(\d+\))?[>›⌄↓]*$/.test(text(el).replace(/\s/g,'')))
  if(op==='more'){
    const btn=command.replies!==false&&!command.skipExpand&&moreButtons.find(n=>!n.matches('[disabled],[aria-disabled=true]'))
    if(btn){
      const key=(btn.closest('.parent-comment')?.querySelector('.comment-item')?.id||'')+text(btn)
      btn.scrollIntoView({block:'nearest'})
      btn.click()
      return {state:'expand',key}
    }
    return forward(commentItems.at(-1)||commentsEl||get('.note-content')||roots.body||roots)
  }
  const itemId=el=>clean(attr(el,'data-comment-id','data-id')||el?.id?.replace(/^(comment|reply)[-_]/,'')).slice(0,200)
  function parseComment(el) {
    const parent=el.closest('.parent-comment,.comment-thread,[data-thread-id]')
    const top=parent?.querySelector('.comment-item,[data-comment-id]')
    const nested=!!el.closest('.reply-container,.reply-list,.sub-comments,.reply-item,.sub-comment,[data-reply]')||
      !!(top&&top!==el)||!!attr(el,'data-parent-id','data-root-id')
    const nick=one(el,'.author-wrapper .author a.name,.author-wrapper a.name,.author a.name,.author .name,a.name,.comment-user-name,[data-username], .user-name')
    const nickLink=nick?.closest('a[href*="/user/profile/"]')||one(el,'.author a[href*="/user/profile/"]')
    const name=text(nick)||attr(nick,'data-username')||text(one(el,'.author-wrapper .author'))
    const content=one(el,'.right > .content,.comment-content,.content .note-text,.content,[data-comment-content],.text')
    const body=lines(content)
    const photos=[...new Set(many(el,'.comment-image img,.comment-image-list img,.content img:not(.emoji),.comment-img img,.media img')
      .map(img=>safe(attr(img,'src','data-src'),true)).filter(Boolean))]
    const at=dateParts(one(el,'.info .date,.date,.time,time,.comment-time'))
    const replyTo=one(el,'.reply-name,.reply-to,.reply-username,.reply .name,.content .reply-user,.content .reply-target')
    if(!body&&!photos.length)return null
    return {id:itemId(el),depth:nested?2:1,rootId:attr(el,'data-root-id')||(nested&&top&&top!==el?itemId(top):''),
      parentId:attr(el,'data-parent-id','data-target-comment-id'),replyTo:text(replyTo),author:name,authorURL:safe(nickLink?.href),
      body,time:at.time,location:at.location,likes:countValue(text(el,'.interactions .like .count,.like-wrapper .count,.like-count,.like .count,[data-likes]')),
      authorReply:!!one(el,'.author-tag,.author-label,.is-author')||many(el,'.author-wrapper span').some(s=>text(s)==='作者'),
      images:photos}
  }
  const comments=command.notesOnly?[]:commentItems.map(parseComment).filter(Boolean)
  const end=empty||!!findShown(candidate,'.end-container,.no-more,.comment-end,.comments-end,[data-list-end]')||
    /没有更多了|已显示全部|没有更多评论|已经到底了|到底啦|^-?\s*THE END\s*-?$/im.test(clean(commentsEl?.innerText).slice(-80))
  const commentBlock=!!commentsEl&&/登录后(?:查看|展开)|登录查看更多|登录后可见/.test(clean(commentsEl.innerText).slice(-150))
  return {state:'ready',note,comments,end,more:moreButtons.length,commentBlock,
    loading:!!findShown(candidate,'.loading,.loading-container,[aria-busy=true]'),unread:command.notesOnly?0:commentItems.length-comments.length}
}
