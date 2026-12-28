export const site='https://www.xiaohongshu.com'
export const id=i=>String(i).padStart(24,'0')
export const direct=i=>site+'/explore/'+id(i)
export const mobile=i=>site+'/discovery/item/'+id(i)
export const short='https://xhslink.com/o/demo-link'
export const board=site+'/board/demo-album'
export const gate='<div class="error-page">安全限制 当前网络存在风险，请稍后重试</div>'
export const deleted='<div class="note-not-found">当前笔记暂时无法浏览</div>'
export const login='<div class="login-container">登录后查看</div>'
export const wrap=body=>'<!doctype html><html lang="zh"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px sans-serif;color:#223} .note-scroller{overflow:auto;max-height:480px}.comment-item{min-height:145px}.reply-container{padding-left:26px} .note-item{display:block;height:80px} .note-item a {display:block;padding:10px}</style><body>'+body+'</body></html>'

function row(c,nick,body,extra=''){
 return '<div class="comment-item" id="comment-'+id(c)+'" '+extra+'><div class="right"><div class="author-wrapper"><div class="author"><a class="name" href="/user/profile/'+id(c)+'?from=test">'+nick+'</a>'+(nick==='小苔'?' <span class="author-tag">作者</span>':'')+'</div></div><div class="content"><span class="note-text">'+body+'</span></div>'+
 '<div class="info"><div class="date"><span>3天前</span><span>浙江</span></div><div class="interactions"><span class="like"><span class="count">23</span></span></div></div></div></div>'
}
export function note(number=1,{empty=false,extra='',total=5,load=true,fold=true,end=true,gateOnScroll=false}={}){
 const title=number===1?'沿着运河走到花市':number===2?'周末在家做草莓蛋糕':'傍晚的窗边'
 const main=row(100,'山楂','从地铁站走过去远吗？')
 const secondary=row(101,'小苔','出站后步行十分钟。')
 const last=row(102,'阿秋','谢谢！<img class="emoji" alt="[比心]">','data-parent-id="'+id(101)+'"').replace('class="note-text"','class="note-text"').replace('谢谢！','<span class="reply-name">小苔</span> 谢谢！')
 const more='<div class="parent-comment">'+row(103,'阿喜','可以带小狗去吗？')+'<div class="reply-container">'+row(104,'小苔','室外可以。')+'</div></div>'
 const body='<div id="noteContainer" class="note-container"><div class="media-container"><img alt="照片" src="https://sns-webpic-qc.xhscdn.com/example/sample?sim=volatile"></div>'+
 '<div class="interaction-container"><div class="author-container"><div class="author-wrapper"><div class="author"><a href="/user/profile/'+id(88)+'" class="name">小苔</a></div></div></div>'+
 '<div class="note-scroller"><div class="note-content"><div id="detail-title" class="title">'+title+'</div>'+
 '<div id="detail-desc" class="desc"><span class="note-text">天气很好，出发！<br>第二行 <a class="tag">#周末</a> <img alt="🌸"></span></div><div class="date">2026-12-20 浙江</div></div>'+
 '<div class="comments-el"><div class="comments-container"><div class="total">共 '+(empty?0:total)+' 条评论</div><div class="list-container">'+
 (empty?'<span>暂无评论</span>':'<div class="parent-comment">'+main+'<div class="reply-container">'+secondary+(fold?'<button type="button" class="show-more">展开 1 条回复</button>':last)+'</div></div>')+
 extra+'</div></div></div></div><div class="interact-container"><div class="engage-bar"><span class="like-wrapper"><span class="count">1.2万</span></span><span class="collect-wrapper"><span class="count">346</span></span></div></div>'+
 '<button id="never" onclick="document.body.dataset.sent=1">回复</button></div></div>'
 return body+'<script>const btn=document.querySelector(".show-more");btn?.addEventListener("click",()=>btn.outerHTML='+JSON.stringify(last)+');'+
 'const box=document.querySelector(".note-scroller");let loaded=false;box.addEventListener("scroll",()=>{if(loaded||box.scrollTop+box.clientHeight<box.scrollHeight-3)return;loaded=true;'+
 (gateOnScroll?'document.body.insertAdjacentHTML("beforeend",'+JSON.stringify(login)+');':load&&!empty?'document.querySelector(".list-container").insertAdjacentHTML("beforeend",'+JSON.stringify(more+(end?'<div class="end-container">没有更多了</div>':''))+');':'')+'});</script>'
}
export function list(assort=[1,2,1,3],filters=true){
 return '<main class="search-layout">'+(filters?'<div class="filter-panel"><button class="filter-item" onclick="this.classList.add(\'active\')">最新</button><button class="filter-item" onclick="this.classList.add(\'active\')">图文</button></div>':'')+
 '<div class="feeds-container">'+assort.map(i=>'<section class="note-item"><a href="/explore/'+id(i)+'?from=mock" class="cover">第 '+i+' 篇</a></section>').join('')+
 '<div class="end-container">没有更多了</div></div></main>'
}
export async function fixture(ctx,options={}){
 const requests=[]
 await ctx.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url())
   if(url.protocol==='chrome-extension:')return route.continue()
   if(req.resourceType()!=='document')return route.abort()
   requests.push(url.pathname)
   // Playwright only routes the first request of an HTTP redirect chain when offline.
   if(url.href===short)return route.fulfill({contentType:'text/html',body:wrap('<script>setTimeout(()=>location.replace('+JSON.stringify(mobile(1)+'?demo=hidden')+'),15)</script>')})
   if(url.origin!==site)return route.abort()
   const n=Number(url.pathname.split('/').at(-1))
   const html=options.resolve?.(url)??(url.pathname.startsWith('/board/')||url.pathname==='/search_result'?list():n===4?gate:n===5?deleted:n===6?login:note(n,{empty:n===2}))
   return route.fulfill({contentType:'text/html; charset=utf-8',body:wrap(html)})
 })
 return requests
}
