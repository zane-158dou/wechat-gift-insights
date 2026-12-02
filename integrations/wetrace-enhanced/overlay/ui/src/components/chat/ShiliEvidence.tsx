import { useId, useRef, useState } from "react"
import { Button } from "@/components/ui/button"

export type ShiliEvidenceEntry = { id?: string; speaker?: string; date?: string; text: string }

type ShiliEvidenceProps = {
  title: string
  entries?: readonly ShiliEvidenceEntry[]
  label?: string
  loading?: boolean
  error?: boolean
  onRevealChange?: (revealed: boolean) => void
}

export function ShiliEvidence({ title, entries, label = "查看证据", loading, error, onRevealChange }: ShiliEvidenceProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const headingId = useId()
  const descriptionId = useId()
  const originalsId = useId()
  const [open, setOpen] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const originals = entries?.filter((entry) => typeof entry?.text === "string" && entry.text.trim()) ?? []

  function setVisibility(value: boolean) {
    setRevealed(value)
    onRevealChange?.(value)
  }

  return (
    <>
      <Button ref={trigger} type="button" variant="outline" size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => {
        if (!dialog.current || dialog.current.open) return
        dialog.current.showModal()
        setOpen(true)
        closeButton.current?.focus()
      }}>{label}</Button>
      <dialog
        ref={dialog}
        aria-labelledby={headingId}
        aria-describedby={descriptionId}
        className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-md overflow-y-auto border-l bg-background p-5 text-foreground shadow-xl backdrop:bg-black/40"
        onCancel={event => event.stopPropagation()}
        onClose={() => {
          setOpen(false)
          setVisibility(false)
          trigger.current?.focus()
        }}
      >
        <header className="mb-4 flex items-start justify-between gap-3">
          <h2 id={headingId} className="min-w-0 break-words text-lg font-semibold">{title}</h2>
          <Button ref={closeButton} type="button" variant="outline" size="sm" onClick={() => dialog.current?.close()}>关闭</Button>
        </header>
        <p id={descriptionId} className="mb-4 text-sm text-muted-foreground">原文可能包含隐私，默认隐藏；没有原文时不会补写。</p>
        <Button type="button" variant="outline" size="sm" aria-expanded={revealed} aria-controls={originalsId} onClick={() => setVisibility(!revealed)}>
          {revealed ? "收起原文" : "展开原文"}
        </Button>
        <div id={originalsId} hidden={!revealed} className="mt-4">
          {revealed && (loading ? <p role="status" className="text-sm">正在读取原文…</p> :
            error ? <p role="status" className="text-sm">暂时无法读取原文。</p> :
              originals.length === 0 ? <p role="status" className="text-sm">暂无可核对的原文。</p> : (
                <ol className="space-y-3">
                  {originals.map((entry, index) => (
                    <li key={`${entry.id ?? "original"}-${index}`} className="rounded-md border p-3">
                      <div className="mb-1 flex flex-wrap gap-x-2 break-all text-xs text-muted-foreground">
                        <span>{entry.speaker || "发言人未知"}</span>
                        {entry.date && <span>{entry.date}</span>}
                      </div>
                      <blockquote className="whitespace-pre-wrap break-words text-sm">{entry.text}</blockquote>
                    </li>
                  ))}
                </ol>
              ))}
        </div>
      </dialog>
    </>
  )
}
