"""Gift-direction and merchant-filter tests using fictional catalog fixtures."""

from datetime import date
import unittest
from urllib.parse import parse_qs, urlsplit

from wechat_gift_insights import GiftRequest, analyze, parse_catalog, parse_chat
from wechat_gift_insights.analysis import Observation
from wechat_gift_insights.gifts import recommend
from wechat_gift_insights.recommendations import recommend_for_report


def catalog_row(identifier, name="便携磨豆机", price=100, **extra):
    # These product IDs are format-only fixtures, never shipped as a real catalog.
    return {"name": name, "url": f"https://item.taobao.com/item.htm?id={identifier}",
            "price_cny": price, "tags": ["便携磨豆机", "手冲咖啡"],
            "shop": "虚构测试店", "verified_on": "2026-11-23", **extra}


class RecommendationTests(unittest.TestCase):
    def coffee_report(self):
        return analyze(parse_chat("我: 最近想要什么？\n对方: 我喜欢手冲咖啡。\n"
                                  "对方: 我想买便携磨豆机。\n对方: 家里已经有手冲壶了。"))

    def test_budget_change_reorders_directions_without_claiming_merchant_prices(self):
        report = self.coffee_report()
        standard = recommend_for_report(report, GiftRequest("生日", 300))
        small = recommend_for_report(report, GiftRequest("生日", 150))
        self.assertEqual(standard["ideas"][0]["title"], "便携手动磨豆机")
        self.assertNotEqual(standard["ideas"][0]["title"], small["ideas"][0]["title"])
        self.assertEqual(standard["budget_cny"], "300.00")
        self.assertEqual(small["budget_cny"], "150.00")
        for result in (standard, small):
            self.assertEqual(result["products"], [])
            for idea in result["ideas"]:
                self.assertNotIn("price_cny", idea)
                self.assertIn("尚未取得商品报价", idea["price_note"])
                self.assertEqual(idea["link_type"], "marketplace_search")

    def test_selected_recipient_controls_preferences_and_evidence(self):
        report = analyze(parse_chat("我: 我喜欢画画。\n对方: 我喜欢手冲咖啡。"))
        for role, expected_topic, forbidden_topic in (("self", "画", "咖啡"), ("partner", "咖啡", "画")):
            with self.subTest(role=role):
                result = recommend_for_report(report, GiftRequest("生日", 300), recipient=role)
                self.assertTrue(any(expected_topic in item["title"] for item in result["ideas"]))
                self.assertFalse(any(forbidden_topic in item["title"] for item in result["ideas"]))
                self.assertEqual(result["recipient"], role)
                self.assertTrue(all(e["role"] == role for item in result["ideas"] for e in item["evidence"]))

    def test_owned_variant_and_disliked_components_exclude_duplicate_directions(self):
        report = analyze(parse_chat("我: 好\n对方: 我喜欢手冲咖啡。\n"
                                    "对方: 我已经有便携磨豆机了。\n对方: 我不喜欢咖啡豆。"))
        result = recommend_for_report(report, GiftRequest("生日", 300))
        titles = [item["title"] for item in result["ideas"]]
        self.assertTrue(titles, "Narrow exclusions should still allow suitable accessories")
        self.assertFalse(any("磨豆机" in title or "咖啡豆" in title for title in titles))
        self.assertIn("便携磨豆机", result["excluded_terms"])
        self.assertIn("咖啡豆", result["excluded_terms"])

    def test_unconfirmed_model_guess_never_drives_a_product_or_direction(self):
        class Model:
            def observe(self, messages):
                m = messages[-1]
                return [Observation("like", "手冲咖啡", m, "手冲装备挺方便", "inferred")], {"mode": "model-assisted"}

        conversation = parse_chat("我: 最近如何？\n对方: 手冲装备挺方便")
        report = analyze(conversation, model=Model())
        result = recommend_for_report(report, GiftRequest("生日", 300),
                                      parse_catalog([catalog_row("5001")]))
        self.assertEqual(result["ideas"], [])
        self.assertEqual(result["products"], [])
        self.assertEqual(result["search_terms"], [])
        confirmed = analyze(conversation, model=Model(), edits=[
            {"role": "partner", "action": "add", "kind": "like", "label": "手冲咖啡"},
        ])
        self.assertTrue(recommend_for_report(confirmed, GiftRequest("生日", 300))["ideas"])

    def test_verified_catalog_budget_and_known_late_delivery_are_hard_filters(self):
        products = parse_catalog([
            catalog_row("5001", price=150, estimated_delivery="2026-11-25"),
            catalog_row("5002", price="150.01", estimated_delivery="2026-11-25"),
            catalog_row("5003", price=80, estimated_delivery="2026-11-27"),
            catalog_row("5004", price=90),
            catalog_row("5005", price=80, estimated_delivery="2026-11-25", available=False),
        ])
        result = recommend_for_report(self.coffee_report(), GiftRequest("生日", 150, date(2026, 11, 26)), products)
        self.assertEqual({item["id"] for item in result["products"]}, {"5001", "5004"})
        self.assertTrue(all(float(item["price_cny"]) <= 150 for item in result["products"]))
        unknown = next(item for item in result["products"] if item["id"] == "5004")
        self.assertEqual(unknown["delivery_status"], "unverified")
        self.assertIsNone(unknown["estimated_delivery"])
        self.assertTrue(any("未核验" in warning for warning in unknown["warnings"]))

    def test_core_cli_default_remains_strict_on_unknown_delivery(self):
        report = self.coffee_report()
        products = parse_catalog([catalog_row("5001")])
        request = GiftRequest("生日", 300, date(2026, 11, 26))
        self.assertEqual(recommend(report["profiles"]["partner"]["preferences"], request, products, None)["products"], [])
        self.assertEqual(len(recommend_for_report(report, request, products)["products"]), 1)

    def test_unknown_custom_wish_preserves_original_evidence_and_search_query(self):
        report = analyze(parse_chat("我: 想买什么？\n对方: 我想买一套昆虫标本工具。"))
        result = recommend_for_report(report, GiftRequest("生日", 300))
        self.assertEqual(len(result["ideas"]), 1)
        idea = result["ideas"][0]
        self.assertEqual(idea["title"], "昆虫标本工具")
        self.assertEqual(idea["evidence"][0]["message_id"], "m000002")
        self.assertIn("昆虫标本工具", idea["evidence"][0]["quote"])
        self.assertEqual(parse_qs(urlsplit(idea["search_url"]).query)["q"], ["昆虫标本工具"])

    def test_missing_catalog_never_fabricates_a_product_link_or_price(self):
        result = recommend_for_report(self.coffee_report(), GiftRequest("生日", 300))
        self.assertEqual(result["catalog_count"], 0)
        self.assertEqual(result["products"], [])
        for card in result["ideas"] + result["search_terms"]:
            self.assertNotIn("url", card)
            self.assertNotIn("shop", card)
            self.assertNotIn("price_cny", card)
            link = urlsplit(card["search_url"])
            self.assertEqual((link.scheme, link.netloc, link.path), ("https", "s.taobao.com", "/search"))

    def test_conflicted_preferences_do_not_become_search_terms_or_ideas(self):
        report = analyze(parse_chat("我: 好\n对方: 我喜欢香薰。\n对方: 我不喜欢香薰。"))
        result = recommend_for_report(report, GiftRequest("生日", 300))
        self.assertEqual(result["products"], [])
        self.assertEqual(result["ideas"], [])
        self.assertEqual(result["search_terms"], [])
        self.assertIn("香薰", result["excluded_terms"])


if __name__ == "__main__":
    unittest.main()
