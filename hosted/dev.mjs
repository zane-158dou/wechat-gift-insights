import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createApp} from './server.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const app=createApp({assets:JSON.parse(await readFile(path.join(root,'dist/assets.json'),'utf8'))});
const option=name=>{const index=process.argv.indexOf(name);return index>=0?process.argv[index+1]:undefined;};
const port=Number(option('--port')||process.env.PORT||3000),host=option('--host')||'0.0.0.0';
http.createServer(async(req,res)=>{
  try{
    const headers=new Headers();for(const [key,value]of Object.entries(req.headers))if(value)headers.set(key,Array.isArray(value)?value.join(', '):value);
    // Auth headers are trusted only when injected by Sites; strip in the local dev server.
    headers.delete('oai-authenticated-user-id');headers.delete('oai-authenticated-user-email');
    const init={method:req.method,headers};if(!['GET','HEAD'].includes(req.method)){init.body=req;init.duplex='half';}
    const result=await app.fetch(new Request(`http://${req.headers.host||'localhost'}`+req.url,init),process.env);
    res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));
  }catch{res.writeHead(500,{'content-type':'text/plain'});res.end('Preview request failed.');}
}).listen(port,host,()=>console.log(`Shili preview listening on ${port}`));
