"""Synthetic demonstration conversation; never a real user's messages."""

import csv
from html import escape
from io import StringIO
import json


MESSAGES = (
    ("2026-11-03 20:10", "我", "周末想一起做些什么？"),
    ("2026-11-03 20:12", "对方", "我特别喜欢手冲咖啡。"),
    ("2026-11-03 20:13", "我", "好呀，我们找家店坐坐？"),
    ("2026-11-03 20:15", "对方", "家里已经有手冲壶了。"),
    ("2026-11-03 20:16", "对方", "我想买一台便携磨豆机，不过我还没选好。"),
    ("2026-11-03 20:18", "我", "我更喜欢实用的礼物。"),
    ("2026-11-03 20:20", "对方", "我不喜欢浓香香薰。"),
    ("2026-11-10 20:00", "对方", "周六要不要一起试这支新咖啡豆？"),
    ("2026-11-10 20:04", "我", "辛苦了，这几天我来安排。"),
    ("2026-11-10 20:06", "对方", "好期待！"),
    ("2026-11-10 20:08", "我", "我喜欢亲手写卡片。"),
    ("2026-11-10 20:10", "对方", "生日想安静过，别在店里唱生日歌。"),
)


def sample(input_format="txt"):
    if input_format == "txt":
        text = "\n".join(f"[{time}] {sender}: {body}" for time, sender, body in MESSAGES) + "\n"
    elif input_format == "csv":
        stream = StringIO(newline="")
        writer = csv.writer(stream)
        writer.writerow(["timestamp", "sender", "text"])
        writer.writerows(MESSAGES)
        text = stream.getvalue()
    elif input_format == "json":
        text = json.dumps({"messages": [{"timestamp": t, "sender": s, "text": b}
                                         for t, s, b in MESSAGES]}, ensure_ascii=False, indent=2)
    elif input_format == "html":
        text = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>虚构聊天样例</title><body>\n'
        text += "\n".join(f'<div data-sender="{escape(s)}" data-timestamp="{escape(t)}">{escape(b)}</div>'
                          for t, s, b in MESSAGES)
        text += "\n</body></html>\n"
    else:
        raise ValueError("请选择 txt、csv、json 或 html 样例。")
    return {"text": text, "format": input_format, "filename": "birthday-chat." + input_format,
            "synthetic": True}
