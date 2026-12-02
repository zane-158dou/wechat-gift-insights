import { ShiliPanel } from "@/components/chat/ShiliPanel"
import { ShiliQuickGift } from "@/components/chat/ShiliQuickGift"
import { getChatWorkspace, isPrivateSession } from "@/shili/chat-workspace"
import { SessionList } from "@/components/chat/SessionList"
import { MessageList } from "@/components/chat/MessageList"
import { useAppStore } from "@/stores/app"
import { cn } from "@/lib/utils"
import { RefreshCw, ArrowLeft, Smile, PlusCircle, Mic, Gift, Download, Sparkles, ImageIcon, Images, BrainCircuit, MessageSquareQuote, MoreHorizontal, Archive } from "lucide-react"
import { Button } from "@/components/ui/button"
import { systemApi, mediaApi } from "@/api"
import { toast } from "sonner"
import { aiApi } from "@/api/ai"
import { createPortal } from "react-dom"
import { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { useSessions } from "@/hooks/useSession"
import { useMessages } from "@/hooks/useChatLog"
import { useNavigate, useLocation, useSearchParams } from "react-router-dom"
import { AnalysisPanel } from "@/components/analysis/AnalysisPanel"
import { ExportModal } from "@/components/chat/ExportModal"
import { AISummaryModal } from "@/components/ai/AISummaryModal"
import { AISimulateChat } from "@/components/ai/AISimulateChat"
import { SessionGalleryModal } from "@/components/chat/SessionGalleryModal"

export default function Chat() {
  const isMobile = useAppStore((state) => state.isMobile)
  const navigate = useNavigate()
  const { key: locationKey } = useLocation()
  const [params, setParams] = useSearchParams()
  const activeTalker = params.get('talker')
  const workspace = getChatWorkspace(params)
  const existingMode = workspace === 'existing'
  const [hidePreviews, setHidePreviews] = useState(true)
  const [browseExpanded, setBrowseExpanded] = useState(true)
  const [expandedZipLocation, setExpandedZipLocation] = useState<string | null>(null)
  const zipExpanded = expandedZipLocation === locationKey
  const [shiliTool, setShiliTool] = useState<{ type: 'zip' | 'manual' | 'private-gift' | 'recent'; locationKey: string } | null>(null)
  const tool = shiliTool?.locationKey === locationKey ? shiliTool.type : null
  const zipMode = !existingMode && (workspace === 'archive' || tool === 'zip')
  const openTool = (type: NonNullable<typeof shiliTool>['type']) => {
    if (type === 'zip' && !zipMode) setExpandedZipLocation(null)
    setShiliTool({ type, locationKey })
  }
  const closeTool = () => setShiliTool(null)
  const setWorkspace = (next: 'archive' | 'existing' | 'browse') => {
    closeTool()
    setParams(next === 'browse' ? {} : { shili: next })
  }
  const setActiveTalker = (talker: string | null) => {
    closeTool()
    const next = new URLSearchParams()
    if (existingMode) next.set('shili', 'existing')
    if (talker) next.set('talker', talker)
    else if (workspace === 'archive') next.set('shili', 'archive')
    setParams(next)
  }
  const [isSyncing, setIsSyncing] = useState(false)
  const [showAnalysis, setShowAnalysis] = useState(false)
  const [showExportModal, setShowExportModal] = useState(false)
  // AI States
  const [showAISummary, setShowAISummary] = useState(false)
  const [aiSummary, setAiSummary] = useState("")
  const [isSummarizing, setIsSummarizing] = useState(false)
  const [showAISimulate, setShowAISimulate] = useState(false)
  const [showSessionGallery, setShowSessionGallery] = useState(false)
  const [showMoreMenu, setShowMoreMenu] = useState(false)
  const [voiceExport, setVoiceExport] = useState<{
    active: boolean
    total: number
    current: number
    existing: number
    transcribed: number
    failed: number
    progress: number
    status: string
  }>({ active: false, total: 0, current: 0, existing: 0, transcribed: 0, failed: 0, progress: 0, status: "" })
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const [menuPos, setMenuPos] = useState({ top: 0, right: 0 })

  const openMoreMenu = useCallback(() => {
    if (moreButtonRef.current) {
      const rect = moreButtonRef.current.getBoundingClientRect()
      setMenuPos({
        top: rect.bottom + 4,
        right: window.innerWidth - rect.right,
      })
    }
    setShowMoreMenu(true)
  }, [])

  const handleAISummarize = async (timeRange?: string) => {
    if (!activeTalker) return
    setShowAISummary(true)
    setIsSummarizing(true)
    try {
      const res = await aiApi.summarize({ 
        talker: activeTalker,
        time_range: timeRange
      })
      setAiSummary(res)
    } catch (err) {
      console.error("AI Summarize failed:", err)
      setAiSummary("AI 总结失败，请检查后端 AI 配置是否正确。")
    } finally {
      setIsSummarizing(false)
    }
  }

  const handleSessionCache = async () => {
    if (!activeTalker) return
    try {
      await mediaApi.startCache('session', activeTalker)
      window.dispatchEvent(new CustomEvent('image-cache-start'))
      toast.success("会话图片预加载已启动。")
    } catch (err) {
      console.error("Failed to start session cache:", err)
      toast.error("启动会话缓存失败")
    }
  }

  const { data: sessions = [] } = useSessions()
  const activeSession = sessions.find(s => s.talker === activeTalker)
  const isGroupChat = !!activeTalker && (activeTalker.toLowerCase().includes('@chatroom') || activeSession?.isChatRoom || activeSession?.type === 'group')
  const canAnalyzeActive = !!activeSession && isPrivateSession(activeSession)
  const showConversation = !!activeTalker && (!existingMode || canAnalyzeActive)
  const { data: allMessages = [] } = useMessages(showConversation ? activeTalker : null)
  const recentExpanded = existingMode || (zipMode ? zipExpanded : browseExpanded)
  const emptyActions = (
    <section className="w-full max-w-xl space-y-4 rounded-xl border bg-background p-5 shadow-sm sm:p-7">
      <Archive className="size-7 text-primary" aria-hidden="true" />
      <h1 className="text-xl font-semibold text-foreground">拾礼 · 档案分析</h1>
      <p className="text-sm leading-relaxed text-muted-foreground">导入 WeTrace 导出的完整聊天 ZIP，整理双人聊天中的人物线索，再用它们辅助选礼。</p>
      <Button className="gap-2" aria-haspopup="dialog" onClick={() => openTool('zip')}>
        <Archive className="size-4" aria-hidden="true" />导入聊天 ZIP
      </Button>
      <p className="text-xs leading-relaxed text-muted-foreground">ZIP 在本机读取。离线分析不会上传聊天；只有选择模型分析并明确确认，才会向配置的模型服务发送所需聊天片段。</p>
      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
        <Button variant="outline" size="sm" onClick={() => setWorkspace('existing')}>分析已有聊天</Button>
        <Button variant="ghost" size="sm" className="gap-1.5" aria-haspopup="dialog" onClick={() => openTool('manual')}>
          <Gift className="size-4" aria-hidden="true" />手动选礼（不读取聊天）
        </Button>
        {workspace === 'archive' && <Button variant="ghost" size="sm" onClick={() => setWorkspace('browse')}>返回聊天浏览</Button>}
      </div>
    </section>
  )

  const contactAvatar = useMemo(() => {
    if (!activeTalker) return ""
    const session = sessions.find(s => s.talker === activeTalker)
    if (session?.avatar) return session.avatar
    
    // Fallback: find from messages
    const msg = allMessages.find(m => m.sender === activeTalker)
    return msg?.smallHeadURL || msg?.bigHeadURL || mediaApi.getAvatarUrl(`avatar/${activeTalker}`)
  }, [activeTalker, sessions, allMessages])

  const selfAvatar = useMemo(() => {
    const msg = allMessages.find(m => m.isSelf)
    if (msg) return msg.smallHeadURL || msg.bigHeadURL || mediaApi.getAvatarUrl(`avatar/${msg.sender}`)
    return ""
  }, [allMessages])
  
  const displayName = useMemo(() => {
    if (!activeTalker) return ""
    const session = sessions.find(s => s.talker === activeTalker)
    return session ? (session.name || session.talkerName) : activeTalker
  }, [activeTalker, sessions])

  const handleSync = async () => {
    try {
      setIsSyncing(true)
      await systemApi.decrypt()
      // Refresh the page or data? For now just alert success
      toast.success("同步成功！")
      window.location.reload()
    } catch (error: any) {
      console.error("Sync failed:", error)
      const message = error.message || "同步失败，请检查控制台。"
      toast.error(message)
    } finally {
      setIsSyncing(false)
    }
  }

  const handleExportRequest = (type: string, range: { type: 'all' | 'custom', start?: string, end?: string }) => {
    if (!activeTalker) return

    let timeRangeParam = ''
    if (range.type === 'custom' && range.start && range.end) {
      timeRangeParam = `&time_range=${range.start}~${range.end}`
    }

    if (type === 'complete') {
      void handleCompleteExport(range)
      return
    }

    if (type === 'json') {
      const url = `/api/v1/messages?talker_id=${activeTalker}&limit=1000000${timeRangeParam}`
      const a = document.createElement('a')
      a.href = url
      a.download = `messages_${activeTalker}.json`
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
    } else if (type === 'forensic') {
      const url = `/api/v1/export/forensic?talker=${activeTalker}&name=${encodeURIComponent(displayName)}${timeRangeParam}`
      window.open(url, '_blank')
    } else {
      const formatParam = type !== 'html' ? `&format=${type}` : ''
      const url = `/api/v1/export/chat?talker=${activeTalker}&name=${encodeURIComponent(displayName)}${formatParam}${timeRangeParam}`
      window.open(url, '_blank')
    }
  }

  const handleCompleteExport = async (range: { type: 'all' | 'custom', start?: string, end?: string }) => {
    if (!activeTalker) return
    const timeRange = range.type === 'custom' && range.start && range.end
      ? `${range.start}~${range.end}`
      : undefined
    setVoiceExport({
      active: true,
      total: 0,
      current: 0,
      existing: 0,
      transcribed: 0,
      failed: 0,
      progress: 1,
      status: "正在创建完整归档任务...",
    })
    const loadingToast = toast.loading("正在扫描语音消息...")
    try {
      let job = await mediaApi.startCompleteExport({
        talker: activeTalker,
        name: displayName,
        timeRange,
      })
      while (job.status === 'running') {
        setVoiceExport({
          active: true,
          total: job.totalVoices,
          current: job.current,
          existing: job.existingText,
          transcribed: job.transcribed,
          failed: job.failed,
          progress: job.progress,
          status: job.message,
        })
        await new Promise(resolve => window.setTimeout(resolve, 900))
        job = await mediaApi.getCompleteExport(job.id)
      }
      if (job.status === 'failed') {
        throw new Error(job.error || job.message || '完整导出失败')
      }
      setVoiceExport({
        active: true,
        total: job.totalVoices,
        current: job.current,
        existing: job.existingText,
        transcribed: job.transcribed,
        failed: job.failed,
        progress: 100,
        status: job.message,
      })
      const a = document.createElement('a')
      a.href = mediaApi.getCompleteExportDownloadUrl(job.id)
      a.style.display = 'none'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      toast.success("完整聊天记录已生成", { id: loadingToast })
      window.setTimeout(() => {
        setVoiceExport({ active: false, total: 0, current: 0, existing: 0, transcribed: 0, failed: 0, progress: 0, status: "" })
      }, 2600)
    } catch (error: any) {
      console.error("Complete export failed:", error)
      setVoiceExport(current => ({ ...current, progress: 100, status: `导出失败：${error.message || '未知错误'}` }))
      toast.error(`完整导出失败：${error.message || '未知错误'}`, { id: loadingToast })
      window.setTimeout(() => {
        setVoiceExport({ active: false, total: 0, current: 0, existing: 0, transcribed: 0, failed: 0, progress: 0, status: "" })
      }, 4000)
    }
  }
  
  return (
    <div className="flex h-full w-full">
      <div className={cn(
        "flex flex-col flex-shrink-0 border-r border-border bg-background transition-all duration-300",
        isMobile
          ? (showConversation ? "w-0 overflow-hidden" : "w-full")
          : "w-[320px]"
      )}>
        {isMobile && !showConversation && !existingMode && <div className="shrink-0 overflow-y-auto p-3 max-h-[55%]">{emptyActions}</div>}
        <SessionList
          privateOnly={existingMode}
          hidePreviews={hidePreviews}
          onTogglePreviews={() => setHidePreviews(value => !value)}
          recentExpanded={recentExpanded}
          onToggleRecent={existingMode ? undefined : () => {
            if (zipMode) setExpandedZipLocation(zipExpanded ? null : locationKey)
            else setBrowseExpanded(value => !value)
          }}
          onSelect={setActiveTalker}
          onExitAnalysis={() => setWorkspace('browse')}
        />
      </div>

      <div className={cn(
        "flex-1 min-w-0 bg-muted/30 flex flex-col h-full overflow-hidden",
        isMobile && !showConversation && "hidden"
      )}>
        {showConversation && activeTalker ? (
          <>
            <div className="min-h-14 flex-wrap gap-x-3 gap-y-1 py-1.5 flex-shrink-0 border-b border-border/30 bg-background/50 backdrop-blur-md flex items-center justify-between px-4">
              <div className="flex min-w-0 max-w-full items-center gap-2">
                {isMobile && (
                  <Button 
                    variant="ghost" 
                    size="icon" 
                    className="w-8 h-8"
                    onClick={() => setActiveTalker(null)}
                  >
                    <ArrowLeft className="w-5 h-5" />
                  </Button>
                )}
                <h2 className="font-medium text-sm truncate">{displayName}</h2>
              </div>
              <div className="ml-auto flex max-w-full flex-wrap items-center gap-1 xl:gap-2 [&>button]:max-xl:px-2 [&>button:not(:first-child)>span]:max-xl:sr-only">
                {canAnalyzeActive && (
                  <>
                    <Button size="sm" variant="secondary" aria-haspopup="dialog" className="gap-1.5 border border-primary/20 font-semibold" onClick={() => openTool('recent')}>
                      <Archive className="size-4" aria-hidden="true" /><span>分析已有聊天</span>
                    </Button>
                    <Button size="sm" variant="ghost" className="gap-1.5" title="拾礼快选" aria-haspopup="dialog" onClick={() => openTool('private-gift')}>
                      <Gift className="size-4" aria-hidden="true" /><span>拾礼快选</span>
                    </Button>
                  </>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-2 text-primary hover:bg-primary/10"
                  onClick={() => handleAISummarize()}
                  title="AI 总结最近对话"
                >
                  <BrainCircuit className="w-4 h-4" />
                  <span className="text-xs font-bold">AI 总结</span>
                </Button>

                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-2 text-primary hover:bg-primary/10"
                  onClick={() => navigate(`/enhanced-tools?talker=${encodeURIComponent(activeTalker)}`)}
                  title="打开当前会话增强工具"
                >
                  <Sparkles className="w-4 h-4" />
                  <span className="text-xs font-bold">增强</span>
                </Button>

                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-2 text-muted-foreground hover:text-primary"
                  onClick={() => setShowSessionGallery(true)}
                  title="查看当前会话图片"
                >
                  <Images className="w-4 h-4" />
                  <span className="text-xs">图片</span>
                </Button>

                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-2 text-muted-foreground hover:text-primary"
                  onClick={() => setShowExportModal(true)}
                  title="导出聊天记录"
                >
                  <Download className="w-4 h-4" />
                  <span className="text-xs">导出</span>
                </Button>

                {/* More dropdown */}
                <Button
                  ref={moreButtonRef}
                  variant="ghost"
                  size="sm"
                  className="gap-1 text-muted-foreground hover:text-primary"
                  onClick={openMoreMenu}
                  title="更多操作"
                >
                  <MoreHorizontal className="w-4 h-4" />
                  <span className="text-xs">更多</span>
                </Button>
                {showMoreMenu && createPortal(
                  <>
                    <div className="fixed inset-0 z-[140]" onClick={() => setShowMoreMenu(false)} />
                    <div className="fixed z-[150] bg-card border rounded-lg shadow-lg py-1 w-44" style={{ top: menuPos.top, right: menuPos.right }}>
                        {/* AI 功能 */}
                        <div className="px-3 py-1 text-[10px] text-muted-foreground font-medium uppercase tracking-wider">AI 功能</div>
                        {!isGroupChat && (
                          <button
                            className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                            onClick={() => { setShowAISimulate(true); setShowMoreMenu(false) }}
                          >
                            <MessageSquareQuote className="w-4 h-4 text-primary" />
                            模拟对话
                          </button>
                        )}
                        <button
                          className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                          onClick={() => { setShowAnalysis(true); setShowMoreMenu(false) }}
                        >
                          <Sparkles className="w-4 h-4 text-primary" />
                          会话分析
                        </button>

                        <div className="border-t my-1" />
                        {/* 媒体 */}
                        <div className="px-3 py-1 text-[10px] text-muted-foreground font-medium uppercase tracking-wider">媒体</div>
                        <button
                          className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                          onClick={() => { handleSessionCache(); setShowMoreMenu(false) }}
                        >
                          <ImageIcon className="w-4 h-4" />
                          加载图片
                        </button>
                        <button
                          className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                          onClick={() => { setShowSessionGallery(true); setShowMoreMenu(false) }}
                        >
                          <Images className="w-4 h-4" />
                          查看图片
                        </button>
                        <button
                          className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                          onClick={async () => {
                            if (!activeTalker) return
                            setShowMoreMenu(false)
                            
                            const voiceIds = allMessages
                              .filter(msg => msg.type === 34 && msg.contents?.voice)
                              .map(msg => String(msg.contents!.voice))

                            if (voiceIds.length === 0) {
                              toast.error("当前页面未发现语音消息")
                              return
                            }

                            const loadingToast = toast.loading(`正在准备导出 ${voiceIds.length} 条语音...`)
                            setVoiceExport({
                              active: true,
                              total: voiceIds.length,
                              current: 0,
                              existing: 0,
                              transcribed: 0,
                              failed: 0,
                              progress: 8,
                              status: "正在读取语音索引...",
                            })
                            let currentProgress = 8
                            const progressTimer = window.setInterval(() => {
                              currentProgress = Math.min(88, currentProgress + Math.max(1, Math.round((90 - currentProgress) * 0.08)))
                              setVoiceExport((current) => ({
                                ...current,
                                progress: currentProgress,
                                status: currentProgress < 35
                                  ? "正在准备语音文件..."
                                  : currentProgress < 70
                                    ? "正在打包 ZIP..."
                                    : "正在等待浏览器下载...",
                              }))
                            }, 700)
                            try {
                              const blob = await mediaApi.exportVoices({
                                talker: activeTalker,
                                name: displayName,
                                ids: voiceIds
                              })
                              window.clearInterval(progressTimer)
                              setVoiceExport({
                                active: true,
                                total: voiceIds.length,
                                current: voiceIds.length,
                                existing: 0,
                                transcribed: 0,
                                failed: 0,
                                progress: 96,
                                status: "ZIP 已生成，正在触发下载...",
                              })
                              
                              const url = window.URL.createObjectURL(blob)
                              const a = document.createElement('a')
                              a.href = url
                              a.download = `voices_${displayName}_${new Date().toISOString().split('T')[0]}.zip`
                              document.body.appendChild(a)
                              a.click()
                              window.URL.revokeObjectURL(url)
                              document.body.removeChild(a)
                              
                              setVoiceExport({
                                active: true,
                                total: voiceIds.length,
                                current: voiceIds.length,
                                existing: 0,
                                transcribed: 0,
                                failed: 0,
                                progress: 100,
                                status: "导出完成",
                              })
                              window.setTimeout(() => {
                                setVoiceExport({ active: false, total: 0, current: 0, existing: 0, transcribed: 0, failed: 0, progress: 0, status: "" })
                              }, 1600)
                              toast.success("语音导出成功", { id: loadingToast })
                            } catch (err: any) {
                              window.clearInterval(progressTimer)
                              console.error("Export voices failed:", err)
                              setVoiceExport({
                                active: true,
                                total: voiceIds.length,
                                current: 0,
                                existing: 0,
                                transcribed: 0,
                                failed: voiceIds.length,
                                progress: 100,
                                status: "导出失败",
                              })
                              window.setTimeout(() => {
                                setVoiceExport({ active: false, total: 0, current: 0, existing: 0, transcribed: 0, failed: 0, progress: 0, status: "" })
                              }, 2200)
                              toast.error(`导出失败: ${err.message}`, { id: loadingToast })
                            }
                          }}
                        >
                          <Mic className="w-4 h-4" />
                          导出语音
                        </button>

                        <div className="border-t my-1" />
                        {/* 其他 */}
                        <div className="px-3 py-1 text-[10px] text-muted-foreground font-medium uppercase tracking-wider">其他</div>
                        <button
                          className="w-full px-3 py-2 text-sm text-left hover:bg-muted/50 transition-colors flex items-center gap-2"
                          onClick={() => { handleSync(); setShowMoreMenu(false) }}
                          disabled={isSyncing}
                        >
                          <RefreshCw className={cn("w-4 h-4", isSyncing && "animate-spin")} />
                          {isSyncing ? '正在同步...' : '同步数据'}
                        </button>
                      </div>
                  </>,
                  document.body
                )}
              </div>
            </div>
            
            <div className="flex-1 overflow-hidden relative">
              <MessageList />
              {showAISimulate && !isGroupChat && (
                <AISimulateChat 
                  talker={activeTalker} 
                  displayName={displayName} 
                  contactAvatar={contactAvatar}
                  selfAvatar={selfAvatar}
                  onClose={() => setShowAISimulate(false)} 
                />
              )}
            </div>

            {/* Dummy Input Area */}
            {(!showAISimulate || isGroupChat) && (
              <div className="flex-shrink-0 bg-background border-t border-border/30 px-6 py-6 pb-safe">
                <div className="flex items-center gap-4">
                  <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground rounded-full hover:bg-muted h-10 w-10">
                    <Mic className="w-6 h-6" />
                  </Button>
                  
                  <div className="flex-1 bg-muted/50 border border-border/50 rounded-lg h-12 px-4 flex items-center text-muted-foreground/60 text-base cursor-not-allowed select-none">
                    只读模式，无法发送消息
                  </div>

                  <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground rounded-full hover:bg-muted h-10 w-10">
                    <Smile className="w-6 h-6" />
                  </Button>
                  <Button variant="ghost" size="icon" className="shrink-0 text-muted-foreground rounded-full hover:bg-muted h-10 w-10">
                    <PlusCircle className="w-6 h-6" />
                  </Button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 overflow-y-auto p-5 sm:p-8">
            <div className="m-auto w-full max-w-xl">
              {existingMode ? (
                <section className="space-y-3 rounded-xl border bg-background p-6">
                  <h1 className="text-xl font-semibold">分析已有聊天</h1>
                  <p className="text-sm leading-relaxed text-muted-foreground">从左侧选择一位联系人，再点击聊天顶部的「分析已有聊天」。档案分析仅支持双人私聊；群聊仍可在聊天浏览中查看和使用原有工具。</p>
                  <Button variant="outline" size="sm" onClick={() => setWorkspace('archive')}>返回 ZIP 导入</Button>
                </section>
              ) : emptyActions}
            </div>
          </div>
        )}
      </div>

      {showAnalysis && showConversation && activeTalker && (
        <AnalysisPanel 
          talker={activeTalker} 
          onClose={() => setShowAnalysis(false)} 
        />
      )}

      {tool === 'zip' && <ShiliPanel source="zip" onClose={closeTool} />}
      {tool === 'recent' && activeTalker && canAnalyzeActive && (
        <ShiliPanel key={activeTalker} talker={activeTalker} name={displayName} onClose={closeTool} />
      )}
      {(tool === 'manual' || (tool === 'private-gift' && activeTalker && canAnalyzeActive)) && (
        <QuickGiftDialog onClose={closeTool} talker={tool === 'private-gift' ? activeTalker ?? undefined : undefined} name={tool === 'private-gift' ? displayName : undefined} />
      )}

      <ExportModal 
        isOpen={showConversation && showExportModal}
        onClose={() => setShowExportModal(false)}
        onExport={handleExportRequest}
      />

      <AISummaryModal
        isOpen={showConversation && showAISummary}
        onClose={() => setShowAISummary(false)}
        summary={aiSummary}
        isLoading={isSummarizing}
        onSummarize={handleAISummarize}
      />

      {showConversation && activeTalker && (
        <SessionGalleryModal
          talker={activeTalker}
          displayName={displayName}
          isOpen={showSessionGallery}
          onClose={() => setShowSessionGallery(false)}
        />
      )}

      {voiceExport.active && (
        <div className="fixed left-1/2 top-6 z-[220] w-[360px] max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-xl border bg-background p-4 shadow-2xl">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold">聊天记录完整导出</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {voiceExport.status}
              </div>
            </div>
            <div className="text-sm font-semibold tabular-nums">{voiceExport.progress}%</div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-all duration-500"
              style={{ width: `${voiceExport.progress}%` }}
            />
          </div>
          {voiceExport.total > 0 && (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
              <span>进度 {voiceExport.current}/{voiceExport.total}</span>
              {voiceExport.existing > 0 && <span>已有文字 {voiceExport.existing}</span>}
              {voiceExport.transcribed > 0 && <span>新识别 {voiceExport.transcribed}</span>}
              {voiceExport.failed > 0 && <span className="text-destructive">未识别 {voiceExport.failed}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function QuickGiftDialog({ talker, name, onClose }: { talker?: string; name?: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current
    const trigger = document.activeElement
    el?.showModal()
    return () => {
      el?.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  return (
    <dialog ref={dialog} aria-labelledby="chat-quick-gift-title" onCancel={(event) => { event.preventDefault(); onClose() }} className="fixed inset-0 m-auto max-h-[90vh] w-[min(48rem,calc(100%-2rem))] overflow-y-auto rounded-xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 id="chat-quick-gift-title" className="font-semibold">拾礼快选</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
      </div>
      <ShiliQuickGift talker={talker} name={name} initialMode="manual" />
    </dialog>
  )
}
