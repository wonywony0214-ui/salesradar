"""Offline regression checks; all records below are synthetic test data."""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import gzip
import importlib.util
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import urllib.error
from urllib.parse import parse_qs, quote, urlsplit

SOURCE = Path(__file__).resolve().parents[1] / "integration/procurement_api_collector.py"
spec = importlib.util.spec_from_file_location("pps_collector", SOURCE)
c = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = c
spec.loader.exec_module(c)


def item(number, day="2020-01-15", **extra):
    result = {"dlvrReqNo": "TEST" + str(number), "dlvrReqChgOrd": "00", "prdctSno": "1",
              "dlvrReqRcptDate": day, "dminsttCd": "TEST001", "dminsttNm": "테스트 기관",
              "corpNm": "테스트 업체", "dtilPrdctClsfcNo": "0000000001",
              "cntrctCorpBizno": "0000000001", "fnlDlvrReqYn": "Y", "prdctAmt": "1.25",
              "incdecAmt": "1.25", "prdctQty": "0.25"}
    result.update(extra)
    return result


def response(items, page=1, size=2, total=None):
    return json.dumps({"response": {"header": {"resultCode": "00", "resultMsg": "정상"},
                                   "body": {"pageNo": page, "numOfRows": size,
                                            "totalCount": len(items) if total is None else total,
                                            "items": items}}}, ensure_ascii=False).encode()


class FakeClient:
    def __init__(self, records, size=2):
        self.records = records
        self.size = size
        self.calls = []

    def fetch(self, config, start, end, page, page_size=None):
        self.calls.append((start, end, page))
        rows = [row for row in self.records if start.isoformat() <= row["dlvrReqRcptDate"] <= end.isoformat()]
        size = min(self.size, page_size or self.size)
        return c.Page(rows[(page - 1) * size:page * size], page, size, len(rows))


class CollectorChecks(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.path = Path(self.folder.name)
        self.config = c.Config(date(2020, 1, 1), date(2020, 1, 31), "", 500)

    def tearDown(self):
        self.folder.cleanup()

    def test_month_splitting_and_periods(self):
        self.assertEqual(c.month_segments(date(2020, 1, 20), date(2020, 3, 4)), [
            (date(2020, 1, 20), date(2020, 1, 31)),
            (date(2020, 2, 1), date(2020, 2, 29)),
            (date(2020, 3, 1), date(2020, 3, 4))])
        self.assertEqual(c.recent_period("recent3", date(2026, 11, 25)), (date(2026, 9, 1), date(2026, 11, 24)))
        self.assertEqual(c.recent_period("previous3", date(2026, 11, 25)), (date(2026, 8, 1), date(2026, 10, 31)))
        self.assertEqual(c.recent_period("recent3", date(2026, 1, 1)), (date(2025, 11, 1), date(2025, 12, 31)))

    def test_key_encoding_exactly_once_preserves_plus(self):
        key = "TEST-SECRET+a/b=="
        encoded = quote(key, safe="")
        self.assertEqual(c.normalize_key(encoded), key)
        self.assertEqual(c.normalize_key(key), key)
        params = parse_qs(urlsplit(c.request_url(c.normalize_key(encoded), self.config, self.config.start, self.config.end, 1)).query)
        self.assertEqual(params["ServiceKey"], [key])
        self.assertEqual(params["inqryDiv"], ["1"])
        self.assertNotIn(key, json.dumps(self.config.parameters()))

    def test_json_decimal_and_all_documented_list_shapes(self):
        raw = b'{"response":{"header":{"resultCode":"00"},"body":{"pageNo":1,"numOfRows":2,"totalCount":1,"items":[{"amount":0.10000000000000000001,"id":"001","big":12345678901234567890123}]}}}'
        row = c.parse_response(raw).items[0]
        self.assertEqual(row["amount"], "0.10000000000000000001")
        self.assertEqual(row["big"], "12345678901234567890123")
        self.assertEqual(row["id"], "001")
        for form in ([item(1)], {"item": [item(1)]}, {"item": item(1)}):
            self.assertEqual(c.parse_response(response(form, total=1)).items[0]["dlvrReqNo"], "TEST1")

    def test_xml_and_gateway_error_no_secret_reflection(self):
        xml = b'<response xmlns="urn:test"><header><resultCode>00</resultCode></header><body><items><item><id>001</id><amount>-0.25</amount></item></items><numOfRows>10</numOfRows><pageNo>1</pageNo><totalCount>1</totalCount></body></response>'
        result = c.parse_response(xml)
        self.assertEqual(result.items, [{"id": "001", "amount": "-0.25"}])
        for data in [b'<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SECRET-SHOULD-NOT-APPEAR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>',
                     b'{"response":{"header":{"resultCode":"30","resultMsg":"SECRET-SHOULD-NOT-APPEAR"}}}']:
            with self.assertRaises(c.CollectorError) as context:
                c.parse_response(data)
            self.assertNotIn("SECRET", str(context.exception))
            self.assertIn("30", str(context.exception))

    def test_capped_pages_quota_pause_and_resume(self):
        client = FakeClient([item(i) for i in range(5)], size=2)
        stopped = c.collect(self.config, self.path, client, max_calls=1, pace=0)
        self.assertEqual(stopped["status"], "paused")
        self.assertFalse(list(self.path.glob("*.api.json.gz")))
        completed = c.collect(self.config, self.path, client, max_calls=5, pace=0)
        self.assertEqual(completed["status"], "complete")
        self.assertEqual([call[2] for call in client.calls], [1, 2, 3])
        with gzip.open(completed["path"], "rt", encoding="utf-8") as stream:
            data = json.load(stream)
        self.assertEqual(len(data["items"]), 5)
        self.assertEqual(data["metadata"]["recordCount"], 5)
        self.assertTrue(data["metadata"]["collectionComplete"])
        self.assertEqual(data["metadata"]["segments"], [{"from": "2020-01-01", "to": "2020-01-31", "totalCount": 5, "receivedCount": 5, "pages": 3}])
        self.assertTrue(data["metadata"]["collectedAt"].endswith("+09:00"))
        # Reopening a completed snapshot performs no additional API requests.
        c.collect(self.config, self.path, client, pace=0)
        self.assertEqual(len(client.calls), 3)

    def test_months_complete_including_empty_month(self):
        config = c.Config(date(2020, 1, 1), date(2020, 3, 31))
        client = FakeClient([item(1), item(2, day="2020-03-15")])
        result = c.collect(config, self.path, client, pace=0)
        with gzip.open(result["path"], "rt", encoding="utf-8") as stream:
            data = json.load(stream)
        self.assertEqual(data["metadata"]["segments"][1], {"from": "2020-02-01", "to": "2020-02-29", "totalCount": 0, "receivedCount": 0, "pages": 1})
        self.assertEqual(data["metadata"]["recordCount"], 2)

    def test_changed_total_stops_without_completing(self):
        original = FakeClient([item(i) for i in range(3)])
        c.collect(self.config, self.path, original, max_calls=1, pace=0)
        with self.assertRaises(c.CollectorError):
            c.collect(self.config, self.path, FakeClient([item(i) for i in range(4)]), pace=0)
        self.assertFalse(list(self.path.glob("*.api.json.gz")))
        with sqlite3.connect(c.database_path(self.config, self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 2)

    def test_missing_wrong_and_repeated_pages_are_rejected(self):
        cases = [c.Page([item(1)], 1, 2, 5), c.Page([item(1), item(2)], 2, 2, 2),
                 c.Page([item(1), item(1)], 1, 2, 2), c.Page([item(1, day="2019-12-31")], 1, 2, 1)]
        for page in cases:
            with self.assertRaises(c.CollectorError):
                c.validate_page(page, 1, self.config.start, self.config.end)
        client = FakeClient([item(1), item(2), item(1)])
        with self.assertRaises(c.CollectorError):
            c.collect(self.config, self.path, client, pace=0)
        self.assertFalse(list(self.path.glob("*.api.json.gz")))
        with sqlite3.connect(c.database_path(self.config, self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 2)

    def test_changed_record_atomic_page_rollback(self):
        # Page 2 starts with a new record, then conflicts with page 1. Neither is saved.
        client = FakeClient([item(1), item(2), item(3), item(1, prdctAmt="999")])
        with self.assertRaises(c.CollectorError):
            c.collect(self.config, self.path, client, pace=0)
        with sqlite3.connect(c.database_path(self.config, self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM records").fetchone()[0], 2)
            self.assertEqual(db.execute("SELECT next_page FROM segments").fetchone()[0], 2)

    def test_missing_optional_analysis_fields_stay_missing(self):
        row = item(1, cntrctCorpBizno=None, incdecAmt="", fnlDlvrReqYn=None)
        completed = c.collect(self.config, self.path, FakeClient([row]), pace=0)
        with gzip.open(completed["path"], "rt", encoding="utf-8") as stream:
            result = json.load(stream)
        self.assertIsNone(result["items"][0]["fnlDlvrReqYn"])
        self.assertEqual(result["items"][0]["incdecAmt"], "")
        sample = c.test_connection(self.config, self.path, FakeClient([row]))
        self.assertIn("cntrctCorpBizno", sample["missing"])
        saved = json.loads(Path(sample["path"]).read_text(encoding="utf-8"))
        self.assertEqual(saved["format"], "procurement-api-sample-v1")
        self.assertFalse(saved["metadata"]["collectionComplete"])

    def test_cancel_no_completion_and_safe_network_messages(self):
        event = threading.Event()
        event.set()
        result = c.collect(self.config, self.path, FakeClient([item(1)]), cancel=event, pace=0)
        self.assertEqual(result["status"], "cancelled")
        self.assertFalse(list(self.path.glob("*.api.json.gz")))
        secret = "TEST-SECRET-0123456789"
        client = c.Client(secret)
        class ErrorOpener:
            def open(self, request, timeout):
                raise urllib.error.HTTPError(request.full_url, 400, "SECRET", {}, None)
        client._opener = ErrorOpener()
        with self.assertRaises(c.CollectorError) as context:
            client.fetch(self.config, self.config.start, self.config.end, 1)
        self.assertNotIn(secret, str(context.exception))
        self.assertNotIn("https", str(context.exception))
        self.assertIn("400", str(context.exception))
        client.clear()
        self.assertEqual(client._key, "")

    def test_database_does_not_contain_keys_or_urls(self):
        c.collect(self.config, self.path, FakeClient([item(1)]), pace=0)
        with sqlite3.connect(c.database_path(self.config, self.path)) as db:
            dump = "\n".join(db.iterdump())
        self.assertNotIn("ServiceKey", dump)
        self.assertNotIn("https://", dump)

    def test_cached_export_preserves_collection_time(self):
        client = FakeClient([item(1)])
        first_time = datetime(2026, 11, 20, 10, 0, tzinfo=c.KST)
        later_time = datetime(2026, 11, 21, 14, 0, tzinfo=c.KST)
        with patch.object(c, "now_kst", return_value=first_time):
            first = c.collect(self.config, self.path, client, pace=0)
        with patch.object(c, "now_kst", return_value=later_time):
            cached = c.collect(self.config, self.path, client, pace=0)
        self.assertEqual(cached["calls"], 0)
        self.assertIn("새 조회 없음", c.result_message(cached))
        with gzip.open(cached["path"], "rt", encoding="utf-8") as stream:
            saved = json.load(stream)
        self.assertEqual(saved["metadata"]["collectedAt"], first_time.isoformat(timespec="seconds"))
        self.assertEqual(saved["metadata"]["exportedAt"], later_time.isoformat(timespec="seconds"))
        self.assertEqual(saved["metadata"]["collectionStartedAt"], first_time.isoformat(timespec="seconds"))

    def test_redirects_are_blocked_before_forwarding(self):
        with self.assertRaises(c.CollectorError):
            c._NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.invalid/?ServiceKey=SECRET")


if __name__ == "__main__":
    unittest.main(verbosity=2)
