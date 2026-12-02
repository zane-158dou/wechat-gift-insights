"""Validate source metadata before dropping non-text rows or masking identities."""

ID_KEYS = ('sender_id', 'senderId', 'senderWxid', 'senderUsername')
NAME_KEYS = ('senderName', 'sender', 'sender_name', '发送者', '发言人', '昵称', 'name')
SYSTEM_TYPES = ('system', '系统消息', '10000', '10002')


def identifier(row, keys):
    values = set()
    for key in keys:
        value = row.get(key)
        if value is None or value == '':
            continue
        if type(value) not in (int, str) or not str(value).strip():
            raise ValueError('无效的 ID；请使用完整整数或字符串，不能使用浮点数。')
        values.add(str(value).strip())
    if len(values) > 1:
        raise ValueError('同一记录包含互相矛盾的 ID。')
    return next(iter(values), '')


def check_manifest(meta, size):
    for key in ('sync', 'pagination'):
        if isinstance(meta.get(key), dict):
            check_manifest(meta[key], size)
    for key in ('truncated', 'isTruncated', 'hasMore', 'has_more'):
        if key in meta and meta[key] not in (False, 0, '0', 'false'):
            raise ValueError('导出标记为截断、分页或状态不明，不能生成双人画像。')
    for key in ('messageCount', 'message_count', 'total', 'totalCount'):
        if key in meta and (type(meta[key]) is not int or meta[key] != size):
            raise ValueError('导出消息数量与清单不一致，请重新导出完整文件。')


def is_system(row):
    return any(str(row.get(key, '')).casefold() in SYSTEM_TYPES for key in ('message_type', 'type', 'typeName', '消息类型'))


def resolve_rows(rows, direction, *, legacy_wetrace=False):
    """Use account IDs when present; only bind an ID-less alias if unique."""
    aliases, labels, entries = {}, {}, []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('聊天包含无效消息。')
        if is_system(row):
            entries.append(('', '', None))
            continue
        # Native WeTrace senderId is shard-local, unlike senderWxid.
        stable_keys = ('sender_id', 'senderWxid', 'senderUsername') if legacy_wetrace else ID_KEYS
        sid = identifier(row, stable_keys)
        if legacy_wetrace and not sid:
            sid = identifier(row, ('sender',))
        lookup = {str(k).casefold(): v for k, v in row.items()}
        name = next((v.strip() for k in NAME_KEYS if isinstance(v := lookup.get(k.casefold()), str) and v.strip()), '')
        if sid:
            labels.setdefault(sid, name or sid)
            if name:
                aliases.setdefault(name, set()).add(sid)
        entries.append((sid, name, direction(row)))
    flags = {flag for _, _, flag in entries if flag is not None}
    # Old WeTrace hard-coded isSelf=false for both parties. Never ignore independent signals.
    advisory = legacy_wetrace and flags == {False} and all(not any(k in row for k in ('role','isSend','is_self','is_send','是否本人')) for row in rows)
    keys, directions, result = set(), {}, []
    for sid, name, flag in entries:
        ids = aliases.get(name, set())
        if not sid and len(ids) > 1:
            raise ValueError('重名发送者缺少稳定 ID，无法确定归属。')
        sid = sid or next(iter(ids), '')
        key = ('id', sid) if sid else ('name', name)
        label = labels[sid] if sid else name
        if sid and len(aliases.get(label, ())) > 1:
            label = sid
        if advisory:
            flag = None
        if sid or name:
            keys.add(key)
            if flag is not None and directions.setdefault(key, flag) != flag:
                raise ValueError('同一发送者的发送方向互相矛盾。')
        result.append((label, flag))
    if len(keys) > 2 or len(set(directions.values())) != len(directions):
        raise ValueError('发送者超过两位或两位发送者被标为同一方。')
    distinct_labels = {label for label, _ in result if label}
    if len(distinct_labels) != len(keys):
        raise ValueError('账号与昵称标签冲突，无法安全区分发送者。')
    return result
