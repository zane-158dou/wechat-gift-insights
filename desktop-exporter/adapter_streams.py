"""Bounded local input primitives. ZIP support is deliberately single-disk ZIP32."""
from contextlib import contextmanager
from pathlib import PureWindowsPath
import ntpath
import stat
import struct
import unicodedata
import zipfile
import zlib

MIB = 1 << 20
LINE_LIMIT = 2 * MIB  # encoded bytes, including any BOM and line ending


def read_line(stream, limit=LINE_LIMIT):
    data = stream.readline(limit + 1)
    if len(data) > limit:
        raise ValueError('JSONL record exceeds the line limit.')
    return data


def _invalid():
    raise ValueError('Unsafe, ambiguous or incomplete ZIP export.')


def _directory(f, maximum, members, cd_limit):
    size = f.seek(0, 2)
    if size > maximum:
        _invalid()
    f.seek(max(0, size - 65557))
    tail = f.read(65557)
    at = tail.rfind(b'PK\x05\x06')
    if at < 0 or at + 22 > len(tail):
        _invalid()
    disk, cd_disk, entries, total, length, start, comment = struct.unpack_from('<4H2IH', tail, at + 4)
    end = size - len(tail) + at
    if (disk or cd_disk or total != entries or total > members or length > cd_limit
            or at + 22 + comment != len(tail) or start + length != end):
        _invalid()
    if end >= 20:
        f.seek(end - 20)
        if f.read(4) == b'PK\x06\x07':  # prevent ZipFile overriding the validated EOCD
            _invalid()
    f.seek(start)
    for _ in range(total):  # ZipFile iterates until byte exhaustion, not declared count
        head = f.read(46)
        if len(head) != 46 or head[:4] != b'PK\x01\x02' or head[34:36] != b'\0\0':
            _invalid()
        if f.seek(sum(struct.unpack_from('<3H', head, 28)), 1) > end:
            _invalid()
    if f.tell() != end:
        _invalid()
    return start


def _validate_names(infos, start):
    entries, parents, offsets = set(), {}, set()
    for i in infos:
        name = i.orig_filename
        if len(name) > 1024 or name.count('/') > 32:
            _invalid()
        parts = name.removesuffix('/').split('/')
        if ('\\' in name or PureWindowsPath(name).anchor or i.flag_bits & 1
                or stat.S_ISLNK(i.external_attr >> 16) or i.header_offset in offsets
                or not 0 <= i.header_offset < start):
            _invalid()
        offsets.add(i.header_offset)
        parent = 0
        for n, part in enumerate(parts):
            reserved = ntpath.isreserved(part) if hasattr(ntpath, 'isreserved') else PureWindowsPath(part).is_reserved()
            if (not part or part.endswith(('.', ' ')) or reserved
                    or any(ord(c) < 32 or c in ':*?"<>|' for c in part)):
                _invalid()
            key = (parent, unicodedata.normalize('NFC', part).casefold())
            shape = (part, n < len(parts) - 1 or name.endswith('/'))
            spelling, directory, parent = parents.setdefault(key, (*shape, len(parents) + 1))
            if (spelling, directory) != shape:
                _invalid()
        if key in entries:
            _invalid()
        entries.add(key)


@contextmanager
def open_zip(path, maximum, members, cd_limit):
    with path.open('rb') as f:
        start = _directory(f, maximum, members, cd_limit)
        with zipfile.ZipFile(f) as z:
            _validate_names(z.infolist(), start)
            yield z


def selected_bytes(z, info, limit):
    """Check actual selected data, without ZipExtFile's declared-length clipping."""
    if (info.file_size > limit or info.compress_size > limit + MIB or
            info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
        _invalid()
    f = z.fp
    f.seek(info.header_offset)
    head = f.read(30)
    if len(head) != 30 or head[:4] != b'PK\x03\x04':
        _invalid()
    flags, method = struct.unpack_from('<HH', head, 6)
    sizes = struct.unpack_from('<III', head, 14)
    n, extra = struct.unpack_from('<HH', head, 26)
    if (flags != info.flag_bits or flags & ~0x80e or method != info.compress_type or
            f.read(n).decode('utf8' if flags & 0x800 else 'cp437') != info.orig_filename or
            (not flags & 8 and sizes != (info.CRC, info.compress_size, info.file_size))):
        _invalid()
    f.seek(extra, 1)
    boundary = info._end_offset  # nearest next local header or central directory (CPython)
    if f.tell() + info.compress_size > boundary:
        _invalid()
    data = f.read(info.compress_size)
    if len(data) != info.compress_size:
        _invalid()
    if flags & 8:
        descriptor = f.read(min(16, boundary - f.tell()))
        expected = struct.pack('<III', info.CRC, info.compress_size, info.file_size)
        if descriptor not in (expected, b'PK\x07\x08' + expected):
            _invalid()
    if f.tell() != boundary:  # no hidden suffix/padding in the selected extent
        _invalid()
    if method == zipfile.ZIP_DEFLATED:
        inflater = zlib.decompressobj(-15)
        try:
            data = inflater.decompress(data, info.file_size + 1)
        except zlib.error as exc:
            raise ValueError('Invalid ZIP compression.') from exc
        if not inflater.eof or inflater.unused_data:
            _invalid()
    if len(data) != info.file_size or zlib.crc32(data) != info.CRC:
        _invalid()
    return data
