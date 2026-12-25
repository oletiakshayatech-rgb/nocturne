/* ══════════════════════════════════════════════════════════════
   THE INVESTIGATION CANVAS — private cases on an infinite canvas.
   Admin-only: all persistence via /.netlify/functions/study (cases).
   Canvas state per case: objects, connections, groups, viewport,
   background, zoom. Autosave debounced, rev-checked (409-safe),
   local recovery copy kept so a failed save never loses work here.
   ══════════════════════════════════════════════════════════════ */
var __nctAddELcanvas = (typeof window.addEventListener==="function" ? window.addEventListener.bind(window) : function(t,f,o){ return EventTarget.prototype.addEventListener.call(window,t,f,o); });
var ICV = {
  cases: [], current: null,          // current case record (with .canvas)
  view: {x:0, y:0, k:1},              // pan + zoom
  sel: [],                            // selected object ids
  selGroup: null,
  mode: 'select',                     // select | pan | connect
  connectFrom: null,
  undoStack: [], redoStack: [],
  saveTimer: null, dirty: false, lostFocusTimer: null,
  drag: null, searchQ: ''
};
var ICV_TYPES = ['note','image','website','document','quote','video','heading','section','checklist','divider','palette','link'];

function icvEsc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function icvUid(p){ return (p||'o') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2,8); }
function icvPlain(h){ var d=document.createElement('div'); d.innerHTML=h||''; return d.textContent||''; }
function icvToast(t){ if(window.toast) toast(t); }
function icvCase(){ return ICV.current; }
function icvCanvas(){ return ICV.current ? ICV.current.canvas : null; }
function icvObj(id){ var c=icvCanvas(); return c ? c.objects.find(function(o){return String(o.id)===String(id);}) : null; }
function icvGroup(id){ var c=icvCanvas(); return c ? c.groups.find(function(g){return String(g.id)===String(id);}) : null; }

/* ── Case library ── */
/* The canvas is admin-only in the UI; writers with a per-case grant see
   only their granted cases (server-filtered) — but the Study sidebar
   itself is admin-gated in index.html, so this is defense in depth. */
function icvIsAdmin(){ return !!(window.curUser && window.curUser.role==='admin'); }
async function renderCases(host){
  host.innerHTML = studyHead('The Investigation Canvas','Private cases. Research walls, evidence, ideas and findings — one infinite canvas per investigation.')+
    '<div class="study-bar"><input class="study-inp" id="icvQ" placeholder="Search cases, descriptions, tags, object text…" oninput="icvRenderLib()">'+
    '<select class="study-inp" id="icvStatusF" onchange="icvRenderLib()"><option value="">All statuses</option><option>Active</option><option>In Progress</option><option>Review</option><option>Completed</option><option>Archived</option></select>'+
    '<label class="muted" style="font-size:.78rem"><input type="checkbox" id="icvPinnedF" onchange="icvRenderLib()"> Pinned only</label>'+
    (icvIsAdmin()
      ? '<button class="btn btn-primary btn-sm" onclick="icvNewCase()">+ New Case</button><button class="btn btn-ghost btn-sm" onclick="icvOpenAccessPanel()">Access &amp; Reports</button>'
      : '<button class="btn btn-ghost btn-sm" onclick="icvOpenRequestPanel()">Request case access</button>')+
    '</div><div id="icvLib"></div><div id="icvAccessHost"></div>';
  /* Writers: server returns only their granted cases; admin: full list. */
  try {
    var recs = await studyList('cases').catch(function(){return [];});
    ICV.cases = recs.slice().sort(function(a,b){ return String(b.updatedAt).localeCompare(String(a.updatedAt)); });
  } catch(e){ ICV.cases = []; }
  icvRenderLib();
}
function icvRenderLib(){
  var host = document.getElementById('icvLib'); if(!host) return;
  var q = (document.getElementById('icvQ')?.value||'').toLowerCase();
  var st = document.getElementById('icvStatusF')?.value||'';
  var pin = document.getElementById('icvPinnedF')?.checked;
  var list = ICV.cases.filter(function(c){
    if(st && c.status!==st) return false;
    if(pin && !c.pinned) return false;
    if(!q) return true;
    var hay = ((c.title||'')+' '+(c.description||'')+' '+((c.tags||[]).join(' '))+' '+
      (c.canvas ? c.canvas.objects.map(function(o){return (o.title||'')+' '+(o.body||'')+' '+(o.quote||'')+' '+(o.url||'')+' '+(o.fileName||'');}).join(' ') : '')).toLowerCase();
    return hay.includes(q);
  });
  /* Pinned + most recently edited first */
  list.sort(function(a,b){
    if(!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  if(!list.length){ host.innerHTML = emptyState('No cases match. Open your first investigation — Case 001 awaits.'); return; }
  var isAdmin = icvIsAdmin();
  host.innerHTML = '<div class="case-lib">'+list.map(function(c,i){
    var num = 'Case ' + String(ICV.cases.length - ICV.cases.indexOf(c)).padStart(3,'0');
    var nObj = c.canvas ? c.canvas.objects.length : (c.objectCount||0);
    return '<div class="case-card" onclick="icvOpenCase(\''+c.id+'\')">'+
      '<div class="case-cover">'+(c.cover?'<img src="'+icvEsc(c.cover)+'" alt="">':'✦')+'<span class="case-num">'+icvEsc(num)+'</span></div>'+
      '<div class="case-body"><h3>'+icvEsc(c.title||'Untitled investigation')+'</h3><p>'+icvEsc(c.description||'No description yet.')+'</p>'+
      '<div class="case-meta"><span class="case-chip'+(c.archived||c.status==='Archived'?' arch':'')+'">'+icvEsc(c.status||'Active')+'</span>'+
      '<span>'+nObj+' objects</span><span>edited '+icvEsc(String(c.updatedAt||'').slice(0,10))+'</span>'+
      ((c.tags||[]).map(function(t){return '<span class="case-chip">'+icvEsc(t)+'</span>';}).join(''))+'</div>'+
      '<div style="display:flex;gap:.35rem;margin-top:.6rem;flex-wrap:wrap" onclick="event.stopPropagation()">'+
        '<button class="pn-flag" onclick="icvOpenCase(\''+c.id+'\')">Open canvas</button>'+
        (isAdmin
          ? '<button class="pn-flag" onclick="icvDupCase(\''+c.id+'\')">Duplicate</button>'+
            '<button class="pn-flag" onclick="icvPinCase(\''+c.id+'\','+(c.pinned?'false':'true')+')">'+(c.pinned?'Unpin':'Pin')+'</button>'+
            (c.archived?'<button class="pn-flag" onclick="icvArchiveCase(\''+c.id+'\',false)">Restore</button>':'<button class="pn-flag" onclick="icvArchiveCase(\''+c.id+'\',true)">Archive</button>')+
            '<button class="pn-flag danger" onclick="icvDeleteCase(\''+c.id+'\')">Delete</button>'+
            '<button class="pn-flag" onclick="icvOpenAccessPanel(\''+c.id+'\')">Access &amp; Report</button>'
          : '')+
      '</div></div></div>';
  }).join('')+'</div>';
}
/* ── Access & Report panels (admin) / permission requests (writer) ── */
function icvOpenAccessPanel(caseId){
  var host = document.getElementById('icvAccessHost');
  if(!host){ host = document.getElementById('studyModule'); if(!host) return; }
  var targetCaseId = caseId || (ICV.current ? ICV.current.id : (ICV.cases[0] ? ICV.cases[0].id : ''));
  host.innerHTML = '<div class="study-card" style="margin-top:1rem"><h3 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400">Investigation access &amp; public reports</h3>'+
    '<p class="muted" style="font-size:.82rem">Default: no access. Writers see only cases an administrator has explicitly granted. Publishing a report is a separate, admin-only step — a grant never authorises publishing.</p>'+
    '<label style="display:block;font-size:.66rem;letter-spacing:.12em;text-transform:uppercase;color:#98938C;margin:.5rem 0 .25rem">Case</label>'+
    '<select class="study-inp" id="icvAccCase" onchange="icvLoadAccess(this.value)"><option value="">Select a case…</option>'+
    ICV.cases.map(function(c){ return '<option value="'+icvEsc(c.id)+'"'+(String(c.id)===String(targetCaseId)?' selected':'')+'>'+icvEsc(c.title||'Untitled')+'</option>'; }).join('')+'</select>'+
    '<div id="icvAccBody">'+(targetCaseId?'Loading…':'<p class="muted">Select a case to manage grants, requests and its public report.</p>')+'</div></div>';
  if(targetCaseId) icvLoadAccess(targetCaseId);
}
async function icvLoadAccess(caseId){
  var body = document.getElementById('icvAccBody'); if(!body) return;
  if(!caseId){ body.innerHTML='<p class="muted">Select a case.</p>'; return; }
  ICV._accessCaseId = caseId;
  var c = ICV.cases.find(function(x){return String(x.id)===String(caseId);}) || (ICV.current&&String(ICV.current.id)===String(caseId)?ICV.current:null);
  var grants=[], reqs=[];
  try{ grants = (await studyApi({collection:'cases', op:'listGrants', id:caseId})).records||[]; }catch(e){}
  try{ reqs = (await studyApi({collection:'cases', op:'listCaseRequests', id:caseId})).records||[]; }catch(e){}
  /* Fresh case (for report state) */
  var fresh = c;
  try{ var d = await studyApi({collection:'cases', op:'getCase', id:caseId}); fresh = d.record; }catch(e){}
  var rep = fresh && fresh.report;
  var html = '<h4 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400;margin:.8rem 0 .3rem">Access grants</h4>';
  html += grants.length ? grants.map(function(g){
    return '<div class="study-row"><span>'+icvEsc(g.userEmail)+' · '+icvEsc(g.level)+(g.revoked?' · <b style="color:#d08a8a">revoked</b>':'')+(g.expiresAt?' · expires '+icvEsc(String(g.expiresAt).slice(0,10)):'')+'</span>'+
      (g.revoked?'':'<button class="pn-flag danger" onclick="icvRevokeGrant(\''+icvEsc(g.userEmail)+'\')">Revoke</button>')+'</div>';
  }).join('') : '<p class="muted" style="font-size:.82rem">No grants yet.</p>';
  html += '<div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.4rem;align-items:center">'+
    '<input class="study-inp" id="icvGrantEmail" placeholder="writer@email.com" style="flex:1;min-width:160px">'+
    '<select class="study-inp" id="icvGrantLevel"><option value="view">View only</option><option value="contributor">Contributor</option><option value="editor">Editor</option></select>'+
    '<input class="study-inp" type="date" id="icvGrantExpiry" title="Optional expiry">'+
    '<button class="pn-flag" onclick="icvGrantAccess()">Grant access</button></div>';
  html += '<h4 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400;margin:1rem 0 .3rem">Permission requests</h4>';
  html += reqs.length ? reqs.map(function(rq){
    return '<div class="study-row" style="align-items:flex-start"><span><b>'+icvEsc(rq.requesterEmail)+'</b> · '+icvEsc(rq.level)+' · '+icvEsc(rq.status)+'<br><span class="muted">'+icvEsc(rq.reason||'')+'<br>'+icvEsc(rq.workType||'')+'</span></span>'+
      (rq.status==='pending'?'<span><button class="pn-flag" onclick="icvDecideRequest(\''+rq.id+'\',true)">Approve</button> <button class="pn-flag danger" onclick="icvDecideRequest(\''+rq.id+'\',false)">Reject</button></span>':'')+'</div>';
  }).join('') : '<p class="muted" style="font-size:.82rem">No requests for this case.</p>';
  html += '<h4 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400;margin:1rem 0 .3rem">Public report</h4>';
  if(rep && rep.title){
    html += '<p style="font-size:.86rem"><b>'+icvEsc(rep.title)+'</b> — status: <b>'+icvEsc(rep.status)+'</b>'+(rep.postId?' · public post id '+icvEsc(String(rep.postId)):'')+(rep.publishedAt?' · published '+icvEsc(String(rep.publishedAt).slice(0,10)):'')+'</p>';
    html += '<div style="display:flex;gap:.4rem;flex-wrap:wrap">'+
      (rep.status==='draft'?'<button class="pn-flag" onclick="icvApproveReport()">Approve for publication</button>':'')+
      (rep.status==='approved'||rep.status==='published'?'<button class="pn-flag" onclick="icvPublishReport()">Publish / Republish</button>':'')+
      (rep.status==='published'?'<button class="pn-flag danger" onclick="icvUnpublishReport()">Unpublish</button>':'')+
      '<button class="pn-flag danger" onclick="icvArchiveReport()">Archive report</button></div>';
  } else {
    html += '<p class="muted" style="font-size:.82rem">No report prepared yet. This builds a private draft from the canvas — nothing becomes public until you approve <i>and</i> publish it.</p>'+
      '<button class="pn-flag" onclick="icvPrepareReport()">Prepare private report draft</button>';
  }
  body.innerHTML = html;
  ICV._accessFresh = fresh;
}
async function icvGrantAccess(){
  var email = (document.getElementById('icvGrantEmail')?.value||'').trim().toLowerCase();
  var level = document.getElementById('icvGrantLevel')?.value||'view';
  var exp = document.getElementById('icvGrantExpiry')?.value||'';
  if(!email){ icvToast('Enter a writer email'); return; }
  try{ await studyApi({collection:'cases', op:'grantCaseAccess', id:ICV._accessCaseId, userEmail:email, level:level, expiresAt:exp||null});
    icvToast('Access granted: '+email+' ('+level+')'); icvLoadAccess(ICV._accessCaseId);
  }catch(e){ icvToast(e.message); }
}
async function icvRevokeGrant(email){
  if(!confirm('Revoke access for '+email+'? It takes effect immediately.')) return;
  try{ await studyApi({collection:'cases', op:'revokeCaseAccess', id:ICV._accessCaseId, userEmail:email});
    icvToast('Access revoked'); icvLoadAccess(ICV._accessCaseId);
  }catch(e){ icvToast(e.message); }
}
async function icvDecideRequest(reqId, approve){
  var lvl = 'view';
  if(approve){ var s=document.getElementById('icvGrantLevel'); lvl = (s&&s.value)||'view'; }
  try{ await studyApi({collection:'cases', op:'decideCaseRequest', id:ICV._accessCaseId, requestId:reqId, decision:approve?'approve':'reject', level:lvl, expiresAt:(document.getElementById('icvGrantExpiry')?.value)||null});
    icvToast(approve?'Request approved':'Request rejected'); icvLoadAccess(ICV._accessCaseId);
  }catch(e){ icvToast(e.message); }
}
async function icvPrepareReport(){
  var ids = (ICV.current && String(ICV.current.id)===String(ICV._accessCaseId) && ICV.sel.length) ? ICV.sel.slice() : undefined;
  try{ var d = await studyApi({collection:'cases', op:'prepareReport', id:ICV._accessCaseId, objectIds:ids, title:(ICV._accessFresh?ICV._accessFresh.title:'Investigation report')});
    icvToast('Private report draft prepared — not public yet.'); icvLoadAccess(ICV._accessCaseId);
  }catch(e){ icvToast(e.message); }
}
async function icvApproveReport(){
  var f = ICV._accessFresh; if(!f) return;
  try{ await studyApi({collection:'cases', op:'approveReport', id:f.id, rev:f.rev}); icvToast('Report approved — you can now publish it.'); icvLoadAccess(f.id);
  }catch(e){ icvToast(e.message); }
}
async function icvPublishReport(){
  var f = ICV._accessFresh; if(!f) return;
  if(!confirm('Publish this report publicly? Readers will see only this approved report — never the canvas.')) return;
  try{ var d = await studyApi({collection:'cases', op:'publishReport', id:f.id, rev:f.rev}); icvToast('Report published (post id '+d.postId+').'); icvLoadAccess(f.id);
  }catch(e){ icvToast(e.message); }
}
async function icvUnpublishReport(){
  var f = ICV._accessFresh; if(!f) return;
  try{ await studyApi({collection:'cases', op:'unpublishReport', id:f.id, rev:f.rev}); icvToast('Report unpublished — removed from public access.'); icvLoadAccess(f.id);
  }catch(e){ icvToast(e.message); }
}
async function icvArchiveReport(){
  var f = ICV._accessFresh; if(!f) return;
  try{ await studyApi({collection:'cases', op:'archiveReport', id:f.id, rev:f.rev}); icvToast('Report archived and removed from public access.'); icvLoadAccess(f.id);
  }catch(e){ icvToast(e.message); }
}
function icvOpenRequestPanel(){
  var host = document.getElementById('icvAccessHost') || document.getElementById('studyModule');
  if(!host) return;
  host.innerHTML = '<div class="study-card" style="margin-top:1rem"><h3 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400">Request investigation access</h3>'+
    '<p class="muted" style="font-size:.82rem">Access is granted per case by an administrator, and expires if a date is set. Board access never authorises publishing.</p>'+
    '<label style="display:block;font-size:.66rem;text-transform:uppercase;letter-spacing:.12em;color:#98938C;margin:.5rem 0 .25rem">Case</label>'+
    '<select class="study-inp" id="icvReqCase">'+ICV.cases.map(function(c){ return '<option value="'+icvEsc(c.id)+'">'+icvEsc(c.title||'Untitled')+'</option>'; }).join('')+'</select>'+
    '<label style="display:block;font-size:.66rem;text-transform:uppercase;letter-spacing:.12em;color:#98938C;margin:.5rem 0 .25rem">Reason</label><textarea class="study-inp" id="icvReqReason" rows="3" placeholder="Why do you need this case?"></textarea>'+
    '<label style="display:block;font-size:.66rem;text-transform:uppercase;letter-spacing:.12em;color:#98938C;margin:.5rem 0 .25rem">Work you will perform</label><input class="study-inp" id="icvReqWork" placeholder="e.g. adding sources for the timeline">'+
    '<label style="display:block;font-size:.66rem;text-transform:uppercase;letter-spacing:.12em;color:#98938C;margin:.5rem 0 .25rem">Requested level</label>'+
    '<select class="study-inp" id="icvReqLevel"><option value="view">View only</option><option value="contributor">Contributor</option><option value="editor">Editor</option></select>'+
    '<div style="margin-top:.6rem"><button class="btn btn-primary btn-sm" onclick="icvSubmitRequest()">Submit request</button></div>'+
    '<div id="icvMyReqs" style="margin-top:.8rem"></div></div>';
  icvLoadMyRequests();
}
async function icvLoadMyRequests(){
  var host = document.getElementById('icvMyReqs'); if(!host) return;
  try{
    var r = (await studyApi({collection:'cases', op:'myRequests'})).records||[];
    host.innerHTML = '<h4 style="color:#E5D0A4;font-family:Georgia,serif;font-weight:400;margin:.4rem 0">Your requests</h4>'+
      (r.length? r.map(function(rq){ return '<div class="study-row"><span>'+icvEsc(rq.caseTitle||rq.caseId)+' · '+icvEsc(rq.level)+' · '+icvEsc(rq.status)+'</span></div>'; }).join('') : '<p class="muted" style="font-size:.82rem">None yet.</p>');
  }catch(e){ host.innerHTML='<p class="muted" style="font-size:.82rem">Could not load your requests.</p>'; }
}
async function icvSubmitRequest(){
  var caseId = document.getElementById('icvReqCase')?.value||'';
  if(!caseId){ icvToast('Choose a case'); return; }
  try{ await studyApi({collection:'cases', op:'requestCaseAccess', caseId:caseId, reason:document.getElementById('icvReqReason')?.value||'', workType:document.getElementById('icvReqWork')?.value||'', level:document.getElementById('icvReqLevel')?.value||'view'});
    icvToast('Request submitted — an administrator will review it.'); icvLoadMyRequests();
  }catch(e){ icvToast(e.message); }
}

async function icvNewCase(){
  var title = prompt('Case title:', 'Investigation Alpha'); if(!title) return;
  var num = String(ICV.cases.length+1).padStart(3,'0');
  try{
    var d = await studyApi({collection:'cases', op:'createCase', title:'Case '+num+' — '+title, description:'', status:'Active', tags:[], pinned:false,
      canvas:{objects:[],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'}});
    studyInvalidate('cases'); ICV.cases.unshift(d.record);
    icvOpenCase(d.record.id);
  }catch(e){ icvToast(e.message); }
}
async function icvDupCase(id){
  try{
    var d = await studyApi({collection:'cases', op:'duplicateCase', id:id});
    studyInvalidate('cases'); ICV.cases.unshift(d.record); icvRenderLib();
    icvToast('Case duplicated — canvas copied independently.');
  }catch(e){ icvToast(e.message); }
}
async function icvPinCase(id, pinned){
  var c = ICV.cases.find(function(x){return String(x.id)===String(id);}); if(!c) return;
  try{ var d = await studyApi({collection:'cases', op:'updateCase', id:id, rev:c.rev, pinned:pinned});
    Object.assign(c, d.record); studyInvalidate('cases'); icvRenderLib();
  }catch(e){ icvToast(e.message); }
}
async function icvArchiveCase(id, arch){
  var c = ICV.cases.find(function(x){return String(x.id)===String(id);}); if(!c) return;
  try{ var d = await studyApi({collection:'cases', op:'updateCase', id:id, rev:c.rev, archived:arch, status: arch ? 'Archived' : 'Active'});
    Object.assign(c, d.record); studyInvalidate('cases'); icvRenderLib();
  }catch(e){ icvToast(e.message); }
}
async function icvDeleteCase(id){
  if(!confirm('Delete this case permanently? Its canvas, objects and connections will be removed. This cannot be undone.')) return;
  try{ await studyApi({collection:'cases', op:'removeCase', id:id});
    studyInvalidate('cases'); ICV.cases = ICV.cases.filter(function(x){return String(x.id)!==String(id);});
    icvRenderLib(); icvToast('Case deleted.');
  }catch(e){ icvToast(e.message); }
}

/* ── Open case / canvas shell ── */
async function icvOpenCase(id){
  /* Flush any pending autosave for the previous case before switching */
  if(ICV.current && ICV.dirty){ try{ await icvSave(true); }catch(e){} }
  /* Server-checked single-case read: writers only ever receive granted
     cases, and confidential privateNotes are stripped for non-admins. */
  var rec = null;
  try{
    var d = await studyApi({collection:'cases', op:'getCase', id:id});
    rec = d.record;
  }catch(e){
    /* Fall back to the cached list only if it is a full admin record */
    var cached = ICV.cases.find(function(x){return String(x.id)===String(id) && x.canvas;});
    if(cached && icvIsAdmin()) rec = cached;
    else if(e && String(e.conflict||e.message||'').match(/Unauthorized/i)){ icvToast('No access to this case. An administrator must grant it first.'); return; }
    else if(!cached){ icvToast('Case not found or no permission.'); return; }
    else rec = cached;
  }
  if(!rec){ icvToast('Case not found or no permission.'); return; }
  if(!rec.canvas) rec.canvas = {objects:[],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'};
  ICV.current = rec;
  if(!rec.canvas) rec.canvas = {objects:[],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'};
  ICV.view = { x: rec.canvas.viewport.x||0, y: rec.canvas.viewport.y||0, k: rec.canvas.viewport.k||1 };
  ICV.sel = []; ICV.selGroup = null; ICV.mode = 'select'; ICV.connectFrom = null;
  ICV.undoStack = []; ICV.redoStack = []; ICV.dirty = false;
  icvRenderCanvasShell();
}
function icvRenderCanvasShell(){
  var host = document.getElementById('studyModule'); if(!host) return;
  var c = ICV.current;
  host.innerHTML =
    '<div class="icv-wrap">'+
      '<div class="icv-top">'+
        '<button class="btn btn-ghost btn-sm" onclick="icvBackToLib()">← Cases</button>'+
        '<input class="icv-title" id="icvCaseTitle" value="'+icvEsc(c.title||'')+'" onchange="icvRenameTitle(this.value)">'+
        '<span class="icv-save" id="icvSaveState">Saved</span>'+
      '</div>'+
      '<div class="icv-toolbar" id="icvToolbar"></div>'+
      '<div id="icvCtx"></div>'+
      '<div class="icv-stage bg-'+icvEsc(c.canvas.background||'dots')+'" id="icvStage">'+
        '<div class="icv-grid"></div>'+
        '<div class="icv-world" id="icvWorld"><svg class="icv-svg" id="icvSvg"></svg><div id="icvObjs"></div></div>'+
      '</div>'+
      '<div class="icv-toolbar">'+
        '<span class="muted" style="font-size:.74rem">Drag to pan · Scroll to zoom · Drag cards to move · Corner resizes · Top handle rotates · Double-click background to add a note</span>'+
        '<button class="pn-flag" onclick="icvFitView()">Fit all</button>'+
        '<button class="pn-flag" onclick="icvResetView()">Reset view</button>'+
        '<select class="study-inp sm" id="icvBgSel" onchange="icvSetBackground(this.value)">'+
          ['dots|Dotted grid','grid|Grid','dark|Plain dark','parchment|Parchment','paper-dark|Dark paper'].map(function(p){var a=p.split('|');return '<option value="'+a[0]+'"'+(c.canvas.background===a[0]?' selected':'')+'>'+a[1]+'</option>';}).join('')+
        '</select>'+
        '<input class="study-inp sm" id="icvInSearch" placeholder="Find in case…" oninput="icvSearchInCase(this.value)">'+
        '<button class="pn-flag" onclick="icvExportInventory()">Export inventory (JSON)</button>'+
        '<button class="pn-flag" onclick="icvExportImage()">Export as image</button>'+
        (icvIsAdmin() ? '<button class="pn-flag" onclick="icvArticleFromResearch()">✦ Create Article from Research</button><button class="pn-flag" onclick="icvOpenAccessPanel()">Access &amp; Report</button>' : '')+
      '</div>'+
      '<div id="icvSearchRes"></div>'+
    '</div>'+
    '<div class="icv-modal-bg" id="icvModalBg" style="display:none" onclick="if(event.target===this)icvCloseModal()"><div class="icv-modal" id="icvModal" role="dialog"></div></div>'+
    '<div class="icv-lightbox" id="icvLightbox" onclick="this.style.display=\'none\'"><img id="icvLightImg" alt=""></div>';
  icvRenderToolbar();
  icvRenderCtx();
  icvApplyView();
  icvRenderObjects();
  icvWireStage();
  icvSetSave('Saved');
}
function icvBackToLib(){
  if(ICV.dirty){ icvSave(true); }
  ICV.current = null; ICV.sel = []; ICV.selGroup = null;
  var host = document.getElementById('studyModule');
  if(host) renderCases(host);
}

/* ── Toolbar / contextual controls ── */
function icvRenderToolbar(){
  var host = document.getElementById('icvToolbar'); if(!host) return;
  var btn = function(label, fn, mode){
    return '<button class="pn-flag'+(mode&&ICV.mode===mode?' on':'')+'" onclick="'+fn+'">'+label+'</button>';
  };
  host.innerHTML =
    btn('⇱ Select','icvSetMode(\'select\')','select') +
    btn('✋ Pan','icvSetMode(\'pan\')','pan') +
    btn('✎ Note','icvAddDialog(\'note\')') +
    btn('Image','icvAddDialog(\'image\')') +
    btn('Website','icvAddDialog(\'website\')') +
    btn('Document','icvAddDialog(\'document\')') +
    btn('Quote','icvAddDialog(\'quote\')') +
    btn('Video','icvAddDialog(\'video\')') +
    btn('Heading','icvAddDialog(\'heading\')') +
    btn('Checklist','icvAddDialog(\'checklist\')') +
    btn('Palette','icvAddDialog(\'palette\')') +
    btn('Divider','icvAddDialog(\'divider\')') +
    btn('▢ Section','icvAddSection()') +
    btn('🔗 Connect','icvSetMode(\'connect\')','connect') +
    btn('↩ Undo','icvUndo()') + btn('↪ Redo','icvRedo()') +
    '<span style="flex:1"></span>' +
    btn('−','icvZoomBy(0.85)') + '<span id="icvZoomLbl" class="muted" style="font-size:.74rem">'+Math.round(ICV.view.k*100)+'%</span>' + btn('+','icvZoomBy(1.18)');
}
function icvRenderCtx(){
  var host = document.getElementById('icvCtx'); if(!host) return;
  var ids = ICV.sel;
  if(ICV.selGroup){
    var g = icvGroup(ICV.selGroup);
    host.innerHTML = '<div class="icv-ctx"><b style="color:#E5D0A4;font-size:.78rem">Section: '+icvEsc(g?g.title:'')+'</b>'+
      '<button class="pn-flag" onclick="icvToggleGroup(\''+ICV.selGroup+'\')">Collapse/expand</button>'+
      '<button class="pn-flag" onclick="icvBringFrontGroup(\''+ICV.selGroup+'\')">Bring to front</button>'+
      '<button class="pn-flag danger" onclick="icvDeleteGroup(\''+ICV.selGroup+'\')">Delete section</button></div>';
    return;
  }
  if(!ids.length){ host.innerHTML=''; return; }
  var multi = ids.length>1;
  host.innerHTML = '<div class="icv-ctx"><b style="color:#E5D0A4;font-size:.78rem">'+ids.length+' selected</b>'+
    '<button class="pn-flag" onclick="icvDuplicateSel()">Duplicate</button>'+
    '<button class="pn-flag" onclick="icvBringFront()">Bring front</button>'+
    '<button class="pn-flag" onclick="icvSendBack()">Send back</button>'+
    (multi ? '<button class="pn-flag" onclick="icvAlignSel(\'left\')">Align left</button><button class="pn-flag" onclick="icvAlignSel(\'top\')">Align top</button><button class="pn-flag" onclick="icvGroupSel()">Group</button>' : '')+
    '<button class="pn-flag danger" onclick="icvDeleteSel()">Delete</button></div>';
}
function icvSetMode(m){
  /* Leaving connect mode clears the pending anchor */
  ICV.mode = m; if(m!=='connect') ICV.connectFrom = null;
  icvRenderToolbar();
  var stage = document.getElementById('icvStage');
  if(stage) stage.style.cursor = m==='pan' ? 'grab' : (m==='connect' ? 'crosshair' : 'default');
}

/* ── View: pan / zoom / fit ── */
function icvApplyView(){
  var w = document.getElementById('icvWorld'); if(!w) return;
  w.style.transform = 'translate('+ICV.view.x+'px,'+ICV.view.y+'px) scale('+ICV.view.k+')';
  var lbl = document.getElementById('icvZoomLbl'); if(lbl) lbl.textContent = Math.round(ICV.view.k*100)+'%';
  var stage = document.getElementById('icvStage'), grid = stage && stage.querySelector('.icv-grid');
  if(grid){
    var s = ICV.view.k>=1 ? 1/ICV.view.k : 1;
    grid.style.backgroundPosition = (ICV.view.x*s)+'px '+(ICV.view.y*s)+'px';
    grid.style.backgroundSize = grid.classList.contains('x') ? '' : '';
  }
  icvRenderConnections(true);
}
function icvZoomBy(f){
  var stage = document.getElementById('icvStage'); if(!stage) return;
  var r = stage.getBoundingClientRect();
  icvZoomAt(r.width/2, r.height/2, f);
}
function icvZoomAt(cx, cy, f){
  var oldK = ICV.view.k;
  var newK = Math.min(4, Math.max(0.05, oldK*f));
  if(newK===oldK) return;
  /* Keep the world point under the cursor fixed */
  var wx = (cx - ICV.view.x)/oldK, wy = (cy - ICV.view.y)/oldK;
  ICV.view.x = cx - wx*newK; ICV.view.y = cy - wy*newK; ICV.view.k = newK;
  icvApplyView(); icvMarkDirty();
}
function icvFitView(){
  var c = icvCanvas(); if(!c || !c.objects.length){ icvResetView(); return; }
  var stage = document.getElementById('icvStage'); if(!stage) return;
  var minX=1e9,minY=1e9,maxX=-1e9,maxY=-1e9;
  c.objects.concat(c.groups).forEach(function(o){
    minX=Math.min(minX,o.x); minY=Math.min(minY,o.y);
    maxX=Math.max(maxX,o.x+o.w); maxY=Math.max(maxY,o.y+o.h);
  });
  var r = stage.getBoundingClientRect();
  var pad = 60;
  var k = Math.min(2, Math.max(0.05, Math.min((r.width-pad*2)/Math.max(1,maxX-minX), (r.height-pad*2)/Math.max(1,maxY-minY))));
  ICV.view.k = k;
  ICV.view.x = (r.width - (maxX-minX)*k)/2 - minX*k;
  ICV.view.y = (r.height - (maxY-minY)*k)/2 - minY*k;
  icvApplyView(); icvMarkDirty();
}
function icvResetView(){ ICV.view = {x:0,y:0,k:1}; icvApplyView(); icvMarkDirty(); }
function icvSetBackground(bg){
  var c = icvCanvas(); if(!c) return;
  c.background = bg;
  var stage = document.getElementById('icvStage');
  if(stage) stage.className = 'icv-stage bg-'+bg;
  icvMarkDirty();
}
function icvRenameTitle(v){
  var c = ICV.current; if(!c) return;
  c.title = v; icvMarkDirty();
}

/* ── World ↔ screen helpers ── */
function icvStagePos(e){
  var stage = document.getElementById('icvStage'); var r = stage.getBoundingClientRect();
  return { sx: e.clientX-r.left, sy: e.clientY-r.top };
}
function icvWorldPos(e){
  var p = icvStagePos(e);
  return { x:(p.sx-ICV.view.x)/ICV.view.k, y:(p.sy-ICV.view.y)/ICV.view.k };
}

/* ── Stage wiring: pan, zoom, drag, resize, rotate, connect ── */
function icvWireStage(){
  var stage = document.getElementById('icvStage'); if(!stage || stage._icvWired) return;
  stage._icvWired = true;

  stage.addEventListener('wheel', function(e){
    e.preventDefault();
    var p = icvStagePos(e);
    var f = e.deltaY<0 ? 1.1 : 0.91;
    icvZoomAt(p.sx, p.sy, f);
  }, {passive:false});

  stage.addEventListener('mousedown', function(e){
    ICV._before = icvSnapshot();
    if(e.target.closest('.icv-modal')) return;
    var objEl = e.target.closest('.icv-obj');
    var secEl = e.target.closest('.icv-sec');
    var handle = e.target.closest('.icv-handle');

    /* Connect mode: click endpoints */
    if(ICV.mode==='connect'){
      var el = e.target.closest('[data-icv-obj]');
      if(el){
        var id = el.getAttribute('data-icv-obj');
        if(!ICV.connectFrom){ ICV.connectFrom = id; icvToast('Now click the object to connect to'); }
        else if(ICV.connectFrom!==id){ icvAddConnection(ICV.connectFrom, id); ICV.connectFrom=null; }
      }
      return;
    }

    if(handle){
      var parent = handle.parentElement;
      var pid = parent.getAttribute('data-icv-obj') || parent.getAttribute('data-icv-group');
      if(handle.classList.contains('rot')){
        ICV.drag = {kind:'rotate', id:pid, group:!!parent.getAttribute('data-icv-group')};
        e.preventDefault(); e.stopPropagation(); return;
      }
      if(handle.classList.contains('se')){
        ICV.drag = {kind:'resize', id:pid, group:!!parent.getAttribute('data-icv-group'), sx:e.clientX, sy:e.clientY};
        e.preventDefault(); e.stopPropagation(); return;
      }
    }

    var editable = e.target.closest('[contenteditable],input,textarea,select');
    if(objEl && !editable){
      var oid = objEl.getAttribute('data-icv-obj');
      if(!e.shiftKey && ICV.sel.indexOf(oid)===-1) ICV.sel = [oid];
      else if(e.shiftKey && ICV.sel.indexOf(oid)===-1) ICV.sel.push(oid);
      ICV.selGroup = null;
      icvRefreshSel(); icvRenderCtx();
      var w = icvWorldPos(e);
      var starts = ICV.sel.map(function(id){
        var o = icvObj(id); return o ? {id:id, ox:o.x, oy:o.y} : null;
      }).filter(Boolean);
      ICV.drag = {kind:'move', starts:starts, sx:w.x, sy:w.y, moved:false};
      e.preventDefault(); return;
    }
    if(secEl && !e.target.closest('input')){
      ICV.selGroup = secEl.getAttribute('data-icv-group');
      ICV.sel = []; icvRefreshSel(); icvRenderCtx();
      var gw = icvWorldPos(e);
      var g = icvGroup(ICV.selGroup);
      ICV.drag = {kind:'groupmove', id:ICV.selGroup, ox:g.x, oy:g.y, sx:gw.x, sy:gw.y, moved:false};
      e.preventDefault(); return;
    }
    /* Background: pan (or select-mode drag-pan) */
    ICV.sel = []; ICV.selGroup = null; icvRefreshSel(); icvRenderCtx();
    ICV.drag = {kind:'pan', sx:e.clientX, sy:e.clientY, ox:ICV.view.x, oy:ICV.view.y, moved:false};
  });

  stage.addEventListener('mousemove', function(e){
    var d = ICV.drag; if(!d) return;
    if(d.kind==='pan'){
      ICV.view.x = d.ox + (e.clientX-d.sx); ICV.view.y = d.oy + (e.clientY-d.sy);
      d.moved = true; icvApplyView(); return;
    }
    if(d.kind==='move'){
      var w = icvWorldPos(e);
      var dx = w.x-d.sx, dy = w.y-d.sy;
      if(Math.abs(dx)+Math.abs(dy)>2) d.moved = true;
      d.starts.forEach(function(s){
        var o = icvObj(s.id); if(!o) return;
        o.x = Math.round(s.ox+dx); o.y = Math.round(s.oy+dy);
        icvMoveEl(o);
      });
      icvRenderConnections(true);
      return;
    }
    if(d.kind==='groupmove'){
      var w2 = icvWorldPos(e);
      var g = icvGroup(d.id); if(!g) return;
      var gx = Math.round(d.ox + (w2.x-d.sx)), gy = Math.round(d.oy + (w2.y-d.sy));
      var ddx = gx-g.x, ddy = gy-g.y;
      g.x = gx; g.y = gy; d.moved = true;
      /* Members travel with the section */
      icvCanvas().objects.forEach(function(o){
        if(o.groupId===d.id){ o.x+=ddx; o.y+=ddy; icvMoveEl(o); }
      });
      icvMoveSecEl(g); icvRenderConnections(true);
      return;
    }
    if(d.kind==='resize'){
      var w3 = icvWorldPos(e);
      var o2 = d.group ? icvGroup(d.id) : icvObj(d.id); if(!o2) return;
      if(d.ow==null){ d.ow=o2.w; d.oh=o2.h; d.startW=icvWorldPos({clientX:d.sx,clientY:d.sy}); }
      var dw = w3.x - d.startW.x, dh = w3.y - d.startW.y;
      o2.w = Math.max(d.group?120:60, Math.round(d.ow+dw));
      o2.h = Math.max(d.group?80:40, Math.round(d.oh+dh));
      if(d.group) icvMoveSecEl(o2); else icvMoveEl(o2);
      icvRenderConnections(true);
      return;
    }
    if(d.kind==='rotate'){
      var o3 = d.group ? icvGroup(d.id) : icvObj(d.id); if(!o3) return;
      var stageR = stage.getBoundingClientRect();
      var cx = (o3.x+o3.w/2)*ICV.view.k + ICV.view.x + stageR.left;
      var cy = (o3.y+o3.h/2)*ICV.view.k + ICV.view.y + stageR.top;
      var ang = Math.atan2(e.clientY-cy, e.clientX-cx)*180/Math.PI + 90;
      o3.rot = Math.round(((ang+180)%360+360)%360-180);
      icvMoveEl(o3); icvRenderConnections(true);
      return;
    }
  });

  function endDrag(){
    var d = ICV.drag; ICV.drag = null;
    if(!d) return;
    if(d.kind==='connect') return;
    if(d.kind!=='pan' && ICV._before && (d.moved || d.kind==='resize' || d.kind==='rotate')){
      ICV.undoStack.push(ICV._before); if(ICV.undoStack.length>60) ICV.undoStack.shift();
      ICV.redoStack = [];
    }
    if(d.moved || d.kind==='resize' || d.kind==='rotate') icvMarkDirty();
  }
  stage.addEventListener('mouseup', endDrag);
  __nctAddELcanvas('mouseup', function(){ if(ICV.drag) endDrag(); });

  stage.addEventListener('dblclick', function(e){
    var objEl = e.target.closest('.icv-obj');
    if(objEl){ icvEditObject(objEl.getAttribute('data-icv-obj')); return; }
    if(e.target.closest('.icv-obj') || e.target.closest('.icv-sec')) return;
    var w = icvWorldPos(e);
    icvAddObject('note', {x:Math.round(w.x), y:Math.round(w.y)});
  });

  /* Clipboard images dropped/pasted onto the canvas become image cards */
  stage.addEventListener('dragover', function(e){
    if(e.dataTransfer && Array.prototype.some.call(e.dataTransfer.types||[], function(t){return t==='Files';})) e.preventDefault();
  });
  stage.addEventListener('drop', function(e){
    var files = e.dataTransfer && e.dataTransfer.files;
    if(!files || !files.length) return;
    for(var i=0;i<files.length;i++){
      if(/^image\//.test(files[i].type)){
        e.preventDefault();
        var w = icvWorldPos(e);
        icvInsertImageFile(files[i], Math.round(w.x), Math.round(w.y));
        return;
      }
    }
  });
  __nctAddELcanvas('paste', function(e){
    if(!ICV.current) return;
    var files = e.clipboardData && e.clipboardData.files;
    if(!files || !files.length) return;
    var stage2 = document.getElementById('icvStage');
    if(!stage2) return;
    for(var i=0;i<files.length;i++){
      if(/^image\//.test(files[i].type)){
        var r = stage2.getBoundingClientRect();
        var w = icvWorldPos({clientX:r.left+r.width/2, clientY:r.top+r.height/2});
        icvInsertImageFile(files[i], Math.round(w.x), Math.round(w.y));
        icvToast('Image added to canvas');
        return;
      }
    }
  });

  /* Touch: single-finger pan, two-finger pinch zoom (basic) */
  var touches = {}, pinch = null;
  stage.addEventListener('touchstart', function(e){
    if(e.touches.length===2){
      pinch = { d: Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY), k: ICV.view.k };
    }
  }, {passive:true});
  stage.addEventListener('touchmove', function(e){
    if(e.touches.length===2 && pinch){
      var d = Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY);
      var stageR = stage.getBoundingClientRect();
      var cx = (e.touches[0].clientX+e.touches[1].clientX)/2 - stageR.left;
      var cy = (e.touches[0].clientY+e.touches[1].clientY)/2 - stageR.top;
      var nk = Math.min(4, Math.max(0.05, pinch.k * d/Math.max(1,pinch.d)));
      icvZoomAt(cx, cy, nk/ICV.view.k);
    }
  }, {passive:true});
  stage.addEventListener('touchend', function(){ pinch = null; }, {passive:true});
}
function icvInsertImageFile(file, x, y){
  var reader = new FileReader();
  reader.onload = function(ev){
    var raw = new Image();
    raw.onload = function(){
      var maxW = 1000, q = 0.8;
      var ratio = Math.min(1, maxW/(raw.width||maxW));
      var w = Math.round((raw.width||maxW)*ratio), h = Math.round((raw.height||maxW)*ratio);
      var c = document.createElement('canvas'); c.width=w; c.height=h;
      c.getContext('2d').drawImage(raw,0,0,w,h);
      var src = c.toDataURL('image/jpeg', q);
      icvAddObject('image', {x:x, y:y, src:src, w:Math.min(360,w), h:Math.min(280,h)+56});
    };
    raw.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

/* ── Object rendering ── */
function icvObjInner(o){
  switch(o.type){
    case 'image':
      return (o.src?'<img class="icv-img" src="'+icvEsc(o.src)+'" alt="'+icvEsc(o.alt||'')+'" onclick="icvLightbox(\''+o.id+'\')">':'<p class="muted">No image — double-click to add a URL.</p>')+
        (o.caption?'<p class="icv-cap">'+icvEsc(o.caption)+'</p>':'')+
        (o.attribution?'<p class="muted">'+icvEsc(o.attribution)+'</p>':'');
    case 'website': {
      var host=''; try{ host=o.url?new URL(o.url).hostname:''; }catch(e){}
      return '<h4>'+icvEsc(o.title||host||'Website')+'</h4>'+
        (o.body?'<p>'+icvEsc(o.body)+'</p>':'')+
        (o.url?'<p><a class="icv-link" href="'+icvEsc(o.url)+'" target="_blank" rel="noopener noreferrer">'+icvEsc(host||o.url)+'</a></p>':'')+
        '<p class="muted">'+[host, o.domain, o.dateAccessed?('accessed '+o.dateAccessed):''].filter(Boolean).map(icvEsc).join(' · ')+'</p>';
    }
    case 'document':
      return '<h4>📄 '+icvEsc(o.fileName||o.title||'Document')+'</h4>'+
        '<p class="muted">'+[o.fileType, o.fileSize?Math.round(o.fileSize/1024)+' KB':''].filter(Boolean).map(icvEsc).join(' · ')+'</p>'+
        (o.body?'<p>'+icvEsc(o.body)+'</p>':'')+
        (o.url?'<p><a class="icv-link" href="'+icvEsc(o.url)+'" target="_blank" rel="noopener noreferrer">Open document ↗</a></p>':'<p class="muted">Reference only — link a URL when editing.</p>');
    case 'quote':
      return '<blockquote>“'+icvEsc(o.quote||'')+'”</blockquote>'+
        '<p class="muted">'+icvEsc(o.author||'')+(o.source?' — '+icvEsc(o.source):'')+(o.page?' · p. '+icvEsc(o.page):'')+'</p>'+
        (o.interpretation?'<p style="font-size:.8rem">'+icvEsc(o.interpretation)+'</p>':'')+
        (o.url?'<p><a class="icv-link" href="'+icvEsc(o.url)+'" target="_blank" rel="noopener noreferrer">Source ↗</a></p>':'');
    case 'video':
      return (o.videoId?'<iframe class="icv-yt" src="https://www.youtube-nocookie.com/embed/'+icvEsc(o.videoId)+'" title="'+icvEsc(o.title||'Video')+'" loading="lazy" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe>':'<p class="muted">Add a YouTube URL when editing.</p>')+
        '<h4>'+icvEsc(o.title||'Video')+'</h4>'+(o.channel?'<p class="muted">'+icvEsc(o.channel)+'</p>':'')+
        (o.body?'<p>'+icvEsc(o.body)+'</p>':'')+(o.timestampNote?'<p class="muted">'+icvEsc(o.timestampNote)+'</p>':'');
    case 'heading':
      return '<h4 style="font-size:1.3rem;text-align:center;margin-top:.6rem">'+icvEsc(o.title||o.body||'Heading')+'</h4>';
    case 'checklist':
      return '<h4>'+icvEsc(o.title||'Checklist')+'</h4>'+(o.items||[]).map(function(it,i){
        return '<label class="icv-check'+(it.done?' done':'')+'"><input type="checkbox" '+(it.done?'checked':'')+' onchange="icvToggleItem(\''+o.id+'\','+i+')"><span>'+icvEsc(it.title)+'</span></label>';
      }).join('');
    case 'divider':
      return '<div class="icv-div"></div>'+(o.title?'<p class="muted" style="text-align:center">'+icvEsc(o.title)+'</p>':'');
    case 'palette':
      return '<h4>'+icvEsc(o.title||'Palette')+'</h4><div class="icv-pal">'+(o.colors||[]).map(function(c){return '<span style="background:'+icvEsc(c)+'" title="'+icvEsc(c)+'"></span>';}).join('')+'</div>'+(o.body?'<p class="muted">'+icvEsc(o.body)+'</p>':'');
    case 'link': {
      var lc = ICV.cases.find(function(x){return String(x.id)===String(o.linkedCaseId);});
      return '<h4>🔗 '+icvEsc(lc?lc.title:(o.title||'Linked case'))+'</h4>'+
        (o.linkedCaseId?'<button class="pn-flag" onclick="icvOpenCase(\''+o.linkedCaseId+'\')">Open linked case</button>':'<p class="muted">Link a case when editing.</p>');
    }
    case 'section':
      return '<h4>'+icvEsc(o.title||'Section')+'</h4><p>'+icvEsc(o.body||'')+'</p>';
    default: /* note */
      return (o.title?'<h4>'+icvEsc(o.title)+'</h4>':'')+'<p>'+icvEsc(o.body||'').replace(/\n/g,'<br>')+'</p>'+
        (o.url?'<p><a class="icv-link" href="'+icvEsc(o.url)+'" target="_blank" rel="noopener noreferrer">↗ '+icvEsc(o.url)+'</a></p>':'');
  }
}
function icvRenderObjects(){
  var host = document.getElementById('icvObjs'); if(!host) return;
  var c = icvCanvas(); if(!c) return;
  var html = '';
  c.groups.slice().sort(function(a,b){return a.z-b.z;}).forEach(function(g){
    html += '<div class="icv-sec'+(g.collapsed?' collapsed':'')+(ICV.selGroup===g.id?' sel':'')+'" data-icv-group="'+g.id+'" style="left:'+g.x+'px;top:'+g.y+'px;width:'+g.w+'px;height:'+g.h+'px;'+(ICV.selGroup===g.id?'z-index:900;':'')+'">'+
      '<div class="icv-sechead" ondblclick="event.stopPropagation()"><span>▣</span><input value="'+icvEsc(g.title||'')+'" onchange="icvRenameGroup(\''+g.id+'\',this.value)" aria-label="Section title">'+
      '<button class="pn-flag" onclick="icvToggleGroup(\''+g.id+'\')">'+(g.collapsed?'Expand':'Collapse')+'</button></div>'+
      '<span class="icv-handle se" data-act="resize"></span></div>';
  });
  c.objects.slice().sort(function(a,b){return a.z-b.z;}).forEach(function(o){
    var th = o.theme ? ' theme-'+o.theme : '';
    html += '<div class="icv-obj'+th+(ICV.sel.indexOf(o.id)>-1?' sel':'')+'" data-icv-obj="'+o.id+'" style="left:'+o.x+'px;top:'+o.y+'px;width:'+o.w+'px;height:'+o.h+'px;z-index:'+o.z+';transform:rotate('+(o.rot||0)+'deg)">'+
      '<div class="icv-head"><span>'+icvEsc(o.type)+'</span><button class="icv-x" aria-label="Edit object" onclick="event.stopPropagation();icvEditObject(\''+o.id+'\')">✎</button></div>'+
      '<div class="icv-body">'+icvObjInner(o)+'</div>'+
      '<span class="icv-handle rot" data-act="rotate"></span><span class="icv-handle se" data-act="resize"></span></div>';
  });
  host.innerHTML = html;
  icvRenderConnections();
}
function icvObjCenter(o){ return { x:o.x+o.w/2, y:o.y+o.h/2 }; }
function icvRenderConnections(quick){
  var svg = document.getElementById('icvSvg'); if(!svg) return;
  var c = icvCanvas(); if(!c) return;
  var parts = '';
  c.connections.forEach(function(con){
    var a = icvObj(con.from), b = icvObj(con.to); if(!a||!b) return;
    var ca = icvObjCenter(a), cb = icvObjCenter(b), w = 2, dash = '', arrow = false;
    if(con.style==='dashed') dash = ' stroke-dasharray="7 5"';
    if(con.style==='arrow') arrow = true;
    var d;
    if(con.style==='curve' || con.style==='arrow' || con.style==='dashed'){
      var mx=(ca.x+cb.x)/2, my=(ca.y+cb.y)/2-18;
      d = 'M '+ca.x+' '+ca.y+' Q '+mx+' '+my+' '+cb.x+' '+cb.y;
      if(arrow) d += ' M '+(cb.x-9)+' '+(cb.y-6)+' L '+cb.x+' '+cb.y+' L '+(cb.x-9)+' '+(cb.y+6);
      parts += '<path d="'+d+'" fill="none" stroke="'+con.color+'" stroke-width="'+w+'"'+dash+' onclick="icvDeleteConnection(\''+con.id+'\')"><title>Click to delete connection</title></path>';
    } else {
      parts += '<line x1="'+ca.x+'" y1="'+ca.y+'" x2="'+cb.x+'" y2="'+cb.y+'" stroke="'+con.color+'" stroke-width="'+w+'"'+dash+' onclick="icvDeleteConnection(\''+con.id+'\')"><title>Click to delete connection</title></line>';
    }
    if(con.label) parts += '<text x="'+((ca.x+cb.x)/2)+'" y="'+((ca.y+cb.y)/2-6)+'">'+icvEsc(con.label)+'</text>';
  });
  svg.innerHTML = parts;
}
function icvMoveEl(o){
  var el = document.querySelector('.icv-obj[data-icv-obj="'+CSS.escape(o.id)+'"]'); if(!el) return;
  el.style.left=o.x+'px'; el.style.top=o.y+'px'; el.style.width=o.w+'px'; el.style.height=o.h+'px';
  el.style.zIndex=o.z; el.style.transform='rotate('+(o.rot||0)+'deg)';
}
function icvMoveSecEl(g){
  var el = document.querySelector('.icv-sec[data-icv-group="'+CSS.escape(g.id)+'"]'); if(!el) return;
  el.style.left=g.x+'px'; el.style.top=g.y+'px'; el.style.width=g.w+'px'; el.style.height=g.h+'px';
}
function icvLightbox(id){
  var o = icvObj(id); if(!o||!o.src) return;
  var lb = document.getElementById('icvLightbox'), img = document.getElementById('icvLightImg');
  if(!lb||!img) return; img.src=o.src; img.alt=o.alt||''; lb.style.display='flex';
}

/* ── Selection helpers ── */
function icvRefreshSel(){
  document.querySelectorAll('.icv-obj').forEach(function(el){
    el.classList.toggle('sel', ICV.sel.indexOf(el.getAttribute('data-icv-obj'))>-1);
  });
  document.querySelectorAll('.icv-sec').forEach(function(el){
    el.classList.toggle('sel', ICV.selGroup===el.getAttribute('data-icv-group'));
  });
}

/* ── Undo / redo ── */
function icvSnapshot(){ var c=icvCanvas(); return c?JSON.stringify({objects:c.objects,connections:c.connections,groups:c.groups}):null; }
function icvRestoreSnap(s){
  if(!s) return; var c = icvCanvas(); if(!c) return;
  var d = JSON.parse(s);
  c.objects=d.objects; c.connections=d.connections; c.groups=d.groups;
  ICV.sel = ICV.sel.filter(function(id){return icvObj(id);});
  icvRenderObjects(); icvRenderCtx(); icvMarkDirty();
}
function icvPushEdit(){ ICV.undoStack.push(icvSnapshot()); if(ICV.undoStack.length>60) ICV.undoStack.shift(); ICV.redoStack=[]; }
function icvUndo(){
  if(!ICV.undoStack.length){ icvToast('Nothing to undo'); return; }
  var cur = icvSnapshot(); var prev = ICV.undoStack.pop();
  ICV.redoStack.push(cur); icvRestoreSnap(prev);
}
function icvRedo(){
  if(!ICV.redoStack.length){ icvToast('Nothing to redo'); return; }
  var cur = icvSnapshot(); var next = ICV.redoStack.pop();
  ICV.undoStack.push(cur); icvRestoreSnap(next);
}
function icvToggleItem(id, i){
  var o = icvObj(id); if(!o||!o.items||!o.items[i]) return;
  o.items[i].done = !o.items[i].done; icvRenderObjects(); icvMarkDirty();
}
function icvRenameGroup(id, v){
  var g = icvGroup(id); if(!g) return; g.title = v; icvMarkDirty();
}
function icvToggleGroup(id){
  var g = icvGroup(id); if(!g) return; g.collapsed = !g.collapsed; icvRenderObjects(); icvMarkDirty();
}
function icvBringFrontGroup(id){
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var mx = Math.max.apply(null, c.groups.map(function(x){return x.z||0;}).concat([0]));
  icvGroup(id).z = mx+1; icvRenderObjects(); icvMarkDirty();
}
function icvDeleteGroup(id){
  if(!confirm('Delete this section? Objects inside stay on the canvas.')) return;
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  c.objects.forEach(function(o){ if(o.groupId===id) o.groupId=null; });
  c.groups = c.groups.filter(function(x){return String(x.id)!==String(id);});
  ICV.selGroup=null; icvRenderObjects(); icvRenderCtx(); icvMarkDirty();
}

/* ── Creating / editing objects ── */
function icvCenterPoint(){
  var stage = document.getElementById('icvStage');
  if(!stage) return {x:0,y:0};
  var r = stage.getBoundingClientRect();
  return icvWorldPos({clientX:r.left+r.width/2, clientY:r.top+r.height/2});
}
function icvAddObject(type, overrides){
  var c = icvCanvas(); if(!c) return null;
  icvPushEdit();
  var ctr = icvCenterPoint();
  var maxZ = c.objects.reduce(function(m,o){return Math.max(m,o.z||0);},0);
  var defaults = {
    note:{w:280,h:170}, image:{w:300,h:230}, website:{w:300,h:190}, document:{w:300,h:180},
    quote:{w:320,h:190}, video:{w:360,h:280}, heading:{w:340,h:80}, checklist:{w:280,h:200},
    divider:{w:340,h:60}, palette:{w:300,h:150}, link:{w:280,h:120}, section:{w:300,h:180}
  };
  var d = defaults[type]||defaults.note;
  var o = Object.assign({
    id: icvUid('o'), type:type,
    x: Math.round(ctr.x - d.w/2), y: Math.round(ctr.y - d.h/2), w:d.w, h:d.h, rot:0, z:maxZ+1,
    groupId:null, pinned:false, collapsed:false, theme:'',
    title:'', body:'', url:'', src:'', caption:'', alt:'', attribution:'', domain:'',
    quote:'', author:'', source:'', page:'', interpretation:'',
    fileName:'', fileType:'', fileSize:0, videoId:'', channel:'', timestampNote:'', dateAccessed:'',
    tags:[], items:[], colors:[], linkedCaseId:''
  }, overrides||{});
  if(type==='checklist' && (!o.items || !o.items.length)) o.items = [{title:'First step', done:false}];
  if(type==='palette' && (!o.colors || !o.colors.length)) o.colors = ['#C6A15B','#EFE6D2','#33201F','#98938C'];
  c.objects.push(o);
  icvRenderObjects(); icvMarkDirty();
  return o;
}
function icvAddSection(){
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var ctr = icvCenterPoint();
  var maxZ = c.groups.reduce(function(m,g){return Math.max(m,g.z||0);},0);
  var g = { id: icvUid('g'), title:'New section', x:Math.round(ctr.x-250), y:Math.round(ctr.y-170), w:500, h:340, color:'', collapsed:false, z:maxZ+1 };
  c.groups.push(g);
  ICV.selGroup = g.id; ICV.sel = [];
  icvRenderObjects(); icvRenderCtx(); icvMarkDirty();
}
function icvAddDialog(type){
  icvEditObject(null, type);
}
function icvYTId(url){
  if(!url) return '';
  var m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : '';
}
function icvOpenModal(html){
  var bg = document.getElementById('icvModalBg'), m = document.getElementById('icvModal');
  if(!bg||!m) return; m.innerHTML = html; bg.style.display='flex';
  var f = m.querySelector('input,textarea'); if(f) f.focus();
}
function icvCloseModal(){
  var bg = document.getElementById('icvModalBg'); if(bg) bg.style.display='none';
}
function icvField(label, id, val, area){
  return '<label>'+label+'</label>'+(area
    ? '<textarea class="study-inp" id="'+id+'" rows="3">'+icvEsc(val||'')+'</textarea>'
    : '<input class="study-inp" id="'+id+'" value="'+icvEsc(val||'')+'">');
}
function icvEditObject(id, forceType){
  var o = id ? icvObj(id) : null;
  if(id && !o) return;
  var type = o ? o.type : (forceType||'note');
  var isNew = !o;
  if(isNew) o = { type:type, title:'', body:'', url:'', src:'', caption:'', alt:'', attribution:'', domain:'', quote:'', author:'', source:'', page:'', interpretation:'', fileName:'', fileType:'', fileSize:0, videoId:'', channel:'', timestampNote:'', dateAccessed:'', theme:'', tags:[], items:[], colors:[], linkedCaseId:'' };
  var f = '';
  f += icvField('Title','icvF_title', o.title);
  if(type==='note'||type==='section') f += icvField('Body','icvF_body', o.body, true) + icvField('URL (optional)','icvF_url', o.url);
  if(type==='image') f += icvField('Image URL','icvF_src', o.src) + icvField('Caption','icvF_caption', o.caption) + icvField('Alt text','icvF_alt', o.alt) + icvField('Attribution / source','icvF_attribution', o.attribution);
  if(type==='website') f += icvField('URL','icvF_url', o.url) + icvField('Description / notes','icvF_body', o.body, true) + icvField('Author / site (optional, your words)','icvF_author', o.author);
  if(type==='document') f += icvField('File name','icvF_fileName', o.fileName) + icvField('File type (PDF, DOCX…)','icvF_fileType', o.fileType) + icvField('Reference URL (optional)','icvF_url', o.url) + icvField('Notes','icvF_body', o.body, true);
  if(type==='quote') f += icvField('Quote','icvF_quote', o.quote, true) + icvField('Author','icvF_author', o.author) + icvField('Source','icvF_source', o.source) + icvField('Page','icvF_page', o.page) + icvField('Your interpretation','icvF_interpretation', o.interpretation, true) + icvField('Source URL','icvF_url', o.url);
  if(type==='video') f += icvField('YouTube URL','icvF_url', o.url) + icvField('Title','icvF_vtitle', o.title) + icvField('Channel','icvF_channel', o.channel) + icvField('Description / notes','icvF_body', o.body, true) + icvField('Timestamp notes','icvF_timestampNote', o.timestampNote, true);
  if(type==='heading') f += '<p class="muted" style="font-size:.8rem">Use the Title field above as the heading text.</p>';
  if(type==='checklist') f += icvField('Items (one per line, prefix ✓ for done)','icvF_items', (o.items||[]).map(function(it){return (it.done?'✓ ':'')+it.title;}).join('\n'), true);
  if(type==='palette') f += icvField('Colours (comma-separated hex, e.g. #C6A15B, #33201F)','icvF_colors', (o.colors||[]).join(', ')) + icvField('Notes','icvF_body', o.body, true);
  if(type==='link'){
    f += '<label>Linked case</label><select class="study-inp" id="icvF_linkedCaseId">'+ICV.cases.map(function(cs){
      return '<option value="'+icvEsc(cs.id)+'"'+(String(o.linkedCaseId)===String(cs.id)?' selected':'')+'>'+icvEsc(cs.title||'Untitled')+'</option>';
    }).join('')+'</select>';
  }
  if(type==='divider') f += icvField('Label (optional)','icvF_title2', o.title);
  f += '<label>Card theme</label><select class="study-inp" id="icvF_theme">'+
    [['','Charcoal (default)'],['parchment','Parchment'],['burgundy','Muted burgundy'],['gold','Antique gold'],['clear','Transparent']].map(function(p){
      return '<option value="'+p[0]+'"'+(o.theme===p[0]?' selected':'')+'>'+p[1]+'</option>';
    }).join('')+'</select>';
  f += icvField('Tags (comma-separated)','icvF_tags', (o.tags||[]).join(', '));
  if(!isNew) f += '<p class="muted" style="font-size:.74rem">Type: '+icvEsc(o.type)+' · Position '+Math.round(o.x||0)+', '+Math.round(o.y||0)+' · '+Math.round(o.w||0)+'×'+Math.round(o.h||0)+'</p>';
  icvOpenModal('<h3>'+(isNew?'Add':'Edit')+' '+icvEsc(type)+'</h3>'+f+
    '<div style="display:flex;gap:.5rem;margin-top:1rem;flex-wrap:wrap">'+
    '<button class="btn btn-primary btn-sm" onclick="icvSaveObject(\''+(id||'')+'\')">Save</button>'+
    '<button class="btn btn-ghost btn-sm" onclick="icvCloseModal()">Cancel</button></div>');
  ICV._pendingType = type; ICV._pendingNew = isNew;
}
function icvVal(id){ var el=document.getElementById(id); return el?el.value.trim():''; }
function icvSaveObject(id){
  var type = ICV._pendingType || 'note';
  var o = id ? icvObj(id) : icvAddObject(type);
  if(!o) return;
  /* icvAddObject already recorded the pre-add snapshot for new objects */
  if(icvVal('icvF_title')) o.title = icvVal('icvF_title');
  if(icvVal('icvF_title2')!==undefined && document.getElementById('icvF_title2')) o.title = icvVal('icvF_title2');
  if(type==='note'||type==='section'||type==='website'||type==='document'||type==='palette'||type==='video') o.body = icvVal('icvF_body');
  if(type==='website'||type==='document'||type==='quote'||type==='note') o.url = icvVal('icvF_url');
  if(type==='image'){ o.src=icvVal('icvF_src'); o.caption=icvVal('icvF_caption'); o.alt=icvVal('icvF_alt'); o.attribution=icvVal('icvF_attribution'); }
  if(type==='website'){ if(o.url){ try{ o.domain=new URL(o.url).hostname; }catch(e){ o.domain=''; } } o.author=icvVal('icvF_author'); o.dateAccessed=new Date().toISOString().slice(0,10); }
  if(type==='document'){ o.fileName=icvVal('icvF_fileName'); o.fileType=icvVal('icvF_fileType'); }
  if(type==='quote'){ o.quote=icvVal('icvF_quote'); o.author=icvVal('icvF_author'); o.source=icvVal('icvF_source'); o.page=icvVal('icvF_page'); o.interpretation=icvVal('icvF_interpretation'); }
  if(type==='video'){ o.url=icvVal('icvF_url'); o.title=icvVal('icvF_vtitle')||o.title; o.channel=icvVal('icvF_channel'); o.timestampNote=icvVal('icvF_timestampNote'); o.videoId=icvYTId(o.url); }
  if(type==='checklist'){
    o.items = icvVal('icvF_items').split('\n').map(function(s){return s.trim();}).filter(Boolean).map(function(s){
      return { title:s.replace(/^✓\s*/,''), done:/^✓/.test(s) };
    });
  }
  if(type==='palette'){
    o.colors = icvVal('icvF_colors').split(',').map(function(s){return s.trim();}).filter(function(s){return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(s);});
  }
  if(type==='link') o.linkedCaseId = icvVal('icvF_linkedCaseId');
  o.theme = icvVal('icvF_theme');
  o.tags = icvVal('icvF_tags').split(',').map(function(s){return s.trim();}).filter(Boolean);
  icvCloseModal();
  icvRenderObjects(); icvMarkDirty();
}
function icvDeleteConnection(cid){
  var c = icvCanvas(); if(!c) return;
  if(!confirm('Delete this connection?')) return;
  icvPushEdit();
  c.connections = c.connections.filter(function(x){return String(x.id)!==String(cid);});
  icvRenderConnections(); icvMarkDirty();
}
function icvAddConnection(fromId, toId){
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var label = prompt('Connection label (optional — e.g. “supports”, “contradicts”):','');
  if(label===null) return;
  c.connections.push({ id:icvUid('c'), from:fromId, to:toId, style:'curve', color:'#C6A15B', label:label||'' });
  icvRenderConnections(); icvMarkDirty();
  icvToast('Objects connected — click the line to remove it.');
}
function icvDeleteSel(){
  if(!ICV.sel.length) return;
  if(!confirm('Delete '+ICV.sel.length+' selected object(s)?')) return;
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var dead = ICV.sel.slice();
  c.objects = c.objects.filter(function(o){return dead.indexOf(o.id)===-1;});
  c.connections = c.connections.filter(function(con){return dead.indexOf(con.from)===-1 && dead.indexOf(con.to)===-1;});
  ICV.sel = [];
  icvRenderObjects(); icvRenderCtx(); icvMarkDirty();
}
function icvDuplicateSel(){
  var c = icvCanvas(); if(!c||!ICV.sel.length) return;
  icvPushEdit();
  var maxZ = c.objects.reduce(function(m,o){return Math.max(m,o.z||0);},0);
  var news = [];
  ICV.sel.forEach(function(id){
    var o = icvObj(id); if(!o) return;
    var copy = JSON.parse(JSON.stringify(o));
    copy.id = icvUid('o'); copy.x = (o.x||0)+24; copy.y = (o.y||0)+24; copy.z = ++maxZ;
    c.objects.push(copy); news.push(copy.id);
  });
  ICV.sel = news; icvRefreshSel(); icvRenderObjects(); icvRenderCtx(); icvMarkDirty();
}
function icvBringFront(){ icvZShift(1); }
function icvSendBack(){ icvZShift(-1); }
function icvZShift(dir){
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var zs = c.objects.map(function(o){return o.z||0;});
  var top = dir>0 ? Math.max.apply(null,zs.concat([0]))+1 : Math.min.apply(null,zs.concat([999]))-1;
  ICV.sel.forEach(function(id){ var o=icvObj(id); if(o) o.z = dir>0?++top:top--; });
  icvRenderObjects(); icvMarkDirty();
}
function icvAlignSel(mode){
  var c = icvCanvas(); if(!c) return;
  icvPushEdit();
  var objs = ICV.sel.map(icvObj).filter(Boolean); if(objs.length<2) return;
  if(mode==='left'){ var x = Math.min.apply(null, objs.map(function(o){return o.x;})); objs.forEach(function(o){o.x=x;}); }
  if(mode==='top'){ var y = Math.min.apply(null, objs.map(function(o){return o.y;})); objs.forEach(function(o){o.y=y;}); }
  objs.forEach(icvMoveEl); icvRenderConnections(true); icvMarkDirty();
}
function icvGroupSel(){
  var c = icvCanvas(); if(!c||ICV.sel.length<2) return;
  icvPushEdit();
  var objs = ICV.sel.map(icvObj).filter(Boolean);
  var minX=Math.min.apply(null,objs.map(function(o){return o.x;})), minY=Math.min.apply(null,objs.map(function(o){return o.y;}));
  var maxX=Math.max.apply(null,objs.map(function(o){return o.x+o.w;})), maxY=Math.max.apply(null,objs.map(function(o){return o.y+o.h;}));
  var maxZ = c.groups.reduce(function(m,g){return Math.max(m,g.z||0);},0);
  var g = { id:icvUid('g'), title:'Section', x:minX-18, y:minY-18, w:(maxX-minX)+36, h:(maxY-minY)+36, color:'', collapsed:false, z:maxZ+1 };
  c.groups.push(g);
  objs.forEach(function(o){ o.groupId = g.id; });
  ICV.selGroup = g.id; ICV.sel = [];
  icvRenderObjects(); icvRefreshSel(); icvRenderCtx(); icvMarkDirty();
}
function icvSearchInCase(q){
  var res = document.getElementById('icvSearchRes'); if(!res) return;
  q = (q||'').trim().toLowerCase();
  if(!q){ res.innerHTML=''; return; }
  var c = icvCanvas(); if(!c) return;
  var hits = c.objects.filter(function(o){
    var hay = [o.title,o.body,o.quote,o.author,o.source,o.url,o.fileName,o.caption,o.channel].join(' ')+' '+o.type;
    return hay.toLowerCase().indexOf(q)>-1;
  });
  res.innerHTML = '<div class="icv-ctx icv-searchres">'+(hits.length?hits.map(function(o){
    return '<button class="pn-flag" onclick="icvGoToObject(\''+o.id+'\')">'+icvEsc(o.type)+' · '+icvEsc(o.title||o.fileName||o.author||o.quote||'Untitled')+'</button>';
  }).join(''):'<span class="muted" style="font-size:.8rem">No matches in this case.</span>')+'</div>';
}
function icvGoToObject(id){
  var o = icvObj(id); if(!o) return;
  ICV.sel = [id]; ICV.selGroup = null;
  var stage = document.getElementById('icvStage'); if(!stage) return;
  var r = stage.getBoundingClientRect();
  ICV.view.x = r.width/2 - (o.x+o.w/2)*ICV.view.k;
  ICV.view.y = r.height/2 - (o.y+o.h/2)*ICV.view.k;
  icvApplyView(); icvRefreshSel(); icvRenderCtx();
  var el = document.querySelector('.icv-obj[data-icv-obj="'+id+'"]');
  if(el){ el.classList.add('icv-hl'); setTimeout(function(){ el.classList.remove('icv-hl'); }, 2200); }
}

/* ── Autosave (debounced, rev-checked, crash-safe local copy) ── */
function icvSetSave(state, extra){
  var el = document.getElementById('icvSaveState'); if(!el) return;
  el.textContent = extra ? (state+' · '+extra) : state;
  el.classList.toggle('failed', /failed/i.test(state));
}
function icvMarkDirty(){
  ICV.dirty = true;
  icvSetSave('Saving…');
  try{
    var c = icvCanvas();
    if(c && ICV.current) localStorage.setItem('nct_canvas_'+ICV.current.id, JSON.stringify({canvas:c, title:ICV.current.title, at:Date.now()}));
  }catch(e){}
  clearTimeout(ICV.saveTimer);
  ICV.saveTimer = setTimeout(function(){ icvSave(false); }, 900);
}
async function icvSave(flush){
  clearTimeout(ICV.saveTimer);
  var cur = ICV.current; if(!cur) return;
  var c = icvCanvas(); if(!c) return;
  /* Persist viewport alongside the canvas */
  icvCanvas().viewport = { x:Math.round(ICV.view.x), y:Math.round(ICV.view.y), k:ICV.view.k };
  var payload = { collection:'cases', op:'updateCase', id:cur.id, rev:cur.rev, title:cur.title, canvas:JSON.parse(JSON.stringify(icvCanvas())) };
  icvSetSave('Saving…');
  try{
    var d = await studyApi(payload);
    var rec = d.record;
    /* Keep local reference fresh without losing a newer edit made mid-flight */
    var stillMine = ICV.current && String(ICV.current.id)===String(cur.id);
    if(stillMine){
      if(ICV.dirty){ /* edits landed during the request — queue another save */ }
      cur.rev = rec.rev; cur.updatedAt = rec.updatedAt;
      if(!ICV.dirty) icvSetSave('Saved', new Date(rec.updatedAt).toLocaleTimeString());
    }
    try{ localStorage.removeItem('nct_canvas_'+cur.id); }catch(e){}
    studyInvalidate('cases');
    var ix = ICV.cases.findIndex(function(x){return String(x.id)===String(cur.id);});
    if(ix>-1) ICV.cases[ix] = rec;
  }catch(e){
    if(e && e.conflict && e.conflict.record){
      icvSetSave('Save failed — changed elsewhere');
      icvToast('This case changed elsewhere (another tab?). Your work here is kept in this browser — reload the case to see the latest version before saving again.');
      try{ localStorage.setItem('nct_canvas_conflict_'+cur.id, JSON.stringify({canvas:icvCanvas(), at:Date.now()})); }catch(err){}
    } else {
      icvSetSave('Save failed', 'will retry');
      icvToast('Could not save: '+e.message+'. Your canvas is preserved in this browser and will retry on the next change.');
      setTimeout(function(){ if(ICV.current && ICV.dirty) icvSave(false); }, 6000);
    }
  }
}
__nctAddELcanvas('beforeunload', function(){
  if(!ICV.current || !ICV.dirty) return;
  try{ localStorage.setItem('nct_canvas_'+ICV.current.id, JSON.stringify({canvas:icvCanvas(), title:ICV.current.title, at:Date.now()})); }catch(e){}
});
function icvRecoverDraft(caseId){
  try{
    var k = 'nct_canvas_'+caseId;
    var raw = localStorage.getItem(k); if(!raw) return null;
    var d = JSON.parse(raw);
    if(!d || !d.canvas || !d.at) return null;
    if(Date.now()-d.at > 7*24*3600*1000) return null;
    return d;
  }catch(e){ return null; }
}

/* ── Exports ── */
function icvDownload(name, blob){
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(a.href); }, 4000);
}
async function icvExportInventory(){
  var c = icvCanvas(); if(!c) return;
  await icvSave(true);
  var cur = ICV.current;
  var inv = {
    exportedAt: new Date().toISOString(),
    case: { id:cur.id, title:cur.title, description:cur.description||'', status:cur.status||'', tags:cur.tags||[], createdAt:cur.createdAt, updatedAt:cur.updatedAt },
    background: c.background,
    objects: c.objects,
    connections: c.connections,
    groups: c.groups
  };
  icvDownload('case-'+(cur.id||'canvas')+'-inventory.json', new Blob([JSON.stringify(inv,null,2)],{type:'application/json'}));
  icvToast('Research inventory exported (structured JSON).');
}
async function icvExportImage(){
  icvToast('Rendering canvas image…');
  var c = icvCanvas(); if(!c) return;
  var stage = document.getElementById('icvStage'); if(!stage) return;
  var r = stage.getBoundingClientRect();
  try{
    var clone = document.getElementById('icvWorld').cloneNode(true);
    clone.querySelectorAll('.icv-handle, .icv-x').forEach(function(el){ el.remove(); });
    var svg = clone.querySelector('svg.icv-svg');
    var links = Array.prototype.map.call(document.querySelectorAll('link[rel="stylesheet"]'), function(l){ return l.href; });
    var css = '';
    /* Inline only the canvas stylesheet for a self-contained snapshot */
    try{
      var resp = await fetch('canvas.css'); css = resp.ok ? (await resp.text()) : '';
    }catch(e){}
    var bg = getComputedStyle(stage).backgroundColor || '#0B0B0D';
    var fo = '<svg xmlns="http://www.w3.org/2000/svg" width="'+Math.ceil(r.width)+'" height="'+Math.ceil(r.height)+'" viewBox="0 0 '+Math.ceil(r.width)+' '+Math.ceil(r.height)+'">'+
      '<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:'+Math.ceil(r.width)+'px;height:'+Math.ceil(r.height)+'px;background:'+bg+';overflow:hidden;position:relative;font-family:Georgia,serif">'+
      '<style>'+css.replace(/<\/style/gi,'')+'</style>'+
      '<div style="position:absolute;left:0;top:0;width:1px;height:1px;transform:translate('+ICV.view.x+'px,'+ICV.view.y+'px) scale('+ICV.view.k+');transform-origin:0 0">'+clone.innerHTML+'</div>'+
      '</div></foreignObject></svg>';
    var url = URL.createObjectURL(new Blob([fo],{type:'image/svg+xml;charset=utf-8'}));
    var img = new Image();
    img.onload = function(){
      var cnv = document.createElement('canvas');
      cnv.width = Math.ceil(r.width*2); cnv.height = Math.ceil(r.height*2);
      var ctx = cnv.getContext('2d');
      ctx.scale(2,2);
      ctx.fillStyle = bg; ctx.fillRect(0,0,r.width,r.height);
      ctx.drawImage(img,0,0,r.width,r.height);
      cnv.toBlob(function(b){ if(b){ icvDownload('case-'+(ICV.current?ICV.current.id:'canvas')+'.png', b); icvToast('Canvas image exported.'); } }, 'image/png');
      URL.revokeObjectURL(url);
    };
    img.onerror = function(){ URL.revokeObjectURL(url); icvToast('Image export needs the live server view — try the JSON inventory export instead.'); };
    img.src = url;
  }catch(e){
    icvToast('Image export unavailable here — the JSON inventory export always works.');
  }
}

/* ── Create Article from Research ── */
async function icvArticleFromResearch(){
  var c = icvCanvas(); if(!c) return;
  var selObjs = ICV.sel.length ? ICV.sel.map(icvObj).filter(Boolean) : c.objects.slice();
  if(!selObjs.length){ icvToast('Add some research objects first, or select the ones to use.'); return; }
  icvPushEdit();
  function esc(s){ return icvEsc(s||''); }
  function srcLine(o){
    var parts = [];
    if(o.type==='quote' && o.quote) parts.push('“'+esc(o.quote)+'”'+(o.author?' — '+esc(o.author):'')+(o.source?' ('+esc(o.source)+(o.page?', p. '+esc(o.page):'')+')':''));
    else if(o.type==='website' && o.url) parts.push(esc(o.title||o.domain||o.url)+' — <a href="'+esc(o.url)+'" rel="noopener noreferrer">'+esc(o.url)+'</a>');
    else if(o.type==='video' && o.videoId) parts.push(esc(o.title||'Video')+(o.channel?' — '+esc(o.channel):'')+' — https://www.youtube.com/watch?v='+esc(o.videoId));
    else if(o.type==='document') parts.push(esc(o.fileName||o.title||'Document'));
    else if(o.type==='image' && o.src) parts.push('<img src="'+esc(o.src)+'" alt="'+esc(o.alt||'')+'">');
    if(o.body) parts.push(esc(o.body).replace(/\n/g,'<br>'));
    if(o.interpretation) parts.push('<em>Interpretation: '+esc(o.interpretation)+'</em>');
    return parts.join('<br>');
  }
  var notes = selObjs.filter(function(o){return o.type==='note'||o.type==='heading';});
  var sources = selObjs.filter(function(o){return o.type!=='note'&&o.type!=='heading';});
  var html = '';
  if(notes.length){
    html += '<h2>Working notes (unverified)</h2>';
    notes.forEach(function(o){ html += (o.title?'<h3>'+esc(o.title)+'</h3>':'')+(o.body?'<p>'+esc(o.body).replace(/\n/g,'<br>')+'</p>':''); });
  }
  if(sources.length){
    html += '<h2>Sources &amp; material</h2>';
    sources.forEach(function(o){
      html += '<p>'+srcLine(o)+'</p>';
      if(o.caption) html += '<p><em>'+esc(o.caption)+'</em></p>';
    });
  }
  html += '<blockquote><p>Draft prepared from the private research canvas “'+esc(ICV.current.title)+'”. Review and verify every claim before publishing.</p></blockquote>';
  try{
    if(typeof openEditor !== 'function'){ icvToast('The article editor is unavailable here.'); return; }
    openEditor();
    var tEl = document.getElementById('edTitle'); if(tEl) tEl.value = ICV.current.title || 'Draft from research';
    var bEl = document.getElementById('edBody'); if(bEl){ bEl.innerHTML = html; }
    icvToast('Draft created in the editor — nothing published. Review it, then Publish when ready.');
    setTimeout(function(){
      var ew = document.getElementById('editor-wrap');
      if(ew) ew.scrollIntoView({behavior:'smooth', block:'start'});
    }, 120);
  }catch(e){
    icvToast('Could not open the editor: '+e.message);
  }
}

/* ── Keyboard: select / pan / delete / copy-paste / undo ── */
__nctAddELcanvas('keydown', function(e){
  if(!ICV.current) return;
  var modalOpen = (document.getElementById('icvModalBg')||{}).style && document.getElementById('icvModalBg').style.display==='flex';
  var inField = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement||{}).tagName||'') || (document.activeElement||{}).isContentEditable;
  if(modalOpen || inField) return;
  var tag = (e.target.tagName||'').toUpperCase();
  if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT') return;
  var key = e.key;
  if((e.ctrlKey||e.metaKey) && key.toLowerCase()==='z'){ e.preventDefault(); e.shiftKey?icvRedo():icvUndo(); return; }
  if((e.ctrlKey||e.metaKey) && key.toLowerCase()==='y'){ e.preventDefault(); icvRedo(); return; }
  if((e.ctrlKey||e.metaKey) && key.toLowerCase()==='a' && ICV.current){ e.preventDefault(); var c=icvCanvas(); if(c){ ICV.sel = c.objects.map(function(o){return o.id;}); icvRefreshSel(); icvRenderCtx(); } return; }
  if((e.ctrlKey||e.metaKey) && key.toLowerCase()==='c' && ICV.sel.length){
    var objs = ICV.sel.map(icvObj).filter(Boolean);
    if(objs.length){ ICV._clip = JSON.parse(JSON.stringify(objs)); icvToast(objs.length+' object(s) copied — Ctrl+V to paste.'); }
    return;
  }
  if((e.ctrlKey||e.metaKey) && key.toLowerCase()==='v' && ICV._clip && ICV._clip.length){
    e.preventDefault();
    var c2 = icvCanvas(); if(!c2) return;
    icvPushEdit();
    var maxZ = c2.objects.reduce(function(m,o){return Math.max(m,o.z||0);},0);
    ICV.sel = ICV._clip.map(function(src){
      var copy = JSON.parse(JSON.stringify(src));
      copy.id = icvUid('o'); copy.x=(src.x||0)+28; copy.y=(src.y||0)+28; copy.z=++maxZ;
      c2.objects.push(copy); return copy.id;
    });
    icvRenderObjects(); icvRefreshSel(); icvRenderCtx(); icvMarkDirty();
    return;
  }
  if((key==='Delete'||key==='Backspace') && (ICV.sel.length||ICV.selGroup)){ e.preventDefault(); ICV.sel.length?icvDeleteSel():icvDeleteGroup(ICV.selGroup); return; }
  if(key==='Escape'){ ICV.sel=[]; ICV.selGroup=null; ICV.mode==='connect'&&icvSetMode('select'); icvRefreshSel(); icvRenderCtx(); }
  /* Arrow-key nudge */
  if(ICV.sel.length && key.indexOf('Arrow')===0){
    e.preventDefault();
    var step = e.shiftKey?24:4;
    var dx=0, dy=0;
    if(key==='ArrowLeft') dx=-step; if(key==='ArrowRight') dx=step;
    if(key==='ArrowUp') dy=-step; if(key==='ArrowDown') dy=step;
    icvPushEdit();
    ICV.sel.forEach(function(id){ var o=icvObj(id); if(o){ o.x+=dx; o.y+=dy; icvMoveEl(o); } });
    icvRenderConnections(true); icvMarkDirty();
  }
  if(key.toLowerCase()==='v' && !e.ctrlKey && !e.metaKey) icvSetMode('select');
  if(key.toLowerCase()==='h' && !e.ctrlKey && !e.metaKey) icvSetMode('pan');
});


