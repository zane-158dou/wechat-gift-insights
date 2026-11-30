/** Verify the exact built Worker and coordinated browser assets before publishing. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {resolveSourceCommit} from './release-source.mjs';
import {localModuleReferences} from './build-assets.mjs';
const {values:{dev}}=parseArgs({options:{dev:{type:'boolean'}}});
const sourceCommit=resolveSourceCommit(new URL('.',import.meta.url),{sourceCommit:process.env.SOURCE_COMMIT,development:dev});
const {version}=JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8'));
const assets=JSON.parse(await readFile(new URL('./dist/assets.json',import.meta.url),'utf8'));
const {default:worker}=await import('./dist/server/index.js');
const response=path=>worker.fetch(new Request('https://release.example'+path),{});
const health=await(await response('/api/health')).json();
const config=await(await response('/api/config')).json();
const release=await(await response('/release.json')).json();
assert.equal(health.status,'ok');assert.equal(health.version,version);assert.equal(config.version,version);
assert.equal(release.version,version);assert.match(release.asset_revision,/^[a-f0-9]{12}$/);
assert.equal(release.source_commit,sourceCommit,'/release.json must identify the GitHub source used for this build');
assert.deepEqual(JSON.parse(assets['/release.json'].body),release,'Development assets and the built Worker must serve the same release');
assert.equal(config.limits.max_messages,60000);assert.equal(config.limits.max_zip_bytes,512*1024*1024);
assert.ok(['cloud','unavailable','none','byok'].includes(config.free.mode),'The active UI must not advertise a browser model it cannot run');assert.equal(config.pro.payment_configured,false);
assert.ok(assets['/index.html'].body.includes('v'+version));
assert.match(assets['/index.html'].body,/src="\.\/workbench\.mjs\?v=/);
const required=['/index.html','/workbench.mjs','/chat-import.mjs','/chat-reports.mjs','/structured-profiles.mjs','/profile-view.mjs','/profile-export.mjs','/report-gifts.mjs','/app.css','/core.mjs'];
for(const path of required){
  const result=await response(path+'?v='+release.asset_revision);
  assert.equal(result.status,200,path);assert.ok((await result.text()).length>0,path);
}
for(const [path,asset] of Object.entries(assets)){
  if(!/\.(?:html|js|mjs)$/.test(path))continue;
  for(const reference of localModuleReferences(path,asset.body)){
    assert.ok(assets[reference.key],path+' references missing '+reference.key);
    assert.equal(reference.revision,release.asset_revision,path+' references stale '+reference.key);
  }
}
console.log(JSON.stringify({validated:true,version,asset_revision:release.asset_revision,source_commit:release.source_commit,routes:required.length+3}));
