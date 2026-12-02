// Runs against the actual checked-out Shili web parser, not a mock.
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
const parser=process.argv[2];
if(!parser) throw new Error('Pass path to hosted/public/chat-import.mjs');
const {importChat}=await import(pathToFileURL(resolve(parser)).href);
const temp=await mkdtemp(join(tmpdir(),'shili-contract-'));
try {
  execFileSync(process.env.PYTHON || (process.platform==='win32'?'python':'python3'),[join(root,'exporter.py'),'convert',join(root,'examples/sample.json'),'--output',temp,'--confirm-authorized']);
  const dir=join(temp,(await readdir(temp))[0]);
  const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'));
  const entry=manifest.shili_private_chat_files.find(x=>x.status==='ready');
  const content=await readFile(join(dir,entry.file));
  const parsed=await importChat(new File([content],'export.json',{type:'application/json'}),{});
  assert.deepEqual(parsed.counts,[1,1]);assert.equal(parsed.total,2);assert.equal(parsed.eligibleCount,2);
  assert.deepEqual(parsed.rows.map(x=>x.side),[0,1]);
  assert.equal(parsed.rows[1].text,'\u60f3\u8981\u4e00\u672c\u5173\u4e8e\u6444\u5f71\u7684\u4e66\u3002');
  assert.equal(parsed.rows[1].serverId,'1002');
  const python = process.env.PYTHON || (process.platform==='win32'?'python':'python3');
  for (const source of ['generic','wda','moect','wetrace']) {
    const input=join(temp,`${source}.json`), output=join(temp,source);
    const fixture=execFileSync(python,['-B','-c',"import sys,json;sys.path.insert(0,'tests');from test_stage3 import fixture;print(json.dumps(fixture(sys.argv[1])))",source],{cwd:root});
    await writeFile(input,fixture); // do not round-trip the 21-digit JSON integers through JS Number
    execFileSync(python,[join(root,'exporter.py'),'convert',input,'--output',output,'--confirm-authorized']);
    const dest=join(output,(await readdir(output))[0]);
    const m=JSON.parse(await readFile(join(dest,'manifest.json'),'utf8'));
    const [entry]=m.shili_private_chat_files;
    const parsed=await importChat(new File([await readFile(join(dest,entry.file))],'profile.json'),{});
    assert.deepEqual(parsed.counts,entry.counts); assert.equal(parsed.total,entry.total);
    assert.equal(parsed.eligibleCount,entry.eligibleCount); assert.equal(parsed.omitted,0);
    assert.deepEqual(parsed.rows.map(r=>r.side),[0,1,0]);
    assert.deepEqual(parsed.rows.map(r=>r.text),['question','answer',source==='moect'?'[voice]':'spoken']);
    assert.equal(parsed.rows[1].quotedContent,'reference');
    assert.equal(parsed.rows[1].replyToServerId,parsed.rows[0].serverId);
    assert.equal(parsed.rows[0].serverId,'987654321012345678903');
    if(source!=='moect') assert.equal(parsed.rows[2].voice_transcript,true);
  }
  console.log('PASS: actual Shili parser accepted exported file and preserved direction and evidence.');
} finally {await rm(temp,{recursive:true,force:true});}
