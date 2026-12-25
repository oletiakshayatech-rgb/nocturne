/* ══════════════════════════════════════════════════════════════
   NOCTURNE EDITOR — paste pipeline, toolbar additions, draft autosave
   Loaded AFTER the main inline script in index.html. Patches:
   - cleanPastedHTML(): semantic normalization of Google Docs / Word HTML
   - clipboard image-file paste + drop-at-cursor image insertion
   - localStorage draft autosave with visible status + reload recovery
   Reuses existing editor machinery: wireImg(), insertImgSrc(),
   compressForCloud(), toast(), readingTime().
   ══════════════════════════════════════════════════════════════ */
(function(){
'use strict';

var KEEP_TAGS = {
  p:1,h1:1,h2:1,h3:1,h4:1,h5:1,h6:1,ul:1,ol:1,li:1,blockquote:1,pre:1,code:1,
  strong:1,b:1,em:1,i:1,u:1,s:1,strike:1,del:1,sub:1,sup:1,a:1,span:1,br:1,hr:1,
  figure:1,figcaption:1,img:1,table:1,thead:1,tbody:1,tfoot:1,tr:1,th:1,td:1,mark:1
};
var __nctADDed = (function(){var __w=document.defaultView||window; if(typeof __w.addEventListener==="function") return __w.addEventListener.bind(__w); if(typeof window.addEventListener==="function") return window.addEventListener.bind(window); return function(t,f,o){ return EventTarget.prototype.addEventListener.call(__w,t,f,o); };})();
var DROP_TAGS = {
  script:1,style:1,meta:1,link:1,title:1,head:1,iframe:1,object:1,embed:1,
  form:1,input:1,button:1,svg:1,math:1,video:1,audio:1,source:1,base:1,noscript:1,template:1
};

function escText(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function safeHref(href){
  if(!href) return '';
  var h = String(href).trim();
  if(/^(https?:|mailto:|tel:)/i.test(h)) return h;
  if(h.charAt(0)==='#' || h.charAt(0)==='/') return h;
  return '';
}

/* Map a class attribute (Word "MsoNormal", "MsoHeading2", Docs "c12"…) to a semantic tag. */
function headingFromClass(cls){
  if(!cls) return null;
  var m = String(cls).match(/MsoHeading\s*([1-6])/i);
  if(m) return 'h' + m[1];
  if(/MsoTitle/i.test(cls)) return 'h1';
  return null;
}

/* ── Normalize pasted HTML into Nocturne's semantic schema ──
   - Headings (real tags or Word classes) → h1..h4 (cap at h4)
   - Span styles → strong/em/u/s (weight, style, decoration, vertical-align)
   - Tables preserved as clean <table> (no inline border junk)
   - Lists: real <ul>/<ol> kept; Word mso-list paragraphs grouped into lists
   - Links: only http(s)/mailto/tel/#// hrefs survive; target/rel normalized
   - Images: kept with data-align + width%, wrappers removed (renderer owns layout)
   - Alignment preserved (left/center/right/justify)
   - Everything else: class/id/style noise stripped; unknown tags unwrapped */
window.cleanPastedHTML = function(html){
  var div = document.createElement('div');
  div.innerHTML = html;

  /* 1. Drop dangerous / non-content elements outright */
  div.querySelectorAll('script,style,meta,link,iframe,svg,math,object,embed,form,noscript,template,video,audio').forEach(function(el){ el.remove(); });
  /* 1b. Strip every inline event handler everywhere (onerror=, onclick=, …) */
  div.querySelectorAll('*').forEach(function(el){
    Array.prototype.slice.call(el.attributes||[]).forEach(function(at){
      if(at.name.indexOf('on')===0) el.removeAttribute(at.name);
    });
  });

  /* 2. Word list paragraphs: <p style="mso-list:l0 level1 …"> → group into real lists */
  convertMsoLists(div);

  /* 3. Element-by-element normalization (deepest first) */
  var all = Array.prototype.slice.call(div.querySelectorAll('*'));
  all.reverse().forEach(function(el){
    var tag = (el.tagName||'').toLowerCase();
    if(DROP_TAGS[tag]){ el.remove(); return; }

    /* Headings from Word classes on <p> */
    if(tag==='p'){
      var h = headingFromClass(el.getAttribute('class'));
      if(h && ['h1','h2','h3','h4'].indexOf(h)>-1){
        var nh = document.createElement(h);
        nh.innerHTML = el.innerHTML;
        el.replaceWith(nh);
        el = nh; tag = h;
      }
    }

    if(tag==='span' || tag==='font'){
      normalizeSpan(el);
      return;
    }

    if(tag==='a'){
      var href = safeHref(el.getAttribute('href'));
      if(!href){
        var frag = document.createDocumentFragment();
        while(el.firstChild) frag.appendChild(el.firstChild);
        el.replaceWith(frag);
        return;
      }
      el.setAttribute('href', href);
      el.setAttribute('target','_blank');
      el.setAttribute('rel','noopener noreferrer');
      el.removeAttribute('style'); el.removeAttribute('class'); el.removeAttribute('id');
      el.removeAttribute('onclick'); el.removeAttribute('name');
      return;
    }

    if(tag==='img'){
      normalizeImg(el);
      return;
    }

    if(tag==='table' || tag==='thead' || tag==='tbody' || tag==='tfoot' || tag==='tr' || tag==='th' || tag==='td'){
      /* Keep structure; strip presentation noise. Widths on cells kept (relative). */
      el.removeAttribute('style'); el.removeAttribute('class'); el.removeAttribute('id');
      el.removeAttribute('border'); el.removeAttribute('cellpadding'); el.removeAttribute('cellspacing');
      el.removeAttribute('bgcolor'); el.removeAttribute('align');
      if(tag==='td' || tag==='th'){
        var cs = el.getAttribute('colspan'), rs = el.getAttribute('rowspan');
        if(cs && !/^\d+$/.test(cs)) el.removeAttribute('colspan');
        if(rs && !/^\d+$/.test(rs)) el.removeAttribute('rowspan');
      }
      return;
    }

    if(tag==='figure' || tag==='figcaption'){
      el.removeAttribute('style'); el.removeAttribute('class'); el.removeAttribute('id');
      return;
    }

    if(KEEP_TAGS[tag]){
      var ta = (el.style && (el.style.textAlign||'')) || '';
      el.removeAttribute('class'); el.removeAttribute('id');
      /* Strip every attribute except semantic ones we intentionally keep */
      Array.prototype.slice.call(el.attributes||[]).forEach(function(at){
        if(at.name==='style'||at.name==='onclick'||at.name.indexOf('on')===0) el.removeAttribute(at.name);
      });
      el.removeAttribute('style');
      if(ta && /^(left|center|right|justify)$/.test(ta)) el.style.textAlign = ta;
      if(tag==='li'){
        var ml = el.getAttribute('data-indent');
        if(ml) el.style.marginLeft = ml;
      }
      if(tag==='s' || tag==='strike' || tag==='del'){
        var rep = document.createElement('s');
        rep.innerHTML = el.innerHTML;
        el.replaceWith(rep);
      }
      return;
    }

    /* Unknown wrapper (div, section, etc.): unwrap, keep children */
    var frag2 = document.createDocumentFragment();
    while(el.firstChild) frag2.appendChild(el.firstChild);
    el.replaceWith(frag2);
  });

  /* 4. Remove empty paragraphs (Docs generates many), keep image-bearing ones */
  div.querySelectorAll('p').forEach(function(p){
    if(!p.textContent.trim() && !p.querySelector('img,table')) p.remove();
  });

  /* 5. Strip pasted image wrapper divs we created in earlier passes; renderer owns layout */
  div.querySelectorAll('div').forEach(function(d){
    if(d.children.length===1 && d.firstElementChild && d.firstElementChild.tagName==='IMG'){
      d.replaceWith(d.firstElementChild);
    }
  });

  return div.innerHTML;
};

function normalizeSpan(el){
  var s = el.style || {};
  var html = el.innerHTML;
  var wrap = function(tag, inner){ return '<'+tag+'>'+inner+'</'+tag+'>'; };
  if(s.fontWeight==='bold' || parseInt(s.fontWeight,10)>=700) html = wrap('strong', html);
  if(s.fontStyle==='italic') html = wrap('em', html);
  var dec = (s.textDecoration||'') + ' ' + (s.textDecorationLine||'');
  if(/underline/.test(dec)) html = wrap('u', html);
  if(/line-through/.test(dec)) html = wrap('s', html);
  if(s.verticalAlign==='sub') html = wrap('sub', html);
  if(s.verticalAlign==='super') html = wrap('sup', html);
  var fs = s.fontSize;
  if(fs && /^\d+(px|pt|rem|em)$/.test(fs)){
    var px = parseFloat(fs);
    if(/pt$/.test(fs)) px = Math.round(px*4/3);
    if(/rem$/.test(fs)) px = Math.round(px*16);
    if(/em$/.test(fs)) px = Math.round(px*16);
    if(px>=8 && px<=64) html = '<span style="font-size:'+px+'px">'+html+'</span>';
  }
  el.outerHTML = html;
}

/* Word: level1/level2/level3 paragraphs → nested <ul>s; ordered when style says so. */
function convertMsoLists(div){
  var ps = Array.prototype.slice.call(div.querySelectorAll('p'));
  var run = [];
  function flush(){
    if(!run.length) return;
    /* Capture originals first: building the list must not disturb the
       paragraphs we are about to replace (innerHTML snapshot only). */
    var items = run.map(function(it){ return {level:it.level, ordered:it.ordered, html:it.html, p:it.p}; });
    var list = document.createElement(items[0].ordered ? 'ol' : 'ul');
    var stack = [{el:list, level:items[0].level}];
    items.forEach(function(item){
      while(stack.length>1 && item.level < stack[stack.length-1].level){ stack.pop(); }
      if(item.level > stack[stack.length-1].level){
        var parentList = stack[stack.length-1].el;
        var lastLi = parentList.lastElementChild;
        var nested = document.createElement(item.ordered ? 'ol' : 'ul');
        if(lastLi) lastLi.appendChild(nested);
        else parentList.appendChild(nested);
        stack.push({el:nested, level:item.level});
      }
      var li = document.createElement('li');
      li.innerHTML = item.html;
      stack[stack.length-1].el.appendChild(li);
    });
    /* Replace the whole run: first <p> becomes the list, rest are removed */
    var first = items[0].p;
    if(first && first.parentNode) first.replaceWith(list);
    for(var i=1;i<items.length;i++){
      if(items[i].p && items[i].p.parentNode) items[i].p.remove();
    }
    run = [];
  }
  ps.forEach(function(p){
    var st = p.getAttribute('style')||'';
    var m = st.match(/mso-list:\s*\S+\s+level(\d+)/i);
    if(m){
      run.push({ p:p, level:parseInt(m[1],10)||1, ordered:/mso-list:\s*l\d+/i.test(st), html:p.innerHTML });
    } else {
      flush();
    }
  });
  flush();
}

function normalizeImg(img){
  /* Belt-and-braces: handlers are stripped globally in step 1b, but an
     <img> rebuilt by the pipeline must never carry one through. */
  Array.prototype.slice.call(img.attributes||[]).forEach(function(at){
    if(at.name.indexOf('on')===0) img.removeAttribute(at.name);
  });
  var src = img.getAttribute('src')||'';
  if(!src || !/^(https?:|data:image\/|\/)/i.test(src)){ img.remove(); return; }
  if(img.width && img.width<20) { img.remove(); return; }
  var align = 'center';
  var st = img.style||{};
  var parent = img.parentElement;
  var pst = parent && parent.style ? parent.style : {};
  if(st.cssFloat==='left'||st.float==='left'||pst.textAlign==='left') align='left';
  else if(st.cssFloat==='right'||st.float==='right'||pst.textAlign==='right') align='right';
  else if(st.width==='100%'||pst.width==='100%') align='full';
  img.dataset.align = align;
  var w = st.width || '';
  img.removeAttribute('width'); img.removeAttribute('height');
  img.removeAttribute('class'); img.removeAttribute('id');
  img.removeAttribute('style');
  if(w && /^\d+%$/.test(w) && align!=='full') img.style.width = w;
  img.setAttribute('loading','lazy');
  img.draggable = true;
  /* Unwrap single-img wrappers/paragraphs so the block renderer owns spacing */
  var par = img.parentElement;
  if(par && (par.tagName==='P'||par.tagName==='DIV') && par.textContent.trim()===''){
    par.replaceWith(img);
  }
}

/* ── Clipboard image files + drop-at-cursor ── */
function insertImageFileAtCursor(file){
  if(!file || !/^image\//.test(file.type)) return;
  var reader = new FileReader();
  reader.onload = function(ev){
    var raw = new Image();
    raw.onload = function(){
      var maxW = 1200, quality = 0.82;
      var ratio = Math.min(1, maxW/(raw.width||maxW));
      var w = Math.round((raw.width||maxW)*ratio), h = Math.round((raw.height||maxW)*ratio);
      var c = document.createElement('canvas');
      c.width=w; c.height=h;
      c.getContext('2d').drawImage(raw,0,0,w,h);
      if(typeof insertImgSrc==='function') insertImgSrc(c.toDataURL('image/jpeg', quality));
    };
    raw.src = ev.target.result;
  };
  reader.readAsDataURL(file);
}

__nctADDed('DOMContentLoaded', function(){
  var body = document.getElementById('edBody');
  if(!body) return;

  /* Image files pasted (e.g. copied from a browser/Docs) — fires before the
     existing HTML paste handler; preventDefault only when we actually have a file. */
  body.addEventListener('paste', function(e){
    var cd = e.clipboardData;
    if(!cd || !cd.files || !cd.files.length) return;
    for(var i=0;i<cd.files.length;i++){
      if(/^image\//.test(cd.files[i].type)){
        e.preventDefault();
        insertImageFileAtCursor(cd.files[i]);
        toast('Image inserted');
        return;
      }
    }
  });

  /* Files dropped onto the canvas land at the cursor/block under the pointer */
  body.addEventListener('dragover', function(e){
    if(e.dataTransfer && Array.prototype.some.call(e.dataTransfer.types||[], function(t){return t==='Files';})){
      e.preventDefault();
    }
  });
  body.addEventListener('drop', function(e){
    var files = e.dataTransfer && e.dataTransfer.files;
    if(!files || !files.length) return;
    for(var i=0;i<files.length;i++){
      if(/^image\//.test(files[i].type)){
        e.preventDefault(); e.stopPropagation();
        body.focus();
        insertImageFileAtCursor(files[i]);
        toast('Image inserted');
        return;
      }
    }
  });

  /* ── Draft autosave (localStorage) ── */
  var saveEl = document.getElementById('saveIndicator');
  var timer = null, lastSaved = 0;
  function setStatus(msg){ if(saveEl){ saveEl.textContent = msg; saveEl.style.opacity = msg ? '1' : '0'; } }
  function draftKey(){ return 'nct_draft_' + (window.editingId!=null ? window.editingId : 'new'); }
  function persistDraft(){
    try {
      localStorage.setItem(draftKey(), JSON.stringify({
        title: document.getElementById('edTitle').value,
        tag: document.getElementById('edTag').value,
        author: document.getElementById('edAuthor').value,
        subtitle: document.getElementById('edSubtitle').value,
        body: body.innerHTML,
        at: Date.now()
      }));
      lastSaved = Date.now();
      setStatus('Draft saved · ' + new Date(lastSaved).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}));
    } catch(err){
      setStatus('Draft save failed — storage full?');
    }
  }
  body.addEventListener('input', function(){
    setStatus('Saving draft…');
    clearTimeout(timer);
    timer = setTimeout(persistDraft, 1200);
  });
  ['edTitle','edTag','edAuthor','edSubtitle'].forEach(function(id){
    var el = document.getElementById(id);
    if(el) el.addEventListener('input', function(){ clearTimeout(timer); timer = setTimeout(persistDraft, 1200); });
  });

  /* Offer recovery when opening the editor with a fresher draft than the post */
  var origOpen = window.openEditor, origEdit = window.editPost;
  function maybeRecover(id){
    try {
      var raw = localStorage.getItem('nct_draft_' + (id!=null ? id : 'new'));
      if(!raw) return;
      var d = JSON.parse(raw);
      if(!d || !d.at) return;
      var t = document.getElementById('edTitle').value;
      var b = body.innerHTML;
      var differs = (d.body && d.body!==b) || (d.title && d.title!==t);
      if(!differs) return;
      if(confirm('A saved draft from ' + new Date(d.at).toLocaleString() + ' exists for this article. Restore it?')){
        document.getElementById('edTitle').value = d.title||'';
        document.getElementById('edTag').value = d.tag||'';
        document.getElementById('edAuthor').value = d.author||'';
        document.getElementById('edSubtitle').value = d.subtitle||'';
        body.innerHTML = d.body||'';
        if(typeof rewireEditorImgs==='function') rewireEditorImgs();
        toast('Draft restored');
      }
    } catch(e){}
  }
  if(origOpen) window.openEditor = function(){ origOpen.apply(this, arguments); setTimeout(function(){ maybeRecover(null); }, 120); };
  if(origEdit) window.editPost = function(id){ var r = origEdit.apply(this, arguments); setTimeout(function(){ maybeRecover(id); }, 180); return r; };

  /* Clearing a published post removes its draft */
  var origPublish = window.publishPost;
  if(origPublish) window.publishPost = async function(){
    var r = await origPublish.apply(this, arguments);
    try { localStorage.removeItem(draftKey()); } catch(e){}
    setStatus('');
    return r;
  };
})();

/* ── Toolbar additions: strikethrough, link, table, indent/outdent ── */
window.edStrike = function(){
  document.getElementById('edBody').focus();
  document.execCommand('strikeThrough', false, null);
};
window.edLink = function(){
  var url = prompt('Link URL (https://…):');
  if(!url) return;
  url = url.trim();
  if(!/^(https?:|mailto:|#|\/)/i.test(url)){ toast('Links must start with https://, mailto:, # or /'); return; }
  document.getElementById('edBody').focus();
  document.execCommand('createLink', false, url);
};
window.edTable = function(){
  var rows = parseInt(prompt('Rows:', '3'), 10);
  var cols = parseInt(prompt('Columns:', '3'), 10);
  if(!(rows>=1 && rows<=20)) rows = 3;
  if(!(cols>=1 && cols<=8)) cols = 3;
  var html = '<table><tbody>';
  for(var r=0;r<rows;r++){
    html += '<tr>';
    for(var c=0;c<cols;c++) html += '<td>'+(r===0 && cols>1 ? '' : '')+'</td>';
    html += '</tr>';
  }
  html += '</tbody></table><p></p>';
  document.getElementById('edBody').focus();
  document.execCommand('insertHTML', false, html);
};
window.edIndent = function(dir){
  document.getElementById('edBody').focus();
  document.execCommand(dir>0 ? 'indent' : 'outdent', false, null);
};
})();
