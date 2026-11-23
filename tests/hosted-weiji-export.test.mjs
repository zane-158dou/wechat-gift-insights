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
  assert.equal(info.unsupported_media_count,1);
  assert.equal(result.records[0].text,'');
  assert.equal(result.records[1].text,'');
  assert.equal(result.records[2].text,'想到了');
});

test('WeiJi header must match parsed total; missing pending array fails closed',()=>{
  assert.throws(()=>parseRecords(fixture([box('甲','哈')],[],4),'html'),/数量|标称/);
  assert.throws(()=>parseRecords('<title>微迹导出</title><main id="chatMessages">'+box('甲','哈')+'</main>','html'),/后续消息数组/);
});
