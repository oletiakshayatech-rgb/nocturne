const {getDbStore,readDb,writeDb}=require('./_store');
const {verifyToken,getBearerToken}=require('./_auth');
const {sanitizeText,sanitizeHtml,isPlainObject}=require('./_validate');
const H={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Content-Type':'application/json'};
const out=(s,b)=>({statusCode:s,headers:H,body:JSON.stringify(b)});
function auth(e){const t=getBearerToken(e),u=t?verifyToken(t):null;return u&&u.sub&&['approved','admin'].includes(u.role)?u:null}
function safeArray(v){return Array.isArray(v)?v:[]}
function ownPost(p,u){return p&&(p.authorEmail===u.sub||p.owner===u.sub||String(p.author||'').toLowerCase()===String(u.name||'').toLowerCase())}
function clean(x,u,old){
 if(!isPlainObject(x))throw Error('Invalid draft');
 let title=sanitizeText(x.title,300),body=sanitizeHtml(x.body);
 if(!title&&!body)throw Error('Add a title or some writing first.');
 if(Buffer.byteLength(body,'utf8')>850000)throw Error('Article exceeds the 850 KB limit.');
 return {...old,id:old?.id||'wd_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),owner:u.sub,author:sanitizeText(u.name,100)||u.sub,title,subtitle:sanitizeText(x.subtitle,400),body,category:sanitizeText(x.category,60)||'Essay',excerpt:sanitizeText(x.excerpt,500),cover:sanitizeText(x.cover,180000),coverAlt:sanitizeText(x.coverAlt,300),backgroundImage:sanitizeText(x.backgroundImage,180000),backgroundOpacity:Math.max(0,Math.min(1,Number(x.backgroundOpacity??.35))),backgroundOverlay:Math.max(0,Math.min(.95,Number(x.backgroundOverlay??.55))),backgroundPosition:sanitizeText(x.backgroundPosition,40)||'center center',backgroundSize:['cover','contain'].includes(x.backgroundSize)?x.backgroundSize:'cover',theme:['gothic','academia','noir'].includes(x.theme)?x.theme:'gothic',fontFamily:sanitizeText(x.fontFamily,40)||'Georgia',fontSize:Math.max(15,Math.min(25,Number(x.fontSize)||18)),lineHeight:Math.max(14,Math.min(24,Number(x.lineHeight)||19)),textWidth:Math.max(560,Math.min(900,Number(x.textWidth)||760)),textAlign:['left','center','justify'].includes(x.textAlign)?x.textAlign:'left',tags:Array.isArray(x.tags)?x.tags.slice(0,12).map(t=>sanitizeText(t,40)):[],status:old?.status||'Draft',createdAt:old?.createdAt||new Date().toISOString(),updatedAt:new Date().toISOString(),feedback:old?.feedback||'',history:safeArray(old?.history)};
}
function keyed(db,key){if(!db[key]||typeof db[key]!=='object'||Array.isArray(db[key]))db[key]={};return db[key]}
exports.handler=async e=>{
 if(e.httpMethod==='OPTIONS')return{statusCode:200,headers:H,body:''};
 if(e.httpMethod!=='POST')return out(405,{error:'Method not allowed'});
 const u=auth(e);if(!u)return out(401,{error:'Approved writer sign-in required'});
 let b;try{b=JSON.parse(e.body||'{}')}catch{return out(400,{error:'Invalid JSON'})}
 try{
  const store=getDbStore(e),db=await readDb(store),all=safeArray(db.writerDrafts),mine=all.filter(x=>x.owner===u.sub),action=b.action;
  if(action==='admin-list'){if(u.role!=='admin')return out(403,{error:'Admin only'});return out(200,{drafts:all.filter(x=>['Submitted','Under Review'].includes(x.status)).sort((a,z)=>String(z.submittedAt||z.updatedAt).localeCompare(String(a.submittedAt||a.updatedAt)))});}
  if(action==='admin-review'){
   if(u.role!=='admin')return out(403,{error:'Admin only'});
   const d=all.find(x=>x.id===b.id);if(!d)return out(404,{error:'Submission not found'});
   if(!['Submitted','Under Review'].includes(d.status))return out(409,{error:'This submission has already been reviewed.'});
   const decision=String(b.decision||'');d.feedback=sanitizeText(b.feedback,2000);d.reviewedAt=new Date().toISOString();d.reviewedBy=u.sub;
   d.history=safeArray(d.history);d.history.push({status:decision==='approve'?'Published':decision==='changes'?'Changes Requested':'Rejected',at:d.reviewedAt,by:u.sub,note:d.feedback});
   if(decision==='changes')d.status='Changes Requested';
   else if(decision==='reject')d.status='Rejected';
   else if(decision==='approve'){
    const postId=Date.now();db.posts=safeArray(db.posts);
    db.posts.push({id:postId,title:d.title,tag:d.category||'Essay',author:d.author||d.owner,authorEmail:d.owner,owner:d.owner,subtitle:d.subtitle||'',body:d.body,thumbnail:d.cover||null,coverImage:d.cover||null,coverAlt:d.coverAlt||'',backgroundImage:d.backgroundImage||null,backgroundOpacity:d.backgroundOpacity??.35,backgroundOverlay:d.backgroundOverlay??.55,backgroundPosition:d.backgroundPosition||'center center',backgroundSize:d.backgroundSize||'cover',date:new Date().toLocaleDateString(),ts:Date.now(),updated:new Date().toISOString(),updatedTs:Date.now(),excerpt:d.excerpt||''});
    d.status='Published';d.publishedPostId=postId;
   }else return out(400,{error:'Choose approve, changes, or reject'});
   const notice=keyed(db,'writerNotifications');notice[d.owner]=safeArray(notice[d.owner]);notice[d.owner].unshift({id:'wn_'+Date.now(),type:decision,title:decision==='approve'?'Story approved and published':decision==='changes'?'Revisions requested':'Submission update',message:decision==='approve'?'“'+d.title+'” is now published.':decision==='changes'?'The editors left feedback on “'+d.title+'”.':'There is an update to “'+d.title+'”.',createdAt:d.reviewedAt,read:false});db.writerDrafts=all;await writeDb(store,db);return out(200,{draft:d});
  }
  if(action==='list')return out(200,{drafts:mine.sort((a,z)=>String(z.updatedAt).localeCompare(String(a.updatedAt)))});
  if(action==='workspace'){
   const profiles=keyed(db,'writerProfiles'),prefs=keyed(db,'writerSettings'),notifs=keyed(db,'writerNotifications'),media=safeArray(db.writerMedia).filter(x=>x.owner===u.sub);
   const posts=safeArray(db.posts).filter(p=>ownPost(p,u)),eng=db.eng||{};
   const discussions=[];for(const p of posts){const e=eng[String(p.id)]||{};for(const c of safeArray(e.comments))discussions.push({postId:p.id,postTitle:p.title,comment:c});}
   const notifications=safeArray(notifs[u.sub]).sort((a,z)=>String(z.createdAt).localeCompare(String(a.createdAt)));
   const analytics=posts.map(p=>{const e=eng[String(p.id)]||{};return{id:p.id,title:p.title,views:Number(e.views)||0,likes:Number(e.likes)||0,shares:Number(e.shares)||0,comments:safeArray(e.comments).length,category:p.tag||'Essay'};});
   return out(200,{profile:profiles[u.sub]||{displayName:u.name||'',username:(u.sub.split('@')[0]||'writer'),bio:'',avatar:'',socialLinks:[]},settings:prefs[u.sub]||{},media,notifications,discussions,analytics});
  }
  if(action==='profile-save'){
   const profiles=keyed(db,'writerProfiles'),p=b.profile||{};profiles[u.sub]={displayName:sanitizeText(p.displayName,100)||u.name,username:sanitizeText(p.username,40).toLowerCase().replace(/[^a-z0-9_-]/g,''),bio:sanitizeText(p.bio,1200),avatar:sanitizeText(p.avatar,180000),socialLinks:safeArray(p.socialLinks).slice(0,8).map(x=>({label:sanitizeText(x.label,30),url:/^https:\/\//i.test(String(x.url||''))?String(x.url).slice(0,500):''})),updatedAt:new Date().toISOString()};await writeDb(store,db);return out(200,{profile:profiles[u.sub]});
  }
  if(action==='settings-save'){
   const prefs=keyed(db,'writerSettings'),p=b.settings||{};prefs[u.sub]={theme:['gothic','academia','noir'].includes(p.theme)?p.theme:'gothic',fontFamily:['Georgia','Palatino Linotype','Courier New','Arial'].includes(p.fontFamily)?p.fontFamily:'Georgia',fontSize:Math.max(15,Math.min(25,Number(p.fontSize)||18)),lineHeight:Math.max(1.3,Math.min(2.4,Number(p.lineHeight)||1.8)),typewriter:!!p.typewriter,typingSound:!!p.typingSound,reducedMotion:!!p.reducedMotion,highContrast:!!p.highContrast,notifications:{submissions:p.notifications?.submissions!==false,feedback:p.notifications?.feedback!==false,comments:p.notifications?.comments!==false,publishing:p.notifications?.publishing!==false},privacy:{publicProfile:p.privacy?.publicProfile!==false,socialLinks:!!p.privacy?.socialLinks,activity:!!p.privacy?.activity},updatedAt:new Date().toISOString()};await writeDb(store,db);return out(200,{settings:prefs[u.sub]});
  }
  if(action==='media-save'){
   const f=b.file||{},data=String(f.data||'');if(!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(data)||data.length>750000) return out(400,{error:'Use a supported image under 550 KB.'});
   db.writerMedia=safeArray(db.writerMedia);const item={id:'wm_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,7),owner:u.sub,name:sanitizeText(f.name,120)||'Untitled image',kind:['cover','background','inline','illustration','other'].includes(f.kind)?f.kind:'other',data,alt:sanitizeText(f.alt,300),attribution:sanitizeText(f.attribution,300),createdAt:new Date().toISOString()};db.writerMedia.push(item);await writeDb(store,db);return out(200,{media:item});
  }
  if(action==='media-update'){
   const item=safeArray(db.writerMedia).find(x=>x.id===b.id&&x.owner===u.sub);if(!item)return out(404,{error:'Media not found'});
   const meta=b.meta||{};item.name=sanitizeText(meta.name,120)||item.name;item.kind=['cover','background','inline','illustration','video','other'].includes(meta.kind)?meta.kind:item.kind;item.alt=sanitizeText(meta.alt,300);item.attribution=sanitizeText(meta.attribution,300);item.updatedAt=new Date().toISOString();await writeDb(store,db);return out(200,{media:item});
  }
  if(action==='media-delete'){
   const item=safeArray(db.writerMedia).find(x=>x.id===b.id&&x.owner===u.sub);if(!item)return out(404,{error:'Media not found'});
   const used=mine.some(d=>[d.cover,d.backgroundImage,d.body].some(v=>String(v||'').includes(item.data)))||safeArray(db.posts).some(p=>ownPost(p,u)&&[p.thumbnail,p.coverImage,p.backgroundImage,p.body].some(v=>String(v||'').includes(item.data)));
   if(used)return out(409,{error:'This asset is currently used in a story. Replace it there before deleting it.'});
   db.writerMedia=db.writerMedia.filter(x=>x.id!==item.id||x.owner!==u.sub);await writeDb(store,db);return out(200,{ok:true});
  }
  if(action==='notification-read'){
   const n=keyed(db,'writerNotifications'),items=safeArray(n[u.sub]);if(b.id==='all')items.forEach(x=>x.read=true);else{const x=items.find(x=>x.id===b.id);if(x)x.read=true;}n[u.sub]=items;await writeDb(store,db);return out(200,{ok:true});
  }
  if(action==='discussion-reply'){
   const post=safeArray(db.posts).find(p=>String(p.id)===String(b.postId)&&ownPost(p,u));if(!post)return out(404,{error:'Published story not found'});
   const eng=keyed(db,'eng'),entry=eng[String(post.id)]||{likes:0,views:0,shares:0,likedBy:[],comments:[]};const comment=safeArray(entry.comments).find(c=>String(c.id||c.ts||c.createdAt)===String(b.commentId));if(!comment)return out(404,{error:'Comment not found'});
   comment.replies=safeArray(comment.replies);comment.replies.push({id:'reply_'+Date.now(),name:sanitizeText(u.name,100)||'Author',text:sanitizeText(b.text,1200),createdAt:new Date().toISOString()});if(!comment.replies[comment.replies.length-1].text)return out(400,{error:'Write a reply first.'});eng[String(post.id)]=entry;db.eng=eng;await writeDb(store,db);return out(200,{ok:true});
  }
  if(action==='save'){
   const old=b.draft?.id?mine.find(x=>x.id===b.draft.id):null;if(b.draft?.id&&!old)return out(404,{error:'Draft not found'});if(old&&!['Draft','Changes Requested'].includes(old.status))return out(409,{error:'Submitted stories are locked during review.'});
   const d=clean(b.draft,u,old),i=all.findIndex(x=>x.id===d.id&&x.owner===u.sub);if(i<0)all.push(d);else all[i]=d;db.writerDrafts=all;await writeDb(store,db);return out(200,{draft:d});
  }
  if(action==='submit'){
   const d=mine.find(x=>x.id===b.id);if(!d)return out(404,{error:'Draft not found'});if(!['Draft','Changes Requested'].includes(d.status))return out(409,{error:'Story cannot be submitted in this status.'});
   d.status='Submitted';d.submittedAt=new Date().toISOString();d.history=safeArray(d.history);d.history.push({status:'Submitted',at:d.submittedAt,by:u.sub});db.writerDrafts=all;
   const n=keyed(db,'writerNotifications');n[u.sub]=safeArray(n[u.sub]);n[u.sub].unshift({id:'wn_'+Date.now(),type:'submission',title:'Story submitted',message:'“'+d.title+'” was sent to the editorial team.',createdAt:d.submittedAt,read:false});await writeDb(store,db);return out(200,{draft:d});
  }
  if(action==='story-action'){
   const d=mine.find(x=>x.id===b.id);if(!d)return out(404,{error:'Story not found'});
   if(b.operation==='duplicate'){const copy={...d,id:'wd_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),title:'Copy of '+d.title,status:'Draft',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),submittedAt:null,reviewedAt:null,publishedPostId:null,history:[]};all.push(copy);db.writerDrafts=all;await writeDb(store,db);return out(200,{draft:copy});}
   if(b.operation==='archive'){if(['Submitted','Under Review'].includes(d.status))return out(409,{error:'A story under review cannot be archived.'});d.status='Archived';d.updatedAt=new Date().toISOString();}
   else if(b.operation==='restore'){if(d.status!=='Archived')return out(409,{error:'This story is not archived.'});d.status='Draft';d.updatedAt=new Date().toISOString();}
   else if(b.operation==='delete'){if(!['Draft','Archived'].includes(d.status))return out(409,{error:'Only drafts or archived stories can be permanently deleted.'});db.writerDrafts=all.filter(x=>x.id!==b.id||x.owner!==u.sub);}
   else return out(400,{error:'Unknown story action'});
   db.writerDrafts=all;await writeDb(store,db);return out(200,{ok:true,draft:d});
  }
  if(action==='delete'){
   const d=mine.find(x=>x.id===b.id);if(!d)return out(404,{error:'Draft not found'});if(d.status!=='Draft')return out(409,{error:'Only drafts can be deleted.'});db.writerDrafts=all.filter(x=>x.id!==b.id||x.owner!==u.sub);await writeDb(store,db);return out(200,{ok:true});
  }
  return out(400,{error:'Unknown action'});
 }catch(err){console.error('[writer]',err.stack||err);return out(500,{error:err.message||'Internal server error'});}
};