/** Cross-platform local runtime integration check, called by GitHub Actions. */
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const child=fork(path.join(root,'hosted/dev.mjs'),['--port','0'],{cwd:root,stdio:['ignore','pipe','pipe','ipc'],windowsHide:true});
let logs='';
child.stdout.on('data',chunk=>{logs+=chunk.toString();});
child.stderr.on('data',chunk=>{logs+=chunk.toString();});
try{
  const ready=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('Local server readiness timed out. '+logs)),15000);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('exit',code=>{clearTimeout(timer);reject(new Error('Local server exited early: '+code+'. '+logs));});
    child.on('message',message=>{if(message?.type==='ready'){clearTimeout(timer);resolve(message);}});
  });
  assert.equal(ready.host,'127.0.0.1');
  const origin='http://127.0.0.1:'+ready.port;
  const health=await(await fetch(origin+'/api/health')).json();
  assert.equal(health.status,'ok');
  const config=await(await fetch(origin+'/api/config',{headers:{'oai-authenticated-user-id':'fake-local-user','oai-authenticated-user-email':'fake@example.invalid'}})).json();
  assert.equal(config.user.signed_in,false,'Local clients must not impersonate Sites sign-in headers');
  for(const route of ['/','/workbench.mjs','/structured-profiles.mjs','/profile-export.mjs']){
    const response=await fetch(origin+route);
    assert.equal(response.status,200,route);assert.ok((await response.text()).length>100,route);
  }
  console.log(JSON.stringify({passed:true,platform:process.platform,host:ready.host,version:health.version,routes:6}));
}finally{
  if(child.exitCode===null){
    const stopped=new Promise(resolve=>child.once('exit',resolve));
    child.kill('SIGTERM');await stopped;
  }
}
