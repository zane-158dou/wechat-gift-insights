#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {existsSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const project=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const hosted=path.join(project,'hosted');

export function parseOptions(args){
  const options={port:8765,open:true,install:true,check:false};
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==='--no-open')options.open=false;
    else if(arg==='--no-install')options.install=false;
    else if(arg==='--check')options.check=true;
    else if(arg==='--port'){
      const port=args[++i];
      if(!/^\d{1,5}$/.test(port||'')||Number(port)<1||Number(port)>65535)throw new Error('端口必须是 1 到 65535 之间的整数。');
      options.port=Number(port);
    }else throw new Error(`不支持的启动参数：${arg}`);
  }
  return options;
}

export function findNpmCLI({execPath=process.execPath,environment=process.env}={}){
  const candidates=[];
  if(environment.npm_execpath?.endsWith('npm-cli.js'))candidates.push(environment.npm_execpath);
  for(const base of new Set([path.dirname(execPath),path.dirname(realpathSync(execPath))])){
    candidates.push(path.join(base,'node_modules/npm/bin/npm-cli.js'),path.resolve(base,'../lib/node_modules/npm/bin/npm-cli.js'));
  }
  for(const directory of String(environment.PATH||environment.Path||'').split(path.delimiter)){
    if(!directory)continue;
    const npm=path.join(directory,'npm');
    if(existsSync(npm)){
      try{const resolved=realpathSync(npm);if(resolved.endsWith('npm-cli.js'))candidates.push(resolved);}catch{}
    }
    candidates.push(path.join(directory,'node_modules/npm/bin/npm-cli.js'));
  }
  return candidates.find(candidate=>existsSync(candidate));
}

function run(script,args=[]){
  return new Promise((resolve,reject)=>{
    const env={...process.env};delete env.SOURCE_COMMIT;
    const child=spawn(process.execPath,[script,...args],{cwd:hosted,env,stdio:'inherit',windowsHide:true,shell:false});
    child.once('error',()=>reject(new Error('无法启动 Node.js 子进程。')));
    child.once('exit',(code,signal)=>code===0?resolve():reject(new Error(signal?'操作已中断。':`步骤未完成（退出码 ${code}）。`)));
  });
}
function openBrowser(url){
  const command=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]];
  const child=spawn(command[0],command[1],{stdio:'ignore',detached:true,windowsHide:true,shell:false});
  child.once('error',()=>console.log('请手动打开上方地址。'));child.unref();
}

async function main(){
  if(Number(process.versions.node.split('.')[0])<22)throw new Error('请先安装 Node.js 22 或更新的受支持版本（包含 npm），再重新启动。');
  const options=parseOptions(process.argv.slice(2));
  if(!existsSync(path.join(hosted,'node_modules/esbuild/package.json'))){
    if(!options.install)throw new Error('尚未安装依赖。请在 hosted 目录执行 npm ci，或不带 --no-install 重新启动。');
    const npm=findNpmCLI();
    if(!npm)throw new Error('没有找到 npm。请安装包含 npm 的 Node.js，或先在 hosted 目录执行 npm ci。');
    console.log('首次启动：正在安装锁定版本的依赖，需要联网。');
    await run(npm,['ci','--no-audit','--no-fund']);
  }
  console.log('正在构建与线上一致的聊天分析界面…');
  await run(path.join(hosted,'build.mjs'),['--dev']);
  if(options.check){await run(path.join(hosted,'validate-build.mjs'),['--dev']);console.log('本地版本检查通过。');return;}
  const env={...process.env};delete env.SOURCE_COMMIT;
  const child=spawn(process.execPath,[path.join(hosted,'dev.mjs'),'--host','127.0.0.1','--port',String(options.port)],{cwd:hosted,env,stdio:['inherit','inherit','inherit','ipc'],windowsHide:true,shell:false});
  child.on('message',message=>{
    if(message?.type!=='ready')return;
    const url=`http://127.0.0.1:${message.port}`;
    console.log(`拾礼已启动：${url}\n关闭此终端或按 Ctrl + C 可停止服务。API Key 只需在页面中填写。`);
    if(options.open)openBrowser(url);
  });
  child.once('error',()=>{console.error('本地服务未能启动，请检查 Node.js 安装。');process.exitCode=1;});
  child.once('exit',(code,signal)=>{process.exitCode=signal?0:code??1;});
  const stop=()=>{if(!child.killed)child.kill('SIGTERM');};
  process.once('SIGINT',stop);process.once('SIGTERM',stop);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
