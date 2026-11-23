"""Real loopback HTTP integration tests; no external model or merchant calls."""

from contextlib import contextmanager
from copy import deepcopy
from datetime import date, timedelta
from http.client import HTTPConnection
import json
import threading
import unittest
from unittest.mock import patch

from wechat_gift_insights.service import Settings
from wechat_gift_insights.web import AppServer


@contextmanager
def running_server(settings=None):
    with AppServer(("127.0.0.1", 0), settings) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            yield server
        finally:
            server.shutdown()
            thread.join(timeout=3)


class WebTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.context = running_server(Settings(model_key="test-secret-must-never-leak"))
        cls.server = cls.context.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.context.__exit__(None, None, None)

    def request(self, path, payload=None, *, headers=None, raw=None, server=None):
        server = server or self.server
        connection = HTTPConnection("127.0.0.1", server.server_port, timeout=4)
        post = payload is not None or raw is not None
        request_headers = {"Origin": f"http://127.0.0.1:{server.server_port}"}
        if post:
            request_headers.update({"Content-Type": "application/json", "X-WGI-Request": "1"})
        if headers:
            request_headers.update(headers)
        request_headers = {k: v for k, v in request_headers.items() if v is not None}
        body = raw if raw is not None else (json.dumps(payload, ensure_ascii=False).encode() if post else None)
        try:
            connection.request("POST" if post else "GET", path, body=body, headers=request_headers)
            response = connection.getresponse()
            content = response.read().decode("utf-8")
            data = json.loads(content) if response.getheader("Content-Type", "").startswith("application/json") else content
            return response.status, data, dict(response.getheaders())
        finally:
            connection.close()

    def success(self, path, payload=None, **kwargs):
        status, data, _ = self.request(path, payload, **kwargs)
        self.assertEqual(status, 200, data)
        return data

    def report(self, text="我: 好\n对方: 我喜欢手冲咖啡。\n对方: 我想买便携磨豆机。"):
        preview = self.success("/api/preview", {"text": text, "format": "txt", "consent": True})
        return self.success("/api/analyze", {"conversation": preview["conversation"], "consent": True, "use_model": False})

    def test_public_config_and_static_resources_do_not_leak_secrets(self):
        config = self.success("/api/config")
        self.assertFalse(config["model"]["configured"])
        self.assertNotIn("test-secret-must-never-leak", json.dumps(config))
        self.assertNotIn("key", config["model"])
        for path, mime, marker in (("/", "text/html", "拾礼"), ("/app.js", "text/javascript", "/api/analyze"),
                                   ("/app.css", "text/css", "body")):
            with self.subTest(path=path):
                status, body, headers = self.request(path)
                self.assertEqual(status, 200)
                self.assertTrue(headers["Content-Type"].startswith(mime))
                self.assertIn(marker, body)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        self.assertEqual(self.request("/../../.env")[0], 404)

    def test_all_four_samples_complete_inspect_preview_analyze_workflow(self):
        expected = None
        for fmt in ("txt", "csv", "json", "html"):
            with self.subTest(format=fmt):
                sample = self.success("/api/sample?format=" + fmt)
                self.assertTrue(sample["synthetic"])
                inspect = self.success("/api/inspect", {"text": sample["text"], "format": fmt})
                self.assertEqual(inspect["message_count"], 12)
                self.assertEqual(inspect["suggested_self_name"], "我")
                preview = self.success("/api/preview", {"text": sample["text"], "format": fmt, "consent": True})
                conversation = preview["conversation"]
                self.assertEqual(conversation["source_format"], fmt)
                report = self.success("/api/analyze", {"conversation": conversation, "consent": True, "use_model": False})
                self.assertEqual(report["conversation"]["message_count"], 12)
                self.assertEqual(len(report["template"]["sections"]), 6)
                self.assertEqual(report["semantic"]["mode"], "local-rules")
                self.assertFalse(report["privacy"]["raw_chat_saved"])
                self.assertFalse(report["privacy"]["server_persistence"])
                observed = {(role, p["kind"], p["label"]) for role, profile in report["profiles"].items()
                            for p in profile["preferences"]}
                expected = observed if expected is None else expected
                self.assertEqual(observed, expected)

    def test_preview_edits_removals_and_role_corrections_reach_analysis(self):
        preview = self.success("/api/preview", {
            "text": "阿禾: 我喜欢画画。\n小满: 我想买便携磨豆机。\n小满: 我不喜欢香薰。",
            "format": "txt", "self_name": "阿禾", "partner_name": "小满", "consent": True,
        })
        conversation = preview["conversation"]
        conversation["messages"] = conversation["messages"][:2]
        conversation["messages"][1].update(role="self", text="我想买咖啡杯。号码 13800138000")
        report = self.success("/api/analyze", {"conversation": conversation, "consent": True, "use_model": False})
        self.assertEqual(report["conversation"]["message_count"], 2)
        self.assertEqual(report["profiles"]["partner"]["message_count"], 0)
        self.assertEqual({p["label"] for p in report["profiles"]["self"]["preferences"]}, {"画画", "咖啡杯"})
        self.assertNotIn("13800138000", json.dumps(report, ensure_ascii=False))
        self.assertTrue(all(e["role"] == "self" for p in report["profiles"]["self"]["preferences"] for e in p["evidence"]))

    def test_http_recommendation_updates_budget_catalog_and_recipient(self):
        report = self.report("我: 我喜欢画画。\n对方: 我喜欢手冲咖啡。\n对方: 我想买便携磨豆机。")
        deadline = date.today() + timedelta(days=3)
        def product(identifier, price, **extra):
            return {"name": "便携磨豆机", "url": f"https://item.taobao.com/item.htm?id={identifier}",
                    "price_cny": price, "tags": ["便携磨豆机", "手冲咖啡"], "shop": "虚构测试店", **extra}
        catalog = [product("6001", 198), product("6002", 129),
                   product("6003", 90, estimated_delivery=str(deadline + timedelta(days=1)))]
        gift = {"occasion": "生日", "budget": "300", "recipient": "partner", "intent": "支持兴趣", "deliver_by": str(deadline)}
        standard = self.success("/api/recommend", {"report": report, "gift": gift, "catalog": catalog})
        self.assertEqual({p["id"] for p in standard["gifts"]["products"]}, {"6001", "6002"})
        small = self.success("/api/recommend", {"report": report, "gift": {**gift, "budget": "150"}, "catalog": catalog})
        self.assertEqual([p["id"] for p in small["gifts"]["products"]], ["6002"])
        self.assertNotEqual(standard["gifts"]["ideas"][0]["title"], small["gifts"]["ideas"][0]["title"])
        recipient_self = self.success("/api/recommend", {"report": report, "gift": {**gift, "recipient": "self"}})
        self.assertTrue(any("画" in item["title"] for item in recipient_self["gifts"]["ideas"]))
        self.assertFalse(any("咖啡" in item["title"] for item in recipient_self["gifts"]["ideas"]))

    def test_review_edits_and_owned_answer_exclude_current_wish(self):
        report = self.report()
        ownership = next(q for q in report["questions"] if q["id"].startswith("owns_"))
        result = self.success("/api/recommend", {"report": report,
            "edits": [{"role": "partner", "action": "add", "kind": "avoid", "label": "咖啡豆"}],
            "gift": {"occasion": "生日", "budget": 300, "answers": {ownership["id"]: "已经有了"}}})
        titles = [card["title"] for card in result["gifts"]["ideas"]]
        self.assertFalse(any("磨豆机" in title or "咖啡豆" in title for title in titles))
        owned = [p for p in result["report"]["profiles"]["partner"]["preferences"] if p["kind"] == "owns"]
        self.assertEqual(owned[0]["level"], "user_confirmed")
        exported = self.success("/api/export", {"report": result["report"], "format": "markdown"})["content"]
        self.assertIn(ownership["question"], exported)
        self.assertIn("本次排除", exported)
        self.assertIn("送出这份礼物的方式", exported)

    def test_confirming_changed_or_conflicted_item_preserves_both_evidence_sides(self):
        samples = (
            ("[2026-11-01 20:00] 我: 好\n[2026-11-01 20:01] 对方: 我喜欢香薰。\n"
             "[2026-11-02 20:00] 对方: 我不喜欢香薰。", "changed"),
            ("我: 好\n对方: 我喜欢香薰。\n对方: 我不喜欢香薰。", "conflicted"),
        )
        for text, previous_status in samples:
            with self.subTest(status=previous_status):
                report = self.report(text)
                previous = report["profiles"]["partner"]["preferences"][0]
                self.assertEqual(previous["status"], previous_status)
                reviewed = self.success("/api/review", {"report": report, "edits": [
                    {"role": "partner", "action": "add", "kind": "avoid", "label": "香薰"},
                ]})
                current = reviewed["profiles"]["partner"]["preferences"][0]
                self.assertEqual((current["level"], current["status"]), ("user_confirmed", "active"))
                self.assertTrue(current["evidence"])
                self.assertTrue(current["counter_evidence"])
                self.assertEqual(current["evidence"], previous["evidence"])
                self.assertEqual(current["counter_evidence"], previous["counter_evidence"])

    def test_first_self_recipient_review_and_answers_use_self_questions(self):
        report = self.report("我: 最近还不错\n对方: 我想买便携磨豆机。")
        reviewed = self.success("/api/review", {"report": report, "recipient": "self"})
        question_ids = {q["id"] for q in reviewed["questions"]}
        self.assertIn("wish_self", question_ids)
        self.assertIn("celebration_self", question_ids)
        result = self.success("/api/recommend", {"report": report, "gift": {
            "recipient": "self", "occasion": "生日", "budget": 300,
            "answers": {"wish_self": "古地图画册", "celebration_self": "私下送"},
        }})
        self.assertEqual(result["gifts"]["recipient"], "self")
        self.assertTrue(any(idea["title"] == "古地图画册" for idea in result["gifts"]["ideas"]))
        self.assertTrue(any("私下" in advice for advice in result["gifts"]["delivery_advice"]))
        self.assertTrue(any(p["label"] == "古地图画册" and p["level"] == "user_confirmed"
                            for p in result["report"]["profiles"]["self"]["preferences"]))
        self.assertFalse(any(p["label"] == "古地图画册"
                             for p in result["report"]["profiles"]["partner"]["preferences"]))

    def test_typed_wish_and_celebration_answers_affect_suggestions(self):
        report = self.report("我: 今天过得怎么样？\n对方: 不错呀")
        result = self.success("/api/recommend", {"report": report, "gift": {
            "occasion": "生日", "budget": 200,
            "answers": {"wish_partner": "昆虫标本工具", "celebration_partner": "私下送"},
        }})
        self.assertTrue(any(idea["title"] == "昆虫标本工具" for idea in result["gifts"]["ideas"]))
        self.assertTrue(any("私下" in advice for advice in result["gifts"]["delivery_advice"]))
        preference = next(p for p in result["report"]["profiles"]["partner"]["preferences"] if p["label"] == "昆虫标本工具")
        self.assertEqual((preference["kind"], preference["level"]), ("want", "user_confirmed"))

    def test_confirmation_and_conflict_answers_change_the_reviewed_profile(self):
        report = self.report("我: 好\n对方: 我喜欢手冲咖啡。")
        report["profiles"]["partner"]["preferences"][0]["level"] = "inferred"
        regenerated = self.success("/api/export", {"report": report, "format": "json"})
        report = json.loads(regenerated["content"])
        question = next(q for q in report["questions"] if q["id"].startswith("confirm_"))
        result = self.success("/api/recommend", {"report": report, "gift": {
            "occasion": "生日", "budget": 300, "answers": {question["id"]: "符合"}}})
        self.assertTrue(result["gifts"]["ideas"])
        self.assertEqual(result["report"]["profiles"]["partner"]["preferences"][0]["level"], "user_confirmed")
        conflicted = self.report("我: 好\n对方: 我喜欢手冲咖啡。\n对方: 我不喜欢手冲咖啡。")
        question = next(q for q in conflicted["questions"] if q["id"].startswith("conflict_"))
        result = self.success("/api/recommend", {"report": conflicted, "gift": {
            "occasion": "生日", "budget": 300, "answers": {question["id"]: "现在喜欢"}}})
        preference = next(p for p in result["report"]["profiles"]["partner"]["preferences"] if p["label"] == "手冲咖啡")
        self.assertEqual((preference["kind"], preference["status"], preference["level"]), ("like", "active", "user_confirmed"))

    def test_markdown_and_json_export_preserve_template_evidence_and_motive(self):
        report = self.report()
        report = self.success("/api/recommend", {"report": report, "gift": {
            "occasion": "生日", "budget": 300, "intent": "支持兴趣", "style": "亲手送出"}})["report"]
        markdown = self.success("/api/export", {"report": report, "format": "markdown"})
        self.assertEqual(markdown["mime"], "text/markdown")
        self.assertEqual(markdown["filename"], "gift-profile.md")
        self.assertEqual(markdown["content"].count("\n## "), 6)
        self.assertIn("m000003", markdown["content"])
        self.assertIn("支持兴趣", markdown["content"])
        self.assertIn("亲手送出", markdown["content"])
        exported = self.success("/api/export", {"report": report, "format": "json"})
        restored = json.loads(exported["content"])
        self.assertEqual(restored["gift_request"]["intent"], "支持兴趣")
        self.assertEqual(restored["profiles"], report["profiles"])

    def test_consent_and_boolean_validation_precede_analysis(self):
        sample = self.success("/api/sample")
        for value in (None, False, "true", 1):
            with self.subTest(consent=value):
                status, data, _ = self.request("/api/preview", {"text": sample["text"], "consent": value})
                self.assertEqual(status, 400)
                self.assertIn("同意", data["error"])
        conversation = self.success("/api/preview", {"text": sample["text"], "consent": True})["conversation"]
        self.assertEqual(self.request("/api/analyze", {"conversation": conversation})[0], 400)
        for value in ("false", 1, None):
            with self.subTest(use_model=value):
                status, data, _ = self.request("/api/analyze", {"conversation": conversation, "consent": True, "use_model": value})
                self.assertEqual(status, 400)
                self.assertIn("布尔", data["error"])

    def test_remote_permission_and_missing_model_config_block_network_calls(self):
        conversation = self.success("/api/preview", {"text": "我: 好\n对方: 我喜欢咖啡", "consent": True})["conversation"]
        payload = {"conversation": conversation, "consent": True, "use_model": True}
        with patch("wechat_gift_insights.model.ChatModel.observe", side_effect=AssertionError("No model call expected")) as observe:
            status, data, _ = self.request("/api/analyze", payload)
            self.assertEqual(status, 400)
            self.assertIn("尚未配置模型", data["error"])
            with running_server(Settings(model_name="test", model_url="https://model.example/v1/chat/completions",
                                         model_key="remote-secret")) as remote:
                config = self.success("/api/config", server=remote)
                self.assertTrue(config["model"]["remote"])
                self.assertNotIn("remote-secret", json.dumps(config))
                for consent in (None, False, "true", 1):
                    status, data, _ = self.request("/api/analyze", {**payload, "remote_consent": consent}, server=remote)
                    self.assertEqual(status, 400)
                    self.assertIn("远程模型", data["error"])
            observe.assert_not_called()

    def test_origin_host_content_type_and_request_header_are_enforced(self):
        payload = {"text": "我: 好\n对方: 你好", "format": "txt"}
        for headers, status in (({"Origin": "https://foreign.example"}, 403),
                                ({"Host": "foreign.example"}, 403),
                                ({"X-WGI-Request": None}, 403),
                                ({"Content-Type": "text/plain"}, 415),
                                ({"Transfer-Encoding": "chunked"}, 400)):
            with self.subTest(headers=headers):
                self.assertEqual(self.request("/api/inspect", payload, headers=headers)[0], status)
        self.assertEqual(self.request("/api/config", headers={"Host": "foreign.example"})[0], 403)

    def test_malformed_inputs_and_reports_return_bounded_errors(self):
        for raw in (b'{"text":', b'[]', b'{"number":NaN}', b'\xff'):
            with self.subTest(raw=raw):
                status, data, _ = self.request("/api/inspect", raw=raw)
                self.assertEqual(status, 400)
                self.assertIn("error", data)
        report = self.report()
        malformed = deepcopy(report)
        malformed["profiles"]["partner"]["preferences"][0]["evidence"][0]["role"] = "self"
        for report_value in ({}, {"profiles": []}, malformed):
            with self.subTest(report=report_value):
                status, data, _ = self.request("/api/recommend", {"report": report_value, "gift": {"occasion": "生日", "budget": 100}})
                self.assertEqual(status, 400)
                self.assertNotIn("Traceback", data["error"])
        self.assertEqual(self.request("/api/export", {"report": report, "format": "html"})[0], 400)
        self.assertEqual(self.request("/api/sample?format=exe")[0], 400)


if __name__ == "__main__":
    unittest.main()
