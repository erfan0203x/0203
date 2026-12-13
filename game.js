(function(root,f){if(typeof module==='object'&&module.exports)module.exports=f();else root.Game=f()})(this,function(){
'use strict';
const HW=120,gh=(x,z)=>{const i=Math.floor(x+HW),j=Math.floor(z+HW);return Math.max(0,Math.round(3.5+3.5*Math.sin(i*.07+2*Math.cos(j*.05))+2.5*Math.sin(j*.11+i*.03)+1.2*Math.sin((i+j)*.19)))};
function createWorld(seed0){
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
let seed=seed0||1337;const rnd=()=>(seed=seed*16807%2147483647)/2147483647;
const cl=v=>Math.max(-HW+2,Math.min(HW-2,v));
// ---- data ----
const NH=[20,20,20,1,1],RS=[90,90,90,60,60]; // node: 0 tree,1 rock,2 iron ore,3 stick,4 pebble
const WP={stick:{d:5,rg:3.2,cd:.5},axe:{d:8,rg:3.2,cd:.6},pick:{d:7,rg:3.2,cd:.6},sword:{d:16,rg:3.4,cd:.45},
 bow:{d:25,rg:45,cd:.9,am:'arrow'},pistol:{d:18,rg:60,cd:.3,am:'bullet'},magnum:{d:45,rg:70,cd:.7,am:'bullet'},
 smg:{d:9,rg:50,cd:.08,am:'mag'},ak:{d:16,rg:70,cd:.11,am:'mag'},m4:{d:14,rg:75,cd:.09,am:'mag'}};
const EQ=new Set(Object.keys(WP)),U=new Set([...EQ,'furnace']);
const RC={
 axe:{c:'ابزار',i:{wood:3,stone:5}},pick:{c:'ابزار',i:{wood:3,stone:5}},furnace:{c:'ابزار',i:{stone:20}},
 sword:{c:'سلاح',i:{iron:6,wood:10}},bow:{c:'سلاح',i:{wood:15}},pistol:{c:'سلاح',i:{iron:100}},magnum:{c:'سلاح',i:{iron:200}},
 smg:{c:'سلاح',i:{iron:350}},ak:{c:'سلاح',i:{iron:500}},m4:{c:'سلاح',i:{iron:550}},
 arrow:{c:'مهمات',i:{wood:1}},bullet:{c:'مهمات',i:{iron:2,gunpowder:1}},mag:{c:'مهمات',i:{iron:60,gunpowder:60}},
 iron:{c:'کوره',i:{rawiron:1},need:'furnace'},gunpowder:{c:'کوره',i:{sulfur:1},need:'furnace'}};
const SH={sell:{wood:1,stone:1,rawiron:2,sulfur:2,iron:4,gunpowder:4,meat:5,bone:3,leather:8},
 buy:{arrow:2,bullet:6,mag:150,wood:4,stone:4,iron:12,meat:8}};
const MT={wolf:{hp:40,sp:6,d:8,ag:22,dr:{meat:2,bone:1,leather:1}},bear:{hp:120,sp:4.5,d:20,ag:18,dr:{meat:5,bone:3,leather:3}},
 bird:{hp:8,sp:9,d:0,ag:0,dr:{meat:1,bone:1}},raider:{hp:70,sp:4.2,d:10,ag:28,dr:{coin:15,rawiron:2}}};
// ---- world ----
const nodes=[];
for(let i=0;i<950;i++){const t=i<340?0:i<560?1:i<640?2:i<800?3:4;let x=(rnd()*2-1)*(HW-5),z=(rnd()*2-1)*(HW-5);
 if(t>2&&i%2){const a=rnd()*6.28,r=5+rnd()*20;x=Math.cos(a)*r;z=Math.sin(a)*r}
 else if(t<3&&Math.hypot(x,z)<8)x+=12;
 nodes.push({i,t,x,z,h:NH[t],rs:0})}
const pk=nodes.filter(n=>n.t>2);
const mobs=[];
function spawn(m){let x,z;do{x=(rnd()*2-1)*(HW-4);z=(rnd()*2-1)*(HW-4)}while(Math.hypot(x,z)<45);m.x=x;m.z=z;m.hp=MT[m.k].hp}
[['wolf',14],['bear',6],['bird',16],['raider',8]].forEach(([k,n])=>{for(let i=0;i<n;i++){const m={id:mobs.length,k,cd:0,wt:0,wx:0,wz:0,r:0,rs:0,tg:0,tgt:0};spawn(m);mobs.push(m)}});
const players=new Map();let pid=0;
// ---- helpers ----
function send(p,o){if(p.ws.readyState===1)p.ws.send(JSON.stringify(o))}
function bc(o){const s=JSON.stringify(o);for(const p of players.values())if(p.ws.readyState===1)p.ws.send(s)}
const say=(p,m)=>send(p,{t:'x',m});
function die(p){p.hp=100;p.x=p.z=0;p.y=gh(0,0);p.dirty=1;send(p,{t:'r',x:0,y:p.y,z:0});say(p,'مُردی! دوباره اسپان شدی')}
function craft(p,id,n){if(typeof id!=='string'||!has(RC,id))return;const r=RC[id];n=Math.max(1,Math.min(500,n|0));
 if(U.has(id)){n=1;if(p.inv[id])return say(p,'این رو قبلاً داری')}
 if(r.need&&!p.inv[r.need])return say(p,'برای این کار کوره لازمه');
 let k=n;for(const a in r.i)k=Math.min(k,Math.floor((p.inv[a]||0)/r.i[a]));
 if(k<1)return say(p,'منابع کافی نیست');
 for(const a in r.i)p.inv[a]-=r.i[a]*k;p.inv[id]=(p.inv[id]||0)+k;p.dirty=1}
function shop(p,m){const n=Math.max(1,Math.min(9999,m.n|0)),i=m.i;if(typeof i!=='string')return;
 if(m.k==='sell'&&has(SH.sell,i)){const c=Math.min(n,p.inv[i]||0);if(!c)return;p.inv[i]-=c;p.inv.coin=(p.inv.coin||0)+c*SH.sell[i]}
 else if(m.k==='buy'&&has(SH.buy,i)){const c=Math.min(n,Math.floor((p.inv.coin||0)/SH.buy[i]));if(!c)return say(p,'سکه کافی نیست');p.inv.coin-=c*SH.buy[i];p.inv[i]=(p.inv[i]||0)+c}
 else return;p.dirty=1}
function attack(p,yw,pt){
 const w=WP[p.eq]||WP.stick,now=Date.now();
 if(now-p.la<w.cd*900)return;p.la=now;
 if(w.am){if(w.am==='mag'){if(p.clip<1){if(!(p.inv.mag>0))return say(p,'مهمات نداری!');p.inv.mag--;p.clip=30}p.clip--}
  else{if(!(p.inv[w.am]>0))return say(p,'مهمات نداری!');p.inv[w.am]--}p.dirty=1}
 const cp=Math.cos(pt),d=[-Math.sin(yw)*cp,Math.sin(pt),-Math.cos(yw)*cp],e=[p.x,p.y+1.6,p.z];
 let best=null,bt=w.rg;
 const test=(o,x,y,z,r)=>{const vx=x-e[0],vy=y-e[1],vz=z-e[2],t=vx*d[0]+vy*d[1]+vz*d[2];if(t<0||t>bt)return;if(vx*vx+vy*vy+vz*vz-t*t<=r*r){bt=t;best=o}};
 for(const m of mobs)if(m.hp>0)test(m,m.x,gh(m.x,m.z)+.8,m.z,.9);
 for(const q of players.values())if(q!==p)test(q,q.x,q.y+1,q.z,.6);
 if(w.rg<5)for(const n of nodes)if(n.t<3&&n.h>0)test(n,n.x,gh(n.x,n.z)+1,n.z,1.4);
 if(!best)return;
 if(best.ws){best.hp-=w.d;best.dirty=1;if(best.hp<=0)die(best)}
 else if(best.k){const T=MT[best.k];best.hp-=w.d;best.tg=p.id;best.tgt=now+8000;
  if(best.hp<=0){for(const k in T.dr)p.inv[k]=(p.inv[k]||0)+T.dr[k];p.dirty=1;best.rs=now+30000}}
 else{const n=best,need=n.t===0?'axe':'pick';
  if(p.eq!==need)return say(p,n.t===0?'برای قطع درخت باید تبر دستت باشه':'برای سنگ باید کلنگ دستت باشه');
  const g=n.t===0?{wood:1}:n.t===1?{stone:1}:{rawiron:1,sulfur:1};
  for(const k in g)p.inv[k]=(p.inv[k]||0)+g[k];p.dirty=1;
  if(--n.h<=0){n.rs=now+RS[n.t]*1000;bc({t:'n',i:n.i,h:0})}}}
// ---- game loop (10 Hz) ----
function tick(){const now=Date.now(),dt=.1;
 for(const n of nodes)if(n.rs&&now>n.rs){n.h=NH[n.t];n.rs=0;bc({t:'n',i:n.i,h:n.h})}
 for(const p of players.values()){
  if(p.hp<100){const o=Math.floor(p.hp);p.hp=Math.min(100,p.hp+.2);if(Math.floor(p.hp)!==o)p.dirty=1}
  for(const n of pk)if(n.h>0&&Math.abs(n.x-p.x)<1.8&&Math.abs(n.z-p.z)<1.8){
   const it=n.t===3?'wood':'stone';p.inv[it]=(p.inv[it]||0)+2;p.dirty=1;n.h=0;n.rs=now+RS[n.t]*1000;bc({t:'n',i:n.i,h:0})}}
 for(const m of mobs){
  if(m.hp<=0){if(now>m.rs)spawn(m);continue}
  const T=MT[m.k];let b=null,bd=1e9,vx=0,vz=0,sp=T.sp*.25;
  for(const p of players.values()){const d=Math.hypot(p.x-m.x,p.z-m.z);if(d<bd){bd=d;b=p}}
  const prv=m.tg&&m.tgt>now&&m.k!=='bird'?players.get(m.tg):null;
  if(prv){b=prv;bd=Math.hypot(b.x-m.x,b.z-m.z)}
  const wd=()=>{if(now>m.wt){m.wt=now+2000+rnd()*3000;m.wx=rnd()-.5;m.wz=rnd()-.5}vx=m.wx;vz=m.wz};
  if(m.k==='bird'){if(b&&bd<12){vx=m.x-b.x;vz=m.z-b.z;sp=T.sp}else wd()}
  else if(b&&(prv||bd<T.ag)){vx=b.x-m.x;vz=b.z-m.z;sp=T.sp;
   if(bd<1.8){vx=vz=0;if(now>m.cd){m.cd=now+1000;b.hp-=T.d;b.dirty=1;if(b.hp<=0)die(b)}}}
  else wd();
  const l=Math.hypot(vx,vz);if(l>.01){m.x=cl(m.x+vx/l*sp*dt);m.z=cl(m.z+vz/l*sp*dt);m.r=Math.atan2(-vx,-vz)}}
 const P=[],M=[];
 for(const p of players.values())P.push([p.id,+p.x.toFixed(1),+p.y.toFixed(1),+p.z.toFixed(1),+p.r.toFixed(2)]);
 for(const m of mobs)if(m.hp>0)M.push([m.id,m.k,+m.x.toFixed(1),+m.z.toFixed(1),+m.r.toFixed(2)]);
 const s=JSON.stringify({t:'s',p:P,m:M});
 for(const p of players.values()){
  if(p.dirty){p.dirty=0;send(p,{t:'i',inv:p.inv,eq:p.eq,hp:Math.floor(p.hp)})}
  if(p.ws.readyState===1&&p.ws.bufferedAmount<16384)p.ws.send(s)} // skip snapshot for slow links
}
function join(ws){
 const p={id:++pid,ws,x:(rnd()-.5)*4,y:0,z:(rnd()-.5)*4,r:0,hp:100,inv:{stick:1},eq:'stick',clip:0,la:0,lm:Date.now(),dirty:1,c:0};
 p.y=gh(p.x,p.z);players.set(p.id,p);
 send(p,{t:'w',id:p.id,x:p.x,y:p.y,z:p.z,rc:RC,sh:SH,n:nodes.map(n=>[n.t,+n.x.toFixed(1),+n.z.toFixed(1),n.h>0?1:0])});
 const iv=setInterval(()=>{p.c=0},1000);
 const msg=d=>{
  if(++p.c>60)return ws.terminate(); // anti-flood
  let m;try{m=JSON.parse(d)}catch(e){return}if(!m||typeof m!=='object')return;
  switch(m.t){
   case'm':{if(![m.x,m.y,m.z,m.r].every(Number.isFinite))break;
    const now=Date.now(),dt=Math.min(3,(now-p.lm)/1000);p.lm=now;
    if(Math.hypot(m.x-p.x,m.z-p.z)>10.5*dt+1.5){send(p,{t:'r',x:p.x,y:p.y,z:p.z});break} // speed-hack guard
    p.x=cl(m.x);p.z=cl(m.z);const gy=gh(p.x,p.z);p.y=Math.max(gy-.5,Math.min(gy+4,m.y));p.r=m.r;break}
   case'a':if(Number.isFinite(m.r)&&Number.isFinite(m.p))attack(p,m.r,Math.max(-1.5,Math.min(1.5,m.p)));break;
   case'e':if(EQ.has(m.i)&&p.inv[m.i]>0){p.eq=m.i;p.dirty=1}break;
   case'c':craft(p,m.r,m.n);break;
   case'b':shop(p,m);break;
   case'u':if(p.inv.meat>0&&p.hp<100){p.inv.meat--;p.hp=Math.min(100,p.hp+30);p.dirty=1}break;
  }};
 return {p,msg,close:()=>{clearInterval(iv);players.delete(p.id)}}}
 return {join,tick,players,mobs,nodes}
}
return{createWorld,gh}});
