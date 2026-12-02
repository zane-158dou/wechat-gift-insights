import type { Session } from "@/types"
import { cn } from "@/lib/utils"
import { formatSessionTime } from "@/lib/date"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"
import { EmojiText } from "./EmojiText"
import { Trash2 } from "lucide-react"

interface SessionItemProps {
  session: Session
  isActive?: boolean
  hidePreview?: boolean
  onClick?: () => void
  onDelete?: (e: React.MouseEvent) => void
}

export function SessionItem({ session, isActive, hidePreview, onClick, onDelete }: SessionItemProps) {
  const lastTime = session.lastMessage?.createTime || Date.parse(session.lastTime) / 1000
  return (
    <div
      onClick={onClick}
      className={cn(
        "group flex items-center gap-3 p-3 cursor-pointer hover:bg-accent/50 transition-colors rounded-lg mx-2 relative",
        isActive && "bg-accent"
      )}
    >
      <div className="relative">
        <Avatar className="w-12 h-12 rounded-lg">
          <AvatarImage src={session.smallHeadURL || session.avatar} alt={session.name} className="object-cover" />
          <AvatarFallback className="rounded-lg">{session.name?.slice(0, 1)}</AvatarFallback>
        </Avatar>
        {session.unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 bg-red-500 text-white text-[10px] px-1.5 py-0.5 rounded-full min-w-[18px] text-center border-2 border-background font-medium shadow-sm">
            {session.unreadCount > 99 ? '99+' : session.unreadCount}
          </span>
        )}
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex justify-between items-start mb-1">
          <EmojiText
            text={session.name || session.talkerName || ""}
            className="font-medium truncate text-sm text-foreground block pr-6"
          />
          <span className="text-[10px] text-muted-foreground whitespace-nowrap ml-2">
            {formatSessionTime(lastTime)}
          </span>
        </div>
        {!hidePreview && (
          <div className="text-xs text-muted-foreground truncate">
            <EmojiText text={session.lastMessage?.content || "[图片]"} className="truncate block" />
          </div>
        )}
      </div>

      {onDelete && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            onDelete(e)
          }}
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md bg-background p-2 text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
          title="删除会话"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      )}
    </div>
  )
}
