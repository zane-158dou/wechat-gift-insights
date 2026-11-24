import test from 'node:test';
import assert from 'node:assert/strict';
import {AnalysisSession} from '../hosted/core.mjs';

test('confirmed quotes survive a model omission and never migrate to another chat or a manual wish', async () => {
  const session = new AnalysisSession();
  const roles = {self_name:'我', partner_name:'对方'};
  const wish = {role:'partner', action:'add', kind:'want', label:'便携磨豆机'};
  const manual = {...wish, label:'陶艺课', evidence:[{message_id:'invented', quote:'invented'}]};
  const edits = [wish, manual];
  await session.dispatch('import', {...roles, format:'txt', text:'我：生日想要什么？\n对方：我想买便携磨豆机。'});
  await session.dispatch('analyze');
  const confirmed = await session.dispatch('review', {edits});
  const evidenceOf = (report, label) => report.profiles.partner.preferences.find(p => p.label === label).evidence;
  const evidence = evidenceOf(confirmed, wish.label);
  assert.match(evidence[0].quote, /我想买便携磨豆机/);
  await session.dispatch('reset-model-plan');
  const batch = await session.dispatch('next-model-batch', {pipeline:'events-v2'});
  await session.dispatch('apply-model-events', {batch_id:batch.batch_id, events:[]});
  await session.dispatch('finalize-model', {provider:'browser'});
  const result = await session.dispatch('recommend', {edits, gift:{recipient:'partner', occasion:'生日', budget:300}});
  assert.deepEqual(evidenceOf(result.report, wish.label), evidence);
  assert.deepEqual(evidenceOf(result.report, manual.label), []);
  assert.deepEqual(evidenceOf(JSON.parse((await session.dispatch('export', {format:'json'})).content), wish.label), evidence);
  await session.dispatch('import', {...roles, format:'txt', text:'我：周末好。\n对方：今天晴天。'});
  await session.dispatch('analyze');
  assert.deepEqual(evidenceOf(await session.dispatch('review',{edits}), wish.label), []);
});
