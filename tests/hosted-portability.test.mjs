import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {collectPublicAssets,reviseAssetReferences,localModuleReferences} from '../hosted/build-assets.mjs';
import {localOptions} from '../hosted/dev.mjs';
import {parseOptions,findNpmCLI} from '../scripts/start-local.mjs';

test('recursive build preserves nested relative module paths, UTF-8 names and binary bytes',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'拾礼 build '));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,'modules/deep'),{recursive:true});
  await mkdir(path.join(root,'images'));
  await writeFile(path.join(root,'index.html'),'<script type="module" src="./modules/app.mjs"></script>');
  await writeFile(path.join(root,'modules/app.mjs'),"import './deep/worker.mjs'; import '../shared.mjs'; const x='//external.invalid/shared.mjs';");
  await writeFile(path.join(root,'modules/deep/worker.mjs'),"import '../../shared.mjs';");
  await writeFile(path.join(root,'shared.mjs'),'export const x=1;');
  await writeFile(path.join(root,'modules/app.css'),".icon{background:url('../images/礼物.png')} .small{background:url(../images/礼物.png)}");
  const bytes=Buffer.from([0x89,0x50,0x4e,0x47,0xff,0x00,0x01]);
  await writeFile(path.join(root,'images/礼物.png'),bytes);
  const assets=await collectPublicAssets(root);reviseAssetReferences(assets,'123456abcdef');
  assert.equal(Object.keys(assets).length,6);
  assert.equal(assets['/images/礼物.png'].encoding,'base64');
  assert.deepEqual(Buffer.from(assets['/images/礼物.png'].body,'base64'),bytes);
  assert.match(assets['/modules/deep/worker.mjs'].body,/\.\.\/\.\.\/shared\.mjs\?v=123456abcdef/);
  assert.match(assets['/modules/app.css'].body,/礼物\.png\?v=123456abcdef/);
  assert.match(assets['/modules/app.mjs'].body,/'\/\/external\.invalid\/shared\.mjs'/);
  assert.deepEqual(localModuleReferences('/modules/deep/worker.mjs',assets['/modules/deep/worker.mjs'].body),[{key:'/shared.mjs',revision:'123456abcdef'}]);
});

test('asset collection rejects symlink escape and skips hidden files',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'shili-assets-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(path.join(root,'.env'),'not-public');
  await writeFile(path.join(root,'safe.txt'),'safe');
  assert.deepEqual(Object.keys(await collectPublicAssets(root)),['/safe.txt']);
  try{await symlink(path.join(root,'safe.txt'),path.join(root,'alias.txt'));}catch(error){if(['EPERM','EACCES'].includes(error.code)){t.skip('Symlink creation requires host permissions');return;}throw error;}
  await assert.rejects(collectPublicAssets(root),/symbolic links/);
});

test('local server uses loopback by default, retains explicit preview options, validates port',()=>{
  assert.deepEqual(localOptions([],{}),{host:'127.0.0.1',port:3000});
  assert.deepEqual(localOptions(['--host','0.0.0.0','--port','5123'],{}),{host:'0.0.0.0',port:5123});
  assert.equal(localOptions([],{PORT:'6000'}).port,6000);
  for(const port of ['-1','65536','abc','12.5'])assert.throws(()=>localOptions(['--port',port],{}));
});

test('unified launcher validates flags without shell interpolation and discovers npm CLI',()=>{
  assert.deepEqual(parseOptions([]),{port:8765,open:true,install:true,check:false});
  assert.deepEqual(parseOptions(['--port','9876','--check','--no-open','--no-install']),{port:9876,open:false,install:false,check:true});
  for(const args of [['--port','0'],['--port','3000; echo secret'],['--port'],['--host','0.0.0.0']])assert.throws(()=>parseOptions(args));
  assert.ok(findNpmCLI()?.endsWith('npm-cli.js'));
});
