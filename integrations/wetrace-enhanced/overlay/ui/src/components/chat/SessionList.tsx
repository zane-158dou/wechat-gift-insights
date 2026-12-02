import { useId, useState } from "react"
import { useSessions } from "@/hooks/useSession"
import { SessionItem } from "./SessionItem"
import { Input } from "@/components/ui/input"
import { ChevronDown, Eye, EyeOff, Search } from "lucide-react"
import { Virtuoso } from "react-virtuoso"
import { useChat } from "@/hooks/useChat"
import { useQueryClient } from "@tanstack/react-query"
import { sessionApi } from "@/api/session"
import { cn } from "@/lib/utils"
import { isPrivateSession } from "@/shili/chat-workspace"
import { toast } from "sonner"

interface SessionListProps {
  privateOnly: boolean
  hidePreviews: boolean
  onTogglePreviews: () => void
  recentExpanded: boolean
  onToggleRecent?: () => void
  onSelect: (talker: string | null) => void
  onExitAnalysis: () => void
}

export function SessionList({ privateOnly, hidePreviews, onTogglePreviews, recentExpanded, onToggleRecent, onSelect, onExitAnalysis }: SessionListProps) {
  const [search, setSearch] = useState("")
  const { activeTalker } = useChat()
  const queryClient = useQueryClient()
  const listId = useId()
  const { data: sessions = [], isLoading, isError } = useSessions()
  const needle = search.trim().toLowerCase()
  const showList = recentExpanded || !!needle

  const handleDelete = async (talker: string) => {
    try {
      await sessionApi.deleteSession(talker)
      if (activeTalker === talker) {
        onSelect(null)
      }
      queryClient.invalidateQueries({ queryKey: ['sessions'] })
      toast.success("会话已删除")
    } catch (error) {
      console.error("Failed to delete session:", error)
      toast.error("删除会话失败")
    }
  }

  const filteredSessions = sessions.filter(s => {
    if (s.talker === '@placeholder_foldgroup' || s.talker === 'brandsessionholder' || s.talker === 'brandservicesessionholder' || s.type === 'official') return false
    if (privateOnly && !isPrivateSession(s)) return false
    return !needle || s.name?.toLowerCase().includes(needle) || s.talkerName?.toLowerCase().includes(needle)
  })

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background/50 backdrop-blur-xl" aria-label="会话列表">
      {privateOnly && (
        <div className="space-y-1 border-b border-border/30 px-3 py-2">
          <h2 className="text-sm font-medium">分析已有聊天</h2>
          <p className="text-xs text-muted-foreground">拾礼档案分析仅支持双人私聊。群聊仍可在聊天浏览中查看。</p>
          <button type="button" className="text-xs text-primary underline underline-offset-2" onClick={onExitAnalysis}>返回聊天浏览</button>
        </div>
      )}
      <div className="flex h-14 shrink-0 items-center border-b border-border/30 px-3">
        <div className="relative flex w-full items-center">
          <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" aria-hidden="true" />
          <Input
            aria-label="搜索会话"
            placeholder="搜索会话"
            className="h-8 w-full border-none bg-muted/50 pl-8 text-xs focus-visible:ring-1"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/30 px-3 py-1.5">
        {onToggleRecent ? (
          <button type="button" className="inline-flex items-center gap-1 rounded py-1 text-xs font-medium" aria-expanded={recentExpanded} aria-controls={listId} onClick={onToggleRecent}>
            <ChevronDown className={cn("size-3.5 transition-transform", !recentExpanded && "-rotate-90")} aria-hidden="true" />最近会话
          </button>
        ) : <h3 className="py-1 text-xs font-medium">最近会话</h3>}
        <button type="button" className="inline-flex items-center gap-1 rounded py-1 text-xs text-muted-foreground hover:text-foreground" aria-pressed={hidePreviews} onClick={onTogglePreviews}>
          {hidePreviews ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
          隐藏消息预览
        </button>
      </div>
      {needle && <p className="px-3 pt-2 text-xs text-muted-foreground">搜索结果</p>}
      <div id={listId} className={cn("min-h-0 flex-1 overflow-hidden pt-2", !showList && "hidden")}>
        {showList && (isLoading ? (
          <div className="p-4 text-center text-sm text-muted-foreground">加载中...</div>
        ) : isError ? (
          <div className="p-4 text-center text-sm text-muted-foreground">会话加载失败</div>
        ) : !filteredSessions.length ? (
          <div className="p-4 text-center text-sm text-muted-foreground">{needle ? '没有匹配的会话' : privateOnly ? '没有可分析的双人私聊' : '暂无会话'}</div>
        ) : (
          <Virtuoso
            style={{ height: '100%' }}
            data={filteredSessions}
            computeItemKey={(_, session) => session.talker}
            itemContent={(_, session) => (
              <div className="py-0.5">
                <SessionItem
                  session={session}
                  hidePreview={hidePreviews}
                  isActive={activeTalker === session.talker}
                  onClick={() => onSelect(session.talker)}
                  onDelete={() => handleDelete(session.talker)}
                />
              </div>
            )}
          />
        ))}
      </div>
    </section>
  )
}
