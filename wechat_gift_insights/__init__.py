"""Local WeChat chat insights and evidence-linked gift recommendations."""

__version__ = "1.0.1"

from .analysis import analyze
from .gifts import GiftRequest, load_catalog, parse_catalog
from .importer import load_chat, parse_chat

__all__ = ["GiftRequest", "analyze", "load_catalog", "load_chat", "parse_catalog", "parse_chat"]
