import argparse
from datetime import date
import json
import os
from pathlib import Path
import sys

from . import GiftRequest, analyze, load_catalog, load_chat, parse_chat
from .importer import MAX_INPUT_BYTES, decode_chat_bytes, import_warnings
from .model import ChatModel
from .report import to_markdown


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="本地微信聊天画像与送礼推荐")
    commands = parser.add_subparsers(dest="command", required=True)
    web = commands.add_parser("serve", help="启动三步浏览器界面：聊天导入、画像确认、选礼")
    web.add_argument("--host", choices=("127.0.0.1", "localhost"), default="127.0.0.1")
    web.add_argument("--port", type=int, default=8765)
    web.add_argument("--open", action="store_true", help="启动后打开浏览器")
    web.add_argument("--env-file", type=Path, default=Path(".env"), help="可选的本地模型配置文件")
    for command, help_text in (
        ("structure", "生成脱敏的结构化聊天 JSON"),
        ("analyze", "生成双方画像、互动观察和可选的送礼建议"),
    ):
        sub = commands.add_parser(command, help=help_text)
        sub.add_argument("chat", help="TXT / CSV / JSON / HTML 文件（UTF-8 或 GB18030）。用 - 读取文本。")
        sub.add_argument("--self-name", default="我", help="本人在导出文本中的昵称")
        sub.add_argument("--partner-name", help="对方在导出文本中的昵称")
        sub.add_argument("--output", type=Path, help="保存到新文件，默认输出到终端")
        if command == "analyze":
            sub.add_argument("--format", choices=("json", "markdown"), default="json")
            sub.add_argument("--occasion", help="生日、纪念日或具体节日")
            sub.add_argument("--budget", help="最高预算，单位为元")
            sub.add_argument("--deliver-by", help="最晚送达日期，YYYY-MM-DD")
            sub.add_argument("--style", default="", help="偏好的送礼方式，如实用、手作或体验")
            sub.add_argument("--intent", default="", help="想表达的心意，如感谢或庆祝")
            sub.add_argument("--exclude", default=[], action="append", help="额外排除的商品关键词，可重复")
            sub.add_argument("--catalog", type=Path, help="人工核验或获授权来源的商品目录 JSON")
            sub.add_argument("--edits", type=Path, help="按 README 格式保存的人工画像修改 JSON")
            sub.add_argument("--model", help="启用 Chat Completions 兼容模型并指定模型名")
            sub.add_argument("--model-url", help="模型端点，默认读取 WGI_MODEL_URL，否则使用本机 Ollama")
            sub.add_argument("--allow-remote", action="store_true", help="允许把所选脱敏片段发送到配置的远程模型")
    return parser


def _warn(text: str, input_format: str) -> None:
    try:
        warnings = import_warnings(text, input_format)
    except ValueError:
        return  # parse_chat reports the actual error.
    for warning in warnings:
        print("提示：" + warning, file=sys.stderr)


def _read_chat(args):
    labels = {"self_name": args.self_name, "partner_name": args.partner_name}
    if args.chat != "-":
        path = Path(args.chat)
        chat = load_chat(path, **labels)
        if path.suffix.lower() != ".zip":
            with path.open("rb") as stream:
                _warn(decode_chat_bytes(stream.read(MAX_INPUT_BYTES + 1)), path.suffix.lower().removeprefix("."))
        return chat
    raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    if len(raw) > MAX_INPUT_BYTES:
        raise ValueError("聊天文本超过 64 MiB，请按日期拆分。")
    chat = parse_chat(raw.decode("utf-8-sig"), **labels)
    _warn(raw.decode("utf-8-sig"), "txt")
    return chat


def _gift(args) -> GiftRequest | None:
    if not (args.occasion or args.budget or args.deliver_by or args.style or args.intent or args.exclude or args.catalog):
        return None
    if not args.occasion or not args.budget:
        raise ValueError("生成送礼建议时，请同时提供 --occasion 和 --budget。")
    try:
        deliver_by = date.fromisoformat(args.deliver_by) if args.deliver_by else None
    except ValueError:
        raise ValueError("最晚送达日期请使用 YYYY-MM-DD，例如 2026-11-26。") from None
    return GiftRequest(args.occasion, args.budget, deliver_by,
                       args.style, tuple(args.exclude), args.intent)


def _edits(path: Path | None) -> list[dict]:
    if not path:
        return []
    with path.open("rb") as stream:
        raw = stream.read(64 * 1024 + 1)
    try:
        if len(raw) <= 64 * 1024:
            return json.loads(raw.decode("utf-8-sig"))
    except (ValueError, RecursionError):
        pass
    raise ValueError("画像修改须为 64 KiB 以内的 UTF-8 JSON。")


def _model(args) -> ChatModel | None:
    if not args.model:
        if args.model_url or args.allow_remote:
            raise ValueError("配置模型端点时请同时提供 --model。")
        return None
    return ChatModel(
        args.model_url or os.environ.get("WGI_MODEL_URL") or "http://127.0.0.1:11434/v1/chat/completions",
        args.model, os.environ.get("WGI_MODEL_KEY", ""), args.allow_remote,
    )


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        if args.command == "serve":
            from .service import load_environment
            from .web import serve

            if not 0 <= args.port <= 65535:
                raise ValueError("端口须为 0 至 65535。")
            load_environment(args.env_file)
            serve(host=args.host, port=args.port, open_browser=args.open)
            return 0
        chat = _read_chat(args)
        if args.command == "structure":
            document = chat.to_dict()
        else:
            document = analyze(chat, gift=_gift(args), catalog=load_catalog(args.catalog) if args.catalog else (),
                               edits=_edits(args.edits), model=_model(args))
        output = (to_markdown(document) if getattr(args, "format", "json") == "markdown"
                  else json.dumps(document, ensure_ascii=False, indent=2) + "\n")
        if args.output:
            with args.output.open("x", encoding="utf-8", newline="\n") as stream:
                stream.write(output)
        else:
            sys.stdout.write(output)
        return 0
    except FileExistsError:
        print("输出文件已存在，请选择一个新文件名。", file=sys.stderr)
    except UnicodeError:
        print("请提供 UTF-8 文件。", file=sys.stderr)
    except OSError as exc:
        print(f"读写文件失败：{exc.strerror or type(exc).__name__}", file=sys.stderr)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
    return 2


def console() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    return main()


if __name__ == "__main__":
    raise SystemExit(console())

