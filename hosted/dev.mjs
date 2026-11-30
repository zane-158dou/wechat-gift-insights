import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';
import {createApp} from './server.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
export function localOptions(args=process.argv.slice(2),env=process.env){
  const option=name=>{const index=args.indexOf(name);if(index>=0&&!args[index+1])throw new Error(name+' requires a value.');return index>=0?args[index+1]:undefined;};
  const portText=option('--port')??env.PORT??'3000',host=option('--host')||'127.0.0.1';
  if(!/^\d{1,5}$/.test(String(portText)))throw new Error('Port must be an integer from 0 to 65535.');
  const port=Number(portText);
  if(port>65535)throw new Error('Port must be an integer from 0 to 65535.');
  return {port,host};
}

/** Use the exact hosted Worker API locally; identity headers are never trusted here. */
export function createLocalServer(app,env=process.env){
  const server=http.createServer(async(req,res)=>{
    try{
      const headers=new Headers();
      for(const [key,value]of Object.entries(req.headers))if(value)headers.set(key,Array.isArray(value)?value.join(', '):value);
      headers.delete('oai-authenticated-user-id');headers.delete('oai-authenticated-user-email');
      const abort=new AbortController();
      req.on('aborted',()=>abort.abort());
      res.on('close',()=>{if(!res.writableEnded)abort.abort();});
      const init={method:req.method,headers,signal:abort.signal};
      if(!['GET','HEAD'].includes(req.method)){init.body=req;init.duplex='half';}
      const authority=req.headers.host||'127.0.0.1';
      const result=await app.fetch(new Request('http://'+authority+req.url,init),env);
      if(!res.destroyed){res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));}
    }catch{
      if(!res.destroyed){res.writeHead(500,{'content-type':'text/plain; charset=utf-8'});res.end('Local request failed. Please try again.');}
    }
  });
  server.requestTimeout=120000;
  return server;
}
async function main(){
  const {port,host}=localOptions();
  const app=createApp({assets:JSON.parse(await readFile(path.join(root,'dist/assets.json'),'utf8'))});
  const server=createLocalServer(app);
  server.on('error',error=>{
    console.error(error.code==='EADDRINUSE'?'Port '+port+' is already in use. Choose another port with --port.':'The local server could not start.');
    process.exitCode=1;
  });
  server.listen(port,host,()=>{
    const address=server.address(),actual=typeof address==='object'?address.port:port;
    console.log('Shili listening at http://'+(host.includes(':')?'['+host+']':host)+':'+actual);
    if(process.send)process.send({type:'ready',port:actual,host});
  });
  const stop=()=>server.close(()=>process.exit(0));
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  main().catch(()=>{console.error('Unable to load the local application. Run node scripts/start-local.mjs from the project root to rebuild.');process.exitCode=1;});
}
