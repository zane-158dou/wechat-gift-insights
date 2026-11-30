import {readdir,readFile} from 'node:fs/promises';
import path from 'node:path';

const types=Object.freeze({
  '.html':['text/html; charset=utf-8'],'.js':['text/javascript; charset=utf-8'],'.mjs':['text/javascript; charset=utf-8'],
  '.css':['text/css; charset=utf-8'],'.svg':['image/svg+xml'],'.json':['application/json; charset=utf-8'],
  '.txt':['text/plain; charset=utf-8'],'.webmanifest':['application/manifest+json'],'.xml':['application/xml; charset=utf-8'],
  '.png':['image/png','base64'],'.jpg':['image/jpeg','base64'],'.jpeg':['image/jpeg','base64'],'.webp':['image/webp','base64'],
  '.avif':['image/avif','base64'],'.gif':['image/gif','base64'],'.ico':['image/x-icon','base64'],
  '.woff':['font/woff','base64'],'.woff2':['font/woff2','base64'],'.wasm':['application/wasm','base64'],'.pdf':['application/pdf','base64']
});

/** Deterministic recursive public asset collection, without following symlinks. */
export async function collectPublicAssets(directory){
  const assets={};
  async function walk(relative=''){
    const entries=await readdir(path.join(directory,relative),{withFileTypes:true});
    entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
    for(const entry of entries){
      if(entry.name.startsWith('.'))continue;
      const child=path.join(relative,entry.name);
      if(entry.isSymbolicLink())throw new Error(`Public assets cannot contain symbolic links: ${child}`);
      if(entry.isDirectory()){await walk(child);continue;}
      if(!entry.isFile())throw new Error(`Unsupported public asset entry: ${child}`);
      if(/[\x00-\x1f#?\\]/u.test(entry.name))throw new Error(`Unsupported public asset name: ${child}`);
      const [type,encoding]=types[path.extname(entry.name).toLowerCase()]||[];
      if(!type)throw new Error(`Unsupported public asset extension: ${child}`);
      const data=await readFile(path.join(directory,child));
      const body=encoding?data.toString(encoding):new TextDecoder('utf-8',{fatal:true}).decode(data);
      assets['/'+child.split(path.sep).join('/')]={body,type,...(encoding?{encoding}:{})};
    }
  }
  await walk();
  return assets;
}

function referencedKey(source,reference){
  try{
    const target=new URL(reference,'https://assets.invalid'+source);
    return target.origin==='https://assets.invalid'?decodeURI(target.pathname):null;
  }catch{return null;}
}

/** Add a coordinated release revision while keeping relative module resolution intact. */
export function reviseAssetReferences(assets,revision){
  const extensions='(?:m?js|css|svg|png|jpe?g|webp|avif|gif|ico|woff2?|wasm)';
  const quoted=new RegExp(`(["'])(\\.{0,2}/[^"'<>\\n]*?\\.${extensions}(?:[?#][^"'<>\\n]*)?)\\1`,'g');
  const cssUrl=new RegExp(`url\\(\\s*([^"'()\\s][^()]*?\\.${extensions}(?:[?#][^()]*)?)\\s*\\)`,'g');
  function revise(source,reference){
    if(!assets[referencedKey(source,reference)])return reference;
    const hashAt=reference.indexOf('#'),hash=hashAt<0?'':reference.slice(hashAt);
    const before=hashAt<0?reference:reference.slice(0,hashAt),queryAt=before.indexOf('?');
    const file=queryAt<0?before:before.slice(0,queryAt),query=new URLSearchParams(queryAt<0?'':before.slice(queryAt+1));
    query.set('v',revision);return file+'?'+query.toString()+hash;
  }
  for(const [source,asset]of Object.entries(assets)){
    if(asset.encoding||!['.html','.js','.mjs','.css','.svg'].includes(path.posix.extname(source)))continue;
    asset.body=asset.body.replace(quoted,(_,quote,reference)=>quote+revise(source,reference)+quote);
    if(source.endsWith('.css'))asset.body=asset.body.replace(cssUrl,(_,reference)=>`url(${revise(source,reference.trim())})`);
  }
  return assets;
}

/** Local literal module/style references, useful for checking the exact built graph. */
export function localModuleReferences(source,body){
  const matches=[];
  for(const match of body.matchAll(/(["'])(\.{0,2}\/[^"'<>\n]*?\.(?:m?js|css)(?:[?#][^"'<>\n]*)?)\1/g)){
    const key=referencedKey(source,match[2]);
    if(key)matches.push({key,revision:new URL(match[2],'https://assets.invalid'+source).searchParams.get('v')});
  }
  return matches;
}
