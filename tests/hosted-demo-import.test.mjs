import test from 'node:test';
import assert from 'node:assert/strict';
import {importChat} from '../hosted/public/chat-import.mjs';

const blob = doc => new Blob([JSON.stringify(doc)]);
const message = (role,content,extra={}) => ({role,content,...extra});

test('late WeChat metadata resolves two false isSelf flags, without trimming text', async () => {
  const peerText = '  假数据 {"x": [1]}\n😊  ';
  const result = await importChat(blob({messages:[
    {role:'system',content:'ignore'},
    {senderWxid:'peer',isSelf:false,text:peerText,createTime:1700000000},
    {type:10000,text:'ignore'}, {typeName:'system',text:'ignore'}, {text:'  '},
    {senderWxid:'mine',isSelf:false,message:'[图片]',time:'synthetic time'},
    {senderWxid:'mine',isSelf:false,content:'voice',type:34},
  ], username:'peer', displayName:'联系人甲'}));
  assert.deepEqual(result.names,['本人','联系人甲']);
  assert.deepEqual(result.counts,[2,1]); assert.equal(result.omitted,4);
  assert.deepEqual(result.rows,[
    {id:2,side:1,text:peerText,date:'2023-11-15T06:13:20+08:00',eligible:true},
    {id:6,side:0,text:'[图片]',date:'synthetic time',eligible:false},
    {id:7,side:0,text:'voice',date:'',eligible:false},
  ]);
  assert.equal(result.standard.type,'application/json');
  assert.deepEqual(JSON.parse(await result.standard.text()),{blob_type:'chat',blob_data:{messages:[
    message('assistant',peerText,{alias:'联系人甲',created_at:'2023-11-15T06:13:20+08:00'}),
    message('user','[图片]',{alias:'本人',created_at:'synthetic time'}),message('user','voice',{alias:'本人'}),
  ]}});
});

test('raw array and nested standard messages preserve roles, names, date and order', async () => {
  const messages = [message('assistant','x',{alias:'同名',timestamp:1700000000000}),message('user','y',{alias:'同名'})];
  for (const doc of [messages,{blob_data:{messages},ignored:{messages:[{text:'ignore'}]}}]) {
    const out = await importChat(blob(doc));
    assert.deepEqual(out.names,['同名（A）','同名（B）']);
    assert.deepEqual(out.rows.map(r=>r.side),[1,0]); assert.equal(out.rows[0].date,'2023-11-15T06:13:20+08:00');
  }
});

test('unambiguous flags and stable sender IDs work without peer metadata', async () => {
  assert.deepEqual((await importChat(blob([{text:'x',isSelf:false},{text:'y',isSelf:true}]))).rows.map(r=>r.side),[1,0]);
  assert.deepEqual((await importChat(blob([{text:'x',sender:'A'},{text:'y',sender:'B'}]))).names,['A','B']);
});

test('rejects groups, ambiguous senders, mixed roles and malformed messages', async () => {
  const msgs = [message('user','x')];
  for (const [doc,error] of [
    [{messages:msgs,type:'group'},/单聊/], [{messages:msgs,username:'g@chatroom'},/单聊/],
    [['A','B','C'].map(sender=>({sender,text:'hi'})),/两名/], [[{text:'hi',isSelf:false}],/区分/],
    [[message('user','x',{sender:'A'}),message('assistant','y',{sender:'A'})],/冲突/],
    [[...msgs,{text:'x'}],/角色/], [[message('tool','x')],/角色/],
    [[{}],/没有/], [[null],/对象/], [[message('user',{a:1})],/字符串/],
    [{blob_data:{messages:msgs},messages:msgs},/多个/], [{other:{messages:msgs}},/消息数组/],
  ]) await assert.rejects(importChat(blob(doc)),error);
});

test('checks JSON grammar including ignored subtrees and trailing data', async () => {
  const prefix = '{"messages":[{"role":"user","content":"x"}]';
  for (const suffix of ['',',}',',"x":01}',',"x":[1,]}',',"x":{"a":}}',',"x":"\\q"}','} {}','}garbage']) {
    await assert.rejects(importChat(new Blob([prefix,suffix])));
  }
});

test('UTF-8 and JSON escapes survive splits across read boundaries', async () => {
  const chunk = 256*1024;
  for (const [split,tail] of [[1,'😊'],[1,'\\"'],[3,'\\u4f60']]) {
    const prefix = '\ufeff[{"role":"user","content":"';
    const pad = 'a'.repeat(chunk-Buffer.byteLength(prefix)-split);
    const raw = prefix+pad+tail+'"}]';
    const result = await importChat(new Blob([raw]));
    assert.equal(result.rows[0].text,JSON.parse(raw.slice(1))[0].content);
  }
});

test('>32 MiB synthetic export uses bounded reads and completes progress', async () => {
  const row = JSON.stringify(message('system','z'.repeat(64*1024)))+',';
  const source = new Blob(['[',...Array(513).fill(row),JSON.stringify(message('user','end')),']']);
  assert.ok(source.size > 32*1024*1024);
  let reads = 0, last = 0;
  const input = {size:source.size,slice(start,end) {
    assert.ok(end-start <= 1024*1024); reads++; return source.slice(start,end);
  }};
  const out = await importChat(input,{onProgress(done,total) {
    assert.ok(done>last && done<=total); assert.equal(total,source.size); last = done;
  }});
  assert.ok(reads>32); assert.equal(last,source.size);
  assert.equal(out.omitted,513); assert.deepEqual(out.counts,[1,0]); assert.equal(out.rows[0].id,514);
});
