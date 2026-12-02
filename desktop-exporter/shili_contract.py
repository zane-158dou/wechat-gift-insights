"""Desktop writer policy for docs/import-contract-v1.md and the production web parser."""
import json

CONTRACT = 'import-contract-v1'
LIMITS = dict(max_file_bytes=32 << 20, max_messages=60_000, max_message_chars=256_000,
              max_token_chars=2 << 20, max_quote_chars=600)
# Only the Memobase website projection has these limits, not the general archive.
HINTS = {
    'over_32_mib':'超过 32 MiB；请按日期缩小单聊范围后重新导出。',
    'over_60000_source_rows':'超过 60,000 条原始记录；请按日期缩小单聊范围后重新导出。',
    'message_over_shili_limit':'单条正文超过 256,000 个 UTF-16 单元；请保留归档，核对并排除该记录后重新导出。',
    'quote_over_shili_limit':'引用超过 600 个 UTF-16 单元；请保留归档，可关闭引用选项后重新导出。',
    'token_over_shili_limit':'单个编码后的 JSON 字段超过网站 2 Mi 字符限制；请核对来源字段后重新导出。',
    'both_parties_required':'只有一方留下可归属记录，不能生成双人输入。',
    'both_parties_need_evidence':'至少一方没有可分析正文，不能生成双人输入。',
    'all_rows_excluded':'该会话的所有记录都被导出选项排除。',
}


# ECMAScript String.trim, as used by the site's sender and blank-text checks.
_JS_SPACE = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'


def web_trim(value):
    return value.strip(_JS_SPACE)


def utf16_len(s):
    return len(s.encode('utf-16-le')) // 2


def encode_record(record):
    """Site lexer counts raw JSON UTF-16 units, including escapes and quotes."""
    payload = json.dumps(record, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    if len(payload) > LIMITS['max_token_chars'] and any(
        isinstance(v, str) and utf16_len(json.dumps(v, ensure_ascii=False)) > LIMITS['max_token_chars']
        for v in record.values()
    ):
        return None
    return payload


def trailer(count):
    return b'\n]},"messageCount":' + str(count).encode('ascii') + b'}\n'
