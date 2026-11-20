import contextlib
from datetime import date
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest


ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "examples" / "birthday-chat.txt"


class ImportTests(unittest.TestCase):
    def test_multiline_text_keeps_source_reference_and_drops_quoted_content(self):
        from wechat_gift_insights.importer import parse_chat

        chat = parse_chat(
            "# 私聊\n[2026-11-03 20:10] 阿禾：你好\n第二行\n↪ 转发的旧内容\n"
            "[2026-11-03 20:13] 小满: 想买咖啡杯",
            self_name="阿禾", partner_name="小满",
        )
        self.assertEqual([m.role for m in chat.messages], ["self", "partner"])
        self.assertEqual(chat.messages[0].text, "你好\n第二行")
        self.assertEqual(chat.messages[1].id, "m000005")
        self.assertEqual(chat.messages[1].timestamp.isoformat(), "2026-11-03T20:13:00+08:00")

    def test_consecutive_timestamp_and_speaker_export(self):
        from wechat_gift_insights.importer import parse_chat

        chat = parse_chat(
            "2026-11-03 20:10:00 阿禾\n问你件事\n\n2026-11-03 20:13:00 小满\n怎么啦",
            self_name="阿禾",
        )
        self.assertEqual([(m.role, m.text) for m in chat.messages],
                         [("self", "问你件事"), ("partner", "怎么啦")])

    def test_wetrace_timed_messages_keep_colon_bearing_continuation_lines(self):
        from wechat_gift_insights import parse_chat

        chat = parse_chat(
            "# 类型: 私聊\n[2026-11-03 20:10] 我: 朋友写的清单\n"
            "颜色：蓝色\n对方：此处是贴在正文里的内容\n"
            "[2026-11-03 20:13] 对方: 收到了"
        )
        self.assertEqual(len(chat.messages), 2)
        self.assertEqual(chat.messages[0].text, "朋友写的清单\n颜色：蓝色\n对方：此处是贴在正文里的内容")

    def test_wetrace_desktop_uses_epoch_before_event_display_time(self):
        from wechat_gift_insights import parse_chat

        chat = parse_chat(json.dumps({"messages": [
            {"senderName": "我", "isSelf": True, "content": "你好", "type": 1,
             "createTime": 1_700_000_000, "datetime": "2023-11-14 14:13:20"},
        ]}), input_format="json")
        self.assertEqual(chat.messages[0].timestamp.isoformat(), "2023-11-15T06:13:20+08:00")

    def test_wetrace_web_json_respects_direction_with_unknown_timestamps(self):
        from wechat_gift_insights.importer import parse_chat

        chat = parse_chat(json.dumps([
            {"senderName": "小满", "isSelf": False, "talker": "peer", "type": 1,
             "content": "我喜欢桌游", "time": "2026-11-10T20:00:00+08:00"},
            {"senderName": "阿禾", "isSelf": True, "talker": "peer", "type": 1,
             "content": "好", "time": ""},
            {"senderName": "小满", "isSelf": False, "talker": "peer", "type": 3,
             "content": "image.jpg"},
        ], ensure_ascii=False), input_format="json")
        self.assertEqual([m.role for m in chat.messages], ["partner", "self"])
        self.assertIsNone(chat.messages[1].timestamp)
        self.assertEqual(chat.ignored_records, 1)

    def test_weflow_does_not_pretend_invalid_dates_are_current(self):
        from wechat_gift_insights.importer import parse_chat

        chat = parse_chat(json.dumps({"session": {"displayName": "小满"}, "messages": [
            {"isSend": 1, "type": "文本消息", "content": "喜欢什么"},
            {"isSend": 0, "type": "文本消息", "content": "我喜欢桌游", "formattedTime": "未记载"},
        ]}), input_format="json")
        self.assertEqual([m.role for m in chat.messages], ["self", "partner"])
        self.assertTrue(all(m.timestamp is None for m in chat.messages))

    def test_csv_names_and_direction_for_two_wetrace_headers(self):
        from wechat_gift_insights.importer import parse_chat

        for text in (
            '\ufeff"会话","时间（北京时间）","发送者","类型","内容"\n'
            '"小满","2026-11-03 12:00:00","我","文本","第一句\n下一句"\n'
            '"小满","2026-11-03 12:02:00","小满","文本","想买杯子"',
            "会话,类型,时间,发送者,是否本人,消息类型,内容\n"
            '小满,私聊,2026-11-03 12:00:00,阿禾,是,文本,"第一句\n下一句"\n'
            '小满,私聊,2026-11-03 12:02:00,小满,否,文本,想买杯子',
        ):
            with self.subTest(text=text.splitlines()[0]):
                chat = parse_chat(text, input_format="csv")
                self.assertEqual([m.role for m in chat.messages], ["self", "partner"])
                self.assertEqual(chat.messages[0].text, "第一句\n下一句")
                self.assertEqual(chat.messages[0].source_row, 2)

    def test_rejects_group_and_ambiguous_sender(self):
        from wechat_gift_insights.importer import parse_chat

        with self.assertRaises(ValueError):
            parse_chat("我: 好\n小满: 买书\n第三人: 我喜欢打球")
        with self.assertRaises(ValueError):
            parse_chat('{"type":"group","messages":[{"isSelf":false,"content":"你好"}]}',
                       input_format="json")
        with self.assertRaises(ValueError):
            parse_chat("小满: 喜欢陶艺\n阿禾: 好")

    def test_structure_roundtrip_redacts_nicknames_and_contact_details(self):
        from wechat_gift_insights.importer import parse_chat

        chat = parse_chat("我: 阿禾的邮箱是 demo@example.org\n"
                          "阿禾: 手机 13800138000，链接https://example.org/a，微信wxid_test123")
        output = json.dumps(chat.to_dict(), ensure_ascii=False)
        for secret in ("阿禾", "demo@example.org", "13800138000", "example.org", "wxid_test123"):
            self.assertNotIn(secret, output)
        copied = parse_chat(output, input_format="json")
        self.assertEqual(copied.messages, chat.messages)

    def test_redacts_exported_ids_single_character_nicknames_and_explicit_names(self):
        from wechat_gift_insights import parse_chat

        raw = json.dumps({"username": "coffee_alias", "displayName": "满", "messages": [
            {"senderName": "满", "senderWxid": "coffee_alias", "isSelf": False,
             "content": "满的微信号是coffee_alias", "type": 1},
        ]}, ensure_ascii=False)
        output = parse_chat(raw, input_format="json").to_dict()
        self.assertNotIn("满", output["messages"][0]["text"])
        self.assertNotIn("coffee_alias", output["messages"][0]["text"])
        output["messages"][0]["text"] = "阿禾知道小满喜欢什么"
        reshaped = parse_chat(json.dumps(output), input_format="json",
                              self_name="阿禾", partner_name="小满")
        self.assertEqual(reshaped.messages[0].text, "[昵称]知道[昵称]喜欢什么")


class AnalysisTests(unittest.TestCase):
    def profile(self, report, role):
        return report["profiles"][role]

    def test_profiles_are_separate_and_use_literal_evidence_for_preferences(self):
        from wechat_gift_insights import analyze, load_chat

        report = analyze(load_chat(DEMO))
        preferred = {p["label"]: p for p in self.profile(report, "partner")["preferences"]}
        self.assertEqual(preferred["便携磨豆机"]["kind"], "want")
        self.assertEqual(preferred["便携磨豆机"]["evidence"][0]["message_id"], "m000005")
        self.assertIn("我想买一台便携磨豆机", preferred["便携磨豆机"]["evidence"][0]["quote"])
        self.assertEqual(preferred["手冲壶"]["kind"], "owns")
        self.assertEqual(preferred["浓香香薰"]["kind"], "avoid")
        self.assertNotIn("亲手写卡片", preferred)
        self.assertIn("期待", self.profile(report, "partner")["expressions"]["emotion"])
        self.assertIn("邀约", self.profile(report, "partner")["expressions"]["intent"])
        self.assertEqual(report["interaction"]["timed_messages"], 12)
        self.assertEqual(len(report["interaction"]["periods"]), 2)

    def test_dated_change_and_undated_conflict(self):
        from wechat_gift_insights import analyze, parse_chat

        dated = parse_chat(
            "[2026-11-12 20:10] 对方: 我不喜欢香薰\n"
            "[2026-11-10 20:10] 对方: 我喜欢香薰\n"
            "[2026-11-10 19:00] 我: 想送你礼物\n",
        )
        preference = self.profile(analyze(dated), "partner")["preferences"][0]
        self.assertEqual((preference["kind"], preference["status"]), ("avoid", "changed"))
        self.assertEqual(preference["counter_evidence"][0]["message_id"], "m000002")
        undated = parse_chat("我: 好\n对方: 我喜欢香薰\n对方: 我不喜欢香薰")
        preference = self.profile(analyze(undated), "partner")["preferences"][0]
        self.assertEqual(preference["status"], "conflicted")

    def test_does_not_treat_questions_historical_or_others_words_as_current_wants(self):
        from wechat_gift_insights import analyze, parse_chat

        report = analyze(parse_chat(
            "我: 说说近况\n对方: 你想买磨豆机吗？\n对方: 以前喜欢香薰\n"
            "对方: 他说我喜欢咖啡杯\n对方: 我想买的不是围巾\n"
            "对方: 我说过「我想买耳机」\n对方: 他说：“我喜欢口红，想买围巾。”\n"
            "对方: 我想买磨豆机就好了",
        ))
        wanted = {p["label"] for p in report["profiles"]["partner"]["preferences"]
                  if p["kind"] in {"want", "like"} and p["status"] == "active"}
        self.assertEqual(wanted, {"磨豆机"})

    def test_reviewed_edits_replace_wrong_profile_signals(self):
        from wechat_gift_insights import analyze, parse_chat

        chat = parse_chat("我：生日快到了\n对方：我喜欢香薰")
        report = analyze(chat, edits=[
            {"role": "partner", "action": "remove", "kind": "like", "label": "香薰"},
            {"role": "partner", "action": "add", "kind": "want", "label": "陶瓷杯"},
        ])
        preferences = report["profiles"]["partner"]["preferences"]
        self.assertEqual([(p["kind"], p["label"], p["level"]) for p in preferences],
                         [("want", "陶瓷杯", "user_confirmed")])

    def test_does_not_strip_first_character_of_a_product_or_treat_another_gift_as_a_wish(self):
        from wechat_gift_insights import analyze, parse_chat

        report = analyze(parse_chat(
            "我: 最近想买什么？\n对方: 我想买台灯。\n对方: 我想买围巾送给妈妈。\n"
            "对方: 我想买个便携磨豆机。"
        ))
        preferences = report["profiles"]["partner"]["preferences"]
        self.assertEqual({p["label"] for p in preferences}, {"台灯", "便携磨豆机"})

    def test_a_wish_keeps_a_quote_that_explicitly_expresses_the_wish(self):
        from wechat_gift_insights import analyze, parse_chat

        report = analyze(parse_chat(
            "我: 想买什么？\n[2026-11-12 20:00] 对方: 我想买咖啡杯\n"
            "[2026-11-12 20:01] 对方: 我喜欢咖啡杯\n[2026-11-12 20:02] 对方: 喜欢咖啡杯\n"
            "[2026-11-12 20:03] 对方: 我很喜欢咖啡杯"
        ))
        item = report["profiles"]["partner"]["preferences"][0]
        self.assertEqual(item["kind"], "want")
        self.assertIn("我想买咖啡杯", [quote["quote"] for quote in item["evidence"]])


class GiftTests(unittest.TestCase):
    def catalog_row(self, id, name, price, tags, **kwargs):
        # Reserved for testing URL structure. These IDs are fictional.
        return dict(id=id, name=name, platform="淘宝", price_cny=price,
                    url=f"https://item.taobao.com/item.htm?id={id}", tags=tags, **kwargs)

    def test_ranking_applies_budget_deadline_occasion_and_recipient_exclusions(self):
        from wechat_gift_insights import GiftRequest, analyze, load_chat, parse_catalog

        rows = [
            self.catalog_row("1001", "旅行便携磨豆机", 198, ["便携磨豆机", "手冲咖啡"],
                             occasions=["生日"], styles=["实用"], estimated_delivery="2026-11-24"),
            self.catalog_row("1002", "已拥有的手冲壶", 99, ["手冲壶", "手冲咖啡"],
                             estimated_delivery="2026-11-24"),
            self.catalog_row("1003", "磨豆机加浓香香薰礼包", 150, ["便携磨豆机", "浓香香薰"],
                             estimated_delivery="2026-11-24"),
            self.catalog_row("1004", "磨豆机（太贵）", 350, ["便携磨豆机"],
                             estimated_delivery="2026-11-24"),
            self.catalog_row("1005", "手磨（寄不到）", 125, ["便携磨豆机"],
                             estimated_delivery="2026-11-30"),
            self.catalog_row("1006", "手磨（未知送达）", 125, ["便携磨豆机"]),
            self.catalog_row("1007", "手磨（场合不合适）", 75, ["便携磨豆机"],
                             occasions=["婚礼"], estimated_delivery="2026-11-24"),
            self.catalog_row("1008", "手磨（过滤关键词）", 70, ["便携磨豆机", "二手"],
                             estimated_delivery="2026-11-24"),
        ]
        request = GiftRequest("生日", Decimal(300), date(2026, 11, 26), "实用", ("二手",))
        report = analyze(load_chat(DEMO), gift=request, catalog=parse_catalog(rows))
        picks = report["gifts"]["products"]
        self.assertEqual([item["id"] for item in picks], ["1001"])
        self.assertEqual(picks[0]["url"], "https://item.taobao.com/item.htm?id=1001")
        self.assertIn("m000005", {e["message_id"] for e in picks[0]["evidence"]})

    def test_only_official_product_urls_and_finite_prices_are_accepted(self):
        from wechat_gift_insights import parse_catalog

        row = self.catalog_row("1001", "磨豆机", 198, ["便携磨豆机"])
        for invalid in ({"url": "https://item.taobao.com.evil.example/item.htm?id=1001"},
                        {"url": "https://item.taobao.com/item.htm?id=1001&id=2"},
                        {"url": "https://s.taobao.com/search?q=磨豆机"}, {"price_cny": "NaN"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_catalog([{**row, **invalid}])
        items = parse_catalog([{**row, "platform": "天猫",
                                "url": "https://detail.tmall.com/item.htm?id=1001&track=example"}])
        self.assertEqual(items[0].url, "https://detail.tmall.com/item.htm?id=1001")

    def test_no_catalog_produces_search_terms_without_fake_product(self):
        from wechat_gift_insights import GiftRequest, analyze, load_chat

        gifts = analyze(load_chat(DEMO), gift=GiftRequest("生日", Decimal(200)))["gifts"]
        self.assertEqual(gifts["products"], [])
        self.assertEqual(gifts["search_terms"][0]["query"], "便携磨豆机")
        self.assertNotIn("浓香香薰", [term["query"] for term in gifts["search_terms"]])

    def test_narrow_exclusion_does_not_discard_a_broader_interest(self):
        from wechat_gift_insights import GiftRequest, analyze, parse_chat, parse_catalog

        chat = parse_chat("我: 好\n对方: 我喜欢咖啡。\n对方: 我不喜欢浓香咖啡。")
        report = analyze(chat, gift=GiftRequest("节日", 200),
                         catalog=parse_catalog([
                             self.catalog_row("1001", "浅烘咖啡豆", 48, ["咖啡"]),
                             self.catalog_row("1002", "浓香咖啡礼盒", 85, ["浓香咖啡"]),
                         ]))
        self.assertEqual([item["id"] for item in report["gifts"]["products"]], ["1001"])

    def test_conjoined_and_emphatic_dislikes_exclude_bundles(self):
        from wechat_gift_insights import GiftRequest, analyze, parse_chat, parse_catalog

        chat = parse_chat("我: 好\n对方: 我想买咖啡杯。\n对方: 我不喜欢茶叶和香薰。\n"
                          "对方: 我真的不喜欢浓香香水。")
        bundles = [
            self.catalog_row("1001", "咖啡杯", 48, ["咖啡杯"]),
            self.catalog_row("1002", "咖啡杯加香薰礼盒", 85, ["咖啡杯", "香薰"]),
            self.catalog_row("1003", "咖啡杯加浓香香水礼盒", 85, ["咖啡杯", "浓香香水"]),
            self.catalog_row("1004", "咖啡杯加茶叶礼盒", 85, ["咖啡杯", "茶叶"]),
        ]
        report = analyze(chat, gift=GiftRequest("生日", 200), catalog=parse_catalog(bundles))
        self.assertEqual([item["id"] for item in report["gifts"]["products"]], ["1001"])


class ModelTests(unittest.TestCase):
    def test_model_inferences_stay_separate_from_observed_expressions_and_gift_guidance(self):
        from wechat_gift_insights import GiftRequest, analyze, parse_chat
        from wechat_gift_insights.analysis import Observation

        class SyntheticModel:
            def observe(self, messages):
                reply = messages[-1]
                return [
                    Observation("emotion", "开心", reply, "收到啦", "inferred"),
                    Observation("style", "表达具体边界", reply, "收到啦", "inferred"),
                ], {"mode": "model-assisted"}

        report = analyze(parse_chat("我: 怎么样？\n对方: 很开心！\n对方: 收到啦"),
                         gift=GiftRequest("生日", 200), model=SyntheticModel())
        expressions = report["profiles"]["partner"]["expressions"]
        self.assertEqual(expressions["emotion"]["开心"]["count"], 1)
        self.assertEqual(expressions["emotion"]["开心"]["evidence"][0]["quote"], "很开心！")
        self.assertEqual(expressions["emotion"]["开心"]["inferred"]["evidence"][0]["quote"], "收到啦")
        self.assertEqual(expressions["style"]["表达具体边界"]["level"], "inferred")
        self.assertEqual(report["gifts"]["delivery_style_evidence"], [])

    def test_endpoint_opt_in_separates_local_and_remote(self):
        from wechat_gift_insights.model import ChatModel

        with self.assertRaises(ValueError):
            ChatModel("https://model.example/v1/chat/completions", "test")
        with self.assertRaises(ValueError):
            ChatModel("http://model.example/v1/chat/completions", "test", allow_remote=True)
        ChatModel("https://model.example/v1/chat/completions", "test", allow_remote=True)

    def test_model_only_gets_redacted_messages_and_guesses_need_real_evidence(self):
        from wechat_gift_insights import analyze, parse_chat
        from wechat_gift_insights.model import ChatModel

        received = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
                response = {"observations": [
                    {"message_id": "m000002", "kind": "like", "label": "轻量露营",
                     "quote": "轻量装备真的很方便"},
                    {"message_id": "m000002", "kind": "like", "label": "耳机", "quote": "不存在的引文"},
                    {"message_id": "m999999", "kind": "want", "label": "花束", "quote": "买花"},
                    {"message_id": "m000002", "kind": "want", "label": "露营炉\ud800",
                     "quote": "轻量装备真的很方便"},
                ]}
                payload = json.dumps({"choices": [{"message": {"content": json.dumps(response)}}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(payload)

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            with contextlib.ExitStack() as clean:
                clean.callback(worker.join, 5)
                clean.callback(server.shutdown)
                model = ChatModel(f"http://127.0.0.1:{server.server_port}/v1/chat/completions", "test")
                chat = parse_chat("我: 号码 13800138000\n小满: 轻量装备真的很方便")
                report = analyze(chat, model=model)
        serialized = json.dumps(received, ensure_ascii=False)
        self.assertNotIn("13800138000", serialized)
        self.assertNotIn("小满", serialized)
        self.assertEqual(report["semantic"]["rejected_observations"], 3)
        self.assertEqual([p["label"] for p in report["profiles"]["partner"]["preferences"]], ["轻量露营"])
        self.assertEqual(report["profiles"]["partner"]["preferences"][0]["level"], "inferred")


class CliTests(unittest.TestCase):
    def invoke(self, *arguments):
        return subprocess.run([sys.executable, "-m", "wechat_gift_insights", *arguments],
                              cwd=ROOT, capture_output=True, encoding="utf-8", check=False)

    def test_cli_structure_to_analysis_and_refuses_overwriting_input(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "structured.json"
            result = self.invoke("structure", str(DEMO), "--output", str(path))
            self.assertEqual(result.returncode, 0, result.stderr)
            result = self.invoke("analyze", str(path), "--occasion", "生日", "--budget", "300")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["gifts"]["search_terms"][0]["query"], "便携磨豆机")
            result = self.invoke("structure", str(DEMO), "--output", str(path))
            self.assertNotEqual(result.returncode, 0)
            self.assertTrue(path.is_file())


if __name__ == "__main__":
    unittest.main()
