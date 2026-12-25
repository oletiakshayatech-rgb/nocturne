/* ══════════════════════════════════════════════════════════════
   PRIVATE — The Literary Study collections. ADMINISTRATOR ONLY.
   Separate blob keys per collection (never in public `db`):
     journal-db, ideas-db, tasks-db, calendar-db, research-db,
     projects-db, meetings-db, moodboards-db, changelog-db, audit-db
   Every op re-verifies the signed token server-side (role=admin).
   Generic record engine: list/create/update(rev-checked)/remove/setFlags.
   Actions: {collection, op:'list'|'create'|'update'|'remove'|'setFlags', ...}
   Backup:  op:'export' -> whitelisted snapshot + checksum (admin only)
            op:'backupHistory' -> recorded exports (metadata only)
   Audit:   security-relevant ops appended to audit-db WITHOUT content.
   ══════════════════════════════════════════════════════════════ */
const crypto = require('crypto');
const { getDbStore, readDb, writeDb } = require('./_store');
const { verifyToken, getBearerToken } = require('./_auth');
const { sanitizeText, sanitizeHtml } = require('./_validate');

const HEADERS = { 'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Content-Type':'application/json' };
const COLLECTIONS = { journal:'journal-db', ideas:'ideas-db', tasks:'tasks-db', calendar:'calendar-db', research:'research-db', projects:'projects-db', meetings:'meetings-db', moodboards:'moodboards-db', changelog:'changelog-db', cases:'cases-db' };
const AUDIT_KEY = 'audit-db';
const MAX_BODY = 200000;

function json(s,b){ return {statusCode:s, headers:HEADERS, body:JSON.stringify(b)}; }
function requireAdmin(e){ const t=getBearerToken(e); const p=t?verifyToken(t):null; return (p&&p.role==='admin')?p:null; }
function requireUser(e){ const t=getBearerToken(e); const p=t?verifyToken(t):null; return p||null; }

/* ── Investigation Canvas access control (server-side, per case) ──
   Default: NO access. An administrator has full access. An approved
   writer has access ONLY to cases where an admin has granted them a
   specific, optionally-expiring grant (view/contributor/editor),
   enforced on EVERY request here — never by hiding UI elements.
   Grants live in case-grants-db; permission requests in case-requests-db.
   Neither key is ever read by the public endpoint (db.js) or notes.js,
   and grants/requests are filtered per-user before anything returns. */
const GRANTS_KEY='case-grants-db';
const REQUESTS_KEY='case-requests-db';
const PERM_LEVELS=['view','contributor','editor'];
const LEVEL_RANK={view:1,contributor:2,editor:3};
function isExpired(g){ return g.expiresAt && Date.now()>Date.parse(g.expiresAt); }
function activeGrant(grants, email, caseId){
  return grants.find(g=>!g.revoked && !isExpired(g) &&
    String(g.userEmail).toLowerCase()===String(email).toLowerCase() &&
    String(g.caseId)===String(caseId)) || null;
}
async function readGrants(store){ return readColl(store,GRANTS_KEY); }
async function writeGrants(store,g){ await writeColl(store,GRANTS_KEY,g); }
async function readRequests(store){ return readColl(store,REQUESTS_KEY); }
async function writeRequests(store,r){ await writeColl(store,REQUESTS_KEY,r); }
function canAccess(grants, caller, caseId, needLevel){
  if(!caller) return false;
  if(caller.role==='admin') return true;
  if(caller.role!=='approved') return false;
  const g=activeGrant(grants, caller.sub, caseId);
  if(!g) return false;
  if(needLevel) return (LEVEL_RANK[g.level]||0) >= (LEVEL_RANK[needLevel]||99);
  return true;
}
/* A case summary safe to show a non-admin: no canvas, no confidential notes. */
function caseSummarySafe(c){
  return { id:c.id, title:c.title||'', description:c.description||'', status:c.status||'Active',
    cover:c.cover||'', tags:Array.isArray(c.tags)?c.tags:[], pinned:!!c.pinned,
    createdAt:c.createdAt, updatedAt:c.updatedAt, objectCount:(c.canvas&&c.canvas.objects)?c.canvas.objects.length:0 };
}
/* Strip confidential admin-only material (privateNotes) for non-admins. */
function caseForCaller(c, caller){
  if(caller && caller.role==='admin') return c;
  const copy=JSON.parse(JSON.stringify(c));
  delete copy.privateNotes;
  return copy;
}
function newId(){ return Date.now().toString(36)+'-'+crypto.randomBytes(6).toString('hex'); }
function checksum(str){ return crypto.createHash('sha256').update(str).digest('hex').slice(0,16); }

async function readColl(store,key){
  let raw; try{ raw=await store.get(key); }catch(e){ throw new Error('read '+key+': '+e.message); }
  if(!raw) return [];
  try{ const p=JSON.parse(raw); return Array.isArray(p)?p:(Array.isArray(p.records)?p.records:[]); }catch(e){ return []; }
}
async function writeColl(store,key,records){ await store.set(key, JSON.stringify({records})); }
async function audit(store,admin,action,collection,meta){
  try{
    const log=await readColl(store,AUDIT_KEY);
    log.push({ id:newId(), at:new Date().toISOString(), actor:admin.sub||'admin', action, collection, meta: meta||null });
    await writeColl(store,AUDIT_KEY, log.slice(-500));
  }catch(e){ /* audit must never break the operation */ }
}
function cleanStr(v){
  // Shared sanitizeHtml covers quoted handlers; also strip unquoted ones
  // (e.g. onerror=alert(1)) and any remaining <script>/<iframe> tags.
  return sanitizeHtml(v)
    .replace(/\son\w+\s*=\s*[^\s>]+/gi,'')
    .replace(/<\/?\s*(script|iframe)[^>]*>/gi,'');
}
function cleanFields(body, rec){
  const n=rec||{};
  const skip=['id','rev','createdAt','updatedAt','collection','op','action'];
  for(const k of Object.keys(body)){
    if(skip.includes(k)) continue;
    const v=body[k];
    if(typeof v==='string') n[k]=cleanStr(v).slice(0,MAX_BODY);
    else if(Array.isArray(v)) n[k]=v.map(x=>typeof x==='string'?sanitizeText(x,120):x).slice(0,50);
    else if(v===null||typeof v==='number'||typeof v==='boolean') n[k]=v;
    else if(typeof v==='object') n[k]=JSON.parse(JSON.stringify(v));
  }
  return n;
}

/* ── Investigation Canvas: deep-clean a case canvas payload ──
   Canvas state is nested (objects/connections/groups), so the generic
   shallow cleaner is not enough: every string is HTML-sanitized, URLs
   restricted to http(s)/mailto/#//data:image, numbers clamped, arrays
   capped. Image binaries are never accepted here — only references
   (URLs or data:image refs produced by the client's compressor are
   length-capped; large uploads belong in external storage). */
const CANVAS_MAX_OBJECTS = 600;
const CANVAS_MAX_CONNECTIONS = 600;
function safeUrl(v){
  if(typeof v!=='string') return '';
  const s=v.trim();
  if(/^(https?:\/\/|mailto:|#|\/)/i.test(s)) return s.slice(0,2000);
  if(/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(s)) return s.slice(0,400000);
  return '';
}
function num(v, dflt, min, max){
  const n=Number(v);
  if(!Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}
function cleanCanvasObj(o){
  if(!o || typeof o!=='object') return null;
  const type = String(o.type||'note').slice(0,24);
  const out = {
    id: String(o.id||'').slice(0,64) || newId(),
    type: ['note','image','website','document','quote','video','heading','section','checklist','divider','palette','link'].includes(type) ? type : 'note',
    x:num(o.x,0,-100000,100000), y:num(o.y,0,-100000,100000),
    w:num(o.w,260,40,4000), h:num(o.h,160,30,4000),
    rot:num(o.rot,0,-180,180), z:num(o.z,1,0,100000),
    groupId: typeof o.groupId==='string' ? o.groupId.slice(0,64) : null,
    pinned: !!o.pinned, collapsed: !!o.collapsed,
    theme: ['parchment','burgundy','gold','charcoal','clear'].includes(String(o.theme||'')) ? String(o.theme) : '',
    title: typeof o.title==='string' ? cleanStr(o.title).slice(0,300) : '',
    body: typeof o.body==='string' ? cleanStr(o.body).slice(0,20000) : '',
    url: safeUrl(o.url),
    src: safeUrl(o.src),
    caption: typeof o.caption==='string' ? cleanStr(o.caption).slice(0,500) : '',
    alt: typeof o.alt==='string' ? cleanStr(o.alt).slice(0,300) : '',
    attribution: typeof o.attribution==='string' ? cleanStr(o.attribution).slice(0,500) : '',
    domain: typeof o.domain==='string' ? sanitizeText(o.domain,200) : '',
    quote: typeof o.quote==='string' ? cleanStr(o.quote).slice(0,5000) : '',
    author: typeof o.author==='string' ? cleanStr(o.author).slice(0,300) : '',
    source: typeof o.source==='string' ? cleanStr(o.source).slice(0,500) : '',
    page: typeof o.page==='string' ? sanitizeText(o.page,60) : '',
    interpretation: typeof o.interpretation==='string' ? cleanStr(o.interpretation).slice(0,5000) : '',
    fileName: typeof o.fileName==='string' ? sanitizeText(o.fileName,300) : '',
    fileType: typeof o.fileType==='string' ? sanitizeText(o.fileType,120) : '',
    fileSize: typeof o.fileSize==='number' ? num(o.fileSize,0,0,1e9) : 0,
    videoId: typeof o.videoId==='string' ? sanitizeText(o.videoId,64) : '',
    channel: typeof o.channel==='string' ? cleanStr(o.channel).slice(0,300) : '',
    timestampNote: typeof o.timestampNote==='string' ? cleanStr(o.timestampNote).slice(0,1000) : '',
    dateAccessed: typeof o.dateAccessed==='string' ? sanitizeText(o.dateAccessed,40) : '',
    color: typeof o.color==='string' && /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(o.color.trim()) ? o.color.trim() : '',
    tags: Array.isArray(o.tags) ? o.tags.filter(x=>typeof x==='string').map(x=>sanitizeText(x,60)).slice(0,12) : [],
    items: Array.isArray(o.items) ? o.items.filter(x=>x&&typeof x==='object').slice(0,50).map(x=>({ title: sanitizeText(String(x.title||''),200), done: !!x.done })) : [],
    colors: Array.isArray(o.colors) ? o.colors.filter(x=>typeof x==='string'&&/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(x.trim())).map(x=>x.trim()).slice(0,20) : [],
    linkedCaseId: typeof o.linkedCaseId==='string' ? o.linkedCaseId.slice(0,64) : ''
  };
  return out;
}
function cleanCanvas(canvas){
  if(!canvas || typeof canvas!=='object') return null;
  const objects = (Array.isArray(canvas.objects)?canvas.objects:[])
    .map(cleanCanvasObj).filter(Boolean).slice(0,CANVAS_MAX_OBJECTS);
  const ids = new Set(objects.map(o=>o.id));
  const connections = (Array.isArray(canvas.connections)?canvas.connections:[])
    .filter(c=>c&&typeof c==='object'&&ids.has(String(c.from))&&ids.has(String(c.to)))
    .slice(0,CANVAS_MAX_CONNECTIONS)
    .map(c=>({
      id:String(c.id||newId()).slice(0,64),
      from:String(c.from), to:String(c.to),
      style:['straight','curve','arrow','dashed'].includes(String(c.style))?String(c.style):'curve',
      color: typeof c.color==='string'&&/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c.color.trim())?c.color.trim():'#C6A15B',
      label: typeof c.label==='string'?cleanStr(c.label).slice(0,300):''
    }));
  const groups = (Array.isArray(canvas.groups)?canvas.groups:[])
    .filter(g=>g&&typeof g==='object').slice(0,200)
    .map(g=>({
      id:String(g.id||newId()).slice(0,64),
      title: typeof g.title==='string'?sanitizeText(g.title,200):'Section',
      x:num(g.x,0,-100000,100000), y:num(g.y,0,-100000,100000),
      w:num(g.w,500,100,8000), h:num(g.h,340,80,8000),
      color: typeof g.color==='string'&&/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(g.color.trim())?g.color.trim():'',
      collapsed: !!g.collapsed,
      z: num(g.z,1,0,100000)
    }));
  const vp = (canvas.viewport&&typeof canvas.viewport==='object') ? canvas.viewport : {};
  return {
    objects, connections, groups,
    viewport:{ x:num(vp.x,0,-100000,100000), y:num(vp.y,0,-100000,100000), k:num(vp.k,1,0.05,4) },
    background:['dark','parchment','grid','dots','paper-dark'].includes(String(canvas.background))?String(canvas.background):'dots'
  };
}
function cleanCaseMeta(body, rec){
  const n=rec||{};
  const str=(v,max)=>typeof v==='string'?cleanStr(v).slice(0,max):undefined;
  const put=(k,v)=>{ if(v!==undefined) n[k]=v; };
  put('title', str(body.title,200));
  put('description', str(body.description,2000));
  put('privateNotes', str(body.privateNotes,5000)); /* admin-only; stripped for writers */
  put('status', typeof body.status==='string' && ['Active','In Progress','Review','Completed','Archived'].includes(body.status) ? body.status : undefined);
  put('cover', typeof body.cover==='string' ? safeUrl(body.cover) : undefined);
  if(Array.isArray(body.tags)) n.tags=body.tags.filter(x=>typeof x==='string').map(x=>sanitizeText(x,60)).slice(0,12);
  if(body.pinned!==undefined) n.pinned=!!body.pinned;
  if(body.archived!==undefined) n.archived=!!body.archived;
  return n;
}

/* ── Reports: private case → explicit public post ──
   A report is a snapshot built from SELECTED canvas objects. Nothing is
   public until an administrator approves AND publishes it, at which
   point exactly one post is written to the public db (the same posts
   array every reader already sees). The case/canvas/object ids are
   never copied into the public post. Unpublishing/revoking removes
   that post immediately; reads then 404 for the public. */
function buildReportHtml(caseRec, selectedObjects){
  const esc=s=>String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const byId={}; (caseRec.canvas.objects||[]).forEach(o=>{ byId[String(o.id)]=o; });
  const conns=(caseRec.canvas.connections||[]).filter(cn=>byId[cn.from]&&byId[cn.to]&&selectedObjects.has(String(cn.from))&&selectedObjects.has(String(cn.to)));
  const linkLabel={}; conns.forEach(cn=>{ (linkLabel[cn.to]=linkLabel[cn.to]||[]).push(cn.from); });
  function srcLine(o){
    const parts=[];
    if(o.type==='quote'&&o.quote) parts.push('“'+esc(o.quote)+'”'+(o.author?' — '+esc(o.author):'')+(o.source?' ('+esc(o.source)+(o.page?', p. '+esc(o.page):'')+')':''));
    else if(o.type==='website'&&o.url) parts.push(esc(o.title||o.domain||o.url)+' — <a href="'+esc(o.url)+'" rel="noopener noreferrer">'+esc(o.url)+'</a>');
    else if(o.type==='video'&&o.videoId) parts.push(esc(o.title||'Video')+(o.channel?' — '+esc(o.channel):'')+' — https://www.youtube.com/watch?v='+esc(o.videoId));
    else if(o.type==='document') parts.push(esc(o.fileName||o.title||'Document'));
    else if(o.type==='image'&&o.src) parts.push('<img src="'+esc(o.src)+'" alt="'+esc(o.alt||'')+'">');
    else if(o.type==='link') parts.push(esc(o.title||'Linked case'));
    if(o.body) parts.push(esc(o.body).replace(/\n/g,'<br>'));
    if(o.interpretation) parts.push('<em>'+esc(o.interpretation)+'</em>');
    return parts.join('<br>');
  }
  let html='';
  const notes=selectedObjects.size? (caseRec.canvas.objects||[]).filter(o=>selectedObjects.has(String(o.id))&&(o.type==='note'||o.type==='heading'||o.type==='section'))
                                  : (caseRec.canvas.objects||[]).filter(o=>o.type==='note'||o.type==='heading'||o.type==='section');
  const sources=(caseRec.canvas.objects||[]).filter(o=>(selectedObjects.size?selectedObjects.has(String(o.id)):true)&&!(o.type==='note'||o.type==='heading'||o.type==='section'));
  if(notes.length){ html+='<h2>Findings</h2>'; notes.forEach(o=>{ html+=(o.title?'<h3>'+esc(o.title)+'</h3>':'')+(o.body?'<p>'+esc(o.body).replace(/\n/g,'<br>')+'</p>':''); }); }
  if(sources.length){
    html+='<h2>Evidence &amp; references</h2>';
    sources.forEach(o=>{
      html+='<p>'+srcLine(o)+'</p>';
      if(o.caption) html+='<p><em>'+esc(o.caption)+'</em></p>';
      const parents=(linkLabel[String(o.id)]||[]).map(id=>byId[id]).filter(Boolean);
      parents.forEach(p=>{ if(p.title) html+='<p class="muted">Related finding: '+esc(p.title)+'</p>'; });
    });
  }
  html+='<p><em>Prepared from a private Nocturne investigation. Only the material above was approved for publication.</em></p>';
  return html;
}
async function exportSnapshot(storeKeys, store){
  const data={};
  for(const [name,key] of Object.entries(storeKeys)){
    let raw=null; try{ raw=await store.get(key); }catch(e){}
    data[name]=raw?JSON.parse(raw):null;
  }
  const payload=JSON.stringify(data);
  return { exportedAt:new Date().toISOString(), checksum:checksum(payload), sizeBytes:Buffer.byteLength(payload), data };
}

exports.handler = async (event) => {
  if(event.httpMethod==='OPTIONS') return {statusCode:200,headers:HEADERS,body:''};
  const admin=requireAdmin(event);
  const caller=requireUser(event);
  const isAdmin=!!admin;
  /* Non-admin callers may ONLY reach the case-permission endpoints below;
     every other collection remains strictly admin-only. */
  let store; try{ store=getDbStore(event); }catch(e){ console.error('study config:',e.message); return json(500,{error:'Server misconfigured'}); }
  try{
    if(event.httpMethod==='GET'){
      const col=String((event.queryStringParameters||{}).collection||'');
      if(!isAdmin){
        if(col==='cases' && caller && caller.role==='approved'){
          const records=await readColl(store,COLLECTIONS.cases);
          const grants=await readGrants(store);
          const mine=records.filter(r=>canAccess(grants,caller,r.id)).map(r=>caseSummarySafe(r));
          return json(200,{records:mine, limited:true});
        }
        if(col==='case-requests' && caller && caller.role==='approved'){
          const reqs=(await readRequests(store)).filter(r=>String(r.requesterEmail).toLowerCase()===String(caller.sub).toLowerCase());
          return json(200,{records:reqs, limited:true});
        }
        if(col==='case-requests' && caller && caller.role==='admin'){
          return json(200,{records:await readRequests(store)});
        }
        return json(401,{error:'Unauthorized — admin only'});
      }
      if(col==='audit'){ return json(200,{records:await readColl(store,AUDIT_KEY)}); }
      if(col==='case-requests'){ return json(200,{records:await readRequests(store)}); }
      if(col==='case-grants'){ return json(200,{records:await readGrants(store)}); }
      if(!COLLECTIONS[col]) return json(400,{error:'Unknown collection'});
      return json(200,{records:await readColl(store,COLLECTIONS[col])});
    }
    if(event.httpMethod!=='POST') return json(405,{error:'Method not allowed'});
    let body; try{ body=JSON.parse(event.body||'{}'); }catch(e){ return json(400,{error:'Invalid JSON'}); }
    if(!body||typeof body!=='object'||Array.isArray(body)) return json(400,{error:'Invalid request body'});

    /* Writer permission request (approved writers only). Never self-approvable. */
    if(body.op==='myRequests'){
      if(!caller||caller.role!=='approved') return json(401,{error:'Unauthorized'});
      const reqs=(await readRequests(store)).filter(r=>String(r.requesterEmail).toLowerCase()===String(caller.sub).toLowerCase());
      return json(200,{records:reqs});
    }
    if(body.op==='requestCaseAccess'){
      if(!caller||caller.role!=='approved') return json(401,{error:'Unauthorized'});
      const caseId=String(body.caseId||'');
      const records=await readColl(store,COLLECTIONS.cases);
      const c=records.find(r=>String(r.id)===caseId);
      if(!c) return json(404,{error:'Case not found'});
      const level=PERM_LEVELS.includes(String(body.level))?String(body.level):'view';
      const req={ id:newId(), caseId, caseTitle:c.title||'', requesterEmail:caller.sub,
        reason:typeof body.reason==='string'?cleanStr(body.reason).slice(0,2000):'',
        workType:typeof body.workType==='string'?sanitizeText(body.workType,300):'',
        level, status:'pending', createdAt:new Date().toISOString(), decidedBy:'', decidedAt:'', decisionNote:'' };
      const reqs=await readRequests(store); reqs.push(req); await writeRequests(store,reqs);
      await audit(store,caller,'case.access.requested','cases',{id:caseId,requestId:req.id,level});
      return json(201,{ok:true,record:req});
    }

    if(!isAdmin){
      /* Writers reach only case read/write paths through the per-case
         permission layer below; everything else is admin-only. */
      if(body.collection!=='cases') return json(401,{error:'Unauthorized — admin only'});
    }
    if(!isAdmin && !caller) return json(401,{error:'Unauthorized'});

    if(body.op==='export'){
      if(!isAdmin) return json(401,{error:'Unauthorized — admin only'});
      const snap=await exportSnapshot(COLLECTIONS, store);
      await audit(store,caller,'export','all',{checksum:snap.checksum,sizeBytes:snap.sizeBytes});
      return json(200,{ok:true,export:snap});
    }
    if(body.op==='backupHistory'){
      if(!isAdmin) return json(401,{error:'Unauthorized — admin only'});
      const log=await readColl(store,AUDIT_KEY);
      return json(200,{records:log.filter(x=>x.action==='export')});
    }
    const key=COLLECTIONS[body.collection];
    if(!key) return json(400,{error:'Unknown collection'});
    const records=await readColl(store,key);
    const now=new Date().toISOString();
    if(body.op==='list'){
      if(body.collection==='cases' && !isAdmin){
        const grants=await readGrants(store);
        const mine=records.filter(r=>canAccess(grants,caller,r.id)).map(r=>caseSummarySafe(r));
        return json(200,{records:mine, limited:true});
      }
      return json(200,{records});
    }

    /* ── Investigation Cases: canvas payloads get deep validation ── */
    if(body.collection==='cases'){
      const grants=await readGrants(store);
      const isWriter=caller&&caller.role==='approved';
      const deny=()=>json(401,{error:'Unauthorized for this case'});
      if(body.op==='createCase'){
        if(!isAdmin) return deny();
        const rec=cleanCaseMeta(body,{id:newId(),createdAt:now,updatedAt:now,rev:1,archived:false,status:'Active',pinned:false,tags:[],cover:'',canvas:cleanCanvas(body.canvas)||cleanCanvas({objects:[],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'})});
        records.push(rec); await writeColl(store,key,records);
        await audit(store,caller,'create','cases',{id:rec.id});
        return json(201,{ok:true,record:rec});
      }
      if(body.op==='duplicateCase'){
        if(!isAdmin) return deny();
        const src=records.find(r=>String(r.id)===String(body.id));
        if(!src) return json(404,{error:'Case not found'});
        const copy=JSON.parse(JSON.stringify(src));
        copy.id=newId(); copy.title=(String(copy.title||'Untitled')+' (copy)').slice(0,200);
        copy.createdAt=now; copy.updatedAt=now; copy.rev=1; copy.archived=false;
        records.push(copy); await writeColl(store,key,records);
        await audit(store,caller,'duplicate','cases',{id:copy.id,from:src.id});
        return json(201,{ok:true,record:copy});
      }
      /* Permission gate before lookup: unauthorized callers get 401
         whether or not the case exists (no ID enumeration / IDOR). */
      if(!isAdmin){
        const needMap={getCase:null,saveCanvas:'contributor',updateCase:'editor'};
        if(body.op==='removeCase'||body.op==='grantCaseAccess'||body.op==='revokeCaseAccess'||body.op==='decideCaseRequest'||body.op==='listGrants'||body.op==='listCaseRequests'||body.op==='prepareReport'||body.op==='approveReport'||body.op==='publishReport'||body.op==='unpublishReport'||body.op==='archiveReport') return deny();
        if(body.op in needMap && !canAccess(grants,caller,body.id,needMap[body.op])) return deny();
      }
      const cidx=records.findIndex(r=>String(r.id)===String(body.id));
      if(cidx===-1) return json(404,{error:'Case not found'});
      const crec=records[cidx];

      /* getCase: single-case read, permission-checked (IDOR-safe). */
      if(body.op==='getCase'){
        if(!canAccess(grants,caller,crec.id)) return deny();
        return json(200,{ok:true,record:caseForCaller(crec,caller)});
      }

      /* ── Permission administration (admin only) ── */
      if(body.op==='listGrants'){
        if(!isAdmin) return deny();
        return json(200,{records:grants.filter(g=>String(g.caseId)===String(crec.id))});
      }
      if(body.op==='grantCaseAccess'){
        if(!isAdmin) return deny();
        const email=String(body.userEmail||'').toLowerCase().trim();
        const level=PERM_LEVELS.includes(String(body.level))?String(body.level):'view';
        if(!email||email===String(caller.sub).toLowerCase()&&caller.role!=='admin') return deny();
        if(!email||email===String(caller.sub).toLowerCase()) return json(400,{error:'Cannot grant access to yourself'});
        const expiresAt=body.expiresAt&&typeof body.expiresAt==='string'&&!isNaN(Date.parse(body.expiresAt))?body.expiresAt:null;
        const existing=grants.find(g=>String(g.userEmail).toLowerCase()===email&&String(g.caseId)===String(crec.id)&&!g.revoked);
        let g;
        if(existing){ g=existing; g.level=level; g.expiresAt=expiresAt; g.revoked=false; g.grantedBy=caller.sub; g.updatedAt=now; }
        else{ g={id:newId(),userEmail:email,caseId:String(crec.id),level,grantedBy:caller.sub,expiresAt,revoked:false,createdAt:now,updatedAt:now}; grants.push(g); }
        await writeGrants(store,grants);
        await audit(store,caller,'case.access.granted','cases',{id:crec.id,userEmail:email,level,expiresAt});
        return json(201,{ok:true,record:g});
      }
      if(body.op==='revokeCaseAccess'){
        if(!isAdmin) return deny();
        const email=String(body.userEmail||'').toLowerCase().trim();
        if(!email||email===String(caller.sub).toLowerCase()&&caller.role!=='admin') return deny();
        if(!email||email===String(caller.sub).toLowerCase()) return json(400,{error:'Cannot revoke your own access'});
        let changed=false;
        grants.forEach(g=>{ if(String(g.userEmail).toLowerCase()===email&&String(g.caseId)===String(crec.id)&&!g.revoked){ g.revoked=true; g.updatedAt=now; changed=true; } });
        await writeGrants(store,grants);
        await audit(store,caller,'case.access.revoked','cases',{id:crec.id,userEmail:email});
        return json(200,{ok:true,changed});
      }
      if(body.op==='decideCaseRequest'){
        if(!isAdmin) return deny();
        const reqs=await readRequests(store);
        const rq=reqs.find(r=>String(r.id)===String(body.requestId));
        if(!rq) return json(404,{error:'Request not found'});
        if(rq.status!=='pending') return json(400,{error:'Request already decided'});
        if(String(rq.requesterEmail).toLowerCase()===String(caller.sub).toLowerCase()) return json(403,{error:'You cannot approve your own request'});
        const decision=String(body.decision||'');
        if(decision!=='approve'&&decision!=='reject') return json(400,{error:'Invalid decision'});
        rq.status=decision==='approve'?'approved':'rejected';
        rq.decidedBy=caller.sub; rq.decidedAt=now;
        rq.decisionNote=typeof body.note==='string'?cleanStr(body.note).slice(0,1000):'';
        await writeRequests(store,reqs);
        if(decision==='approve'){
          const level=PERM_LEVELS.includes(String(body.level))?String(body.level):rq.level;
          const expiresAt=body.expiresAt&&typeof body.expiresAt==='string'&&!isNaN(Date.parse(body.expiresAt))?body.expiresAt:null;
          const existing=grants.find(g=>String(g.userEmail).toLowerCase()===String(rq.requesterEmail).toLowerCase()&&String(g.caseId)===String(rq.caseId)&&!g.revoked);
          if(existing){ existing.level=level; existing.expiresAt=expiresAt; existing.updatedAt=now; }
          else grants.push({id:newId(),userEmail:String(rq.requesterEmail).toLowerCase(),caseId:String(rq.caseId),level,grantedBy:caller.sub,expiresAt,revoked:false,createdAt:now,updatedAt:now});
          await writeGrants(store,grants);
        }
        await audit(store,caller,'case.access.'+(decision==='approve'?'approved':'rejected'),'cases',{id:rq.caseId,requestId:rq.id,userEmail:rq.requesterEmail});
        return json(200,{ok:true,record:rq});
      }
      if(body.op==='listCaseRequests'){
        if(!isAdmin) return deny();
        const reqs=await readRequests(store);
        return json(200,{records:reqs.filter(r=>String(r.caseId)===String(crec.id))});
      }

      /* ── Reports: private draft → approve → publish (admin only) ── */
      if(body.op==='prepareReport'){
        if(!isAdmin) return deny();
        const sel=new Set((Array.isArray(body.objectIds)?body.objectIds:[]).map(String));
        const html=buildReportHtml(crec, sel);
        const report={ id:newId(), caseId:String(crec.id), title:typeof body.title==='string'?sanitizeText(body.title,300):(crec.title||'Investigation report'),
          subtitle:typeof body.subtitle==='string'?sanitizeText(body.subtitle,400):'',
          summary:typeof body.summary==='string'?cleanStr(body.summary).slice(0,4000):'',
          tag:typeof body.tag==='string'?sanitizeText(body.tag,60)||'Investigation':'Investigation',
          author:typeof body.author==='string'?sanitizeText(body.author,100):crec.title,
          html, objectIds:Array.from(sel),
          status:'draft', postId:null, createdAt:now, updatedAt:now, approvedBy:'', publishedAt:'' };
        crec.report=report;
        crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        await audit(store,caller,'report.prepared','cases',{id:crec.id,reportId:report.id});
        return json(201,{ok:true,record:crec.report, caseRev:crec.rev});
      }
      if(body.op==='approveReport'){
        if(!isAdmin) return deny();
        if(!crec.report) return json(404,{error:'No report prepared'});
        if(Number(body.rev)!==Number(crec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:crec});
        crec.report.status='approved'; crec.report.approvedBy=caller.sub; crec.report.updatedAt=now;
        crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        await audit(store,caller,'report.approved','cases',{id:crec.id,reportId:crec.report.id});
        return json(200,{ok:true,record:crec.report, caseRev:crec.rev});
      }
      if(body.op==='publishReport'){
        if(!isAdmin) return deny();
        if(!crec.report) return json(404,{error:'No report prepared'});
        if(Number(body.rev)!==Number(crec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:crec});
        if(crec.report.status!=='approved'&&crec.report.status!=='published') return json(400,{error:'Report must be approved before publishing'});
        const db=await readDb(store);
        const existing=db.posts.findIndex(p=>String(p.id)===String(crec.report.postId));
        const post={ id:crec.report.postId||Date.now(), title:crec.report.title, tag:crec.report.tag||'Investigation',
          author:crec.report.author||caller.sub, subtitle:crec.report.subtitle||'', body:crec.report.html,
          thumbnail:null, date:new Date().toISOString().slice(0,10), ts:crec.report.postId?undefined:Date.now(), updated:new Date().toISOString().slice(0,10), updatedTs:Date.now(), featured:false, pick:false, gallery:false };
        if(existing>-1){ post.id=db.posts[existing].id; post.ts=db.posts[existing].ts; db.posts[existing]=post; }
        else{ db.posts.push(post); }
        crec.report.postId=post.id; crec.report.status='published';
        if(!crec.report.publishedAt) crec.report.publishedAt=new Date().toISOString();
        crec.report.updatedAt=now;
        if(!db.eng[String(post.id)]) db.eng[String(post.id)]={likes:0,views:0,shares:0,likedBy:[],comments:[]};
        await writeDb(store,db);
        crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        await audit(store,caller,'report.published','cases',{id:crec.id,reportId:crec.report.id,postId:String(post.id)});
        return json(200,{ok:true,record:crec.report, caseRev:crec.rev, postId:post.id});
      }
      if(body.op==='unpublishReport'||body.op==='archiveReport'){
        if(!isAdmin) return deny();
        if(!crec.report) return json(404,{error:'No report'});
        if(Number(body.rev)!==Number(crec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:crec});
        const db=await readDb(store);
        if(crec.report.postId!=null){
          db.posts=db.posts.filter(p=>String(p.id)!==String(crec.report.postId));
          delete db.eng[String(crec.report.postId)];
          await writeDb(store,db);
        }
        crec.report.status=body.op==='unpublishReport'?'approved':'archived';
        crec.report.postId=null; crec.report.updatedAt=now;
        crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        await audit(store,caller,'report.'+(body.op==='unpublishReport'?'unpublished':'archived'),'cases',{id:crec.id,reportId:crec.report.id});
        return json(200,{ok:true,record:crec.report, caseRev:crec.rev});
      }

      if(body.op==='updateCase'){
        if(!isAdmin && !canAccess(grants,caller,crec.id,'editor')) return deny();
        if(Number(body.rev)!==Number(crec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:caseForCaller(crec,caller)});
        if(isAdmin) cleanCaseMeta(body,crec);
        else {
          /* Editors may not change status/archived/pinned/privateNotes/cover. */
          if(typeof body.title==='string') crec.title=cleanStr(body.title).slice(0,200);
          if(typeof body.description==='string') crec.description=cleanStr(body.description).slice(0,2000);
          if(Array.isArray(body.tags)) crec.tags=body.tags.filter(x=>typeof x==='string').map(x=>sanitizeText(x,60)).slice(0,12);
        }
        if(body.canvas!==undefined){
          const cc=cleanCanvas(body.canvas);
          if(cc) crec.canvas=cc;
        }
        crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        return json(200,{ok:true,record:caseForCaller(crec,caller)});
      }
      if(body.op==='saveCanvas'){
        if(!isAdmin && !canAccess(grants,caller,crec.id,'contributor')) return deny();
        if(Number(body.rev)!==Number(crec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:caseForCaller(crec,caller)});
        const cc=cleanCanvas(body.canvas);
        if(!cc) return json(400,{error:'Invalid canvas'});
        crec.canvas=cc; crec.rev=Number(crec.rev)+1; crec.updatedAt=now;
        await writeColl(store,key,records);
        return json(200,{ok:true,record:caseForCaller(crec,caller)});
      }
      if(body.op==='removeCase'){
        if(!isAdmin) return deny();
        records.splice(cidx,1); await writeColl(store,key,records);
        await audit(store,caller,'remove','cases',{id:body.id});
        return json(200,{ok:true});
      }
      /* All remaining generic ops (create/update/setFlags/remove) stay admin-only. */
      if(!isAdmin) return deny();
      /* fall through to generic ops for cases (setFlags etc.) */
    }

    if(body.op==='create'){
      const rec=cleanFields(body,{id:newId(),createdAt:now,updatedAt:now,rev:1,archived:false});
      records.push(rec); await writeColl(store,key,records);
      await audit(store,caller,'create',body.collection,{id:rec.id});
      return json(201,{ok:true,record:rec});
    }
    const idx=records.findIndex(r=>String(r.id)===String(body.id));
    if(idx===-1) return json(404,{error:'Record not found'});
    const rec=records[idx];
    if(body.op==='update'){
      if(Number(body.rev)!==Number(rec.rev)) return json(409,{error:'Conflict — changed elsewhere',record:rec});
      cleanFields(body,rec); rec.rev=Number(rec.rev)+1; rec.updatedAt=now;
      await writeColl(store,key,records);
      return json(200,{ok:true,record:rec});
    }
    if(body.op==='setFlags'){
      ['pinned','favourite','archived','done','stage','status'].forEach(f=>{ if(f in body) rec[f]=body[f]; });
      rec.rev=Number(rec.rev)+1; rec.updatedAt=now;
      await writeColl(store,key,records);
      return json(200,{ok:true,record:rec});
    }
    if(body.op==='remove'){
      records.splice(idx,1); await writeColl(store,key,records);
      await audit(store,caller,'remove',body.collection,{id:body.id});
      return json(200,{ok:true});
    }
    return json(400,{error:'Unknown op'});
  }catch(e){ console.error('study error:',e.message); return json(500,{error:'Internal server error'}); }
};
