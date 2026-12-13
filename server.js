const http=require('http'),fs=require('fs'),path=require('path'),{WebSocketServer}=require('ws'),Game=require('./game.js');
const PORT=process.env.PORT||3000,world=Game.createWorld(),F={'/':'index.html','/index.html':'index.html','/game.js':'game.js'},
 TY={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8'};
setInterval(()=>{try{world.tick()}catch(e){console.error(e)}},100);
const srv=http.createServer((q,r)=>{const u=q.url.split('?')[0];if(u==='/healthz'){r.end('ok');return}
 const f=F[u];if(!f){r.writeHead(404);r.end('404');return}
 fs.readFile(path.join(__dirname,f),(e,d)=>{r.writeHead(e?500:200,{'Content-Type':TY[path.extname(f)],'Cache-Control':'no-cache'});r.end(e?'error':d)})});
const wss=new WebSocketServer({server:srv,maxPayload:1024,perMessageDeflate:{threshold:512}});
wss.on('connection',ws=>{const h=world.join(ws);ws.on('message',d=>{try{h.msg(d)}catch(e){console.error(e)}});ws.on('close',h.close);ws.on('error',()=>{})});
srv.listen(PORT,'0.0.0.0',()=>console.log('Voxel Survival on port',PORT));
