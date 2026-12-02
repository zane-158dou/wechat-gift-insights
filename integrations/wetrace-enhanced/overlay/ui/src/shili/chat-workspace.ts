import type { Session } from "@/types"

export const SHILI_ARCHIVE_PATH = '/chat?shili=archive'
export const SHILI_NAV_KEY = 'shili-archive'

export function getChatWorkspace(params: URLSearchParams) {
  const mode = params.get('shili')
  return mode === 'archive' || mode === 'existing' ? mode : 'browse'
}

export function chatNavKey(path: string, search: string) {
  if (path !== '/chat') return null
  return getChatWorkspace(new URLSearchParams(search)) === 'browse' ? 'chat' : SHILI_NAV_KEY
}

export function isPrivateSession(session: Pick<Session, 'talker' | 'type' | 'isChatRoom'>) {
  const talker = session.talker.trim().toLowerCase()
  return !!talker && session.type === 'private' && !session.isChatRoom
    && !talker.includes('@chatroom') && !talker.startsWith('gh_')
    && !talker.includes('@placeholder_foldgroup') && !talker.includes('brandsessionholder')
    && !talker.includes('brandservicesessionholder')
}
