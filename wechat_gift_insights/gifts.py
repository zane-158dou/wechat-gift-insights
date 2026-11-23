"""Recommend products from a user-supplied catalog."""

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import parse_qs, urlsplit

from .importer import anonymize


DETAIL_HOSTS = {
    "item.taobao.com": ("淘宝", "/item.htm"),
    "h5.m.taobao.com": ("淘宝", "/awp/core/detail.htm"),
    "detail.tmall.com": ("天猫", "/item.htm"),
    "detail.tmall.hk": ("天猫", "/hk/item.htm"),
}


def keyword(text: str) -> str:
    return "".join(ch for ch in unicodedata.normalize("NFKC", text).casefold() if ch.isalnum())


def money(value: object) -> Decimal:
    try:
        amount = Decimal(str(value))
        if amount.is_finite() and 0 < amount <= 1_000_000 and amount == amount.quantize(Decimal("0.01")):
            return amount
    except (InvalidOperation, ValueError):
        pass
    raise ValueError("预算和价格须为大于零的人民币金额，最多两位小数。")


def _label(value: object, max_length=120) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise ValueError("请提供有效的商品名称、场景或关键词。")
    return " ".join(value.split())


def _labels(values: object) -> tuple[str, ...]:
    if not isinstance(values, (list, tuple)) or len(values) > 50:
        raise ValueError("标签须为数组，最多 50 项。")
    return tuple(dict.fromkeys(_label(value, 70) for value in values))


@dataclass(frozen=True)
class GiftRequest:
    occasion: str
    budget: Decimal
    deliver_by: date | None = None
    style: str = ""
    exclude: tuple[str, ...] = ()
    intent: str = ""

    def __post_init__(self):
        object.__setattr__(self, "occasion", _label(self.occasion, 50))
        object.__setattr__(self, "budget", money(self.budget))
        if self.deliver_by is not None and type(self.deliver_by) is not date:
            raise ValueError("请用 YYYY-MM-DD 表示最晚送达日期。")
        if self.style:
            object.__setattr__(self, "style", _label(self.style, 70))
        object.__setattr__(self, "exclude", _labels(self.exclude))
        if self.intent:
            object.__setattr__(self, "intent", anonymize(_label(self.intent, 100)))


@dataclass(frozen=True)
class Product:
    id: str
    name: str
    platform: str
    url: str
    price_cny: Decimal
    tags: tuple[str, ...]
    occasions: tuple[str, ...]
    styles: tuple[str, ...]
    estimated_delivery: date | None
    verified_on: date | None
    shop: str | None
    available: bool

    def to_dict(self) -> dict:
        return {
            "id": self.id, "name": self.name, "platform": self.platform, "url": self.url,
            "price_cny": format(self.price_cny, ".2f"), "shop": self.shop,
            "estimated_delivery": str(self.estimated_delivery) if self.estimated_delivery else None,
            "verified_on": str(self.verified_on) if self.verified_on else None,
        }


def _product_link(url: object) -> tuple[str, str, str]:
    invalid = ValueError("商品链接须为带数字 id 的淘宝或天猫 HTTPS 商品详情页。")
    if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\s<>()\\]", url):
        raise invalid
    try:
        parts = urlsplit(url)
        entry = DETAIL_HOSTS.get(parts.netloc)
        if parts.scheme != "https" or not entry or parts.path != entry[1]:
            raise invalid
        ids = parse_qs(parts.query, keep_blank_values=True, max_num_fields=64).get("id", [])
        if len(ids) != 1 or not re.fullmatch(r"[1-9][0-9]{0,29}", ids[0]):
            raise invalid
    except ValueError:
        raise invalid from None
    return entry[0], ids[0], f"https://{parts.netloc}{parts.path}?id={ids[0]}"


def _day(value: object) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\d", value):
        return date.fromisoformat(value)
    raise ValueError("商品日期须为 YYYY-MM-DD。")


def parse_catalog(payload: object) -> tuple[Product, ...]:
    """Read a JSON-compatible list of product cards and validate link provenance."""
    if isinstance(payload, dict):
        payload = payload.get("products")
    if not isinstance(payload, list) or len(payload) > 3000:
        raise ValueError("商品目录须含商品数组，上限 3,000 项。")
    items = {}
    for number, row in enumerate(payload, 1):
        try:
            if not isinstance(row, dict):
                raise ValueError("商品条目须为对象。")
            platform, id, url = _product_link(row.get("url"))
            if row.get("platform", platform) != platform or str(row.get("id", id)) != id or id in items:
                raise ValueError("商品 ID 重复，或商品 ID / 平台与链接不一致。")
            available = row.get("available", True)
            if type(available) is not bool:
                raise ValueError("available 须为布尔值。")
            items[id] = Product(
                id, _label(row.get("name")), platform, url, money(row.get("price_cny")),
                _labels(row.get("tags", [])), _labels(row.get("occasions", [])),
                _labels(row.get("styles", [])), _day(row.get("estimated_delivery")),
                _day(row.get("verified_on")), _label(row["shop"]) if row.get("shop") else None,
                available,
            )
        except ValueError as exc:
            raise ValueError(f"商品目录第 {number} 项无效。{exc}") from exc
    return tuple(items.values())


def load_catalog(path: str | Path) -> tuple[Product, ...]:
    with Path(path).open("rb") as stream:
        raw = stream.read(4 * 1024 * 1024 + 1)
    if len(raw) > 4 * 1024 * 1024:
        raise ValueError("商品目录超过 4 MiB。")
    try:
        document = json.loads(raw.decode("utf-8-sig"))
    except (ValueError, RecursionError) as exc:
        raise ValueError("商品目录须为 UTF-8 JSON。") from exc
    return parse_catalog(document)


def _contained(label: str, fields: tuple[str, ...]) -> bool:
    term = keyword(label)
    return bool(term) and any(term in field for field in fields)


def _priority(preference: dict, latest: datetime | None) -> float:
    priority = 4 if preference["kind"] == "want" else 2
    if preference["level"] == "user_confirmed":
        priority += 1
    if preference["last_seen"] and latest:
        age = (latest - datetime.fromisoformat(preference["last_seen"])).days
        priority += 0.5 * max(0, 1 - max(0, age) / 180)
    return priority + min(preference["support_count"], 3) * 0.1


def _evidence(matches: list[dict]) -> list[dict]:
    seen = {}
    for match in matches:
        for quote in match["evidence"]:
            seen.setdefault(quote["message_id"], quote)
    return list(seen.values())[:4]


def recommend(preferences: list[dict], request: GiftRequest, products: tuple[Product, ...],
              latest: datetime | None, *, allow_unknown_delivery: bool = False) -> dict:
    direct = [p for p in preferences if p["level"] != "inferred" and p["status"] != "historical"]
    blocked = request.exclude + tuple(p["label"] for p in direct
                                      if p["kind"] in {"avoid", "owns"} or p["status"] == "conflicted")
    from .analysis import expand_allergens
    blocked = tuple(dict.fromkeys(blocked + expand_allergens([p["label"] for p in direct if p["kind"] == "avoid"])))
    blocked_keywords = tuple(filter(None, map(keyword, blocked)))
    positive = [p for p in direct if p["kind"] in {"want", "like"}
                and p["status"] != "conflicted"
                and not any(block in keyword(p["label"]) for block in blocked_keywords)]
    positive.sort(key=lambda p: (-_priority(p, latest), p["label"]))
    ranked = []
    for product in products:
        if not product.available or product.price_cny > request.budget:
            continue
        if request.deliver_by:
            if product.estimated_delivery and product.estimated_delivery > request.deliver_by:
                continue
            if not product.estimated_delivery and not allow_unknown_delivery:
                continue
        if product.occasions and keyword(request.occasion) not in tuple(map(keyword, product.occasions)):
            continue
        fields = tuple(map(keyword, (product.name, *product.tags)))
        if any(_contained(item, fields) for item in blocked):
            continue
        matches = [p for p in positive if _contained(p["label"], fields)]
        if not matches:
            continue
        style_match = _contained(request.style, tuple(map(keyword, product.styles))) if request.style else False
        intent_match = _contained(request.intent, tuple(map(keyword, product.styles))) if request.intent else False
        score = sum(_priority(p, latest) for p in matches[:3]) + style_match + intent_match + bool(product.occasions) * 0.3
        card = product.to_dict()
        card.update({
            "reason": "符合收礼人的线索：" + "、".join(p["label"] for p in matches[:3]),
            "matches_style": style_match,
            "matches_intent": intent_match,
            "evidence": _evidence(matches),
            "delivery_status": "catalog_estimate" if product.estimated_delivery else "unverified",
            "warnings": (["到货日期未核验，请先在商品页确认能否按时送达。"]
                         if not product.estimated_delivery else ["到货日期来自商品目录，请向商家再次确认。"])
                         + ([] if product.verified_on else ["商品目录未记录核验日期，请确认价格和库存。"]),
        })
        ranked.append((score, product.price_cny, product.id, card))
    ranked.sort(key=lambda item: (-item[0], item[1], item[2]))
    search = [{"query": p["label"], "evidence": p["evidence"]} for p in positive[:5]]
    return {
        "occasion": request.occasion, "budget_cny": format(request.budget, ".2f"),
        "deliver_by": str(request.deliver_by) if request.deliver_by else None,
        "sender_style": request.style, "sender_intent": request.intent,
        "products": [card for _, _, _, card in ranked[:5]], "excluded_terms": list(dict.fromkeys(blocked)),
        "search_terms": search,
        "next_step": (
            "下单前请在商品页核对价格、库存和到货时间。" if ranked else
            "按上面的选品关键词补充商品目录，或调整筛选条件。" if search else
            "请确认收礼人最近想要什么、是否已有同款。"
        ),
    }

