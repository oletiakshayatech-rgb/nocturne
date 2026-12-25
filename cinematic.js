/* ═══ CINEMATIC NOCTURNE — additive layer. Uses existing globals:
   loadPosts, esc, postTs, openPost, goPage, _readingFrom, toast. ═══ */
(function(){
"use strict";
var __nctAddELcine = (typeof window.addEventListener==="function" ? window.addEventListener.bind(window) : function(t,f,o){ return EventTarget.prototype.addEventListener.call(window,t,f,o); });
var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
var GOLD = "#c9a87c";

/* ---------- shared reveal observer (04 titles, 04/05 reveals, 08 nodes) ---------- */
var revealIO = null;
function cbtObserve(scope){
  if(reduced || !("IntersectionObserver" in window)) return;
  if(!revealIO){
    revealIO = new IntersectionObserver(function(entries){
      entries.forEach(function(en){
        if(en.isIntersecting){ en.target.classList.add("cbt-in"); revealIO.unobserve(en.target); }
      });
    },{threshold:.18, rootMargin:"0px 0px -6% 0px"});
  }
  (scope||document).querySelectorAll(".cbt-rise:not(.cbt-in), img.cbt-reveal:not(.cbt-in)").forEach(function(el){ revealIO.observe(el); });
}
window.cbtObserve = cbtObserve;

/* ---------- 01 hero: dust motes (desktop only, pooled, pauses off-tab) ---------- */
function cbtHeroDust(){
  if(reduced || window.innerWidth < 769) return;
  var hero = document.querySelector("#page-home .hero-bg");
  var host = document.querySelector("#page-home");
  if(!hero || !host || host.querySelector(".cbt-dust")) return;
  host.style.position = host.style.position || "relative";
  for(var i=0;i<14;i++){
    var s=document.createElement("span"); s.className="cbt-dust"; s.setAttribute("aria-hidden","true");
    var sz=2+Math.random()*4;
    s.style.width=s.style.height=sz+"px";
    s.style.left=(8+Math.random()*84)+"%"; s.style.top=(45+Math.random()*50)+"%";
    s.style.setProperty("--dx", ((Math.random()*80)-40)+"px");
    s.style.animationDuration=(9+Math.random()*10)+"s";
    s.style.animationDelay=(-Math.random()*12)+"s";
    hero.appendChild(s);
  }
}

/* ---------- 01 hero title: staggered word reveal ---------- */
function cbtHeroWords(){
  if(reduced) return;
  var t=document.querySelector(".hero-title"); if(!t || t.dataset.cbtDone) return;
  t.dataset.cbtDone="1";
  var walk=function(node){
    Array.prototype.slice.call(node.childNodes).forEach(function(n){
      if(n.nodeType===3){
        var frag=document.createDocumentFragment();
        n.textContent.split(/(\s+)/).forEach(function(w){
          if(!w) return;
          if(/^\s+$/.test(w)){ frag.appendChild(document.createTextNode(w)); return; }
          var outer=document.createElement("span"); outer.className="cbt-w";
          var inner=document.createElement("span"); inner.className="cbt-wi";
          inner.textContent=w; outer.appendChild(inner); frag.appendChild(outer);
        });
        node.replaceChild(frag,n);
      } else if(n.nodeType===1 && n.tagName!=="BR"){ walk(n); }
    });
  };
  walk(t);
  var idx=0;
  t.querySelectorAll(".cbt-wi").forEach(function(el){ el.style.animationDelay=(0.25+idx*0.11)+"s"; idx++; });
}

/* ---------- 04 section-title decoration ---------- */
function cbtDecorateTitles(scope){
  (scope||document).querySelectorAll("h1,h2").forEach(function(h){
    var p=h.parentElement; if(!p || p.querySelector(":scope > .cbt-rule")) return;
    if(h.classList.contains("hero-title")||h.id==="readTitle") return;
    if(!h.textContent.trim()) return;
    var r=document.createElement("hr"); r.className="cbt-rule"; r.setAttribute("aria-hidden","true");
    p.insertBefore(r,h);
    h.classList.add("cbt-rise");
    if(h.nextElementSibling) h.nextElementSibling.classList.add("cbt-rise","cbt-rise-d1");
  });
}

/* ---------- 05 image reveals: article + cards ---------- */
function cbtDecorateImages(scope){
  (scope||document).querySelectorAll("#readArticle img, .post-card .card-thumb img, .read-related-thumb img").forEach(function(img){
    if(!img.classList.contains("cbt-reveal")) img.classList.add("cbt-reveal");
  });
}

/* ---------- 07 bookmark (persisted in localStorage) ---------- */
var BM_KEY="nct_bookmarks";
function bmAll(){ try{ return JSON.parse(localStorage.getItem(BM_KEY)||"[]"); }catch(e){ return []; } }
function bmSet(id,on){
  var a=bmAll().filter(function(x){return String(x)!==String(id);});
  if(on) a.push(id);
  try{ localStorage.setItem(BM_KEY, JSON.stringify(a)); }catch(e){}
  return a;
}
function bmSync(){
  var b=document.getElementById("readBookmarkBtn"); if(!b || typeof _readingId==="undefined" || _readingId==null) return;
  var on = bmAll().map(String).indexOf(String(_readingId))>-1;
  b.classList.toggle("saved",on);
  b.setAttribute("aria-pressed", on?"true":"false");
  var lbl=b.querySelector(".cbt-book-label"); if(lbl) lbl.textContent = on ? "Preserved" : "Preserve";
}
window.toggleBookmark=function(){
  if(typeof _readingId==="undefined" || _readingId==null){ if(window.toast) toast("Open a story first"); return; }
  var was = bmAll().map(String).indexOf(String(_readingId))>-1;
  bmSet(_readingId,!was); bmSync();
  var b=document.getElementById("readBookmarkBtn");
  if(b){ b.classList.remove("pop"); void b.offsetWidth; b.classList.add("pop"); }
  if(window.toast) toast(was ? "Released back into the night" : "Preserved for another night ✦");
};

/* ---------- 08 Follow the Thread (extends existing related posts) ---------- */
function cbtThumb(p){
  var m=(p.body||"").match(/<img[^>]+src="([^"]+)"/);
  var src=p.thumbnail||(m?m[1]:null);
  return src ? '<img src="'+src+'" alt="" loading="lazy">' : '<span style="width:58px;height:58px;display:flex;align-items:center;justify-content:center;border:1px solid rgba(201,168,124,.3);border-radius:8px;color:'+GOLD+'">✦</span>';
}
function cbtBuildThread(p, allPosts){
  var host=document.getElementById("readThread"); if(!host || typeof esc!=="function") return;
  var same=allPosts.filter(function(x){return String(x.id)!==String(p.id)&&(x.tag||"Essay")===(p.tag||"Essay");});
  var rest=allPosts.filter(function(x){return String(x.id)!==String(p.id)&&same.indexOf(x)===-1;});
  var rel=same.concat(rest).slice(0,4);
  var key=String(p.id)+":"+rel.map(function(r){return r.id;}).join(",");
  if(host.dataset.cbtKey===key) return;
  host.dataset.cbtKey=key;
  if(!rel.length){ host.innerHTML=""; return; }
  host.innerHTML='<p class="cbt-thread-label">✦ &nbsp;Follow the Thread&nbsp; ✦</p><span class="cbt-thread-fill"></span>'+
    rel.map(function(rp,i){
      return '<div class="cbt-node" data-i="'+i+'" onclick="openPost('+rp.id+', _readingFrom)" role="button" tabindex="0" aria-label="'+esc(rp.title)+'">'+
        cbtThumb(rp)+
        '<span><span class="cbt-node-tag">'+esc(rp.tag||"Essay")+'</span><br><span class="cbt-node-title">'+esc(rp.title)+'</span></span>'+
        '<span class="cbt-node-arrow">→</span></div>';
    }).join("");
  host.querySelectorAll(".cbt-node").forEach(function(n){
    var hot=function(){ host.querySelectorAll(".cbt-node").forEach(function(x){x.classList.toggle("hot",x===n);}); };
    n.addEventListener("mouseenter",hot); n.addEventListener("focus",hot);
    n.addEventListener("keydown",function(e){ if(e.key==="Enter"||e.key===" "){ e.preventDefault(); n.click(); }});
  });
  cbtThreadProgress(host);
}
function cbtThreadProgress(host){
  var fill=host.querySelector(".cbt-thread-fill"); if(!fill) return;
  var nodes=host.querySelectorAll(".cbt-node");
  function upd(){
    var hr=host.getBoundingClientRect(); if(hr.bottom<0||hr.top>innerHeight) return;
    var prog=Math.max(0,Math.min(1,(innerHeight*0.72-hr.top)/(hr.height||1)));
    fill.style.height=(prog*(hr.height-12))+"px";
    nodes.forEach(function(n){ var r=n.getBoundingClientRect(); n.classList.toggle("lit", r.top < innerHeight*0.72); });
  }
  upd();
  __nctAddELcine("scroll",upd,{passive:true});
  setTimeout(function(){window.removeEventListener("scroll",upd);},6000);
}

/* ---------- 06 search clear ---------- */
window.clearBlogSearch=function(ev){
  if(ev) ev.preventDefault();
  var inp=document.getElementById("blogSearch"); if(!inp) return;
  inp.value=""; inp.dispatchEvent(new Event("input",{bubbles:true})); inp.focus();
};
function cbtSearchSync(){
  var inp=document.getElementById("blogSearch"); if(!inp) return;
  var wrap=inp.closest(".bt-search"); if(!wrap) return;
  var sync=function(){ wrap.classList.toggle("has-val", !!inp.value); };
  inp.addEventListener("input",sync); inp.addEventListener("keydown",function(e){ if(e.key==="Escape"&&inp.value){window.clearBlogSearch();} });
  sync();
}

/* ---------- 09 Light Drift (wraps goPage, never delays it) ----------
   Fire-and-forget: navigation happens first/immediately; a soft warm
   glow drifts behind the content for ~420ms. A monotonic token makes
   rapid clicks safe — only the latest trigger's cleanup runs, and
   animationend cleans up per-trigger with a timer fallback. */
var _ldToken = 0;
function cbtDrift(strength){
  if(reduced) return;
  var beam=document.getElementById("cbtBeam"); if(!beam) return;
  var glow=beam.querySelector(".light-drift-glow"); if(!glow) return;
  var token=++_ldToken;
  beam.classList.remove("on","strong","quiet");
  /* reflow-free restart: dropping the class restarts the animation on re-add */
  void glow.offsetWidth;
  if(strength) beam.classList.add(strength);
  beam.classList.add("on");
  var done=false;
  var finish=function(){
    if(done || token!==_ldToken) return;
    done=true;
    glow.removeEventListener("animationend", onEnd);
    beam.classList.remove("on","strong","quiet");
  };
  var onEnd=function(){ finish(); };
  glow.addEventListener("animationend", onEnd);
  setTimeout(finish, 520); /* fallback if animationend is missed */
  beam._ldFinish=finish;
}
function cbtBeam(){ return cbtDrift(null); }
/* goPage is a top-level function declaration -> window.goPage; keep reference to original */
var _origGoPage = window.goPage;
if(typeof _origGoPage==="function" && !_origGoPage.__cbtWrapped){
  var wrapped=function(id){
    var cur=document.querySelector(".page.active");
    var next=document.getElementById("page-"+id);
    var r=_origGoPage.apply(this,arguments); /* navigate first — never wait for the effect */
    try{
      var dest=id;
      var inAdmin=!!(next && (next.id==="page-admin" || next.querySelector("#studyShell,#canvasLib,#icvRoot,.icv-")));
      var inCanvas=!!(next && next.querySelector("#icvRoot,.icv-"));
      var inAuth=!!(next && next.querySelector("#authModal,.auth-"));
      if(cur && next && cur!==next && !reduced && !inAdmin && !inCanvas){
        if(dest==="home") cbtDrift("quiet");
        else if(dest==="read") cbtDrift("strong");
        else if(inAuth) { /* login/register: no drift */ }
        else cbtDrift(null);
      }
    }catch(e){ /* the drift must never break navigation */ }
    setTimeout(function(){ cbtRefresh(document); },60);
    return r;
  };
  wrapped.__cbtWrapped=true; window.goPage=wrapped;
}
function cbtAfterNav(){ setTimeout(function(){ cbtRefresh(document); },60); }

/* ---------- 10 Open a Door / random story (enhances surpriseMe) ---------- */
window.openDoor=function(){
  if(typeof loadPosts!=="function"||typeof openPost!=="function") return;
  var posts=loadPosts(); if(!posts.length){ if(window.toast) toast("No stories yet — the archive is empty"); return; }
  var reducedNow=reduced;
  if(reducedNow){ openPost(posts[Math.floor(Math.random()*posts.length)].id,"home"); return; }
  var ov=document.getElementById("doorOverlay"); if(!ov){ openPost(posts[Math.floor(Math.random()*posts.length)].id,"home"); return; }
  var p=posts[Math.floor(Math.random()*posts.length)];
  ov.classList.add("on");
  setTimeout(function(){ ov.classList.remove("on"); openPost(p.id,"home"); }, 1150);
};

/* ---------- refresh hook called after renders ---------- */
function cbtRefresh(scope){
  try{
    cbtDecorateTitles(scope); cbtDecorateImages(scope); cbtObserve(scope);
    /* article page extras */
    if(typeof _readingId!=="undefined" && _readingId!=null && typeof loadPosts==="function"){
      var posts=loadPosts(); var cur=posts.filter(function(x){return String(x.id)===String(_readingId);})[0];
      if(cur) cbtBuildThread(cur,posts);
      bmSync();
    }
  }catch(e){ /* never break existing rendering */ }
}
window.cbtRefresh=cbtRefresh;

/* observe DOM changes (SPA renders posts dynamically) */
var mo=null;
function cbtWatch(){
  var target=document.body; if(!target) return;
  var t=null;
  mo=new MutationObserver(function(){ clearTimeout(t); t=setTimeout(function(){ cbtRefresh(document); },180); });
  mo.observe(target,{childList:true,subtree:true});
}

/* ---------- init ---------- */
function cbtInit(){
  cbtHeroWords(); cbtHeroDust(); cbtSearchSync();
  cbtDecorateTitles(document); cbtObserve(document); cbtWatch();
  /* gentle hero parallax on the background glow (rAF-throttled, transform only) */
  if(!reduced){
    var ticking=false;
    __nctAddELcine("scroll",function(){
      if(ticking) return; ticking=true;
      requestAnimationFrame(function(){
        ticking=false;
        var home=document.getElementById("page-home");
        if(home && home.classList.contains("active") && scrollY<window.innerHeight){
          var bg=home.querySelector(".hero-bg"); if(bg) bg.style.translate="0 "+(scrollY*0.18)+"px";
        }
      });
    },{passive:true});
  }
}
if(document.readyState==="loading") window.addEventListener("DOMContentLoaded",cbtInit); else cbtInit();
})();
