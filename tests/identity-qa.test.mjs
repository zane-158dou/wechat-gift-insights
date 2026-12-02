import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {importChat} from '../hosted/public/chat-import.mjs';
import {generateStructuredProfiles} from '../hosted/public/structured-profiles.mjs';
const read = doc => importChat(new File([JSON.stringify(doc)],'fixture.json'));
const py=process.env.PYTHON || (process.platform==='win32'?'python':'python3');
test('WDA archive retains both rows but foreign outgoing account cannot publish',async t=>{
 const dir=await mkdtemp(join(process.env.PI_SCRATCH_DIR||tmpdir(),'identity-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const input=join(dir,'fixture.json'),out=join(dir,'out');
 await writeFile(input,JSON.stringify({schemaVersion:1,account:'owner',exportedAt:'2025-01-01',conversation:{username:'peer',displayName:'Peer',isGroup:false},filters:{},messages:['foreign','peer'].map((senderUsername,i)=>({type:1,createTime:1700000000+i,isSent:!i,senderUsername,content:'synthetic'}))}));
 const binary=process.env.IDENTITY_TEST_BINARY;
 execFileSync(binary||py,[...(binary?[]:['-B','desktop-exporter/exporter.py']),'convert',input,'--source','wda','--output',out,'--confirm-authorized'],{stdio:'pipe'});
 const batch=join(out,(await readdir(out))[0]); const load=async n=>JSON.parse(await readFile(join(batch,n),'utf8'));
 assert.equal((await load('messages.json')).messages.length,2);
 assert.deepEqual((await load('manifest.json')).shili_private_chat_files.map(x=>x.status),['skipped']);
});
test('WeTrace numeric direction contradicts stable peer',async()=>{
 const raw=['owner','peer'].map(sender=>({type:1,isChatRoom:false,talker:'peer',sender,isSelf:1,content:'synthetic'}));
 await assert.rejects(read(raw),/冲突/);
});
test('media collision must not link quoted ID to unrelated text on JSON reread',async()=>{
 const rows=[{role:'user',source_row:1,serverId:'17',content:'first'},{role:'assistant',source_row:2,serverId:'17',type:'non_text',content:'image'},{role:'assistant',source_row:3,replyToServerId:'17',content:'reply'}];
 const parsed=await read({blob_type:'chat',blob_data:{messages:rows}});
 const reread=await importChat(new File([parsed.standard],'roundtrip.json'));let extract;
 await generateStructuredProfiles(reread,{mode:'custom',consent:true,model:'synthetic',scope:'full',request:async input=>{if(input.phase==='extract')extract=input.rows;return {claims:[]};}});
 assert.equal(extract.find(r=>r.id===3).reply_to,undefined);
});
test('raw omitted image sharing target ID cannot invent a reference on reread',async()=>{
 const rows=[{sender:'owner',type:1,serverId:'17',content:'first'},{sender:'peer',type:3,serverId:'17',content:'image'},{sender:'peer',type:49,subType:57,content:'reply',contents:{refer:{serverId:'17',content:'preview'}}}].map(r=>({...r,talker:'peer',isSelf:r.sender==='owner',isChatRoom:false}));
 const parsed=await read(rows),again=await importChat(new File([parsed.standard],'roundtrip.json'));
 assert.equal(again.rows.at(-1).quotedContent,'preview');assert.equal(again.rows.at(-1).replyToServerId,undefined);
});
