import test from 'node:test';
import assert from 'node:assert/strict';
import {makeProfileDemo} from '../hosted/public/profile-demo.mjs';
import {structuredHTML,reportJSON} from '../hosted/public/profile-export.mjs';

test('offline report preserves all claims, dates, source excerpts, counter evidence and directions',()=>{
  const {report}=makeProfileDemo();
  const claim=report.profiles[0].claims[0];
  claim.evidence[0].source_excerpt='前面的上下文，'+claim.evidence[0].quote+'，后面的上下文。';
  claim.counter_evidence=[{id:999,side:0,date:'2026-11-01',quote:'不过最近不拍建筑了。'}];
  claim.object={name:'相机',attributes:[{name:'风格',value:'复古色调'}]};
  claim.pain_points=['肩带不舒服'];claim.missing_info=['肩带长度'];
  const html=structuredHTML(report,{userNote:'这次准备生日礼物。'});
  for(const c of [...report.profiles.flatMap(p=>p.claims),...report.relationship,...report.perceptions]){
    assert.ok(html.includes(c.statement),c.statement);
    for(const e of c.evidence)assert.ok(html.includes(e.quote),e.quote);
  }
  assert.ok(html.includes(claim.evidence[0].source_excerpt));
  assert.match(html,/不过最近不拍建筑了/);assert.match(html,/原消息 999/);
  assert.match(html,/林予眼中的周禾/);assert.match(html,/周禾眼中的林予/);
  assert.match(html,/肩带不舒服/);assert.match(html,/肩带长度/);
  assert.match(html,/这次准备生日礼物/);assert.match(html,/未调用模型/);
  assert.match(html,/@media print/);assert.match(html,/另存为 PDF/);
});

test('untrusted names, notes, objects and quoted HTML are escaped without executable content or network dependencies',()=>{
  const {report}=makeProfileDemo();
  const payload='<script src="https://evil.invalid/x.js">alert(1)</script><img src=x onerror=alert(2)>';
  report.profiles[0].name=payload;
  report.profiles[0].claims[0].statement=payload;
  report.profiles[0].claims[0].evidence[0].quote=payload;
  report.profiles[0].claims[0].object={name:payload,attributes:[{name:payload,value:payload}]};
  const html=structuredHTML(report,{userNote:payload});
  assert.ok(html.includes('&lt;script'));
  assert.doesNotMatch(html,/<(?:script|img|link|iframe)\b/i);
  assert.doesNotMatch(html,/\b(?:src|href|onclick|onload|onerror)\s*=\s*["']/i);
  assert.match(html,/default-src 'none'/);
});

test('report snapshots contain no credentials and never mutate the live report',()=>{
  const {report}=makeProfileDemo();
  report.api_key='fake-secret';report.settings={apiKey:'fake-secret-2',provider:'deepseek'};
  const json=reportJSON(report,{userNote:'new note'});
  assert.equal(json.export_schema,'shili-report/v1');
  assert.equal(json.api_key,undefined);assert.equal(json.settings.apiKey,undefined);
  assert.equal(json.settings.provider,'deepseek');assert.equal(report.user_note,undefined);
  assert.equal(json.user_note.analyzed,false);
  json.profiles[0].name='changed';assert.notEqual(report.profiles[0].name,'changed');
});

test('partial coverage cannot become a complete report just because some claims are available',()=>{
  const {report}=makeProfileDemo();
  report.coverage={...report.coverage,total:60000,eligible:54000,processed:100,complete:false,synthesis_status:'partial',synthesis_omitted_evidence:70,audit_status:'partial'};
  report.usage={requests:3,input_tokens:3000,output_tokens:500,cached_requests:2};
  const html=structuredHTML(report);
  assert.match(html,/当前为部分分析结果/);assert.match(html,/未读聊天可能包含/);
  assert.match(html,/54,000/);assert.match(html,/70 条来源未进入/);
  assert.match(html,/模型请求 3 次/);assert.match(html,/输入 3,000 tokens/);
});
