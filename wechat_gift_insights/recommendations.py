"""Evidence-led gift directions, separate from verified merchant products.

Domain fields follow the ideas documented in docs/reference-projects.md. All
rules and text here are independently written. Planning thresholds below are
product-design heuristics, NOT scraped prices, inventory or delivery promises.
"""

from datetime import datetime
import hashlib
from urllib.parse import urlencode

from .gifts import GiftRequest, keyword, recommend


# title, topic terms, actual components, planning threshold, practical tip
DIRECTIONS = (
    ("便携手动磨豆机", ("咖啡", "磨豆", "手冲"), ("磨豆机", "手磨"), 200,
     "先确认是否已有磨豆机，再核对重量、调节刻度和清洁方式。"),
    ("咖啡豆小份品鉴组合", ("咖啡", "磨豆", "手冲"), ("咖啡豆", "品鉴豆"), 0,
     "先问常喝的烘焙度、是否需要代磨；小份组合更方便尝试。"),
    ("咖啡器具旅行收纳包", ("咖啡", "磨豆", "手冲", "旅行咖啡"), ("收纳包",), 0,
     "核对已有器具的尺寸，避免购买装不下的收纳包。"),
    ("便携咖啡称", ("咖啡", "手冲"), ("咖啡称", "电子秤"), 160,
     "确认是否已有称，比较体积、计时功能与充电方式。"),
    ("茶叶小份品鉴组合", ("茶", "品茗"), ("茶叶",), 0,
     "根据明确喜欢的茶类选，不用昂贵礼盒代替口味匹配。"),
    ("便携泡茶杯", ("茶", "品茗", "泡茶"), ("茶杯", "泡茶杯"), 120,
     "核对容量、茶水分离方式和清洗便利性。"),
    ("指定书单中的纸质书", ("阅读", "读书", "小说", "文学", "书籍"), ("书", "纸质书"), 0,
     "先确认书名、译本和是否已经买过，可以附上手写书签。"),
    ("阅读灯", ("阅读", "读书", "小说", "书籍"), ("阅读灯", "台灯"), 180,
     "结合使用空间挑选，核对供电方式与退换货条件。"),
    ("书签与书套", ("阅读", "读书", "小说", "书籍"), ("书签", "书套"), 0,
     "挑对方常用书本的尺寸和已明确喜欢的图案。"),
    ("手账本与书写配件", ("手账", "文具", "写字", "画画"), ("手账本", "笔"), 0,
     "先确认纸张规格、常用笔型及是否已经囤了很多同类。"),
    ("便携画具收纳", ("画画", "绘画", "水彩", "素描"), ("画具收纳", "收纳包"), 0,
     "匹配现有画具尺寸，耗材最好使用对方已认可的型号。"),
    ("常用乐器的配件", ("音乐", "吉他", "钢琴", "乐器"), ("乐器配件",), 0,
     "先问乐器型号、配件规格，不替对方挑需要试手感的主器材。"),
    ("音乐主题实体唱片", ("音乐", "黑胶", "唱片"), ("唱片",), 200,
     "确认喜欢的音乐人、版本及是否有对应播放设备。"),
    ("运动毛巾与收纳", ("运动", "健身", "跑步", "瑜伽"), ("毛巾", "运动收纳"), 0,
     "围绕已在进行的运动选择，先确认材质和尺寸偏好。"),
    ("运动水壶", ("运动", "健身", "跑步", "徒步"), ("水壶", "水杯"), 120,
     "核对容量、重量及对方是否已有常用水杯。"),
    ("轻便户外收纳袋", ("露营", "徒步", "户外", "旅行"), ("收纳袋",), 0,
     "匹配实际活动和背包容量，先从确定需要的小物开始。"),
    ("露营灯", ("露营", "户外"), ("露营灯",), 200,
     "确认是否已有灯，以及对续航、重量和使用场景的要求。"),
    ("烘焙测量小工具", ("烘焙", "做饭", "料理", "烹饪"), ("量勺", "量杯", "烘焙工具"), 0,
     "先看已经拥有的工具，确认常做的食谱和所需规格。"),
    ("食谱书与料理笔记", ("烘焙", "做饭", "料理", "烹饪"), ("食谱书", "料理笔记"), 0,
     "挑对方愿意尝试的菜系，附上一顿共同做饭的安排。"),
    ("摄影配件收纳", ("摄影", "拍照", "相机"), ("相机收纳", "收纳包"), 0,
     "先确认机身、镜头或手机配件的型号与尺寸。"),
    ("照片打印与相册", ("摄影", "拍照", "照片", "纪念", "手作"), ("相册", "照片打印"), 0,
     "选双方愿意保存的照片，定制前确认尺寸及制作周期。"),
    ("已确认喜欢的桌游", ("桌游", "游戏"), ("桌游",), 160,
     "确认是否已拥有、常玩人数和语言版本。"),
    ("指定 IP 的小周边", ("游戏", "动漫", "周边", "手办"), ("周边",), 0,
     "必须先确认具体 IP 与角色，核对正版来源和退换规则。"),
    ("小束鲜花与手写卡片", ("鲜花", "花束", "花艺"), ("鲜花", "花束"), 0,
     "按已表达的花种偏好挑选，提前确认花店配送范围。"),
)


# Labels that contain a topic word without being about that topic
# (奶茶 is a drink, not tea leaves; 茶几 is furniture).
TOPIC_FALSE_FRIENDS = {
    "茶": ("奶茶", "果茶", "茶几", "茶餐厅", "茶话会", "下午茶"),
    "运动": ("运动鞋", "运动服", "运动裤"),
    "音乐": ("音乐节",),
}


def _topic_match(topic, label):
    term, text = keyword(topic), keyword(label)
    for word in TOPIC_FALSE_FRIENDS.get(topic, ()):
        text = text.replace(keyword(word), "")
    return bool(term) and term in text


def _active(preferences):
    return [p for p in preferences if p["level"] in {"direct", "user_confirmed"}
            and p["status"] not in {"historical", "conflicted"}]


def _evidence(items):
    found = {}
    for item in items:
        for evidence in item.get("evidence", []):
            found.setdefault((evidence["message_id"], evidence["quote"]), evidence)
    return list(found.values())[:4]


def _blocked(terms, fields):
    return any(keyword(term) and keyword(term) in keyword(field) for term in terms for field in fields)


def _search_url(query):
    return "https://s.taobao.com/search?" + urlencode({"q": query})


def ownership_question(label, role="partner"):
    suffix = hashlib.sha256((role + ":" + label).encode()).hexdigest()[:12]
    return {"id": "owns_" + suffix, "question": f"收礼人现在已经有「{label}」了吗？",
            "role": role, "reason": "避免重复购买，确认后会更新候选方向。",
            "options": ["还没有", "已经有了", "不确定"], "label": label, "evidence": []}


def gift_directions(preferences, request, blocked):
    positive = [p for p in _active(preferences) if p["kind"] in {"want", "like"}
                and not _blocked(blocked, [p["label"]])]
    cards = []
    matched_wishes = set()
    budget = float(request.budget)
    for title, topics, components, planning_threshold, tip in DIRECTIONS:
        matches = [p for p in positive if any(_topic_match(t, p["label"]) for t in topics)]
        # A long owned-item name can contain a shorter component (e.g.
        # 便携磨豆机 -> 磨豆机), but owning 手冲壶 must not block the topic 手冲.
        # Single-character components (书, 笔) are too broad: owning 书桌 or
        # 笔记本电脑 says nothing about books or pens. Matches the hosted version.
        component_conflict = any(len(keyword(c)) >= 2 and keyword(c) in keyword(b)
                                 for b in blocked for c in components)
        if not matches or _blocked(blocked, (title, *topics, *components)) or component_conflict:
            continue
        exact = [p for p in matches if (keyword(p["label"]) in keyword(title)
                 or keyword(title) in keyword(p["label"])
                 or any(keyword(c) in keyword(p["label"]) for c in components))]
        matched_wishes.update(p["label"] for p in exact if p["kind"] == "want")
        score = sum(4 if p["kind"] == "want" else 2 for p in matches[:3])
        score += 9 if any(p["kind"] == "want" for p in exact) else 0
        score += 4 if exact else 0
        # This is an openly documented idea-ordering heuristic, never a claim
        # that a merchant will sell this item for the requested amount.
        score += 3 if planning_threshold and budget >= planning_threshold else 0
        score -= 18 if planning_threshold and budget < planning_threshold else 0
        reason = ("对应明确愿望：" if any(p["kind"] == "want" for p in exact) else "根据已确认的兴趣延伸：")
        reason += "、".join(p["label"] for p in (exact or matches)[:3])
        warnings = [tip, "这是选品方向，搜索结果价格、库存与到货时间需要在平台核对。"]
        if planning_threshold and budget < planning_threshold:
            warnings.append("当前采用小预算排序；这一器材方向请先核价，超出预算就跳过。")
        cards.append((score, title, {
            "title": title, "query": title, "reason": reason,
            "price_note": f"本次预算上限 ¥{request.budget:.2f}；尚未取得商品报价",
            "search_url": _search_url(title), "link_type": "marketplace_search",
            "evidence": _evidence(exact or matches), "warnings": warnings,
            "source": "策划规则 + 已确认线索", "planning_tier": "small" if budget < 200 else "standard",
        }))
    for p in positive:
        if p["kind"] != "want" or p["label"] in matched_wishes:
            continue
        title = p["label"]
        cards.append((18, title, {
            "title": title, "query": title, "reason": "来自收礼人的明确愿望或用户确认：" + title,
            "price_note": f"本次预算上限 ¥{request.budget:.2f}；尚未取得商品报价",
            "search_url": _search_url(title), "link_type": "marketplace_search",
            "evidence": p["evidence"], "warnings": ["确认是否已购买、具体型号与可接受的替代款。",
                                                        "搜索入口不代表商品已经核验或保证有货。"],
            "source": "明确愿望", "planning_tier": "custom",
        }))
    # Sparse evidence can legitimately yield fewer than three suggestions.
    cards.sort(key=lambda row: (-row[0], row[1]))
    seen = set()
    result = []
    for _, title, card in cards:
        normalized = keyword(title)
        if normalized not in seen:
            seen.add(normalized)
            result.append(card)
    return result[:5]


def recommend_for_report(report, request: GiftRequest, products=(), *, recipient="partner", answers=None):
    """Apply recipient preferences and factual product constraints, then add ideas."""
    if report["profiles"][recipient].get("limits", {}).get("hard_constraints_omitted"):
        raise ValueError("收礼人的忌讳、已有物品或冲突线索超出报告容量；请缩短日期范围后重新分析，再生成选礼建议。")
    answers = answers or {}
    preferences = report["profiles"][recipient]["preferences"]
    latest = max((datetime.fromisoformat(p["last_seen"]) for p in preferences if p.get("last_seen")), default=None)
    result = recommend(preferences, request, products, latest, allow_unknown_delivery=True)
    result["recipient"] = recipient
    result["ideas"] = gift_directions(preferences, request, result["excluded_terms"])
    result["catalog_count"] = len(products)
    result["recommendation_basis"] = (
        "商品卡使用提供的商品目录，预算为硬筛选；选品方向采用公开的预算档位规则，不代表市场报价。"
    )
    result["search_terms"] = [{**p, "search_url": _search_url(p["query"])} for p in result["search_terms"]]
    styles = report["profiles"][recipient]["expressions"].get("style", {})
    boundaries = styles.get("表达具体边界", {})
    boundary_evidence = boundaries.get("evidence", []) if boundaries.get("level") == "observed" else []
    result["delivery_style_evidence"] = boundary_evidence
    advice = []
    if boundary_evidence:
        advice.append("尊重收礼人说过的庆祝边界，先确认时间和场地，再安排送出。")
    if any(any(word in e["quote"] for word in ("安静", "公开", "唱生日歌", "低调")) for e in boundary_evidence):
        advice.append("优先考虑私下送礼，避免未经同意的公开庆祝。")
    sender = "self" if recipient == "partner" else "partner"
    if any("卡片" in p["label"] or "手写" in p["label"] for p in _active(report["profiles"][sender]["preferences"])):
        advice.append("送礼人提过喜欢手写表达，可以附一张说明选礼缘由的卡片。")
    if request.intent:
        advice.append("卡片围绕你想表达的「" + request.intent + "」，用一件具体的小事说明。")
    if request.style:
        advice.append("本次送礼方式偏好：" + request.style + "。")
    celebration_id = "celebration_" + recipient
    celebration_answer = answers.get(celebration_id)
    if (any(q.get("id") == celebration_id for q in report.get("questions", []))
            and celebration_answer in {"私下送", "一起体验", "公开庆祝"}):
        advice.append("根据你补充的庆祝偏好，本次采用「" + celebration_answer + "」的方式安排送礼。")
    if request.deliver_by:
        advice.append(f"最晚送达日为 {request.deliver_by}；到货信息未确认的商品请先联系商家。")
    result["delivery_advice"] = advice or ["先确认收礼人愿意接受的送礼方式，再决定是否安排惊喜。"]
    questions = []
    for p in _active(preferences):
        if p["kind"] != "want":
            continue
        if any(q["kind"] == "owns" and keyword(p["label"]) == keyword(q["label"]) for q in _active(preferences)):
            continue
        q = ownership_question(p["label"], recipient)
        q["evidence"] = p["evidence"]
        if answers.get(q["id"]) not in {"还没有", "已经有了"}:
            questions.append(q)
    result["questions"] = questions[:3]
    if result["products"]:
        result["next_step"] = "比较商品与原话依据；下单前核对最终价格、店铺、库存和到货时间。"
    elif result["ideas"]:
        result["next_step"] = "已根据画像整理选品方向。可打开淘宝搜索，或导入团队核验的商品目录进行具体商品匹配。"
    else:
        result["next_step"] = "目前没有足够的已确认线索。先补充一条收礼人的明确愿望或兴趣，再生成推荐。"
    return result
