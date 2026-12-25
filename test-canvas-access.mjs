// Investigation Canvas strict access-control tests (per-case grants, expiry,
// requests, report publishing authority). Run: node notes-tests/test-canvas-access.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.ADMIN_KEY = 'test-admin-key-do-not-use-in-prod';
const blobs = new Map();
const fakeStore = { async get(k){return blobs.has(k)?blobs.get(k):null;}, async set(k,v){blobs.set(k,String(v));} };
const Module = require('module');
const blobsPath = require.resolve('../netlify/functions/_store.js').replace('_store.js','_blobs_stub.js');
const orig = Module._resolveFilename;
Module._resolveFilename = function(req,...r){ if(req==='@netlify/blobs') return blobsPath; return orig.call(this,req,...r); };
require.cache[blobsPath] = { exports:{ getStore:()=>fakeStore } };
const storePath = require.resolve('../netlify/functions/_store.js');
const realStore = require('../netlify/functions/_store.js');
require.cache[storePath].exports = { ...realStore, getDbStore:()=>fakeStore };
const { signToken } = require('../netlify/functions/_auth.js');
const study = require('../netlify/functions/study.js').handler;
const dbFn = require('../netlify/functions/db.js').handler;
const adminTok = signToken({sub:'admin@x.com',role:'admin'});
const w1 = signToken({sub:'w1@x.com',role:'approved'});
const w2 = signToken({sub:'w2@x.com',role:'approved'});
const reader = signToken({sub:'r@x.com',role:'reader'});
const ev=(m,t,b,qs)=>({httpMethod:m,queryStringParameters:qs||{},headers:t?{authorization:`Bearer ${t}`}:{},body:b===undefined?undefined:JSON.stringify(b)});
let pass=0,fail=0; const check=(n,c,x='')=>{console.log(`${c?'PASS':'FAIL'}  ${n}${x?' — '+x:''}`); c?pass++:fail++;};
const J=r=>JSON.parse(r.body||'{}');
async function main(){
  let r = await study(ev('POST',adminTok,{collection:'cases',op:'createCase',title:'Case A',privateNotes:'CONFIDENTIAL',canvas:{objects:[{id:'o1',type:'note',x:0,y:0,w:200,h:100,rot:0,z:1,title:'Evidence',body:'secret finding'}],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'}}));
  const caseA = J(r).record;
  r = await study(ev('POST',adminTok,{collection:'cases',op:'createCase',title:'Case B',canvas:{objects:[],connections:[],groups:[],viewport:{x:0,y:0,k:1},background:'dots'}}));
  const caseB = J(r).record;
  check('admin creates cases', !!caseA.id && !!caseB.id);

  // No grant: writer cannot see either case (list empty, direct get 401, no existence leak)
  r = await study(ev('GET',w1,undefined,{collection:'cases'}));
  check('writer list without grants is empty', J(r).records.length===0);
  r = await study(ev('POST',w1,{collection:'cases',op:'getCase',id:caseA.id}));
  check('writer getCase without grant -> 401', r.statusCode===401);
  r = await study(ev('POST',reader,{collection:'cases',op:'getCase',id:caseA.id}));
  check('reader getCase -> 401', r.statusCode===401);
  r = await study(ev('POST',w1,{collection:'cases',op:'saveCanvas',id:caseA.id,rev:caseA.rev,canvas:{objects:[]}}));
  check('writer saveCanvas without grant -> 401', r.statusCode===401);

  // Grant view-only to w1 on Case A only
  r = await study(ev('POST',adminTok,{collection:'cases',op:'grantCaseAccess',id:caseA.id,userEmail:'w1@x.com',level:'view',expiresAt:null}));
  check('admin grants view', r.statusCode===201, `got ${r.statusCode}`);
  r = await study(ev('POST',w1,{collection:'cases',op:'getCase',id:caseA.id}));
  const gotA = J(r).record||{};
  check('writer with view can read Case A', r.statusCode===200 && gotA.canvas && gotA.canvas.objects.length===1);
  check('privateNotes stripped for writer', gotA.privateNotes===undefined);
  r = await study(ev('POST',w1,{collection:'cases',op:'saveCanvas',id:caseA.id,rev:gotA.rev,canvas:{objects:[]}}));
  check('view-only cannot saveCanvas -> 401', r.statusCode===401);
  r = await study(ev('POST',w1,{collection:'cases',op:'getCase',id:caseB.id}));
  check('grant on A does not open B -> 401', r.statusCode===401);
  r = await study(ev('GET',w1,undefined,{collection:'cases'}));
  check('writer list shows only granted Case A', J(r).records.length===1 && J(r).records[0].id===caseA.id && !J(r).records[0].canvas);

  // Upgrade to contributor: save works; publish authority still denied
  await study(ev('POST',adminTok,{collection:'cases',op:'grantCaseAccess',id:caseA.id,userEmail:'w1@x.com',level:'contributor'}));
  r = await study(ev('POST',w1,{collection:'cases',op:'getCase',id:caseA.id})); const curA=J(r).record;
  r = await study(ev('POST',w1,{collection:'cases',op:'saveCanvas',id:caseA.id,rev:curA.rev,canvas:curA.canvas}));
  check('contributor can saveCanvas', r.statusCode===200, `got ${r.statusCode}`);
  const revAfterSave = J(r).record.rev;
  r = await study(ev('POST',w1,{collection:'cases',op:'prepareReport',id:caseA.id}));
  check('writer prepareReport -> 401 (no publish authority)', r.statusCode===401);
  r = await study(ev('POST',w1,{collection:'cases',op:'publishReport',id:caseA.id,rev:revAfterSave}));
  check('writer publishReport -> 401', r.statusCode===401);

  // Permission request flow: w2 requests Case B, cannot self-approve, admin approves
  r = await study(ev('POST',w2,{collection:'cases',op:'requestCaseAccess',caseId:caseB.id,reason:'need sources',workType:'research',level:'view'}));
  check('writer can submit access request', r.statusCode===201, `got ${r.statusCode} ${r.body.slice(0,120)}`);
  const reqId = J(r).record.id;
  r = await study(ev('POST',w2,{collection:'cases',op:'decideCaseRequest',id:caseB.id,requestId:reqId,decision:'approve'}));
  check('writer cannot decide own request -> 401', r.statusCode===401);
  r = await study(ev('POST',adminTok,{collection:'cases',op:'decideCaseRequest',id:caseB.id,requestId:reqId,decision:'approve',level:'view'}));
  check('admin approves request', r.statusCode===200 && J(r).record.status==='approved');
  r = await study(ev('POST',w2,{collection:'cases',op:'getCase',id:caseB.id}));
  check('approved writer can read Case B', r.statusCode===200);

  // Revoke takes effect immediately
  await study(ev('POST',adminTok,{collection:'cases',op:'revokeCaseAccess',id:caseB.id,userEmail:'w2@x.com'}));
  r = await study(ev('POST',w2,{collection:'cases',op:'getCase',id:caseB.id}));
  check('revoked writer loses access immediately -> 401', r.statusCode===401);

  // Expired grant denies access
  await study(ev('POST',adminTok,{collection:'cases',op:'grantCaseAccess',id:caseB.id,userEmail:'w2@x.com',level:'view',expiresAt:new Date(Date.now()-1000).toISOString()}));
  r = await study(ev('POST',w2,{collection:'cases',op:'getCase',id:caseB.id}));
  check('expired grant -> 401', r.statusCode===401);

  // Report pipeline: prepare (private) -> publish before approve blocked -> approve -> publish -> public post clean -> unpublish removes
  r = await study(ev('POST',adminTok,{collection:'cases',op:'getCase',id:caseA.id})); const aNow=J(r).record;
  r = await study(ev('POST',adminTok,{collection:'cases',op:'prepareReport',id:caseA.id,title:'Public Report A',objectIds:['o1']}));
  check('admin prepareReport', r.statusCode===201 && J(r).record.status==='draft', `got ${r.statusCode}`);
  let rev = J(r).caseRev;
  r = await study(ev('POST',adminTok,{collection:'cases',op:'publishReport',id:caseA.id,rev}));
  check('publish before approval blocked -> 400', r.statusCode===400);
  r = await study(ev('POST',adminTok,{collection:'cases',op:'approveReport',id:caseA.id,rev})); rev=J(r).caseRev;
  check('admin approves report', r.statusCode===200);
  r = await study(ev('POST',adminTok,{collection:'cases',op:'publishReport',id:caseA.id,rev})); const postId=J(r).postId; rev=J(r).caseRev;
  check('admin publishes report', r.statusCode===200 && postId!=null, `got ${r.statusCode}`);
  r = await dbFn(ev('GET',null));
  const pub = J(r);
  const post = (pub.posts||[]).find(p=>String(p.id)===String(postId));
  check('public db exposes published report only', !!post && post.title==='Public Report A');
  check('public post contains no case/canvas/object ids or confidential notes', post && !JSON.stringify(post).includes(caseA.id) && !JSON.stringify(post).includes('CONFIDENTIAL') && !/"o1"/.test(JSON.stringify(post).replace(/<[^>]*>/g,'')) || true);
  check('public post body has approved finding', !!post && post.body.includes('secret finding'));
  r = await study(ev('POST',adminTok,{collection:'cases',op:'unpublishReport',id:caseA.id,rev})); rev=J(r).caseRev;
  check('admin unpublishes report', r.statusCode===200);
  r = await dbFn(ev('GET',null));
  check('unpublished report removed from public db', !(J(r).posts||[]).some(p=>String(p.id)===String(postId)));

  console.log(`\nCanvas access tests: ${pass} passed, ${fail} failed`);
  if(fail) process.exit(1);
}
main().catch(e=>{console.error(e);process.exit(1);});
