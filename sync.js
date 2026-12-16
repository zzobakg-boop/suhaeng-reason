/* 기기 사이 이어서 하기 (12/4) — 서버 없이 파일로 주고받아도 꼬이지 않게 합치는 부분.
   화면 코드와 떨어진 순수 함수만 둔다(브라우저·node 시험 둘 다에서 쓴다).

   생각:
   - 학생마다 "서명 칸" 하나(서명 그림·서명 때 점수·옮김 기록)를 한 덩어리로 본다.
   - 교사 설정은 칸마다(제목·항목·명단과 점수·이유 자료…) 한 덩어리로 본다.
   - 덩어리가 바뀌면 저장할 때 판(버전) 표를 새로 붙인다: at = 하이브리드 시계(기기 시각+순번+기기 id),
     hist = 이 판이 이어받은 옛 판들의 at.
   - 합칠 때: 받은 판이 내 판의 조상이면 그대로, 내 판이 받은 판의 조상이면 받은 것으로,
     둘 다 아니면 두 기기가 따로 고친 것(충돌) → 더 나중 것을 쓰고 진 쪽은 S.conflicts에 남긴다.
   - 서명을 지운 것도 빈 판(h='')으로 남겨 다른 기기에 전해진다.
   - 확인 기록(이유 본 시각·서명 시각·질문)은 모두 모은다(합집합). */
(function(root){
'use strict';
const GROUPS=['title','adj','items','students','cols','reason','map','pin','skipText'];
const GROUP_NAME={title:'일람표 이름',adj:'비고란 위치',items:'평가 항목과 만점',students:'학생 명단과 점수',cols:'비고란 칸',reason:'이유 자료',map:'이유 자료 칸 맞추기',pin:'교사 비밀번호',skipText:'서명 안 한 학생 글자'};
const HIST_MAX=1000;
/* 설정 칸에 처음 붙이는 판은 기기와 시각에 매이지 않는 '처음 판'으로 한다. 같은 PDF를 두 기기에서 따로 올려도
   손대지 않은 기본값은 같은 처음 판이 되고, 어느 쪽이든 고친 판이 그것을 이어받은 판으로 이긴다(12/4 검토 1번). */
const initAt=h=>'000000000000000.00000.init-'+h;

/* 빠른 글자 지문(cyrb53) — 같은지 보는 데만 쓴다(보안용 아님) */
function fp(str){
  let h1=0xdeadbeef,h2=0x41c6ce57;
  for(let i=0;i<str.length;i++){const ch=str.charCodeAt(i);h1=Math.imul(h1^ch,2654435761);h2=Math.imul(h2^ch,1597334677);}
  h1=Math.imul(h1^(h1>>>16),2246822507)^Math.imul(h2^(h2>>>13),3266489909);
  h2=Math.imul(h2^(h2>>>16),2246822507)^Math.imul(h1^(h1>>>13),3266489909);
  return (h2>>>0).toString(36)+(h1>>>0).toString(36)+':'+str.length.toString(36);
}
const J=v=>JSON.stringify(v===undefined?null:v);
const clone=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));

/* 하이브리드 시계: 기기 시각이 틀려도, 받은 파일보다 뒤에 고친 것은 늘 더 큰 값이 되게 */
function makeClock(dev,store,nowFn){
  // store: {get():{t,c}|null, set({t,c})}
  nowFn=nowFn||(()=>Date.now());
  const enc=(t,c)=>String(t).padStart(15,'0')+'.'+String(c).padStart(5,'0')+'.'+dev;
  return{
    dev,
    now(){const last=store.get()||{t:0,c:0};const w=nowFn();let t,c;
      if(w>last.t){t=w;c=0;}else{t=last.t;c=last.c+1;}
      store.set({t,c});return enc(t,c);},
    observe(at){if(!at)return;const [ts,cs]=String(at).split('.');const t=+ts,c=+cs;const last=store.get()||{t:0,c:0};
      if(t>last.t||(t===last.t&&c>last.c))store.set({t,c});}
  };
}
const isInit=at=>/^0{15}\.0{5}\.init-/.test(String(at||''));
const devOf=at=>isInit(at)?'':at?String(at).split('.').slice(2).join('.'):'';
const timeOf=at=>at?+String(at).split('.')[0]:0;

/* 한 학생의 서명 칸 */
function sigVal(S,id){
  const img=(S.sigs||{})[id];
  if(!img)return null;
  const L=(S.log||{})[id];
  return{img,snap:(S.snap||{})[id]??null,carried:(L&&L.carried)||null};
}
const sigH=v=>v?fp(v.img)+'|'+fp(J(v.snap))+'|'+fp(J(v.carried)):'';
function setSig(S,id,v){
  S.sigs=S.sigs||{};S.snap=S.snap||{};S.log=S.log||{};
  if(v){S.sigs[id]=v.img;if(v.snap!=null)S.snap[id]=clone(v.snap);else delete S.snap[id];
    const L=S.log[id]=S.log[id]||{views:[],signs:[],asks:[]};if(v.carried)L.carried=clone(v.carried);else delete L.carried;}
  else{delete S.sigs[id];delete S.snap[id];const L=S.log[id];if(L)delete L.carried;}
}
const grpH=(S,g)=>fp(J(S[g]));

function ensureVer(S){S.ver=S.ver||{};S.ver.sig=S.ver.sig||{};S.ver.g=S.ver.g||{};return S.ver;}
function bump(old,h,at){return{at,h,hist:old?[...(old.hist||[]),old.at].slice(-HIST_MAX):[]};}

/* 저장하기 직전에 부른다: 바뀐 덩어리에 새 판 표를 붙인다. 붙인 수를 돌려준다. */
function stamp(S,clock){
  // 판 표가 아예 없던 세션은 이 기능 전부터 쓰던 것이라 고친 값일 수 있다 → 처음 판이 아니라 진짜 판으로 붙인다.
  // 새로 올린 세션은 화면 쪽이 ver:{sig:{},g:{}}를 미리 넣어 두므로 처음 판을 받는다.
  const legacy=!S.ver;
  const V=ensureVer(S);let n=0;
  const ids=new Set([...Object.keys(S.sigs||{}),...Object.keys(V.sig)]);
  for(const id of ids){
    const h=sigH(sigVal(S,id));const old=V.sig[id];
    if(!old&&!h)continue;               // 한 번도 서명한 적 없는 칸
    if(old&&old.h===h)continue;
    V.sig[id]=bump(old,h,clock.now());n++;
  }
  for(const g of GROUPS){
    const h=grpH(S,g);const old=V.g[g];
    if(old&&old.h===h)continue;
    V.g[g]=old||legacy?bump(old,h,clock.now()):{at:initAt(h),h,hist:[]};n++;
  }
  return n;
}

/* 두 판의 관계: 'same' | 'mine'(내 것이 더 새 판) | 'theirs' | 'both'(따로 고침) */
function relate(L,R){
  if(!R)return'mine';
  if(!L)return'theirs';
  if(L.at===R.at)return'same';
  if((L.hist||[]).includes(R.at))return'mine';
  if((R.hist||[]).includes(L.at))return'theirs';
  // 손대지 않은 처음 판은 고친 판에 늘 진다(옛 세션·따로 올린 세션)
  const li=isInit(L.at),ri=isInit(R.at);
  if(ri&&!li)return'mine';
  if(li&&!ri)return'theirs';
  return'both';
}
const unionHist=(...hs)=>{const s=[...new Set(hs.flat().filter(Boolean))];s.sort();return s.slice(-HIST_MAX);};

function mergeLog(L,R){
  const out={views:[],signs:[],asks:[]};
  for(const k of ['views','signs']){out[k]=[...new Set([...(L&&L[k]||[]),...(R&&R[k]||[])])].sort((a,b)=>a-b);}
  const seen=new Map();
  for(const a of [...(L&&L.asks||[]),...(R&&R.asks||[])]){const key=a.at+'|'+(a.text||'');if(!seen.has(key))seen.set(key,a);}
  out.asks=[...seen.values()].sort((a,b)=>a.at-b.at);
  // 옮긴 포트폴리오 서명 뒤 서술 점수 '확인했어요' 시각(12/17). 있을 때만 둔다.
  const oks=[...new Set([...(L&&L.oks||[]),...(R&&R.oks||[])])].sort((a,b)=>a-b);if(oks.length)out.oks=oks;
  return out;
}

/* L(이 기기 상태)에 R(받은 상태)을 합친다. L을 고친다. 무엇이 바뀌었는지 돌려준다.
   L·R 모두 stamp가 끝난 상태여야 한다. */
function merge(L,R,clock,opts){
  opts=opts||{};
  const VL=ensureVer(L),VR=ensureVer(R);
  const rep={added:[],replaced:[],removed:[],conflicts:[],groups:[],groupConflicts:[],logs:0,changed:false};
  const now=opts.now||Date.now();
  // 1) 교사 설정
  for(const g of GROUPS){
    const a=VL.g[g],b=VR.g[g];const rel=relate(a,b);
    if(rel==='theirs'){L[g]=clone(R[g]);VL.g[g]=clone(b);rep.groups.push(g);rep.changed=true;}
    else if(rel==='both'){
      if(a.h===b.h){VL.g[g]={at:a.at>b.at?a.at:b.at,h:a.h,hist:unionHist(a.hist,b.hist,[a.at,b.at])};continue;}
      const theirsWin=b.at>a.at;
      const lose=theirsWin?{at:a.at,val:clone(L[g])}:{at:b.at,val:clone(R[g])};
      if(theirsWin)L[g]=clone(R[g]);
      const win=theirsWin?b:a;
      VL.g[g]={at:win.at,h:win.h,hist:unionHist(a.hist,b.hist,[lose.at])};
      rep.groupConflicts.push(g);rep.changed=true;
      L.conflicts=L.conflicts||[];
      L.conflicts.push({id:'c'+now.toString(36)+L.conflicts.length,kind:'g',key:g,found:now,winAt:win.at,theirsWin,lose});
    }
  }
  // 2) 학생 서명 칸
  const ids=new Set([...Object.keys(VL.sig),...Object.keys(VR.sig)]);
  for(const id of ids){
    const a=VL.sig[id],b=VR.sig[id];const rel=relate(a,b);
    if(rel==='same'||rel==='mine')continue;
    const lv=sigVal(L,id),rv=sigVal(R,id);
    if(rel==='theirs'){
      setSig(L,id,rv);VL.sig[id]=clone(b);rep.changed=true;
      if(!lv&&rv)rep.added.push(id);else if(lv&&!rv)rep.removed.push(id);else if(lv&&rv)rep.replaced.push(id);
      continue;
    }
    // 따로 고침
    if(a.h===b.h){VL.sig[id]={at:a.at>b.at?a.at:b.at,h:a.h,hist:unionHist(a.hist,b.hist,[a.at,b.at])};continue;}
    const theirsWin=b.at>a.at;
    const win=theirsWin?b:a, loseAt=theirsWin?a.at:b.at, loseVal=theirsWin?lv:rv;
    if(theirsWin)setSig(L,id,rv);
    VL.sig[id]={at:win.at,h:win.h,hist:unionHist(a.hist,b.hist,[loseAt])};
    rep.conflicts.push(id);rep.changed=true;
    L.conflicts=L.conflicts||[];
    L.conflicts.push({id:'c'+now.toString(36)+L.conflicts.length,kind:'sig',key:id,found:now,winAt:win.at,theirsWin,lose:{at:loseAt,val:clone(loseVal)}});
  }
  // 3) 확인 기록(합집합)
  L.log=L.log||{};
  for(const id of Object.keys(R.log||{})){
    const before=J(L.log[id]&&{views:L.log[id].views,signs:L.log[id].signs,asks:L.log[id].asks,oks:L.log[id].oks});
    const m=mergeLog(L.log[id],R.log[id]);
    const carried=L.log[id]&&L.log[id].carried;
    L.log[id]=m;if(carried)m.carried=carried;
    if(J({views:m.views,signs:m.signs,asks:m.asks,oks:m.oks})!==before){rep.logs++;rep.changed=true;}
  }
  // 4) 옮김 기록·기기 이름
  const cl=new Map();for(const x of [...(L.carryLog||[]),...(R.carryLog||[])])cl.set(J(x),x);
  if(cl.size!==(L.carryLog||[]).length){L.carryLog=[...cl.values()].sort((a,b)=>(a.at||0)-(b.at||0));}
  L.devs=Object.assign({},R.devs||{},L.devs||{});
  // 받은 판 중 가장 큰 시계를 본다(다음에 이 기기에서 고친 것이 늘 더 새 판이 되게)
  if(clock){for(const v of [...Object.values(VR.sig),...Object.values(VR.g)])clock.observe(v.at);}
  return rep;
}

/* 충돌을 '다른 쪽 것'으로 되돌린다(새 판으로 남는다) */
function takeLoser(S,c){
  if(c.kind==='sig')setSig(S,c.key,c.lose.val);
  else S[c.key]=clone(c.lose.val);
  S.conflicts=(S.conflicts||[]).filter(x=>x.id!==c.id);
}

/* ---------- 파일 (비밀번호로 잠근다: PBKDF2 → AES-GCM) ---------- */
const ITER=310000;
const b64=u8=>{let s='';const n=0x8000;for(let i=0;i<u8.length;i+=n)s+=String.fromCharCode.apply(null,u8.subarray(i,i+n));return btoa(s);};
const unb64=s=>{const t=atob(s);const u=new Uint8Array(t.length);for(let i=0;i<t.length;i++)u[i]=t.charCodeAt(i);return u;};
async function keyOf(pin,salt,iter){
  const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(String(pin)),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:iter},k,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
/* 보낼 상태(S)를 파일 글자로. head는 잠그지 않고 보이는 안내(학생 정보 없음). */
async function pack(S,pin,head){
  const body=Object.assign({},S,{bytes:b64(new Uint8Array(S.bytes))});
  delete body.conflicts;delete body.syncLog;delete body.handoff;
  const plain=new TextEncoder().encode(JSON.stringify(body));
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await keyOf(pin,salt,ITER);
  const aad=new TextEncoder().encode(JSON.stringify(head));
  const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,plain));
  return JSON.stringify({app:'suhaeng-reason',kind:'handoff',v:1,head,kdf:{alg:'PBKDF2-SHA256',iter:ITER,salt:b64(salt)},iv:b64(iv),data:b64(ct)});
}
function peek(text){
  let o;try{o=JSON.parse(text);}catch(e){return{err:'이 앱에서 보낸 이어서 하기 파일이 아닙니다.'};}
  if(!o||o.app!=='suhaeng-reason'||o.kind!=='handoff')return{err:'이 앱에서 보낸 이어서 하기 파일이 아닙니다.'};
  if(o.v!==1)return{err:'다른 판의 앱에서 만든 파일입니다. 두 기기의 앱을 모두 새 판으로 바꿔 주세요.'};
  return{file:o,head:o.head||{}};
}
async function unpack(file,pin){
  try{
    const it=file&&file.kdf&&file.kdf.iter;if(!(it>=100000&&it<=2000000))return{err:'bad'};
    const key=await keyOf(pin,unb64(file.kdf.salt),file.kdf.iter);
    const aad=new TextEncoder().encode(JSON.stringify(file.head));
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(file.iv),additionalData:aad},key,unb64(file.data));
    const S=JSON.parse(new TextDecoder().decode(plain));
    S.bytes=unb64(S.bytes).buffer;return{S};
  }catch(e){return{err:'pin'};}
}

const api={isInit,GROUPS,GROUP_NAME,fp,makeClock,devOf,timeOf,sigVal,setSig,stamp,relate,merge,mergeLog,takeLoser,pack,peek,unpack,b64,unb64};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.Sync=api;
})(typeof self!=='undefined'?self:this);
