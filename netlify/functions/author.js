const {getDbStore,readDb}=require('./_store');
const {sanitizeText}=require('./_validate');
const headers={'Content-Type':'application/json','Cache-Control':'public, max-age=60'};
const out=(statusCode,body)=>({statusCode,headers,body:JSON.stringify(body)});
exports.handler=async event=>{
 if(event.httpMethod!=='GET')return out(405,{error:'Method not allowed'});
 try{
  const username=sanitizeText(event.queryStringParameters?.u,40).toLowerCase();
  if(!username)return out(400,{error:'Author username is required'});
  const db=await readDb(getDbStore(event)),profiles=db.writerProfiles&&typeof db.writerProfiles==='object'?db.writerProfiles:{};
  const entry=Object.entries(profiles).find(([,p])=>String(p.username||'').toLowerCase()===username);
  if(!entry)return out(404,{error:'Author not found'});
  const [owner,profile]=entry;
  const settings=db.writerSettings?.[owner]||{};
  if(settings.privacy?.publicProfile===false)return out(404,{error:'This author profile is private'});
  const posts=(Array.isArray(db.posts)?db.posts:[]).filter(p=>p.owner===owner||p.authorEmail===owner).map(p=>({id:p.id,title:sanitizeText(p.title,300),category:sanitizeText(p.tag,60),subtitle:sanitizeText(p.subtitle,400),excerpt:sanitizeText(p.excerpt,500),cover:p.coverImage||p.thumbnail||null,date:p.date||null}));
  return out(200,{profile:{displayName:sanitizeText(profile.displayName,100),username:sanitizeText(profile.username,40),bio:sanitizeText(profile.bio,1200),avatar:profile.avatar||'',socialLinks:settings.privacy?.socialLinks===false?[]:(Array.isArray(profile.socialLinks)?profile.socialLinks:[])},stories:posts});
 }catch(e){console.error('[author]',e.message);return out(500,{error:'Could not load author profile'});}
};