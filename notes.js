/* ═══ PERSONAL NOTES client — Admin Dashboard tab only.
   Talks ONLY to /.netlify/functions/notes (admin-token enforced server-side).
   Autosave: server save via revision-checked `update`; unsaved text is
   ALSO kept in localStorage per note id, so a refresh/network drop
   restores the draft instead of losing it. ═══ */
var __nctAddELnotes = (typeof window.addEventListener==="function" ? window.addEventListener.bind(window) : function(t,f,o){ return EventTarget.prototype.addEventListener.call(window,t,f,o); });
var NOTES_ENDPOINT = '/.netlify/functions/notes'; // private: admin token required, server-enforced
var pnNotes = [], pnFolders = [], pnCurrent = null, pnFilter = 'all', pnFolderFilter = null, pnTagFilter = null, pnTimer = null, pnSaving = false;

function pnEsc(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function pnPlain(html){ var d=document.createElement('div'); d.innerHTML=html||''; return d.textContent||''; }
function pnDraftKey(id){ return 'nct_note_draft_' + id; }

async function pnApi(action, body){
  var r = await fetch(NOTES_ENDPOINT, { method:'POST', credentials:'include', headers:{'Content-Type':'application/json', ...authHeaders()}, body: JSON.stringify(Object.assign({action:action}, body||{})) });
  var d = {}; try{ d = await r.json(); }catch(e){}
  if(r.status===409){ var err=new Error('conflict'); err.conflict=d; throw err; }
  if(!r.ok) throw new Error(d.error || ('Notes request failed ('+r.status+')'));
  return d;
}

async function pnLoad(){
  if(!curUser || curUser.role!=='admin'){ toast('Personal Notes are admin-only'); return; }
  try{
    var r = await fetch(NOTES_ENDPOINT, { credentials:'include', headers:{ ...authHeaders() } });
    if(!r.ok) throw new Error('Notes are unavailable ('+r.status+')');
    var d = await r.json();
    pnNotes = d.notes||[]; pnFolders = d.folders||[];
    pnRenderFolders(); pnRenderTags(); pnRenderList();
    if(pnCurrent){ var again = pnNotes.find(function(n){return String(n.id)===String(pnCurrent.id);}); if(again) pnCurrent = again; }
  }catch(e){ toast(e.message); }
}

function pnRenderFolders(){
  var host=document.getElementById('pnFolders'); if(!host) return;
  var counts={}; pnNotes.forEach(function(n){ if(!n.archived) counts[n.folder]=(counts[n.folder]||0)+1; });
  host.innerHTML = '<div class="pn-folder-row'+(!pnFolderFilter?' on':'')+'" onclick="pnSetFolder(null)"><span class="pn-fname">All folders</span></div>' +
    pnFolders.map(function(f){
      return '<div class="pn-folder-row'+(pnFolderFilter===f.name?' on':'')+'" onclick="pnSetFolder(\''+pnEsc(f.name).replace(/'/g,"\\'")+'\')">'+
        '<span class="pn-fname">▸ '+pnEsc(f.name)+' <span style="opacity:.6">('+(counts[f.name]||0)+')</span></span>'+
        '<button title="Rename folder" onclick="event.stopPropagation();pnRenameFolder(\''+f.id+'\')">✎</button>'+
        '<button title="Delete folder (notes move, never delete)" onclick="event.stopPropagation();pnDeleteFolder(\''+f.id+'\')">✕</button></div>';
    }).join('') +
    '<button class="pn-chip" onclick="pnNewFolder()">+ Folder</button>';
  var sel=document.getElementById('pnFolderSel');
  if(sel) sel.innerHTML = pnFolders.map(function(f){ return '<option value="'+pnEsc(f.name)+'">'+pnEsc(f.name)+'</option>'; }).join('');
}
function pnSetFolder(name){ pnFolderFilter=name; pnRenderFolders(); pnRenderList(); }
function pnRenderTags(){
  var host=document.getElementById('pnTags'); if(!host) return;
  var set={}; pnNotes.forEach(function(n){ (n.tags||[]).forEach(function(t){ set[t]=1; }); });
  host.innerHTML = Object.keys(set).sort().map(function(t){
    return '<span class="pn-tagchip'+(pnTagFilter===t?'':'')+'" style="'+(pnTagFilter===t?'background:#c9a87c;color:#141008':'')+'" onclick="pnSetTag(\''+pnEsc(t).replace(/'/g,"\\'")+'\')">#'+pnEsc(t)+'</span>';
  }).join('');
}
function pnSetTag(t){ pnTagFilter = (pnTagFilter===t?null:t); pnRenderTags(); pnRenderList(); }
function pnSetFilter(f,btn){ pnFilter=f; document.querySelectorAll('#pnFilters .pn-chip').forEach(function(b){ b.classList.toggle('on', b.dataset.pnfilter===f); }); pnRenderList(); }

function pnVisible(){
  var q=(document.getElementById('pnSearch')?.value||'').trim().toLowerCase();
  var sort=document.getElementById('pnSort')?.value||'updated';
  var list=pnNotes.filter(function(n){
    if(pnFilter==='archived'){ if(!n.archived) return false; }
    else if(n.archived) return false;
    if(pnFilter==='pinned' && !n.pinned) return false;
    if(pnFilter==='fav' && !n.favourite) return false;
    if(pnFolderFilter && n.folder!==pnFolderFilter) return false;
    if(pnTagFilter && !(n.tags||[]).includes(pnTagFilter)) return false;
    if(q && (n.title+' '+pnPlain(n.body)).toLowerCase().indexOf(q)===-1) return false;
    return true;
  });
  list.sort(function(a,b){
    if(a.pinned!==b.pinned) return a.pinned?-1:1;
    var ka=sort==='created'?a.createdAt:a.updatedAt, kb=sort==='created'?b.createdAt:b.updatedAt;
    return String(kb).localeCompare(String(ka));
  });
  return list;
}
function pnRenderList(){
  var host=document.getElementById('pnList'); if(!host) return;
  var list=pnVisible();
  if(!list.length){ host.innerHTML='<div class="pn-empty-note">No notes here yet.</div>'; return; }
  host.innerHTML=list.map(function(n){
    return '<div class="pn-item'+(pnCurrent&&String(pnCurrent.id)===String(n.id)?' on':'')+'" onclick="pnOpen(\''+n.id+'\')">'+
      '<div class="pn-item-title">'+(n.pinned?'📌 ':'')+(n.favourite?'★ ':'')+pnEsc(n.title||'Untitled')+'</div>'+
      '<div class="pn-item-ex">'+pnEsc(pnPlain(n.body).slice(0,110))+'</div>'+
      '<div class="pn-item-meta">'+pnEsc(n.folder||'')+' · '+new Date(n.updatedAt).toLocaleDateString()+'</div></div>';
  }).join('');
}

async function pnQuickCreate(){
  try{
    var d=await pnApi('create',{ title:'', body:'', folder: pnFolderFilter||'Uncategorized', tags:[] });
    pnNotes.unshift(d.note); pnRenderFolders(); pnRenderList();
    pnOpen(d.note.id, true);
    setTimeout(function(){ document.getElementById('pnTitle')?.focus(); },50);
  }catch(e){ toast(e.message); }
}

function pnOpen(id, focus){
  var n=pnNotes.find(function(x){return String(x.id)===String(id);}); if(!n) return;
  pnFlushSave(true);
  pnCurrent=n;
  document.getElementById('pnEmpty').style.display='none';
  document.getElementById('pnEditor').style.display='';
  document.getElementById('pnConflict').style.display='none';
  document.getElementById('pnTitle').value=n.title||'';
  var bodyEl=document.getElementById('pnBody');
  var draft=null; try{ draft=JSON.parse(localStorage.getItem(pnDraftKey(n.id))||'null'); }catch(e){}
  bodyEl.innerHTML = (draft && draft.body && String(draft.rev)===String(n.rev)) ? draft.body : (n.body||'');
  if(draft && draft.body && String(draft.rev)===String(n.rev)) pnSetSave('Recovered unsaved draft');
  document.getElementById('pnFolderSel').value=n.folder||'Uncategorized';
  document.getElementById('pnTagsInput').value=(n.tags||[]).join(', ');
  pnSyncFlags(); pnRenderList();
  if(focus) document.getElementById('pnTitle').focus();
}

function pnReloadNote(){
  if(!pnCurrent) return;
  try{ localStorage.removeItem(pnDraftKey(pnCurrent.id)); }catch(e){}
  pnLoad().then(function(){ pnOpen(pnCurrent.id); toast('Latest version loaded'); });
}

function pnSetSave(txt, failed){
  var el=document.getElementById('pnSaveState'); if(!el) return;
  el.textContent=txt; el.classList.toggle('failed', !!failed);
}
function pnDirty(){
  if(!pnCurrent) return;
  pnSetSave('Editing…');
  try{ localStorage.setItem(pnDraftKey(pnCurrent.id), JSON.stringify({ rev: pnCurrent.rev, title: document.getElementById('pnTitle').value, body: document.getElementById('pnBody').innerHTML, folder: document.getElementById('pnFolderSel').value, tags: document.getElementById('pnTagsInput').value })); }catch(e){}
  clearTimeout(pnTimer); pnTimer=setTimeout(function(){ pnFlushSave(); }, 900);
}
async function pnFlushSave(silent){
  if(!pnCurrent || pnSaving) return;
  pnSaving=true; pnSetSave('Saving…');
  var payload={
    id: pnCurrent.id, rev: pnCurrent.rev,
    title: document.getElementById('pnTitle')?.value||'',
    body: document.getElementById('pnBody')?.innerHTML||'',
    folder: document.getElementById('pnFolderSel')?.value||pnCurrent.folder,
    tags: (document.getElementById('pnTagsInput')?.value||'').split(',').map(function(s){return s.trim();}).filter(Boolean)
  };
  try{
    var d=await pnApi('update', payload);
    pnCurrent=d.note;
    var i=pnNotes.findIndex(function(n){return String(n.id)===String(d.note.id);}); if(i>-1) pnNotes[i]=d.note;
    try{ localStorage.removeItem(pnDraftKey(d.note.id)); }catch(e){}
    pnSetSave('Saved ✓ '+new Date(d.note.updatedAt).toLocaleTimeString());
    pnRenderList(); pnRenderFolders(); pnRenderTags();
  }catch(e){
    if(e.conflict){
      pnSetSave('Conflict — not saved', true);
      document.getElementById('pnConflict').style.display='';
      if(e.conflict.note){ var j=pnNotes.findIndex(function(n){return String(n.id)===String(e.conflict.note.id);}); if(j>-1) pnNotes[j]=e.conflict.note; }
    } else {
      pnSetSave('Save failed — kept locally', true);
      if(!silent) toast('Save failed — your text is kept in this browser. Will retry as you type.');
    }
  } finally { pnSaving=false; }
}

async function pnFlag(field){
  if(!pnCurrent) return;
  var body={ id: pnCurrent.id }; body[field]=!pnCurrent[field]; if(field==='archived') body.archived=!pnCurrent.archived;
  try{
    var d=await pnApi('setFlags', body); pnCurrent=d.note;
    var i=pnNotes.findIndex(function(n){return String(n.id)===String(d.note.id);}); if(i>-1) pnNotes[i]=d.note;
    pnSyncFlags(); pnRenderList(); pnRenderFolders();
    toast(field==='archived' ? (d.note.archived?'Archived':'Restored') : 'Updated');
  }catch(e){ toast(e.message); }
}
function pnSyncFlags(){
  if(!pnCurrent) return;
  document.getElementById('pnPinBtn').classList.toggle('on', !!pnCurrent.pinned);
  document.getElementById('pnFavBtn').classList.toggle('on', !!pnCurrent.favourite);
  var a=document.getElementById('pnArcBtn'); a.classList.toggle('on', !!pnCurrent.archived); a.textContent = pnCurrent.archived?'Restore':'Archive';
}

async function pnDelete(){
  if(!pnCurrent) return;
  if(!confirm('Delete "'+(pnCurrent.title||'Untitled')+'"? This cannot be undone.')) return;
  try{ await pnApi('remove',{id:pnCurrent.id}); try{localStorage.removeItem(pnDraftKey(pnCurrent.id));}catch(e){}
    pnNotes=pnNotes.filter(function(n){return String(n.id)!==String(pnCurrent.id);});
    pnCurrent=null; document.getElementById('pnEditor').style.display='none'; document.getElementById('pnEmpty').style.display='';
    pnRenderList(); pnRenderFolders(); pnRenderTags(); toast('Note deleted');
  }catch(e){ toast(e.message); }
}

async function pnNewFolder(){
  var name=prompt('New folder name:'); if(!name) return;
  try{ var d=await pnApi('folderCreate',{name:name}); pnFolders=d.folders; pnRenderFolders(); }catch(e){ toast(e.message); }
}
async function pnRenameFolder(id){
  var f=pnFolders.find(function(x){return String(x.id)===String(id);}); if(!f) return;
  var name=prompt('Rename folder:', f.name); if(!name || name===f.name) return;
  try{ var d=await pnApi('folderRename',{id:id,name:name}); pnFolders=d.folders; pnNotes=d.notes||pnNotes; pnRenderFolders(); pnRenderList(); if(pnCurrent){ var a=pnNotes.find(function(n){return String(n.id)===String(pnCurrent.id);}); if(a){pnCurrent=a; document.getElementById('pnFolderSel').value=a.folder;} } }catch(e){ toast(e.message); }
}
async function pnDeleteFolder(id){
  var f=pnFolders.find(function(x){return String(x.id)===String(id);}); if(!f) return;
  if(f.name==='Uncategorized'){ toast('Uncategorized cannot be deleted'); return; }
  var opts=pnFolders.filter(function(x){return x.id!==f.id;}).map(function(x){return x.name;}).join('\n');
  var dest=prompt('Delete folder "'+f.name+'"?\nIts notes will NOT be deleted — they move to the folder you name.\n\nAvailable folders:\n'+opts+'\n\nType destination (or press Cancel to keep the folder):', 'Uncategorized');
  if(dest===null) return;
  try{ var d=await pnApi('folderDelete',{id:id, moveTo:dest.trim()}); pnFolders=d.folders; pnNotes=d.notes||pnNotes; pnRenderFolders(); pnRenderList(); toast('Folder deleted — notes moved to '+dest.trim()); }catch(e){ toast(e.message); }
}

function pnCmd(cmd){
  var ed=document.getElementById('pnBody'); if(!ed) return;
  ed.focus();
  if(cmd==='pnChecklist'){ document.execCommand('insertUnorderedList'); document.execCommand('insertHTML', false, '<li class="pn-check">☐ &nbsp;</li>'); }
  else if(cmd==='pnDivider'){ document.execCommand('insertHTML', false, '<hr><p><br></p>'); }
  else if(cmd==='createLink'){ var u=prompt('Link URL:'); if(u) document.execCommand('createLink', false, u); }
  else if(cmd.indexOf('formatBlock:')===0){ document.execCommand('formatBlock', false, cmd.split(':')[1]); }
  else document.execCommand(cmd, false, null);
  pnDirty();
}
/* keyboard shortcuts (native contenteditable already handles Ctrl+B/I/U/Z/Y; ensure autosave) */
__nctAddELnotes('keydown', function(e){
  if(!document.getElementById('pnBody')?.contains(document.activeElement)) return;
  if((e.ctrlKey||e.metaKey) && ['b','i','u','z','y'].includes(e.key.toLowerCase())) setTimeout(pnDirty, 30);
});
