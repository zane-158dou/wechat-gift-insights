import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRecords,inspectRecords,normalizeRecords} from '../hosted/core.mjs';

const box=(sender,body,time='2025-02-01 10:20:30',kind='other')=>
  '<div class="msg '+kind+'"><div class="meta">'+time+(sender?' | '+sender:'')+
  '</div><div class="bubble">'+body+'</div></div>';
function fixture(initial,pending,declared=initial.length+pending.length){
  return '<!DOCTYPE html><html><head><title>演示会话 - 微迹导出</title></head>'+
    '<body><header><p>私聊 | '+declared+' 条消息</p></header>'+
    '<main id="chatMessages">'+initial.join('')+'</main><script>'+
    'const pending = '+JSON.stringify(pending)+'; if (!Array.isArray(pending) || pending.length === 0) return;'+
    '</script></body></html>';
}

test('WeiJi pending JSON literal is parsed fully without executing JavaScript',async()=>{
  const html=fixture([
    box('甲','我喜欢咖啡'),box('乙','我想买磨豆机')
  ],[
    box('甲','<div class="reply-text">好主意</div><div class="quote-block"><span class="quote-content">↪ 乙：我想买磨豆机</span></div>'),
    box('乙','我喜欢徒步')
  ]);
  const parsed=parseRecords(html,'html'),info=inspectRecords(parsed.records,'html');
  assert.equal(parsed.records.length,4);assert.deepEqual(info.speakers,['甲','乙']);
  assert.equal(info.unattributed_count,0);
  assert.equal(parsed.records[2].text,'好主意');
  const normalized=await normalizeRecords(parsed.records,'html',{self_name:'甲',partner_name:'乙'});
  assert.deepEqual(normalized.messages.map(m=>m.role),['self','partner','self','partner']);
});
test('WeiJi styled .other bubbles do not override authoritative sender nickname',()=>{
  const rows=parseRecords(fixture([box('甲','第一条'),box('乙','第二条')],[]),'html').records;
  assert.equal(rows[0].own,null);assert.equal(rows[1].own,null);
  assert.equal(rows[1].sender,'乙');
});
test('WeiJi excludes ambiguous and system messages with an explicit warning',async()=>{
  const parsed=parseRecords(fixture([
    box('甲','第一条'),box('未知','不应归属'),box(null,'系统通知','2025-02-01 10:20:31','system'),box('乙','第二条')
  ],[]),'html');
  const info=inspectRecords(parsed.records,'html');
  assert.equal(info.unknown_sender_count,1);
  assert.equal(info.message_count,2);
  assert.match(info.warnings.join(' '),/1 条发送者为“未知”/);
  const normalized=await normalizeRecords(parsed.records,'html',{self_name:'甲',partner_name:'乙'});
  assert.equal(normalized.messages.length,2);
});
test('WeiJi excludes media placeholders and quoted original messages',()=>{
  const input=fixture([
    box('甲','<span class="media-tag">[图片]</span>'),
    box('乙','<span class="media-tag">[文件]</span>')
      .replace('class="bubble"','class="bubble bubble-file"'),
    box('甲','<div class="reply-text">想到了</div><div class="quote-block">↪ 乙：不要重复</div>'),
    box('乙','说得好')
  ],[]);
  const result=parseRecords(input,'html'),info=inspectRecords(result.records,'html');
  assert.equal(info.unsupported_media_count,2);
  assert.equal(result.records[0].text,'');
  assert.equal(result.records[1].text,'');
  assert.equal(result.records[2].text,'想到了');
});

test('WeiJi header must match parsed total; missing pending array fails closed',()=>{
  assert.throws(()=>parseRecords(fixture([box('甲','哈')],[],4),'html'),/数量|标称/);
  assert.throws(()=>parseRecords('<title>微迹导出</title><main id="chatMessages">'+box('甲','哈')+'</main>','html'),/后续消息数组/);
});

test('WeiJi ignores executable/hidden elements and nested quoted markup',()=>{
  const hidden='<script>fake()</script><style>.x{content:"伪造偏好"}</style>'+
    '<template><template>隐藏内容</template><div class="bubble">另一个隐藏内容</div></template>';
  const quotes='<div class="quote-block"><div class="bubble">引用里的偏好</div>'+
    '<div class="msg other"><div class="meta">引用里的作者</div></div></div>';
  const result=parseRecords(fixture([box('甲','保留正文'+hidden+quotes),box('乙','有效消息')],[]),'html');
  assert.deepEqual(result.records.map(row=>row.text),['保留正文','有效消息']);
});

test('WeiJi accepts harmless wrapper attributes while preserving counts',()=>{
  const input=fixture([box('甲','内容含字面量 < 符号')],[box('乙','后续消息')])
    .replace('<title>','<TITLE lang="zh">').replace('</title>','</TITLE>')
    .replace('<main id="chatMessages">','<MAIN data-label="a>b" class="chat" id="chatMessages" >')
    .replace('</main>','</MAIN >').replace('<p>','<p class="summary">');
  const result=parseRecords(input,'html');
  assert.equal(result.records.length,2);
  assert.equal(result.records[0].text,'内容含字面量 < 符号');
});

test('WeiJi rejects excessive nesting and message fragments that cross records',()=>{
  const deep=fixture([box('甲','<span>'.repeat(130)+'内容'+'</span>'.repeat(130)),box('乙','另一条')],[]);
  assert.throws(()=>parseRecords(deep,'html'),/嵌套过深/);
  const broken=box('甲','一条消息');
  const split=fixture([], [broken.slice(0,-6),broken.slice(-6)+box('乙','另一条')]);
  assert.throws(()=>parseRecords(split,'html'),/结构不完整/);
});

test('WeiJi records excluded counts without double counting unknown system rows',()=>{
  const input=fixture([box('甲','有效'),box('乙','有效'),box('未知','撤回','2025-02-01 10:20:30','system'),
    box(null,'系统通知','2025-02-01 10:20:31','system'),box('甲','<span class="media-tag">[图片]</span>'),box('乙','')],[]);
  const result=parseRecords(input,'html'),info=inspectRecords(result.records,'html');
  assert.equal(info.source_record_count,6);assert.equal(info.message_count,2);assert.equal(info.ignored_records,4);
  assert.equal(info.unknown_sender_count,1);assert.equal(info.system_message_count,1);
  assert.equal(info.unsupported_media_count,1);assert.equal(info.empty_text_count,1);
});

test('WeiJi separates voice transcription from labels and excludes marked share cards',()=>{
  const voice=box('甲','<span class="voice-label">语音 12 秒</span><span class="voice-text">我喜欢露营</span>')
    .replace('class="bubble"','class="bubble bubble-voice"');
  const input=fixture([voice,box('乙','我喜欢咖啡'),
    box('乙','<span class="media-tag">[小程序]</span>分享卡片里的他人偏好'),
    box('甲','<div class="note-text">来自分享笔记的他人偏好</div>')],[]);
  const parsed=parseRecords(input,'html'),info=inspectRecords(parsed.records,'html');
  assert.equal(parsed.records[0].text,'我喜欢露营');assert.equal(info.message_count,2);
  assert.equal(info.unsupported_media_count,2);assert.match(info.warnings.join(' '),/建议优先上传同目录的 JSON/);
});

test('25,000-row WeiJi export includes the final pending record and both speakers',async t=>{
  const messages=Array.from({length:25000},(_,i)=>box(i%2?'乙':'甲',i===24999?'我不喜欢重复的手冲壶':'喜欢实用的礼物'));
  const started=performance.now(),parsed=parseRecords(fixture(messages.slice(0,160),messages.slice(160)),'html');
  const info=inspectRecords(parsed.records,'html');
  assert.equal(info.source_record_count,25000);assert.equal(info.message_count,25000);
  assert.deepEqual(info.speakers,['甲','乙']);assert.equal(info.has_direction,false);
  assert.equal(parsed.records.at(-1).text,'我不喜欢重复的手冲壶');
  assert.equal(parsed.records.at(-1).row,25000);
  t.diagnostic(JSON.stringify({records:25000,format:'weiji-html',import_ms:Math.round(performance.now()-started)}));
});
