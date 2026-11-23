"""Fictional regressions for allergy, already-ordered and colloquial constraints."""

import unittest

from wechat_gift_insights import GiftRequest, analyze, parse_chat
from wechat_gift_insights.analysis import expand_allergens
from wechat_gift_insights.recommendations import recommend_for_report


def partner_preferences(line):
    report = analyze(parse_chat(f"我: 最近怎么样\n小满: {line}\n", self_name="我", partner_name="小满"))
    return {(p["kind"], p["label"]) for p in report["profiles"]["partner"]["preferences"]}, report


class AllergyTests(unittest.TestCase):
    def test_first_person_allergies_become_avoid(self):
        cases = {"我对坚果过敏": "坚果", "我芒果过敏": "芒果", "我对虾过敏": "虾", "我不能吃海鲜": "海鲜",
                 "我一吃花生就起疹子": "花生", "我以前对牛奶过敏": "牛奶"}
        for line, label in cases.items():
            prefs, _ = partner_preferences(line)
            self.assertIn(("avoid", label), prefs, line)

    def test_allergy_is_current_even_when_phrased_in_the_past(self):
        _, report = partner_preferences("我以前对坚果过敏")
        allergy = [p for p in report["profiles"]["partner"]["preferences"] if p["label"] == "坚果"]
        self.assertTrue(allergy and allergy[0]["status"] != "historical")

    def test_negations_and_other_people_are_ignored(self):
        for line in ("我不过敏", "我对什么都不过敏", "我妈对花粉过敏", "他对芒果过敏", "我过敏已经好了"):
            prefs, _ = partner_preferences(line)
            self.assertFalse(any(kind == "avoid" for kind, _ in prefs), line)

    def test_allergen_family_is_excluded_from_gifts(self):
        self.assertIn("核桃", expand_allergens(["坚果"]))
        self.assertEqual(expand_allergens(["手冲壶"]), ("手冲壶",))
        _, report = partner_preferences("我对坚果过敏")
        gifts = recommend_for_report(report, GiftRequest("生日", 300), ())
        self.assertIn("核桃", gifts["excluded_terms"])


class ColloquialConstraintTests(unittest.TestCase):
    def test_already_ordered_item_is_owned(self):
        for line, label in (("Kindle我自己昨天已经下单了", "Kindle"), ("我已经下单了降噪耳机", "降噪耳机"),
                            ("我昨天已经买了相机", "相机")):
            prefs, _ = partner_preferences(line)
            self.assertIn(("owns", label), prefs, line)

    def test_colloquial_aversions(self):
        for line, label in (("我闻到香薰就头晕", "香薰"), ("我受不了香水", "香水"),
                            ("我才不喜欢那种花里胡哨的包呢", "花里胡哨的包")):
            prefs, _ = partner_preferences(line)
            self.assertIn(("avoid", label), prefs, line)

    def test_wanting_to_learn_is_not_a_gift_wish(self):
        prefs, _ = partner_preferences("我想学游泳但是一直没时间")
        self.assertFalse(any(kind == "want" for kind, _ in prefs))


if __name__ == "__main__":
    unittest.main()
