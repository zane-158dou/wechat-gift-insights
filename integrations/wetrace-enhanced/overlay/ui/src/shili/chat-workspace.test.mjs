import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { chatNavKey, getChatWorkspace, isPrivateSession, SHILI_ARCHIVE_PATH, SHILI_NAV_KEY } from './chat-workspace.ts'

test('chat navigation distinguishes the archive and existing modes from normal browsing', () => {
  const url = new URL(SHILI_ARCHIVE_PATH, 'https://example.test')
  assert.equal(getChatWorkspace(url.searchParams), 'archive')
  assert.equal(chatNavKey(url.pathname, url.search), SHILI_NAV_KEY)
  assert.equal(chatNavKey('/chat', '?shili=existing&talker=wxid_one'), SHILI_NAV_KEY)
  assert.equal(chatNavKey('/chat', '?talker=group%40chatroom'), 'chat')
  assert.equal(chatNavKey('/chat', '?shili=unknown'), 'chat')
  assert.equal(chatNavKey('/report', '?shili=archive'), null)
})

test('only confirmed private sessions qualify, including when group metadata is inconsistent', () => {
  const privateSession = { talker: 'wxid_one', type: 'private', isChatRoom: false }
  assert.equal(isPrivateSession(privateSession), true)
  for (const override of [
    { type: 'unknown' }, { type: 'group' }, { type: 'official' }, { type: undefined }, { isChatRoom: true },
    { talker: 'test@CHATROOM' }, { talker: 'GH_test' }, { talker: '@placeholder_foldgroup' },
    { talker: 'brandsessionholder' }, { talker: 'brandservicesessionholder' }, { talker: '  ' },
  ]) {
    assert.equal(isPrivateSession({ ...privateSession, ...override }), false, JSON.stringify(override))
  }
})
