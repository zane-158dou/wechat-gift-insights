import {readFile,writeFile,mkdir,readdir,cp,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {build} from 'esbuild';
import {resolveSourceCommit} from './release-source.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const {values:{dev}}=parseArgs({options:{dev:{type:'boolean'}}});
const sourceCommit=resolveSourceCommit(root,{sourceCommit:process.env.SOURCE_COMMIT,development:dev});
const dist=path.join(root,'dist');
await rm(dist,{force:true,recursive:true});await mkdir(path.join(dist,'server'),{recursive:true});
const type={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.json':'application/json; charset=utf-8','.txt':'text/plain; charset=utf-8'};
const assets={};
for(const file of await readdir(path.join(root,'public'))){if(!type[path.extname(file)])continue;assets['/'+file]={body:await readFile(path.join(root,'public',file),'utf8'),type:type[path.extname(file)]};}
for(const file of ['core.mjs','semantic-pipeline.mjs','analysis-worker.js','model-runtime.mjs','zip-reader.mjs'])assets['/'+file]={body:await readFile(path.join(root,file),'utf8'),type:'text/javascript; charset=utf-8'};
const runtime=await build({entryPoints:[path.join(root,'model-worker.mjs')],bundle:true,write:false,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof'});
assets['/model-worker.js']={body:runtime.outputFiles[0].text,type:'text/javascript; charset=utf-8'};
// Every release gets coordinated module URLs so an older cached worker cannot
// speak a different protocol from the newly deployed page.
const revision=createHash('sha256').update(JSON.stringify(assets)).digest('hex').slice(0,12);
const {version}=JSON.parse(await readFile(path.join(root,'package.json'),'utf8'));
assets['/release.json']={body:JSON.stringify({version,asset_revision:revision,source_commit:sourceCommit}),type:'application/json; charset=utf-8'};
for(const asset of Object.values(assets))for(const file of ['app.js','app.css','analysis-worker.js','core.mjs','semantic-pipeline.mjs','model-runtime.mjs','model-worker.js','zip-reader.mjs'])for(const quote of ['"',"'"])for(const prefix of ['/','./']){
  const needle=quote+prefix+file+quote;
  asset.body=asset.body.replaceAll(needle,quote+prefix+file+'?v='+revision+quote);
}
await writeFile(path.join(dist,'assets.json'),JSON.stringify(assets));
await build({stdin:{contents:`import {createApp} from './server.mjs'; const assets=${JSON.stringify(assets)}; export default createApp({assets});`,resolveDir:root,sourcefile:'entry.mjs'},bundle:true,format:'esm',target:'es2022',platform:'browser',outfile:path.join(dist,'server/index.js'),minify:true});
try{await mkdir(path.join(dist,'.openai'),{recursive:true});await cp(path.join(root,'.openai/hosting.json'),path.join(dist,'.openai/hosting.json'));}catch(error){if(error.code!=='ENOENT')throw error;}
console.log(JSON.stringify({assets:Object.keys(assets).length,revision,source_commit:sourceCommit,browser_model_runtime_bytes:assets['/model-worker.js'].body.length,output:'dist/server/index.js'}));
