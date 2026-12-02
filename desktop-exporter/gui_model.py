"""Tk-free helpers for the export client. Unit-tested without a display."""
import json
from pathlib import Path

from exporter import date_bound

KIND_LABELS = {"all": "全部", "single": "单聊", "group": "群聊"}
STAGE_TEXT = {
    "read": "读取文件",
    "fetch": "上游导出",
    "download": "下载归档",
    "parse": "解析消息",
    "write": "写入标准文件",
    "private": "生成拾礼兼容文件",
    "done": "完成",
}
REASON_TEXT = {
    "group_chat": "群聊不进入双人画像",
    "unverified_sender_direction": "发言方向无法确认",
    "sender_conflict_or_multiple_senders": "发送者冲突，或出现第三方",
    "private_chat_not_confirmed_by_source": "来源未确认为单聊",
    "no_attributed_messages": "没有可归属到双方的消息",
    "over_32_mib": "超过拾礼导入的 32 MiB 上限",
    "message_over_shili_limit": "单条消息超过拾礼长度上限",
    "over_60000_source_rows": "超过拾礼的 60,000 条上限",
}


def yes_no(flag):
    return "是" if flag else "否"


def filter_targets(targets, query="", kind="all"):
    """Filter conversations by name/id substring and single/group kind. Never selects anything."""
    if kind not in KIND_LABELS:
        raise ValueError(f"unknown kind: {kind}")
    needle = (query or "").strip().casefold()
    result = []
    for t in targets:
        is_group = bool(t.get("group"))
        if kind == "single" and is_group:
            continue
        if kind == "group" and not is_group:
            continue
        if needle and needle not in f"{t.get('name', '')} {t.get('id', '')}".casefold():
            continue
        result.append(t)
    return result


def validate_date_range(start_text, end_text):
    """Return a user-facing message when the range cannot be used, otherwise None."""
    try:
        start = date_bound((start_text or "").strip())
        end = date_bound((end_text or "").strip(), True)
    except ValueError:
        return "日期格式应为 YYYY-MM-DD，例如 2026-01-31。"
    except OverflowError:
        return "日期超出可处理范围。"
    if start is not None and end is not None and start > end:
        return "开始日期不能晚于结束日期。"
    return None


def range_label(start_text, end_text):
    start, end = (start_text or "").strip(), (end_text or "").strip()
    if not start and not end:
        return "未限定（全部时间，请在确认前检查）"
    return f"{start or '最早'} 至 {end or '最近'}"


def participant_label(p):
    if p.get("is_self") is True:
        who = "本人"
    elif p.get("is_self") is False:
        who = "对方"
    else:
        who = "方向未知"
    return f"{who}：{p.get('name') or '（未命名）'}，{p.get('messages', 0):,} 条"


def result_lines(manifest):
    s = manifest.get("summary", {})
    dr = s.get("date_range") or {}
    lines = [
        f"导出消息：{manifest.get('exported_rows', 0):,} 条（读取 {manifest.get('input_rows', 0):,} 条）",
        f"会话数：{manifest.get('conversation_count', 0)}",
        f"可分析文字：{s.get('analyzable_text_count', 0):,} 条",
        f"时间范围：{dr.get('start') or '未知'} 至 {dr.get('end') or '未知'}",
        f"参与者：{s.get('participant_count', 0)} 人",
    ]
    lines += ["  " + participant_label(p) for p in s.get("participants", [])[:10]]
    return lines


def options_lines(manifest):
    o = manifest.get("options", {})
    return [f"内容选项：引用回复 {yes_no(o.get('include_quotes', True))} · 已有语音转写 {yes_no(o.get('include_voice_transcripts', True))} · 非文本消息 {yes_no(o.get('include_non_text', True))}"]


def missing_lines(manifest):
    s = manifest.get("summary", {})
    m = s.get("missing", {})
    rows = [
        (m.get("unknown_is_self"), "条消息无法确定发言方向（不进入双人画像）"),
        (m.get("unknown_sender"), "条消息缺少发送者（已保留，不猜测身份）"),
        (m.get("unknown_absolute_time"), "条消息没有可靠时区时间（未推断时区）"),
        (m.get("excluded_by_options"), "条消息按所选内容选项排除"),
        (m.get("exact_duplicate_rows"), "条完全重复的记录已去除"),
        (s.get("system_or_empty_count"), "条系统消息或空内容（不作为分析证据）"),
    ]
    return [f"{n:,} {text}" for n, text in rows if n]


def private_file_lines(manifest, directory=None):
    lines = []
    for item in manifest.get("shili_private_chat_files", []):
        name = item.get("conversation_name") or item.get("conversation_key", "")
        if item.get("status") == "ready":
            parties = item.get("parties") or {}
            path = item.get('file', '—')
            if directory is not None:
                path = (Path(directory) / path).as_posix()
            lines.append(f"已生成：{name}（{item.get('rows', 0):,} 条；本人 {parties.get('user') or '—'} / 对方 {parties.get('assistant') or '—'}）\n上传文件：{path}")
        else:
            lines.append(f"未生成拾礼兼容文件：{name}（{item.get('hint') or REASON_TEXT.get(item.get('reason'), item.get('reason') or '未知原因')}）")
    return lines


def read_preview(messages_jsonl, limit=20):
    """Stream the first messages from messages.jsonl for on-screen checking only."""
    rows = []
    remaining = 256 * 1024  # Display budget only; the underlying output is never shortened.
    with Path(messages_jsonl).open('rb') as f:
        while remaining and len(rows) < limit:
            line = f.readline(remaining + 1)
            if len(line) > remaining:
                rows.append(dict(time='', who='预览', name='', type='提示', text='达到预览字节上限，完整内容保留在导出文件。')); break
            remaining -= len(line)
            if not line:
                break
            if not line.strip():
                continue
            r = json.loads(line)
            who = "本人" if r.get("is_self") is True else ("对方" if r.get("is_self") is False else "未知")
            text = r.get("voice_transcript") or r.get("content") or ""
            if r.get("voice_transcript"):
                text = "[语音转写] " + text
            rows.append({
                "time": r.get("timestamp") or "",
                "who": who,
                "name": r.get("sender") or r.get("sender_id") or "",
                "type": r.get("type") or "",
                'text': text[:2000] + ('…（仅显示前 2,000 字）' if len(text) > 2000 else ''),
            })
    return rows


def format_preview(rows):
    return [f"{r['time'] or '无时间'}  {r['who']} {r['name']}  [{r['type']}]\n    {r['text']}" for r in rows]
