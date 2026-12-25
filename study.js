/* ═══ THE LITERARY STUDY client. Admin-token only; server enforces (study.js + notes.js). ═══ */
var __nctAddELstudy = (typeof window.addEventListener==="function" ? window.addEventListener.bind(window) : function(t,f,o){ return EventTarget.prototype.addEventListener.call(window,t,f,o); });
var STUDY_ENDPOINT='/.netlify/functions/study';
var NOTES_ENDPOINT2='/ /.netlify/functions/notes'.replace(' ','');
var studyCache={}; // collection -> records
var qcType='idea';

var STUDY_MODULES=[
 {g:'A · Workspace', items:[['projects','Project Tracker'],['changelog','Changelog']]},
 {g:'B · Writing Atelier', items:[['platform-articles','Manuscripts'],['platform-articles','Drafts'],['pipeline','Submissions'],['calendar','Content Calendar'],['analytics','Analytics']]},
 {g:'C · The Study', items:[['notes','Personal Notes'],['journal','Daily Journal'],['ideas','Idea Vault'],['tasks','To-Do & Reminders'],['meetings','Meeting Notes']]},
 {g:'D · The Archive', items:[['research','Research Library'],['canvas','Investigation Canvas'],['moodboards','Moodboards'],['calendar','Timeline']]},
 {g:'E · Platform Control', items:[['platform-users','Users'],['platform-homepage','Homepage'],['platform-articles','Articles'],['backup','Backup Centre']]}
];
var studyCurrent='overview';

function studyEsc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function studyPlain(h){ var d=document.createElement('div'); d.innerHTML=h||''; return d.textContent||''; }
function toggleStudySide(){ document.getElementById('studyShell')?.classList.toggle('collapsed'); }

function renderStudyNav(){
  var host=document.getElementById('studyNav'); if(!host) return;
  /* The Investigation Canvas is admin-only in the Study sidebar. Writers
     with a per-case grant reach it via direct grant — never via a
     generic "all cases" view. (Server enforces regardless.) */
  var isAdmin = !!(window.curUser && window.curUser.role==='admin');
  host.innerHTML='<button class="study-admin-home'+(studyCurrent==='overview'?' on':'')+'" onclick="openStudyModule(\'overview\')"><span>✦</span><span>Admin Dashboard</span></button>'+STUDY_MODULES.map(function(grp){
    return '<div class="study-group"><div class="study-group-title">'+studyEsc(grp.g)+'</div>'+
      grp.items.map(function(it){
        if(it[0]==='canvas' && !isAdmin) return '';
        return '<button class="study-nav-item'+(studyCurrent===it[0]?' on':'')+'" onclick="openStudyModule(\''+it[0]+'\')">'+studyEsc(it[1])+'</button>';
      }).join('')+'</div>';
  }).join('');
  renderStudySidebarDesk();
}

async function renderStudySidebarDesk(){
  var host=document.getElementById('studySideDesk'); if(!host) return;
  host.innerHTML='<div class="study-side-loading">Gathering your notes…</div>';
  try{
    var results=await Promise.all([studyList('tasks'),studyList('meetings')]);
    if(!host.isConnected) return;
    var tasks=results[0]||[], meetings=results[1]||[];
    var pending=tasks.filter(function(t){return !t.done;}).sort(function(a,b){
      var rank={'Urgent':0,'High':1,'Normal':2,'Low':3};
      return (rank[a.priority]??2)-(rank[b.priority]??2) || String(a.due||'9999').localeCompare(String(b.due||'9999'));
    }).slice(0,4);
    var latest=meetings.slice().sort(function(a,b){return String(b.date||b.updatedAt||'').localeCompare(String(a.date||a.updatedAt||''));})[0];
    var taskHtml=pending.length?pending.map(function(t){
      var id=String(t.id||'').replace(/[^a-zA-Z0-9_-]/g,'');
      return '<label class="study-side-task"><input type="checkbox" '+(t.done?'checked':'')+' onchange="tkToggle(\\''+id+'\\',this.checked)"><span><b>'+studyEsc(t.title||'Untitled task')+'</b><small>'+(t.due?'Due '+studyEsc(t.due):studyEsc(t.priority||'Normal'))+'</small></span></label>';
    }).join(''):'<p class="study-side-quiet">Nothing waiting on your list. Enjoy the quiet.</p>';
    var meetingText=latest?studyPlain(latest.body||latest.agenda||latest.decisions||latest.followUp||'').trim():'';
    if(latest&&latest.decisions&&latest.body) meetingText=studyPlain(latest.body)+'\\nDecisions: '+studyPlain(latest.decisions);
    if(meetingText.length>260) meetingText=meetingText.slice(0,257)+'…';
    host.innerHTML='<section class="study-side-sticky"><div class="study-side-note-head"><span>TODAY’S DESK</span><b>✦</b></div><h3>Little things to do</h3><div class="study-side-task-list">'+taskHtml+'</div><button class="study-side-link" onclick="openStudyModule(\\'tasks\\')">Open full to-do list ↗</button></section>'+
      '<section class="study-side-memo"><div class="study-side-note-head"><span>MEETING MEMO</span><b>✎</b></div><h3>'+(latest?studyEsc(latest.title||'Meeting notes'):'A place for the details')+'</h3><div class="study-side-memo-text">'+(meetingText?studyEsc(meetingText):'Your latest meeting notes will appear here — decisions, reminders and the little details worth keeping.')+'</div><div class="study-side-memo-meta">'+(latest?studyEsc(latest.date||'Recently saved'):'NOTES STAY VISIBLE')+'</div><button class="study-side-link" onclick="openStudyModule(\\'meetings\\')">Open meeting notes ↗</button></section>';
  }catch(e){
    if(host.isConnected) host.innerHTML='<section class="study-side-memo"><div class="study-side-note-head"><span>YOUR DESK</span><b>✦</b></div><p class="study-side-quiet">Your private desk could not load.</p><button class="study-side-link" onclick="renderStudySidebarDesk()">Try again ↻</button></section>';
  }
}

async function studyApi(body){
  var r=await fetch(STUDY_ENDPOINT,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...authHeaders()},body:JSON.stringify(body)});
  var d={}; try{d=await r.json();}catch(e){}
  if(r.status===409){ var err=new Error('conflict'); err.conflict=d; throw err; }
  if(!r.ok) throw new Error(d.error||('Study request failed ('+r.status+')'));
  return d;
}
async function studyList(col){
  if(studyCache[col]) return studyCache[col];
  var r=await fetch(STUDY_ENDPOINT+'?collection='+col,{credentials:'include',headers:{...authHeaders()}});
  if(!r.ok) throw new Error('Study module unavailable ('+r.status+')');
  var d=await r.json(); studyCache[col]=d.records||[]; return studyCache[col];
}
function studyInvalidate(col){ delete studyCache[col]; if(col==='tasks'||col==='meetings') renderStudySidebarDesk(); }

function openStudyModule(name){
  window._studyLegacyMode=false;
  studyCurrent=name; renderStudyNav();
  toggleStudySideMobile();
  var host=document.getElementById('studyModule'); if(!host) return;
  document.getElementById('admTabUsers').style.display='none';
  document.getElementById('admTabHomepage').style.display='none';
  var notesEl=document.getElementById('admTabNotes'); if(notesEl) notesEl.style.display='none';
  var legacy=document.getElementById('studyLegacy'); if(legacy) legacy.style.display='none';
  if(name==='notes'){ if(notesEl){ notesEl.style.display=''; if(typeof pnLoad==='function') pnLoad(); } return; }
  if(name==='platform-users'){ showLegacy('users'); return; }
  if(name==='platform-homepage'){ showLegacy('homepage'); return; }
  var fn={overview:renderOverview,journal:renderJournal,ideas:renderIdeas,tasks:renderTasks,calendar:renderCalendar,pipeline:renderPipeline,moodboards:renderMoodboards,projects:renderProjects,research:renderResearch,canvas:renderCases,meetings:renderMeetings,analytics:renderAnalytics,changelog:renderChangelog,backup:renderBackup,'platform-articles':renderPlatformArticles}[name];
  if(fn) fn(host);
}
function toggleStudySideMobile(){ if(window.innerWidth<901) document.getElementById('studyShell')?.classList.remove('mobile-open'); }
function showLegacy(which){
  window._studyLegacyMode=true;
  document.getElementById('studyModule').innerHTML='';
  var legacy=document.getElementById('studyLegacy'); if(legacy){ legacy.style.display=''; }
  document.querySelectorAll('.adm-tab-btn').forEach(function(b){ b.classList.toggle('active', (which==='users'&&b.id==='admTabBtnUsers')||(which==='homepage'&&b.id==='admTabBtnHomepage')); });
  document.getElementById('admTabUsers').style.display=which==='users'?'':'none';
  document.getElementById('admTabHomepage').style.display=which==='homepage'?'':'none';
  if(which==='homepage'&&typeof renderHomepageAdmin==='function') renderHomepageAdmin();
  if(which==='users'&&typeof renderAdminDashboard==='function') renderAdminDashboard();
}

function studyHead(title, sub){ return '<div class="study-head"><h2>'+studyEsc(title)+'</h2>'+(sub?'<p>'+studyEsc(sub)+'</p>':'')+'</div>'; }
function emptyState(msg){ return '<div class="study-empty">✦<br>'+studyEsc(msg)+'</div>'; }
function toast2(t){ if(window.toast) toast(t); }

async function renderOverview(host){
 host.innerHTML='<div class="atelier-welcome"><div><div class="atelier-kicker">NOCTURNE / WRITING ATELIER</div><h2>'+studyEsc(greeting().replace(/, Administrator\./,''))+'.</h2><p>Your stories, worlds and unfinished thoughts — all in one place.</p></div><button class="atelier-primary" onclick="openStudyModule(&quot;platform-articles&quot;)">＋ Open manuscripts</button></div><div class="atelier-shortcuts"><button onclick="openStudyModule(&quot;platform-articles&quot;)">✎ Continue writing</button><button onclick="openStudyModule(&quot;ideas&quot;)">✧ Capture an idea</button><button onclick="openStudyModule(&quot;projects&quot;)">＋ New chapter / project</button><button onclick="openStudyModule(&quot;research&quot;)">⌕ Story research</button></div><div id="ovWidgets" class="atelier-board"><div class="atelier-paper"><div class="atelier-kicker">YOUR WRITING DESK</div><h3>Gathering your manuscripts…</h3></div></div>';
 try{
  var [tasks,ideas,projects,journal,meetings]=await Promise.all([studyList('tasks').catch(()=>[]),studyList('ideas').catch(()=>[]),studyList('projects').catch(()=>[]),studyList('journal').catch(()=>[]),studyList('meetings').catch(()=>[])]); window._tkRecs=tasks; window._mtRecs=meetings;
  var posts=[];try{posts=loadPosts()||[]}catch(e){}
  var published=posts.filter(p=>String(p.status||'').toLowerCase()==='published'||p.published===true);
  var drafts=posts.filter(p=>String(p.status||'').toLowerCase()==='draft'||(p.status==null&&!p.published));
  var recent=posts.slice().sort((a,b)=>Number(b.updatedAt||b.createdAt||b.id||0)-Number(a.updatedAt||a.createdAt||a.id||0)).slice(0,5);
  var totalWords=posts.reduce((n,p)=>n+studyPlain(p.body||'').trim().split(/\s+/).filter(Boolean).length,0);
  var eng={};try{eng=typeof loadEng==='function'?loadEng():JSON.parse(localStorage.getItem('nct_eng')||'{}')}catch(e){}
  var views=Object.values(eng||{}).reduce((n,x)=>n+Number(x.views||0),0);
  var today=new Date().toISOString().slice(0,10),due=tasks.filter(t=>!t.done&&t.due===today);
  var draftRows=drafts.slice(0,5).map((p,i)=>'<button class="atelier-draft" onclick="openStudyModule(&quot;platform-articles&quot;)"><span class="atelier-draft-no">0'+(i+1)+'</span><span><b>'+studyEsc(p.title||'Untitled manuscript')+'</b><small>'+studyEsc(p.category||'Draft')+' · '+studyPlain(p.body||'').trim().split(/\s+/).filter(Boolean).length.toLocaleString()+' words</small></span><i>↗</i></button>').join('');
  var storyRows=recent.map(p=>'<button class="atelier-story" onclick="openStudyModule(&quot;platform-articles&quot;)"><span class="atelier-story-mark">✧</span><span><b>'+studyEsc(p.title||'Untitled story')+'</b><small>'+studyEsc(p.category||'Manuscript')+' · '+studyEsc(p.status||'Saved')+'</small></span><i>↗</i></button>').join('');
  var chapterRows=projects.slice(0,4).map(p=>'<div class="atelier-mini-row"><span>'+studyEsc(p.title||'Untitled project')+'</span><small>'+studyEsc(p.status||'In progress')+'</small></div>').join('')||'<p class="atelier-muted">Your chapter and project boards will appear here.</p>';
  host.querySelector('#ovWidgets').innerHTML='<div class="atelier-layout"><section class="atelier-centre"><article class="atelier-manuscript"><div class="atelier-manuscript-top"><span>✦ CURRENT MANUSCRIPT</span><span>'+drafts.length+' DRAFTS</span></div><div class="atelier-manuscript-body"><div class="atelier-kicker">THE WRITING ROOM</div><h3>'+(recent[0]?studyEsc(recent[0].title||'Untitled manuscript'):'A new story begins here.')+'</h3><p>'+(recent[0]?studyEsc(studyPlain(recent[0].excerpt||recent[0].body||'').slice(0,190)):'Open your manuscripts, return to an unfinished draft, or begin with a blank page.')+'</p><button class="atelier-primary" onclick="openStudyModule(&quot;platform-articles&quot;)">Enter writing room ↗</button></div><div class="atelier-manuscript-foot"><span>✒ '+totalWords.toLocaleString()+' words across your library</span><span>NOCTURNE</span></div></article><div class="atelier-stats"><div><small>MANUSCRIPTS</small><b>'+posts.length+'</b><span>All stories</span></div><div><small>DRAFTS</small><b>'+drafts.length+'</b><span>In progress</span></div><div><small>PUBLISHED</small><b>'+published.length+'</b><span>Stories live</span></div><div><small>TOTAL READS</small><b>'+views.toLocaleString()+'</b><span>Reader activity</span></div></div><section class="atelier-panel"><header><div><span class="atelier-kicker">THE DRAFT SHELF</span><h3>Recently touched</h3></div><button onclick="openStudyModule(&quot;platform-articles&quot;)">All manuscripts ↗</button></header>'+(draftRows||'<p class="atelier-muted">No drafts are currently listed. Create a manuscript to start filling your shelf.</p>')+'</section><section class="atelier-panel"><header><div><span class="atelier-kicker">STORY BOARD</span><h3>Recent stories</h3></div><button onclick="openStudyModule(&quot;platform-articles&quot;)">Manage stories ↗</button></header>'+(storyRows||'<p class="atelier-muted">Your stories will appear here when they are created.</p>')+'</section></section><aside class="atelier-rail atelier-rail-notes"> <article class="atelier-rail-card atelier-sticky-todo"> <div class="atelier-note-top"><span class="atelier-kicker">TODAY&#39;S DESK</span><span class="atelier-note-pin">✦</span></div> <h3>Little things to do</h3> <div class="atelier-note-list">'+(tasks.filter(t=>!t.done).slice(0,5).map(function(t){return '<label class="atelier-note-task"><input type="checkbox" onchange="tkToggle(\''+studyEsc(t.id)+'\',this.checked)"><span><b>'+studyEsc(t.title||'Untitled task')+'</b><small>'+(t.due?'Due '+studyEsc(t.due):studyEsc(t.priority||'Normal'))+'</small></span></label>';}).join('')||'<p class="atelier-muted">Nothing waiting on your list. Enjoy the quiet.</p>')+'</div> <button class="atelier-rail-link" onclick="openStudyModule(&quot;tasks&quot;)">Open full to-do list ↗</button> </article> <article class="atelier-rail-card atelier-meeting-memo"> <div class="atelier-note-top"><span class="atelier-kicker">MEETING MEMO</span><span class="atelier-memo-mark">✎</span></div> <h3>'+(meetings[0]?studyEsc(meetings[0].title||'Meeting notes'):'A place for the details')+'</h3> <div class="atelier-memo-body">'+(meetings[0]?(studyEsc(studyPlain(meetings[0].body||meetings[0].agenda||meetings[0].decisions||'No notes added yet.').slice(0,360))):'Your latest meeting notes will appear here — decisions, reminders and the little details worth keeping.')+'</div> <div class="atelier-memo-meta">'+(meetings[0]?studyEsc(meetings[0].date||'Recently saved'):'NOTES STAY VISIBLE')+'</div> <button class="atelier-rail-link" onclick="openStudyModule(&quot;meetings&quot;)">Open meeting notes ↗</button> </article> <article class="atelier-rail-card atelier-ai"><span class="atelier-kicker">NOCTURNE COMPANION</span><h3>Need a spark?</h3><p>Collect an idea, revisit research or shape your next scene.</p><button onclick="openQuickCapture(&quot;idea&quot;)">✧ Brainstorm an idea</button><button onclick="openStudyModule(&quot;research&quot;)">⌕ Open research library</button></article> </aside></div><div class="atelier-bottom"><article class="atelier-panel"><span class="atelier-kicker">CHARACTER & SCENE VAULT</span><h3>Worldbuilding notes</h3><p class="atelier-muted">Collect character details, setting references and scene inspiration in your creative boards.</p><button onclick="openStudyModule(&quot;moodboards&quot;)">Open moodboards ↗</button></article><article class="atelier-panel"><span class="atelier-kicker">TIMELINE & PLOT THREADS</span><h3>Keep the story connected</h3><p class="atelier-muted">Track planned content, deadlines and research threads alongside your manuscripts.</p><button onclick="openStudyModule(&quot;calendar&quot;)">Open timeline ↗</button></article><article class="atelier-panel"><span class="atelier-kicker">IDEA VAULT</span><h3>Small sparks, future stories</h3><p class="atelier-muted">'+ideas.length+' captured ideas · '+journal.length+' journal entries</p><button onclick="openStudyModule(&quot;ideas&quot;)">Explore ideas ↗</button></article></div>';
 }catch(e){var target=host.querySelector('#ovWidgets');if(target)target.innerHTML=emptyState('The writing desk could not load: '+e.message)}
}

function widget(t,body,onclick){ return '<div class="study-widget" onclick="'+onclick+'"><h4>'+studyEsc(t)+'</h4>'+body+'</div>'; }
function rowLinkTask(t){ return '<div class="study-row" onclick="openStudyModule(\'tasks\')"><span>'+(t.done?'✓ ':'')+studyEsc(t.title)+'</span><span class="muted">'+studyEsc(t.due||'')+'</span></div>'; }
function greeting(){ var h=new Date().getHours(); return h<12?'Good morning, Administrator.':h<18?'Good afternoon, Administrator.':'Good evening, Administrator.'; }

/* ---------- shared simple editor ---------- */
function editorHTML(idPrefix, body){
  return '<div class="pn-toolbar"><button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'bold\')"><b>B</b></button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'italic\')"><i>I</i></button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'underline\')"><u>U</u></button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'formatBlock:H2\')">H2</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'insertUnorderedList\')">•≡</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'insertOrderedList\')">1≡</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'pnChecklist\')">☑</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'formatBlock:BLOCKQUOTE\')">❝</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'createLink\')">🔗</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'undo\')">↩</button>'+
  '<button onmousedown="event.preventDefault()" onclick="studyCmd(\''+idPrefix+'\',\'redo\')">↪</button></div>'+
  '<div class="pn-canvas study-canvas" id="'+idPrefix+'Body" contenteditable="true">'+(body||'')+'</div>';
}
function studyCmd(prefix,cmd){
  var ed=document.getElementById(prefix+'Body'); if(!ed) return; ed.focus();
  if(cmd==='pnChecklist'){ document.execCommand('insertUnorderedList'); document.execCommand('insertHTML',false,'<li class="pn-check">☐ &nbsp;</li>'); }
  else if(cmd==='createLink'){ var u=prompt('Link URL:'); if(u) document.execCommand('createLink',false,u); }
  else if(cmd.indexOf('formatBlock:')===0){ document.execCommand('formatBlock',false,cmd.split(':')[1]); }
  else document.execCommand(cmd,false,null);
}

/* ---------- Journal ---------- */
async function renderJournal(host){
  host.innerHTML=studyHead('Daily Journal','One entry per day by default — private, never published.')+'<div id="jrWrap">'+emptyState('Opening today’s page…')+'</div>';
  var recs=await studyList('journal').catch(function(){return [];});
  var wrap=host.querySelector('#jrWrap');
  var today=new Date().toISOString().slice(0,10);
  wrap.innerHTML='<div class="study-bar"><input type="date" class="study-inp" id="jrDate" value="'+today+'"><input class="study-inp" id="jrSearch" placeholder="Search journal…" oninput="jrRender()"><button class="btn btn-primary btn-sm" onclick="jrNew()">+ Entry for date</button><button class="btn btn-ghost btn-sm" onclick="jrExport()">Export as text</button></div><div id="jrList"></div><div id="jrEditorWrap"></div>';
  window._jrRecs=recs; jrRender();
}
function jrRender(){
  var host=document.getElementById('jrList'); if(!host) return;
  var q=(document.getElementById('jrSearch')?.value||'').toLowerCase();
  var list=(window._jrRecs||[]).filter(function(r){return !q||(r.title+' '+studyPlain(r.body)).toLowerCase().includes(q);}).sort(function(a,b){return String(b.date).localeCompare(String(a.date));});
  host.innerHTML=list.length? list.map(function(r){ return '<div class="study-card jr-card" onclick="jrOpen(\''+r.id+'\')"><div class="study-card-title">'+studyEsc(r.date)+' — '+studyEsc(r.title||'Untitled')+'</div><div class="muted">'+studyEsc(studyPlain(r.body).slice(0,140))+'</div>'+(r.mood?'<span class="pn-tagchip">'+studyEsc(r.mood)+'</span>':'')+'</div>'; }).join('') : emptyState('No journal entries yet. Today’s page is waiting.');
}
async function jrNew(){
  var date=document.getElementById('jrDate').value||new Date().toISOString().slice(0,10);
  var title=prompt('Entry title (optional):','')||'';
  try{ var d=await studyApi({collection:'journal',op:'create',date:date,title:title,body:'<h2>Highlights</h2><p></p><h2>Things to remember</h2><p></p><h2>Reflections</h2><p></p><h2>Gratitude</h2><p></p>',mood:'',highlights:''}); studyInvalidate('journal'); window._jrRecs.push(d.record); jrOpen(d.record.id); }
  catch(e){ toast2(e.message); }
}
function jrOpen(id){
  var r=(window._jrRecs||[]).find(function(x){return String(x.id)===String(id);}); if(!r) return;
  var w=document.getElementById('jrEditorWrap');
  w.innerHTML='<div class="study-editor"><input class="pn-title" id="jrTitle" value="'+studyEsc(r.title||'')+'" placeholder="Entry title"><span class="pn-save" id="jrSave"></span>'+
   editorHTML('jr',r.body)+
   '<div class="pn-meta"><label>Mood / status<input class="study-inp" id="jrMood" value="'+studyEsc(r.mood||'')+'"></label>'+
   '<span class="pn-flags"><button class="pn-flag" onclick="jrSaveRec(\''+r.id+'\')">Save</button><button class="pn-flag danger" onclick="jrDelete(\''+r.id+'\')">Delete</button></span></div></div>';
  w.scrollIntoView({behavior:'smooth',block:'start'});
  window._jrCurrent=r;
  ['jrTitle','jrMood'].forEach(function(i){ document.getElementById(i)?.addEventListener('input',function(){ persistJrDraft(); }); });
  document.getElementById('jrBody')?.addEventListener('input',persistJrDraft);
  try{ var draft=JSON.parse(localStorage.getItem('nct_jr_draft_'+r.id)||'null'); if(draft&&draft.body&&String(draft.rev)===String(r.rev)){ document.getElementById('jrBody').innerHTML=draft.body; setJrSave('Recovered unsaved draft'); } }catch(e){}
}
function setJrSave(t){ var el=document.getElementById('jrSave'); if(el) el.textContent=t; }
var jrTimer=null;
function persistJrDraft(){
  var r=window._jrCurrent; if(!r) return;
  try{ localStorage.setItem('nct_jr_draft_'+r.id, JSON.stringify({rev:r.rev,body:document.getElementById('jrBody').innerHTML,title:document.getElementById('jrTitle').value,mood:document.getElementById('jrMood').value})); }catch(e){}
  clearTimeout(jrTimer); jrTimer=setTimeout(function(){ jrSaveRec(r.id,true); },1000);
}
async function jrSaveRec(id,silent){
  var r=(window._jrRecs||[]).find(function(x){return String(x.id)===String(id);}); if(!r) return;
  setJrSave('Saving…');
  try{ var d=await studyApi({collection:'journal',op:'update',id:id,rev:r.rev,title:document.getElementById('jrTitle').value,mood:document.getElementById('jrMood').value,body:document.getElementById('jrBody').innerHTML});
    Object.assign(r,d.record); window._jrCurrent=d.record; try{localStorage.removeItem('nct_jr_draft_'+id);}catch(e){}
    setJrSave('Saved ✓ '+new Date(d.record.updatedAt).toLocaleTimeString()); studyInvalidate('journal'); jrRender();
  }catch(e){ if(e.conflict){ setJrSave('Conflict — reload needed'); toast2('This entry changed elsewhere. Reload the module.'); } else { setJrSave('Save failed — kept locally'); if(!silent) toast2(e.message); } }
}
async function jrDelete(id){ if(!confirm('Delete this journal entry?')) return; try{ await studyApi({collection:'journal',op:'remove',id:id}); studyInvalidate('journal'); window._jrRecs=(window._jrRecs||[]).filter(function(x){return String(x.id)!==String(id);}); document.getElementById('jrEditorWrap').innerHTML=''; jrRender(); }catch(e){ toast2(e.message); } }
function jrExport(){
  var txt=(window._jrRecs||[]).map(function(r){return r.date+' — '+(r.title||'')+'\n'+studyPlain(r.body);}).join('\n\n---\n\n');
  var a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([txt],{type:'text/plain'})); a.download='nocturne-journal.txt'; a.click();
}

/* ---------- Ideas ---------- */
var IDEA_CATS=['Article Ideas','Video Ideas','Website Features','Design Inspiration','Creative Projects','Business Ideas','Random Thoughts'];
async function renderIdeas(host){
  host.innerHTML=studyHead('Idea Vault','Capture it before it fades. Convert when ready — the original is always preserved.')+'<div id="idWrap">'+emptyState('Opening the Vault…')+'</div>';
  var recs=await studyList('ideas').catch(function(){return [];});
  host.querySelector('#idWrap').innerHTML='<div class="study-bar"><input class="study-inp" id="idQ" placeholder="Search ideas…" oninput="idRender()"><select class="study-inp" id="idStage" onchange="idRender()"><option value="">All stages</option>'+['Captured','Exploring','Developing','Ready','Used','Archived'].map(function(s){return '<option>'+s+'</option>';}).join('')+'</select><button class="btn btn-primary btn-sm" onclick="openQuickCapture(\'idea\')">✦ Capture idea</button></div><div id="idList"></div>';
  window._idRecs=recs; idRender();
}
function idRender(){
  var host=document.getElementById('idList'); if(!host) return;
  var q=(document.getElementById('idQ')?.value||'').toLowerCase(), st=document.getElementById('idStage')?.value||'';
  var list=(window._idRecs||[]).filter(function(r){return (!st||r.stage===st)&&(!q||(r.title+' '+(r.body||'')+' '+(r.category||'')).toLowerCase().includes(q));}).sort(function(a,b){return String(b.createdAt).localeCompare(String(a.createdAt));});
  host.innerHTML=list.length? list.map(function(r){ return '<div class="study-card"><div class="study-card-title">'+studyEsc(r.title)+'</div><p class="muted">'+studyEsc(r.body||'')+'</p><div style="display:flex;gap:.4rem;flex-wrap:wrap;align-items:center">'+(r.category?'<span class="pn-tagchip">'+studyEsc(r.category)+'</span>':'')+'<select class="study-inp sm" onchange="idStage(\''+r.id+'\',this.value)">'+['Captured','Exploring','Developing','Ready','Used','Archived'].map(function(s){return '<option '+(r.stage===s?'selected':'')+'>'+s+'</option>';}).join('')+'</select>'+
   '<button class="pn-flag" onclick="idConvert(\''+r.id+'\',\'pipeline\')">→ Pipeline</button><button class="pn-flag" onclick="idConvert(\''+r.id+'\',\'task\')">→ Task</button><button class="pn-flag" onclick="idConvert(\''+r.id+'\',\'project\')">→ Project</button><button class="pn-flag danger" onclick="idDelete(\''+r.id+'\')">✕</button></div>'+(r.link?'<div class="muted">↗ <a href="'+studyEsc(r.link)+'" target="_blank" rel="noopener">'+studyEsc(r.link)+'</a></div>':'')+'</div>'; }).join('') : emptyState('No ideas here yet. Press Quick Capture and catch the next one.');
}
async function idStage(id,stage){ var r=(window._idRecs||[]).find(function(x){return String(x.id)===String(id);}); try{ var d=await studyApi({collection:'ideas',op:'update',id:id,rev:r.rev,stage:stage}); Object.assign(r,d.record); studyInvalidate('ideas'); toast2('Idea → '+stage); }catch(e){ toast2(e.message); } }
async function idConvert(id,kind){
  var r=(window._idRecs||[]).find(function(x){return String(x.id)===String(id);}); if(!r) return;
  try{
    if(kind==='pipeline'){ await studyApi({collection:'calendar',op:'create',title:r.title,type:'Idea',status:'Ideas',category:r.category||'',notes:r.body||'',plannedDate:'',sourceIdeaId:r.id}); }
    if(kind==='task'){ await studyApi({collection:'tasks',op:'create',title:r.title,body:r.body||'',due:'',priority:'Normal',tags:r.tags||[],project:'',done:false,sourceIdeaId:r.id}); }
    if(kind==='project'){ await studyApi({collection:'projects',op:'create',title:r.title,description:r.body||'',status:'Planning',priority:'Normal',milestones:[],sourceIdeaId:r.id}); }
    studyInvalidate('calendar'); studyInvalidate('tasks'); studyInvalidate('projects');
    toast2('Created in '+(kind==='pipeline'?'Editorial Pipeline':kind)+' — original idea preserved.');
  }catch(e){ toast2(e.message); }
}
async function idDelete(id){ if(!confirm('Delete this idea? Converted copies remain.')) return; try{ await studyApi({collection:'ideas',op:'remove',id:id}); studyInvalidate('ideas'); window._idRecs=(window._idRecs||[]).filter(function(x){return String(x.id)!==String(id);}); idRender(); }catch(e){ toast2(e.message); } }

/* ---------- Tasks ---------- */
async function renderTasks(host){
  host.innerHTML=studyHead('To-Do & Reminders','Your timezone: '+Intl.DateTimeFormat().resolvedOptions().timeZone+' — due dates use this clock. Reminders appear as in-app highlights (no external notifications exist).')+'<div id="tkWrap">'+emptyState('Checking your desk…')+'</div>';
  var [recs,projects]=await Promise.all([studyList('tasks').catch(function(){return [];}),studyList('projects').catch(function(){return [];})]);
  window._tkRecs=recs; window._tkProjects=projects;
  host.querySelector('#tkWrap').innerHTML='<div class="study-bar"><input class="study-inp" id="tkQ" placeholder="Search tasks…" oninput="tkRender()"><select class="study-inp" id="tkView" onchange="tkRender()"><option value="all">All Tasks</option><option value="today">Today</option><option value="upcoming">Upcoming</option><option value="overdue">Overdue</option><option value="done">Completed</option></select><input class="study-inp" id="tkTitle" placeholder="New task…"><input type="date" class="study-inp" id="tkDue"><select class="study-inp" id="tkPri"><option>Low</option><option selected>Normal</option><option>High</option><option>Urgent</option></select><button class="btn btn-primary btn-sm" onclick="tkAdd()">Add</button></div><div id="tkList"></div>';
  tkRender();
}
function tkRender(){
  var host=document.getElementById('tkList'); if(!host) return;
  var q=(document.getElementById('tkQ')?.value||'').toLowerCase(), v=document.getElementById('tkView')?.value||'all';
  var today=new Date().toISOString().slice(0,10);
  var list=(window._tkRecs||[]).filter(function(t){
    if(!(!q||(t.title+' '+(t.body||'')).toLowerCase().includes(q))) return false;
    if(v==='today') return t.due===today&&!t.done; if(v==='upcoming') return t.due&&t.due>today&&!t.done;
    if(v==='overdue') return t.due&&t.due<today&&!t.done; if(v==='done') return !!t.done; return true;
  }).sort(function(a,b){ var pa={'Urgent':0,'High':1,'Normal':2,'Low':3}; return (pa[a.priority]??2)-(pa[b.priority]??2) || String(a.due||'9999').localeCompare(String(b.due||'9999')); });
  host.innerHTML=list.length? list.map(function(t){ return '<div class="study-card tk-card'+(t.done?' done':'')+'"><label class="tk-check"><input type="checkbox" '+(t.done?'checked':'')+' onchange="tkToggle(\''+t.id+'\',this.checked)"> <span class="study-card-title">'+studyEsc(t.title)+'</span></label>'+
   '<div class="muted">'+studyEsc(t.body||'')+(t.due?' · due '+studyEsc(t.due):'')+(t.project?' · '+studyEsc(t.project):'')+'</div>'+
   '<div style="display:flex;gap:.4rem;margin-top:.4rem"><span class="pn-tagchip '+(t.priority==='Urgent'||t.priority==='High'?'hot':'')+'">'+studyEsc(t.priority||'Normal')+'</span>'+
   '<button class="pn-flag" onclick="tkSub(\''+t.id+'\')">+ Subtask</button><button class="pn-flag danger" onclick="tkDelete(\''+t.id+'\')">Delete</button></div>'+
   ((t.subtasks&&t.subtasks.length)?'<ul class="tk-subs">'+t.subtasks.map(function(s,i){return '<li><input type="checkbox" '+(s.done?'checked':'')+' onchange="tkSubToggle(\''+t.id+'\','+i+',this.checked)"> '+studyEsc(s.title)+'</li>';}).join('')+'</ul>':'')+'</div>'; }).join('') : emptyState('No tasks in this view.');
}
async function tkAdd(){
  var title=document.getElementById('tkTitle').value.trim(); if(!title) return;
  try{ var d=await studyApi({collection:'tasks',op:'create',title:title,body:'',due:document.getElementById('tkDue').value||'',priority:document.getElementById('tkPri').value,tags:[],project:'',done:false,subtasks:[]}); studyInvalidate('tasks'); window._tkRecs.push(d.record); document.getElementById('tkTitle').value=''; tkRender(); }catch(e){ toast2(e.message); }
}
async function tkToggle(id,done){ var t=(window._tkRecs||[]).find(function(x){return String(x.id)===String(id);}); try{ var d=await studyApi({collection:'tasks',op:'update',id:id,rev:t.rev,done:done}); Object.assign(t,d.record); studyInvalidate('tasks'); tkRender(); }catch(e){ toast2(e.message); } }
async function tkSub(id){ var t=(window._tkRecs||[]).find(function(x){return String(x.id)===String(id);}); var s=prompt('Subtask:'); if(!s) return; t.subtasks=(t.subtasks||[]).concat([{title:s,done:false}]); await tkToggle(id,t.done); }
async function tkSubToggle(id,i,done){ var t=(window._tkRecs||[]).find(function(x){return String(x.id)===String(id);}); t.subtasks[i].done=done; await tkToggle(id,t.done); }
async function tkDelete(id){ if(!confirm('Delete this task?')) return; try{ await studyApi({collection:'tasks',op:'remove',id:id}); studyInvalidate('tasks'); window._tkRecs=(window._tkRecs||[]).filter(function(x){return String(x.id)!==String(id);}); tkRender(); }catch(e){ toast2(e.message); } }

/* ---------- Calendar + Pipeline ---------- */
async function renderCalendar(host){
  host.innerHTML=studyHead('Content Calendar','Planned ≠ published. An item only becomes “Published” when its article actually exists.')+'<div id="calWrap">'+emptyState('Opening the calendar…')+'</div>';
  var recs=await studyList('calendar').catch(function(){return [];}); window._calRecs=recs;
  var now=new Date(); var y=now.getFullYear(), m=now.getMonth();
  window._calCursor=new Date(y,m,1);
  host.querySelector('#calWrap').innerHTML='<div class="study-bar"><button class="btn btn-ghost btn-sm" onclick="calShift(-1)">←</button><b id="calMonth"></b><button class="btn btn-ghost btn-sm" onclick="calShift(1)">→</button><select class="study-inp" id="calView" onchange="calRender()"><option value="month">Month</option><option value="agenda">Agenda</option></select><button class="btn btn-primary btn-sm" onclick="calNew()">+ Schedule</button></div><div id="calGrid"></div>';
  calRender();
}
function calShift(d){ window._calCursor=new Date(window._calCursor.getFullYear(), window._calCursor.getMonth()+d, 1); calRender(); }
function calRender(){
  var grid=document.getElementById('calGrid'); if(!grid) return;
  var cur=window._calCursor; document.getElementById('calMonth').textContent=cur.toLocaleDateString(undefined,{month:'long',year:'numeric'});
  var view=document.getElementById('calView')?.value||'month';
  var recs=window._calRecs||[];
  if(view==='agenda'){
    var list=recs.slice().sort(function(a,b){return String(a.plannedDate||'').localeCompare(String(b.plannedDate||''));});
    grid.innerHTML=list.length? list.map(calRow).join('') : emptyState('Nothing scheduled yet.');
    return;
  }
  var first=new Date(cur.getFullYear(),cur.getMonth(),1); var startDay=(first.getDay()+6)%7; var days=new Date(cur.getFullYear(),cur.getMonth()+1,0).getDate();
  var cells=''; for(var i=0;i<startDay;i++) cells+='<div class="cal-cell empty"></div>';
  for(var d=1;d<=days;d++){
    var iso=cur.getFullYear()+'-'+String(cur.getMonth()+1).padStart(2,'0')+'-'+String(d).padStart(2,'0');
    var dayItems=recs.filter(function(r){return r.plannedDate===iso;});
    cells+='<div class="cal-cell"><div class="cal-daynum">'+d+'</div>'+dayItems.map(function(r){return '<div class="cal-ev" draggable="true" ondragstart="calDrag(event,\''+r.id+'\')" onclick="calOpen(\''+r.id+'\')">'+studyEsc(r.title)+'</div>';}).join('')+'</div>';
  }
  grid.innerHTML='<div class="cal-grid">'+cells+'</div><p class="muted">Drag an event onto another day to reschedule it. Click to edit.</p>';
  grid.querySelectorAll('.cal-cell').forEach(function(cell,idx){
    cell.addEventListener('dragover',function(e){ e.preventDefault(); });
    cell.addEventListener('drop',function(e){ e.preventDefault(); var num=cell.querySelector('.cal-daynum'); if(!num) return; var iso=cur.getFullYear()+'-'+String(cur.getMonth()+1).padStart(2,'0')+'-'+String(Number(num.textContent)).padStart(2,'0'); calMove(window._dragId, iso); });
  });
}
function calDrag(e,id){ window._dragId=id; e.dataTransfer.effectAllowed='move'; }
function calRow(r){ return '<div class="study-card" onclick="calOpen(\''+r.id+'\')"><span class="study-card-title">'+studyEsc(r.title)+'</span> <span class="muted">'+studyEsc(r.plannedDate||'no date')+' · '+studyEsc(r.type||'')+' · '+studyEsc(r.status||'')+'</span></div>'; }
async function calNew(){
  var title=prompt('Title:'); if(!title) return;
  var type=prompt('Type (Article / Video / Event / Deadline):','Article')||'Article';
  var date=prompt('Planned date (YYYY-MM-DD):', new Date().toISOString().slice(0,10))||'';
  try{ var d=await studyApi({collection:'calendar',op:'create',title:title,type:type,plannedDate:date,status:'Planned',category:'',creator:'',notes:'',articleRef:''}); studyInvalidate('calendar'); window._calRecs.push(d.record); calRender(); }catch(e){ toast2(e.message); }
}
function calOpen(id){ var r=(window._calRecs||[]).find(function(x){return String(x.id)===String(id);}); if(!r) return; var nd=prompt('Planned date (YYYY-MM-DD):', r.plannedDate||''); if(nd===null) return; calMove(id, nd); }
async function calMove(id,date){ var r=(window._calRecs||[]).find(function(x){return String(x.id)===String(id);}); if(!r) return; r.plannedDate=date; try{ var d=await studyApi({collection:'calendar',op:'update',id:id,rev:r.rev,plannedDate:date}); Object.assign(r,d.record); studyInvalidate('calendar'); calRender(); }catch(e){ toast2(e.message); } }

async function renderPipeline(host){
  host.innerHTML=studyHead('Editorial Pipeline','Real articles appear here automatically as “Published”. Planning stages live in your private calendar — no duplicate article records.')+'<div id="plWrap">'+emptyState('Arranging the desk…')+'</div>';
  var recs=await studyList('calendar').catch(function(){return [];});
  var posts=[]; try{ posts=loadPosts(); }catch(e){}
  var stages=['Ideas','Research','Outlining','Drafting','Editing','Ready to Publish'];
  var wrap=host.querySelector('#plWrap');
  var cols=stages.map(function(st){
    var items=recs.filter(function(r){return (r.status||'Ideas')===st;});
    return '<div class="pl-col"><h4>'+st+'</h4>'+items.map(function(r){return '<div class="study-card pl-card"><div class="study-card-title">'+studyEsc(r.title)+'</div><div class="muted">'+studyEsc(r.type||'')+' · '+studyEsc(r.plannedDate||'')+'</div><select class="study-inp sm" onchange="plMove(\''+r.id+'\',this.value)">'+stages.concat(['Published (manual)']).map(function(s){return '<option '+(r.status===s?'selected':'')+' value="'+s+'">'+s+'</option>';}).join('')+'</select></div>';}).join('')+'</div>';
  }).join('');
  var pub='<div class="pl-col published"><h4>Published (actual articles)</h4>'+posts.map(function(p){return '<div class="study-card pl-card"><div class="study-card-title">'+studyEsc(p.title)+'</div><div class="muted">'+studyEsc(p.tag||'')+' · '+studyEsc(p.author||'')+'</div><button class="pn-flag" onclick="openPost('+p.id+',\'home\')">Open in editor-reader →</button></div>';}).join('')+'</div>';
  wrap.innerHTML='<div class="pl-board">'+cols+pub+'</div><p class="muted">Move cards between stages with the dropdown. “Published (manual)” is a planning label only — real published items come from your actual articles.</p>';
  window._plRecs=recs;
}
async function plMove(id,status){ var r=(window._plRecs||[]).find(function(x){return String(x.id)===String(id);}); try{ var d=await studyApi({collection:'calendar',op:'update',id:id,rev:r.rev,status:status}); Object.assign(r,d.record); studyInvalidate('calendar'); renderPipeline(document.getElementById('studyModule')); }catch(e){ toast2(e.message); } }

/* ---------- Projects ---------- */
async function renderProjects(host){
  host.innerHTML=studyHead('Project Tracker','Progress comes from completed tasks & milestones — never an invented percentage.')+'<div id="pjWrap">'+emptyState('Opening projects…')+'</div>';
  var [recs,tasks]=await Promise.all([studyList('projects').catch(function(){return [];}),studyList('tasks').catch(function(){return [];})]);
  window._pjRecs=recs; window._tkRecs=tasks;
  host.querySelector('#pjWrap').innerHTML='<div class="study-bar"><button class="btn btn-primary btn-sm" onclick="pjNew()">+ New Project</button></div><div id="pjList"></div>';
  pjRender();
}
function pjProgress(p){
  var total=(p.milestones||[]).length; var done=(p.milestones||[]).filter(function(m){return m.done;}).length;
  var pt=(window._tkRecs||[]).filter(function(t){return t.project===p.title;}); total+=pt.length; done+=pt.filter(function(t){return t.done;}).length;
  return total? Math.round(done/total*100) : 0;
}
function pjRender(){
  var host=document.getElementById('pjList'); if(!host) return;
  var list=(window._pjRecs||[]).filter(function(p){return !p.archived;});
  host.innerHTML=list.length? list.map(function(p){ var pct=pjProgress(p); return '<div class="study-card"><div class="study-card-title">'+studyEsc(p.title)+'</div><p class="muted">'+studyEsc(p.description||'')+'</p><div class="muted">'+studyEsc(p.status||'')+' · '+studyEsc(p.priority||'')+(p.targetDate?' · target '+studyEsc(p.targetDate):'')+'</div><div class="pj-bar"><span style="width:'+pct+'%"></span></div><div class="muted">'+pct+'% complete (tasks + milestones)</div><div style="display:flex;gap:.4rem;margin-top:.5rem;flex-wrap:wrap"><button class="pn-flag" onclick="pjMilestone(\''+p.id+'\')">+ Milestone</button><button class="pn-flag" onclick="pjTask(\''+p.id+'\')">+ Task</button><select class="study-inp sm" onchange="pjStatus(\''+p.id+'\',this.value)">'+['Not Started','Planning','In Progress','On Hold','Completed','Archived'].map(function(s){return '<option '+(p.status===s?'selected':'')+'>'+s+'</option>';}).join('')+'</select></div>'+((p.milestones&&p.milestones.length)?'<ul class="tk-subs">'+p.milestones.map(function(m,i){return '<li><input type="checkbox" '+(m.done?'checked':'')+' onchange="pjMsToggle(\''+p.id+'\','+i+',this.checked)"> '+studyEsc(m.title)+'</li>';}).join('')+'</ul>':'')+'</div>'; }).join('') : emptyState('No projects yet. Create your first — the Nocturne site itself counts.');
}
async function pjNew(){ var t=prompt('Project title:'); if(!t) return; try{ var d=await studyApi({collection:'projects',op:'create',title:t,description:'',status:'Planning',priority:'Normal',targetDate:'',milestones:[]}); studyInvalidate('projects'); window._pjRecs.push(d.record); pjRender(); }catch(e){ toast2(e.message); } }
async function pjSave(p){ try{ var d=await studyApi({collection:'projects',op:'update',id:p.id,rev:p.rev,title:p.title,description:p.description,status:p.status,priority:p.priority,targetDate:p.targetDate,milestones:p.milestones}); Object.assign(p,d.record); studyInvalidate('projects'); pjRender(); }catch(e){ toast2(e.message); } }
function pjFind(id){ return (window._pjRecs||[]).find(function(x){return String(x.id)===String(id);}); }
async function pjStatus(id,s){ var p=pjFind(id); p.status=s; await pjSave(p); }
async function pjMilestone(id){ var p=pjFind(id); var t=prompt('Milestone:'); if(!t) return; p.milestones=(p.milestones||[]).concat([{title:t,done:false}]); await pjSave(p); }
async function pjMsToggle(id,i,done){ var p=pjFind(id); p.milestones[i].done=done; await pjSave(p); }
async function pjTask(id){ var p=pjFind(id); var t=prompt('Task title:'); if(!t) return; try{ var d=await studyApi({collection:'tasks',op:'create',title:t,body:'',due:'',priority:'Normal',tags:[],project:p.title,done:false,subtasks:[]}); studyInvalidate('tasks'); window._tkRecs.push(d.record); pjRender(); }catch(e){ toast2(e.message); } }

/* ---------- Moodboards ---------- */
async function renderMoodboards(host){
  host.innerHTML=studyHead('Moodboards','Private inspiration boards — images by URL only (never copied from external sites automatically).')+'<div id="mbWrap">'+emptyState('Pinning up inspiration…')+'</div>';
  var recs=await studyList('moodboards').catch(function(){return [];}); window._mbRecs=recs;
  host.querySelector('#mbWrap').innerHTML='<div class="study-bar"><button class="btn btn-primary btn-sm" onclick="mbNew()">+ New Moodboard</button></div><div id="mbList"></div>';
  mbRender();
}
function mbRender(){
  var host=document.getElementById('mbList'); if(!host) return;
  host.innerHTML=(window._mbRecs||[]).filter(function(b){return !b.archived;}).map(function(b){
    return '<div class="study-card"><div class="study-card-title">'+studyEsc(b.title)+'</div>'+(b.description?'<p class="muted">'+studyEsc(b.description)+'</p>':'')+
    '<div class="mb-grid">'+(b.items||[]).map(function(it){ return '<figure onclick="mbPreview(\''+studyEsc(it.url)+'\')"><img src="'+studyEsc(it.url)+'" alt="'+studyEsc(it.caption||'')+'" loading="lazy" onerror="this.parentElement.style.display=\'none\'">'+(it.caption?'<figcaption>'+studyEsc(it.caption)+'</figcaption>':'')+'</figure>'; }).join('')+'</div>'+
    ((b.colors&&b.colors.length)?'<div class="mb-swatches">'+b.colors.map(function(c){return '<span title="'+studyEsc(c)+'" style="background:'+studyEsc(c)+'"></span>';}).join('')+'</div>':'')+
    '<div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.5rem"><button class="pn-flag" onclick="mbAddItem(\''+b.id+'\')">+ Image by URL</button><button class="pn-flag" onclick="mbColor(\''+b.id+'\')">+ Colour</button><button class="pn-flag danger" onclick="mbDelete(\''+b.id+'\')">Delete board</button></div></div>';
  }).join('')||emptyState('No moodboards yet.');
}
async function mbNew(){ var t=prompt('Moodboard title:'); if(!t) return; try{ var d=await studyApi({collection:'moodboards',op:'create',title:t,description:'',items:[],colors:[],tags:[]}); studyInvalidate('moodboards'); window._mbRecs.push(d.record); mbRender(); }catch(e){ toast2(e.message); } }
function mbFind(id){ return (window._mbRecs||[]).find(function(x){return String(x.id)===String(id);}); }
async function mbSave(b){ try{ var d=await studyApi({collection:'moodboards',op:'update',id:b.id,rev:b.rev,title:b.title,description:b.description,items:b.items,colors:b.colors,tags:b.tags}); Object.assign(b,d.record); studyInvalidate('moodboards'); mbRender(); }catch(e){ toast2(e.message); } }
async function mbAddItem(id){ var b=mbFind(id); var u=prompt('Image URL (you provide it):'); if(!u) return; var c=prompt('Caption (optional):','')||''; b.items=(b.items||[]).concat([{url:u,caption:c}]); await mbSave(b); }
async function mbColor(id){ var b=mbFind(id); var c=prompt('Colour hex (e.g. #C6A15B):'); if(!c) return; b.colors=(b.colors||[]).concat([c]); await mbSave(b); }
async function mbDelete(id){ if(!confirm('Delete this moodboard?')) return; try{ await studyApi({collection:'moodboards',op:'remove',id:id}); studyInvalidate('moodboards'); window._mbRecs=(window._mbRecs||[]).filter(function(x){return String(x.id)!==String(id);}); mbRender(); }catch(e){ toast2(e.message); } }
function mbPreview(url){ document.getElementById('mbLightImg').src=url; document.getElementById('mbLightbox').style.display='flex'; }

/* ---------- Research ---------- */
async function renderResearch(host){
  host.innerHTML=studyHead('Research Library','References & links — documents are stored by URL, never exposed publicly.')+'<div id="rsWrap">'+emptyState('Opening the archive…')+'</div>';
  var recs=await studyList('research').catch(function(){return [];}); window._rsRecs=recs;
  host.querySelector('#rsWrap').innerHTML='<div class="study-bar"><input class="study-inp" id="rsQ" placeholder="Search research…" oninput="rsRender()"><select class="study-inp" id="rsType" onchange="rsRender()"><option value="">All types</option>'+['Website','Article','Paper','Book','PDF','Image','Other'].map(function(s){return '<option>'+s+'</option>';}).join('')+'</select><button class="btn btn-primary btn-sm" onclick="openQuickCapture(\'research\')">+ Add reference</button></div><div id="rsList"></div>';
  rsRender();
}
function rsRender(){
  var host=document.getElementById('rsList'); if(!host) return;
  var q=(document.getElementById('rsQ')?.value||'').toLowerCase(), ty=document.getElementById('rsType')?.value||'';
  var list=(window._rsRecs||[]).filter(function(r){return !r.archived&&(!ty||r.type===ty)&&(!q||(r.title+' '+(r.source||'')+' '+(r.description||'')).toLowerCase().includes(q));});
  host.innerHTML=list.length? list.map(function(r){ return '<div class="study-card"><div class="study-card-title">'+studyEsc(r.title)+'</div><div class="muted">'+studyEsc(r.type||'')+(r.source?' · '+studyEsc(r.source):'')+(r.url?' · <a href="'+studyEsc(r.url)+'" target="_blank" rel="noopener">open ↗</a>':'')+'</div>'+(r.description?'<p class="muted">'+studyEsc(r.description)+'</p>':'')+(r.citation?'<p class="muted">Citation: '+studyEsc(r.citation)+'</p>':'')+'<div><button class="pn-flag" onclick="rsArchive(\''+r.id+'\')">Archive</button> <button class="pn-flag danger" onclick="rsDelete(\''+r.id+'\')">Delete</button></div></div>'; }).join('') : emptyState('No research saved yet. Add a link worth keeping.');
}
async function rsArchive(id){ var r=(window._rsRecs||[]).find(function(x){return String(x.id)===String(id);}); try{ var d=await studyApi({collection:'research',op:'update',id:id,rev:r.rev,archived:true}); Object.assign(r,d.record); studyInvalidate('research'); rsRender(); }catch(e){ toast2(e.message); } }
async function rsDelete(id){ if(!confirm('Delete this research record?')) return; try{ await studyApi({collection:'research',op:'remove',id:id}); studyInvalidate('research'); window._rsRecs=(window._rsRecs||[]).filter(function(x){return String(x.id)!==String(id);}); rsRender(); }catch(e){ toast2(e.message); } }

/* ---------- Meetings ---------- */
async function renderMeetings(host){
  host.innerHTML=studyHead('Meeting Notes','Private record of conversations, decisions & follow-ups.')+'<div id="mtWrap">'+emptyState('Setting the table…')+'</div>';
  var recs=await studyList('meetings').catch(function(){return [];}); window._mtRecs=recs;
  host.querySelector('#mtWrap').innerHTML='<div class="study-bar"><input class="study-inp" id="mtQ" placeholder="Search title, participant, project…" oninput="mtRender()"><button class="btn btn-primary btn-sm" onclick="mtNew()">+ Meeting</button></div><div id="mtList"></div>';
  mtRender();
}
function mtRender(){
  var host=document.getElementById('mtList'); if(!host) return;
  var q=(document.getElementById('mtQ')?.value||'').toLowerCase();
  var list=(window._mtRecs||[]).filter(function(r){return !q||(r.title+' '+(r.participants||'')+' '+(r.project||'')).toLowerCase().includes(q);}).sort(function(a,b){return String(b.date||'').localeCompare(String(a.date||''));});
  host.innerHTML=list.length? list.map(function(r){
    return '<div class="study-card"><div class="study-card-title">'+studyEsc(r.title)+'</div><div class="muted">'+studyEsc(r.date||'')+(r.participants?' · '+studyEsc(r.participants):'')+(r.project?' · '+studyEsc(r.project):'')+'</div>'+
    (r.agenda?'<p class="muted"><b>Agenda:</b> '+studyEsc(r.agenda)+'</p>':'')+(r.body?'<div class="pn-canvas" style="min-height:0;padding:.4rem 0">'+r.body+'</div>':'')+(r.decisions?'<p class="muted"><b>Decisions:</b> '+studyEsc(r.decisions)+'</p>':'')+
    '<div><button class="pn-flag" onclick="mtToTask(\''+r.id+'\')">Action items → Tasks</button> <button class="pn-flag danger" onclick="mtDelete(\''+r.id+'\')">Delete</button></div></div>';
  }).join('') : emptyState('No meetings recorded yet.');
}
async function mtNew(){
  var t=prompt('Meeting title:'); if(!t) return;
  var parts=prompt('Participants (comma-separated):','')||'';
  var proj=prompt('Related project (optional):','')||'';
  try{ var d=await studyApi({collection:'meetings',op:'create',title:t,date:new Date().toISOString().slice(0,16),participants:parts,project:proj,agenda:'',body:'',decisions:'',followUp:''}); studyInvalidate('meetings'); window._mtRecs.unshift(d.record); mtRender(); }catch(e){ toast2(e.message); }
}
async function mtToTask(id){ var r=(window._mtRecs||[]).find(function(x){return String(x.id)===String(id);}); try{ await studyApi({collection:'tasks',op:'create',title:'Follow-up: '+r.title,body:studyPlain(r.body||'')+(r.decisions?'\nDecisions: '+r.decisions:''),due:r.followUp||'',priority:'Normal',tags:[],project:r.project||'',done:false,subtasks:[]}); studyInvalidate('tasks'); toast2('Follow-up task created in To-Do.'); }catch(e){ toast2(e.message); } }
async function mtDelete(id){ if(!confirm('Delete this meeting note?')) return; try{ await studyApi({collection:'meetings',op:'remove',id:id}); studyInvalidate('meetings'); window._mtRecs=(window._mtRecs||[]).filter(function(x){return String(x.id)!==String(id);}); mtRender(); }catch(e){ toast2(e.message); } }

/* ---------- Analytics (real collected data only) ---------- */
async function renderAnalytics(host){
  var posts=[]; try{ posts=loadPosts(); }catch(e){}
  var eng={}; try{ eng=(typeof loadEng==='function'?loadEng():{}); }catch(e){ try{ eng=JSON.parse(localStorage.getItem('nct_eng')||'{}'); }catch(_){} }
  var users=[]; try{ users=await loadUsersRemote(); }catch(e){}
  var byTag={}; posts.forEach(function(p){ var t=p.tag||'Essay'; byTag[t]=(byTag[t]||0)+1; });
  var ranked=posts.map(function(p){ var e=(eng||{})[String(p.id)]||{}; return {p:p,views:e.views||0,likes:e.likes||0,comments:(e.comments||[]).length,shares:e.shares||0}; }).sort(function(a,b){return b.views-a.views;});
  var tot=function(k){ return ranked.reduce(function(s,x){return s+x[k];},0); };
  host.innerHTML=studyHead('Website Analytics','Only metrics Nocturne actually collects. Unique visitors per-day are not tracked — that would require new instrumentation.')+
   '<div class="study-bar"><span class="muted">All-time totals (date-range history is not recorded by the current counters, so ranges are not faked).</span></div>'+
   '<div class="study-grid">'+
   widget('Totals', '<div class="stat-line">Published articles <b>'+posts.length+'</b></div><div class="stat-line">Total reads (views) <b>'+tot('views')+'</b></div><div class="stat-line">Likes <b>'+tot('likes')+'</b></div><div class="stat-line">Comments <b>'+tot('comments')+'</b></div><div class="stat-line">Shares <b>'+tot('shares')+'</b></div><div class="stat-line">Registered users <b>'+(users?users.length:'—')+'</b></div>', "openStudyModule('analytics')")+
   widget('Not currently tracked', '<p class="muted">Daily/weekly unique visitors, per-day view history, and video engagement. Adding these needs deliberate, privacy-respecting instrumentation — not a third-party tracker by default.</p>', "openStudyModule('analytics')")+
   widget('Articles by category', Object.keys(byTag).length? Object.keys(byTag).map(function(t){return '<div class="study-row"><span>'+studyEsc(t)+'</span><b>'+byTag[t]+'</b></div>';}).join('') : '<p class="muted">No articles yet.</p>', "openStudyModule('analytics')")+
   '</div><div class="study-card"><div class="study-card-title">Most-read articles</div>'+(ranked.length? ranked.slice(0,10).map(function(x,i){return '<div class="study-row"><span>'+(i+1)+'. '+studyEsc(x.p.title)+'</span><span class="muted">👁 '+x.views+' · ♥ '+x.likes+' · 💬 '+x.comments+'</span></div>';}).join('') : '<p class="muted">No articles yet.</p>')+'</div>'+
   '<div class="study-card"><div class="study-card-title">New registrations (by account created date)</div>'+(users&&users.length? users.slice().sort(function(a,b){return String(b.createdAt||'').localeCompare(String(a.createdAt||''));}).slice(0,10).map(function(u){return '<div class="study-row"><span>'+studyEsc(u.name||u.email)+'</span><span class="muted">'+studyEsc((u.createdAt||'').slice(0,10))+'</span></div>';}).join('') : '<p class="muted">No registration records available.</p>')+'</div>';
}

/* ---------- Changelog ---------- */
async function renderChangelog(host){
  host.innerHTML=studyHead('Changelog','A private record of what changed — and when. Manual entries never claim a deployment happened on their own.')+'<div id="clWrap">'+emptyState('Opening the record…')+'</div>';
  var recs=await studyList('changelog').catch(function(){return [];}); window._clRecs=recs;
  host.querySelector('#clWrap').innerHTML='<div class="study-bar"><button class="btn btn-primary btn-sm" onclick="clNew()">+ Entry</button></div><div id="clList"></div>';
  clRender();
}
function clRender(){
  var host=document.getElementById('clList'); if(!host) return;
  var list=(window._clRecs||[]).slice().sort(function(a,b){return String(b.date||b.createdAt).localeCompare(String(a.date||a.createdAt));});
  host.innerHTML=list.length? list.map(function(r){ return '<div class="study-card"><div class="study-card-title">'+studyEsc(r.title)+'</div><div class="muted">'+studyEsc(r.version||'')+' · '+studyEsc(r.category||'')+' · '+studyEsc((r.date||r.createdAt||'').slice(0,10))+'</div><p class="muted">'+studyEsc(r.body||'')+'</p>'+(r.project?'<span class="pn-tagchip">'+studyEsc(r.project)+'</span>':'')+' <button class="pn-flag danger" onclick="clDelete(\''+r.id+'\')">Delete</button></div>'; }).join('') : emptyState('No changes recorded yet. The first entry awaits.');
}
async function clNew(){
  var t=prompt('Title:'); if(!t) return;
  var cat=prompt('Category (Feature / Bug fix / Design / Security / Config / Release):','Feature')||'Feature';
  var ver=prompt('Version / release identifier (optional):','')||'';
  var body=prompt('Description:','')||'';
  try{ var d=await studyApi({collection:'changelog',op:'create',title:t,category:cat,version:ver,body:body,date:new Date().toISOString().slice(0,10),author:'Administrator',project:''}); studyInvalidate('changelog'); window._clRecs.unshift(d.record); clRender(); }catch(e){ toast2(e.message); }
}
async function clDelete(id){ if(!confirm('Delete this changelog entry?')) return; try{ await studyApi({collection:'changelog',op:'remove',id:id}); studyInvalidate('changelog'); window._clRecs=(window._clRecs||[]).filter(function(x){return String(x.id)!==String(id);}); clRender(); }catch(e){ toast2(e.message); } }

/* ---------- Backup Centre ---------- */
async function renderBackup(host){
  host.innerHTML=studyHead('Backup Centre','Exports are application snapshots of your Study collections — not a full infrastructure backup. Restore never overwrites production data from here.')+'<div id="bkWrap">'+emptyState('Checking backup history…')+'</div>';
  var hist=[]; try{ var r=await fetch(STUDY_ENDPOINT,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...authHeaders()},body:JSON.stringify({op:'backupHistory'})}); if(r.ok) hist=(await r.json()).records||[]; }catch(e){}
  host.querySelector('#bkWrap').innerHTML='<div class="study-bar"><button class="btn btn-primary btn-sm" onclick="bkExport()">Create verified export</button><span class="muted">Admin-only · recorded in audit log (content never logged)</span></div>'+
   '<div id="bkList">'+(hist.length? hist.slice().reverse().map(function(h){ return '<div class="study-card"><div class="study-card-title">Export · '+studyEsc(h.at)+'</div><div class="muted">checksum '+(h.meta?studyEsc(h.meta.checksum||''):'')+' · '+((h.meta&&h.meta.sizeBytes)||0)+' bytes · status: recorded export (download at creation time)</div></div>'; }).join('') : emptyState('No backups recorded yet. Create your first verified export.'))+'</div>'+
   '<p class="muted">Truthful limits: Netlify Blobs does not provide “backup” buttons we can claim here. For full infrastructure backups, schedule exports to private storage you control — this panel records each export so you can verify what exists, not pretend automation does.</p>';
}
async function bkExport(){
  if(!confirm('Create a full Study export? It will download as JSON on this device.')) return;
  try{
    var r=await fetch(STUDY_ENDPOINT,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...authHeaders()},body:JSON.stringify({op:'export'})});
    if(!r.ok) throw new Error('Export failed ('+r.status+')');
    var d=await r.json(); var ex=d.export;
    var blob=new Blob([JSON.stringify(ex,null,2)],{type:'application/json'});
    var a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download='nocturne-study-backup-'+ex.exportedAt.slice(0,19).replace(/[:T]/g,'-')+'.json'; a.click();
    toast2('Export created · checksum '+ex.checksum);
    renderBackup(document.getElementById('studyModule'));
  }catch(e){ toast2(e.message); }
}

/* ---------- Platform articles ---------- */
async function renderPlatformArticles(host){
  var posts=[]; try{ posts=loadPosts(); }catch(e){}
  host.innerHTML=studyHead('Articles','Your real published articles. Open one to read/edit through the normal site flow.')+
   (posts.length? posts.map(function(p){return '<div class="study-card"><div class="study-card-title">'+studyEsc(p.title)+'</div><div class="muted">'+studyEsc(p.tag||'')+' · '+studyEsc(p.author||'')+' · '+studyEsc(p.date||'')+'</div><button class="pn-flag" onclick="openPost('+p.id+',\'home\')">Open article →</button></div>';}).join('') : emptyState('No articles yet.'));
}

/* ---------- Quick capture ---------- */
var QC_DEFS={
  note:{label:'✎ Note', col:'notes', fields:[]},
  journal:{label:'📖 Journal', col:'journal', fields:[['date','Date',new Date().toISOString().slice(0,10)]]},
  idea:{label:'💡 Idea', col:'ideas', fields:[['category','Category',IDEA_CATS[0]],['link','Reference link','']]},
  task:{label:'☑ Task', col:'tasks', fields:[['due','Due (YYYY-MM-DD)',''],['priority','Priority','Normal']]},
  research:{label:'🔎 Research', col:'research', fields:[['url','URL',''],['type','Type','Website']]},
  meeting:{label:'✦ Meeting', col:'meetings', fields:[['participants','Participants',''],['project','Project','']]}
};
function openQuickCapture(preset){
  qcType=preset&&QC_DEFS[preset]?preset:'idea';
  renderQCTypes();
  document.getElementById('qcBg').style.display='flex';
  setTimeout(function(){ document.getElementById('qcTitle')?.focus(); },60);
}
function closeQuickCapture(){ document.getElementById('qcBg').style.display='none'; document.getElementById('qcStatus').textContent=''; }
function renderQCTypes(){
  document.getElementById('qcTypes').innerHTML=Object.keys(QC_DEFS).map(function(k){ return '<button class="pn-chip'+(qcType===k?' on':'')+'" onclick="qcType=\''+k+'\';renderQCTypes()">'+QC_DEFS[k].label+'</button>'; }).join('');
  var def=QC_DEFS[qcType];
  document.getElementById('qcExtra').innerHTML=def.fields.map(function(f,i){
    if(f[0]==='category') return '<option value="'+i+'Category">'+f[1]+'</option>';
    if(f[0]==='priority') return '<option value="'+i+'Priority">'+f[1]+'</option>';
    if(f[0]==='type') return '<option value="'+i+'Type">'+f[1]+'</option>';
    return '<option value="'+i+f[0]+'">'+f[1]+'</option>';
  }).join('');
  window._qcFieldInputs=def.fields.map(function(f){ return '<input class="study-inp" id="qcF_'+f[0]+'" placeholder="'+studyEsc(f[1])+'" value="'+studyEsc(f[2]||'')+'">'; }).join('');
  var ex=document.getElementById('qcExtra');
  var host=ex.parentElement; host.querySelectorAll('.qc-field').forEach(function(n){n.remove();});
  def.fields.forEach(function(f,i){ var inp=document.createElement('span'); inp.className='qc-field'; inp.innerHTML='<input class="study-inp" id="qcF_'+f[0]+'" placeholder="'+studyEsc(f[1])+'" value="'+studyEsc(f[2]||'')+'">'; ex.after(inp); });
}
async function saveQuickCapture(){
  var title=document.getElementById('qcTitle').value.trim(); if(!title){ toast2('Give it a title first.'); return; }
  var body=document.getElementById('qcBody').value||'';
  var def=QC_DEFS[qcType]; var payload={title:title,body:body};
  def.fields.forEach(function(f){ var el=document.getElementById('qcF_'+f[0]); if(el) payload[f[0]]=el.value; });
  var st=document.getElementById('qcStatus'); st.textContent='Saving…';
  try{
    if(def.col==='notes'){
      var r=await fetch(NOTES_ENDPOINT2,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...authHeaders()},body:JSON.stringify({action:'create',title:title,body:body,folder:'Uncategorized',tags:[]})});
      if(!r.ok) throw new Error('Could not save note ('+r.status+')');
    } else {
      if(def.col==='ideas') payload.stage='Captured';
      if(def.col==='tasks'){ payload.done=false; payload.tags=[]; payload.project=''; payload.subtasks=[]; }
      if(def.col==='journal') payload.mood='';
      await studyApi(Object.assign({collection:def.col,op:'create'},payload));
      studyInvalidate(def.col);
    }
    st.textContent='Saved ✓';
    toast2('Captured in your Study.');
    setTimeout(function(){ closeQuickCapture(); document.getElementById('qcTitle').value=''; document.getElementById('qcBody').value=''; },350);
  }catch(e){ st.textContent='Save failed — '+e.message; }
}

/* ---------- Global private search ---------- */
function openStudySearch(){ document.getElementById('ssBg').style.display='flex'; setTimeout(function(){document.getElementById('ssInput')?.focus();},60); runStudySearch(); }
function closeStudySearch(){ document.getElementById('ssBg').style.display='none'; }
async function runStudySearch(){
  var host=document.getElementById('ssResults'); var q=(document.getElementById('ssInput')?.value||'').trim().toLowerCase();
  if(!q){ host.innerHTML='<p class="muted">Search notes, journal, ideas, tasks, projects, research, meetings, moodboards.</p>'; return; }
  host.innerHTML='<p class="muted">Searching your Study…</p>';
  var hits=[];
  try{
    var cols=['journal','ideas','tasks','projects','research','meetings','moodboards','calendar'];
    var lists=await Promise.all(cols.map(function(c){ return studyList(c).catch(function(){return [];}); }));
    cols.forEach(function(c,i){ lists[i].forEach(function(r){ var hay=((r.title||'')+' '+studyPlain(r.body||'')+' '+(r.description||'')+' '+(r.participants||'')).toLowerCase(); if(hay.includes(q)) hits.push({mod:c==='calendar'?'pipeline':c, title:r.title||'(untitled)'}); }); });
  }catch(e){}
  try{ var nr=await fetch(NOTES_ENDPOINT2,{credentials:'include',headers:{...authHeaders()}}); if(nr.ok){ var nd=await nr.json(); (nd.notes||[]).forEach(function(n){ if(((n.title||'')+' '+studyPlain(n.body||'')).toLowerCase().includes(q)) hits.push({mod:'notes',title:n.title||'Untitled'}); }); } }catch(e){}
  host.innerHTML=hits.length? hits.slice(0,30).map(function(h){ return '<div class="study-row" onclick="closeStudySearch();openStudyModule(\''+h.mod+'\')"><span>'+studyEsc(h.title)+'</span><span class="pn-tagchip">'+studyEsc(h.mod)+'</span></div>'; }).join('') : '<p class="muted">Nothing in your Study matches “'+studyEsc(q)+'”.</p>';
}

/* keyboard: Ctrl/Cmd+K search, Ctrl+. quick capture — ignored while typing in fields for capture */
__nctAddELstudy('keydown',function(e){
  var inField=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')||document.activeElement?.isContentEditable;
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){ e.preventDefault(); if(document.getElementById('studyShell')) openStudySearch(); }
  if((e.ctrlKey||e.metaKey)&&e.key==='.'){ if(inField) return; e.preventDefault(); if(document.getElementById('studyShell')) openQuickCapture(); }
  if(e.key==='Escape'){ closeQuickCapture(); closeStudySearch(); }
});
