#!/usr/bin/env python3
"""Local, resumable collection of PPS shopping-mall delivery request details.

Python 3.11+, standard library only. Secrets are accepted interactively and are
never included in collection parameters, SQLite, exported files, or messages.
The official 1.3 reference is the schema source; no live call was used to test
this distribution. Run checks/api_collector_check.py for offline checks.
"""
from __future__ import annotations

import argparse
import calendar
from contextlib import closing
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
import getpass
import gzip
import hashlib
import io
import json
from pathlib import Path
import queue
import re
import sqlite3
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings
import xml.etree.ElementTree as ET

SERVICE = "ShoppingMallPrdctInfoService"
OPERATION = "getDlvrReqDtlInfoList"
ENDPOINT = "https://apis.data.go.kr/1230000/at/" + SERVICE + "/" + OPERATION
KST = timezone(timedelta(hours=9))
MAX_RESPONSE_BYTES = 20 * 1024 * 1024
KEY_FIELDS = ("dlvrReqNo", "dlvrReqChgOrd", "prdctSno")
ANALYSIS_FIELDS = ("dlvrReqNo", "dlvrReqChgOrd", "prdctSno", "dlvrReqRcptDate",
                   "dminsttCd", "dminsttNm", "corpNm", "dtilPrdctClsfcNo",
                   "cntrctCorpBizno", "fnlDlvrReqYn", "prdctAmt", "incdecAmt")


class CollectorError(Exception):
    """Only constant, secret-free user messages are allowed in this exception."""


class Cancelled(CollectorError):
    pass


def now_kst():
    return datetime.now(KST)


def yesterday():
    return now_kst().date() - timedelta(days=1)


def parse_date(value):
    text = str(value).strip()
    if re.fullmatch(r"\d{8}", text):
        text = text[:4] + "-" + text[4:6] + "-" + text[6:]
    try:
        result = date.fromisoformat(text)
    except (ValueError, TypeError):
        raise CollectorError("날짜는 YYYY-MM-DD 형식으로 입력해 주세요.") from None
    if not 1900 <= result.year <= 2199:
        raise CollectorError("날짜의 연도를 확인해 주세요.")
    return result


def month_start_shift(day, months):
    value = day.year * 12 + day.month - 1 + months
    return date(value // 12, value % 12 + 1, 1)


def recent_period(kind, today=None):
    today = today or now_kst().date()
    if kind == "recent3":
        return month_start_shift(today, -2), today - timedelta(days=1)
    if kind == "previous3":
        return month_start_shift(today, -3), date(today.year, today.month, 1) - timedelta(days=1)
    raise CollectorError("지원하지 않는 기간 선택입니다.")


def month_segments(start, end):
    result = []
    cursor = start
    while cursor <= end:
        last = date(cursor.year, cursor.month, calendar.monthrange(cursor.year, cursor.month)[1])
        finish = min(last, end)
        result.append((cursor, finish))
        cursor = finish + timedelta(days=1)
    return result


@dataclass(frozen=True)
class Config:
    start: date
    end: date
    commodity_name: str = ""
    page_size: int = 500

    def validate(self):
        if self.start > self.end:
            raise CollectorError("조회 시작일이 종료일보다 늦습니다.")
        if self.end > yesterday():
            raise CollectorError("이 기능은 전일까지의 자료를 제공합니다. 종료일을 어제 이전으로 선택해 주세요.")
        if not isinstance(self.page_size, int) or isinstance(self.page_size, bool) or self.page_size not in (10, 100, 500, 1000):
            raise CollectorError("페이지당 요청 건수는 10, 100, 500, 1000 중 선택해 주세요.")
        if len(self.commodity_name) > 100 or any(ord(c) < 32 for c in self.commodity_name):
            raise CollectorError("세부품명 입력을 확인해 주세요.")

    def parameters(self):
        return {"collectorVersion": 1, "service": SERVICE, "operation": OPERATION,
                "queryStart": self.start.isoformat(), "queryEnd": self.end.isoformat(),
                "pageSizeRequested": self.page_size,
                "filters": {"dtilPrdctClsfcNoNm": self.commodity_name.strip()},
                "queryDateField": "dlvrReqRcptDate"}

    def identity(self):
        return hashlib.sha256(json.dumps(self.parameters(), ensure_ascii=False, sort_keys=True).encode()).hexdigest()[:12]


def normalize_key(value):
    value = value.strip()
    if not value or any(c.isspace() for c in value):
        raise CollectorError("인증키를 확인해 주세요. 키 안에 공백이나 줄바꿈이 없어야 합니다.")
    if re.search(r"%[0-9a-fA-F]{2}", value):
        value = urllib.parse.unquote(value, encoding="utf-8", errors="strict")
    return value


def request_url(key, config, start, end, page, page_size=None):
    params = {"ServiceKey": key, "type": "json", "inqryDiv": "1",
              "inqryBgnDate": start.strftime("%Y%m%d"),
              "inqryEndDate": end.strftime("%Y%m%d"),
              "pageNo": str(page), "numOfRows": str(page_size or config.page_size)}
    if config.commodity_name.strip():
        params["dtilPrdctClsfcNoNm"] = config.commodity_name.strip()
    return ENDPOINT + "?" + urllib.parse.urlencode(params)


def _int(value, label, allow_zero=False):
    if isinstance(value, bool) or not re.fullmatch(r"\d+", str(value).strip()):
        raise CollectorError("응답의 페이지 정보가 올바르지 않습니다. " + label)
    n = int(str(value).strip())
    if n < (0 if allow_zero else 1):
        raise CollectorError("응답의 페이지 정보가 올바르지 않습니다. " + label)
    return n


def _raw_value(value):
    # JSON numbers are decoded with Decimal, never through binary floating point.
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, (int, Decimal)) and not isinstance(value, bool):
        return str(value)
    raise CollectorError("품목 응답에 예상하지 못한 중첩 값이나 자료형이 있습니다.")


@dataclass
class Page:
    items: list[dict]
    page: int
    page_size: int
    total: int


def _error_code(code):
    code = str(code).strip()
    clean = code if re.fullmatch(r"[A-Za-z0-9_]{1,40}", code) else "확인불가"
    meanings = {"20": "활용신청 승인 및 해당 서비스 이용 권한을 확인해 주세요.",
                "22": "호출 허용량을 확인한 뒤 나중에 이어받아 주세요.",
                "30": "인증키를 확인해 주세요.",
                "31": "인증키 활용기간을 확인해 주세요.",
                "32": "허용 IP 설정을 확인해 주세요.",
                "03": "서버가 조회 결과 없음 오류를 반환했습니다. 기간과 조건을 확인해 주세요."}
    return CollectorError("API 오류 코드 " + clean + ". " + meanings.get(code, "조회 조건과 서비스 상태를 확인해 주세요."))


def parse_response(data):
    if not isinstance(data, bytes) or len(data) > MAX_RESPONSE_BYTES:
        raise CollectorError("응답 크기가 제한을 넘었습니다. 페이지당 요청 건수를 줄여 주세요.")
    try:
        text = data.decode("utf-8-sig").strip()
        if text.startswith("<"):
            root = ET.fromstring(text)
            for element in root.iter():
                element.tag = element.tag.split("}")[-1]
            header = root.find(".//header")
            if header is None:
                code = root.findtext(".//returnReasonCode") or root.findtext(".//resultCode") or "확인불가"
                raise _error_code(code)
            code = header.findtext("resultCode")
            if code != "00":
                raise _error_code(code)
            body_element = root.find(".//body")
            if body_element is None:
                raise CollectorError("API 응답의 본문이 없습니다.")
            body = {tag: body_element.findtext(tag) for tag in ("pageNo", "numOfRows", "totalCount")}
            items = [{child.tag: child.text or "" for child in item}
                     for item in body_element.findall("./items/item")]
        else:
            root = json.loads(text, parse_float=Decimal)
            response = root.get("response") if isinstance(root, dict) else None
            if not isinstance(response, dict):
                raise CollectorError("API 응답 구조가 참고문서와 다릅니다.")
            header = response.get("header")
            if not isinstance(header, dict):
                raise CollectorError("API 응답의 결과 정보가 없습니다.")
            if str(header.get("resultCode", "")) != "00":
                raise _error_code(header.get("resultCode", "확인불가"))
            body = response.get("body")
            if not isinstance(body, dict):
                raise CollectorError("API 응답의 본문이 없습니다.")
            items = body.get("items")
            if isinstance(items, dict) and "item" in items:
                items = items["item"]
            if items is None or items == "":
                items = []
            elif isinstance(items, dict):
                items = [items]
        if not isinstance(items, list) or any(not isinstance(row, dict) for row in items):
            raise CollectorError("API 응답의 품목 목록 형식이 올바르지 않습니다.")
        rows = [{str(k): _raw_value(v) for k, v in row.items()} for row in items]
        total = _int(body.get("totalCount"), "totalCount", True)
        return Page(rows, _int(body.get("pageNo"), "pageNo"),
                    _int(body.get("numOfRows"), "numOfRows", total == 0), total)
    except CollectorError:
        raise
    except (UnicodeError, ValueError, ET.ParseError, AttributeError, TypeError):
        raise CollectorError("API 응답을 읽지 못했습니다. 정상 JSON 또는 XML 응답인지 확인이 필요합니다.") from None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise CollectorError("API가 다른 주소로 연결을 요청해 중단했습니다. 인증키는 전달하지 않았습니다.")


class Client:
    def __init__(self, key, timeout=30):
        self._key = normalize_key(key)
        self.timeout = timeout
        self._opener = urllib.request.build_opener(_NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))

    def clear(self):
        self._key = ""

    def fetch(self, config, start, end, page, page_size=None):
        if not self._key:
            raise CollectorError("인증키를 다시 입력해 주세요.")
        url = request_url(self._key, config, start, end, page, page_size)
        request = urllib.request.Request(url, headers={"Accept": "application/json, application/xml", "User-Agent": "PPS-Local-Collector/1.0"})
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                if urllib.parse.urlsplit(response.geturl()).scheme != "https":
                    raise CollectorError("HTTPS 연결을 확인하지 못했습니다.")
                data = response.read(MAX_RESPONSE_BYTES + 1)
                if response.headers.get("Content-Encoding", "").lower() == "gzip":
                    with gzip.GzipFile(fileobj=io.BytesIO(data)) as compressed:
                        data = compressed.read(MAX_RESPONSE_BYTES + 1)
            if len(data) > MAX_RESPONSE_BYTES:
                raise CollectorError("응답이 너무 큽니다. 페이지당 요청 건수를 줄여 주세요.")
            # Reject unexpected key reflection rather than exporting it as data.
            if len(self._key) >= 16 and any(secret.encode() in data for secret in (self._key, urllib.parse.quote(self._key, safe=""))):
                raise CollectorError("응답에 인증정보가 포함되어 저장을 중단했습니다.")
            return parse_response(data)
        except CollectorError:
            raise
        except urllib.error.HTTPError as error:
            raise CollectorError("HTTP " + str(error.code) + " 응답입니다. 인증과 서비스 상태를 확인해 주세요.") from None
        except (urllib.error.URLError, TimeoutError, ssl.SSLError, OSError):
            raise CollectorError("API 연결에 실패했습니다. 인터넷 연결 또는 서비스 상태를 확인한 뒤 이어받아 주세요.") from None
        except Exception:
            raise CollectorError("응답 처리 중 오류가 발생했습니다. 인증키와 요청 주소는 기록하지 않았습니다.") from None


def row_key(row):
    if not all(isinstance(row.get(k), str) and row[k].strip() for k in KEY_FIELDS):
        raise CollectorError("응답에 납품요구번호·변경차수·물품순번이 없어 안전하게 저장할 수 없습니다.")
    if not all(re.fullmatch(r"\d+", row[k].strip()) for k in KEY_FIELDS[1:]):
        raise CollectorError("응답의 변경차수 또는 물품순번 형식이 올바르지 않습니다.")
    return json.dumps([row[KEY_FIELDS[0]].strip(), str(int(row[KEY_FIELDS[1]])), str(int(row[KEY_FIELDS[2]]))], ensure_ascii=False)


def validate_page(page, requested_page, start, end, old_total=None, old_size=None, already=0):
    if page.page != requested_page:
        raise CollectorError("서버의 페이지 번호가 요청과 다릅니다. 잘못된 전체 집계를 막기 위해 중단했습니다.")
    if old_total is not None and page.total != old_total:
        raise CollectorError("수집 중 전체 건수가 바뀌었습니다. 새 폴더에서 같은 기간을 다시 수집해 주세요.")
    if old_size is not None and page.page_size != old_size:
        raise CollectorError("수집 중 페이지 크기가 바뀌었습니다. 새 폴더에서 다시 수집해 주세요.")
    expected = min(page.page_size, max(0, page.total - already))
    if page.total > 0 and page.page_size <= 0:
        raise CollectorError("API가 유효한 페이지 크기를 반환하지 않았습니다.")
    if len(page.items) != expected:
        raise CollectorError("페이지의 실제 건수와 서버가 알린 건수가 다릅니다. 누락된 자료를 완료로 처리하지 않았습니다.")
    keys = set()
    for row in page.items:
        key = row_key(row)
        if key in keys:
            raise CollectorError("한 페이지에 같은 납품요구·변경차수·품목이 반복됩니다. 수집을 중단했습니다.")
        keys.add(key)
        try:
            received = parse_date(row.get("dlvrReqRcptDate", ""))
        except CollectorError:
            raise CollectorError("응답의 납품요구접수일자가 비어 있거나 올바르지 않습니다.") from None
        if not start <= received <= end:
            raise CollectorError("조회 구간 밖의 접수일자가 반환되었습니다. 날짜 조건 확인이 필요합니다.")


def database_path(config, folder):
    return Path(folder) / ("procurement_" + config.start.strftime("%Y%m%d") + "_" + config.end.strftime("%Y%m%d") + "_" + config.identity() + ".sqlite")


def _open_database(config, folder):
    Path(folder).mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(database_path(config, folder))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA journal_mode=WAL")
    connection.executescript("""
        CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS segments (idx INTEGER PRIMARY KEY, start TEXT NOT NULL, end TEXT NOT NULL,
          total INTEGER, page_size INTEGER, next_page INTEGER NOT NULL DEFAULT 1,
          received INTEGER NOT NULL DEFAULT 0, complete INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS records (seq INTEGER PRIMARY KEY, record_key TEXT NOT NULL UNIQUE,
          segment INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS pages (segment INTEGER NOT NULL, page INTEGER NOT NULL,
          fingerprint TEXT NOT NULL, records INTEGER NOT NULL, PRIMARY KEY(segment,page),
          UNIQUE(segment,fingerprint));
    """)
    serialized = json.dumps(config.parameters(), ensure_ascii=False, sort_keys=True)
    old = connection.execute("SELECT value FROM settings WHERE name='parameters'").fetchone()
    if old and old[0] != serialized:
        connection.close()
        raise CollectorError("저장된 수집 조건이 현재 조건과 다릅니다. 새 폴더를 선택해 주세요.")
    if not old:
        with connection:
            connection.execute("INSERT INTO settings VALUES ('parameters',?)", (serialized,))
            connection.execute("INSERT INTO settings VALUES ('startedAt',?)", (now_kst().isoformat(timespec="seconds"),))
            connection.executemany("INSERT INTO segments (idx,start,end) VALUES (?,?,?)",
                                   [(i, a.isoformat(), b.isoformat()) for i, (a, b) in enumerate(month_segments(config.start, config.end))])
    return connection


def _metadata(config, connection):
    segments = [dict(row) for row in connection.execute("SELECT * FROM segments ORDER BY idx")]
    if not segments or any(not row["complete"] or row["total"] != row["received"] for row in segments):
        raise CollectorError("완료되지 않은 조회 구간이 있어 결과 파일을 만들지 않았습니다.")
    count = connection.execute("SELECT COUNT(*) FROM records").fetchone()[0]
    if count != sum(row["received"] for row in segments):
        raise CollectorError("저장된 기록 수가 수집 완료 건수와 다릅니다.")
    for segment in segments:
        actual = connection.execute("SELECT COUNT(*) FROM records WHERE segment=?", (segment["idx"],)).fetchone()[0]
        pages = connection.execute("SELECT COUNT(*),COALESCE(SUM(records),0) FROM pages WHERE segment=?", (segment["idx"],)).fetchone()
        if actual != segment["received"] or pages[0] != segment["next_page"] - 1 or pages[1] != actual:
            raise CollectorError("조회 구간별 저장 내역이 일치하지 않습니다. 결과 파일을 만들지 않았습니다.")
    received_at = connection.execute("SELECT value FROM settings WHERE name='lastCollectedAt'").fetchone()
    if not received_at:
        raise CollectorError("마지막 수집 시각을 확인하지 못했습니다.")
    return {"service": SERVICE, "operation": OPERATION,
            "queryStart": config.start.isoformat(), "queryEnd": config.end.isoformat(),
            "dateBasis": "납품요구접수일자", "queryDateField": "dlvrReqRcptDate",
            "collectedAt": received_at[0], "exportedAt": now_kst().isoformat(timespec="seconds"),
            "collectionStartedAt": connection.execute("SELECT value FROM settings WHERE name='startedAt'").fetchone()[0],
            "collectionComplete": True, "recordCount": count,
            "filters": {"dtilPrdctClsfcNoNm": config.commodity_name.strip()},
            "segments": [{"from": row["start"], "to": row["end"], "totalCount": row["total"],
                          "receivedCount": row["received"], "pages": row["next_page"] - 1} for row in segments]}


def export_complete(config, folder, connection, cancel):
    meta = _metadata(config, connection)
    target = database_path(config, folder).with_suffix(".api.json.gz")
    temporary = target.with_name(target.name + ".partial")
    try:
        with gzip.open(temporary, "wt", encoding="utf-8", newline="\n") as stream:
            stream.write('{"format":"procurement-api-v1","metadata":')
            json.dump(meta, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write(',"items":[')
            first = True
            for row in connection.execute("SELECT payload FROM records ORDER BY seq"):
                if cancel.is_set():
                    raise Cancelled("내보내기를 취소했습니다. 수집된 기록은 유지됩니다.")
                if not first:
                    stream.write(",")
                stream.write(row[0])
                first = False
            stream.write("]}")
        temporary.replace(target)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise
    return target, meta["recordCount"]


def collect(config, folder, client, max_calls=100, cancel=None, progress=None, pace=0.15):
    config.validate()
    if not isinstance(max_calls, int) or not 1 <= max_calls <= 1000:
        raise CollectorError("이번 실행의 최대 호출 수는 1~1000으로 입력해 주세요.")
    cancel = cancel or threading.Event()
    progress = progress or (lambda message: None)
    calls = 0
    with closing(_open_database(config, folder)) as connection:
        while True:
            if cancel.is_set():
                return {"status": "cancelled", "calls": calls, "database": str(database_path(config, folder))}
            segment = connection.execute("SELECT * FROM segments WHERE complete=0 ORDER BY idx LIMIT 1").fetchone()
            if segment is None:
                path, count = export_complete(config, folder, connection, cancel)
                return {"status": "complete", "calls": calls, "recordCount": count, "path": str(path)}
            if calls >= max_calls:
                return {"status": "paused", "calls": calls,
                        "recordCount": connection.execute("SELECT COUNT(*) FROM records").fetchone()[0],
                        "database": str(database_path(config, folder))}
            start, end = parse_date(segment["start"]), parse_date(segment["end"])
            progress(f'{start.isoformat()} ~ {end.isoformat()} · {segment["next_page"]}페이지 조회 중 · 이번 실행 {calls + 1}/{max_calls}회')
            page = client.fetch(config, start, end, segment["next_page"])
            calls += 1
            if cancel.is_set():
                return {"status": "cancelled", "calls": calls, "database": str(database_path(config, folder))}
            validate_page(page, segment["next_page"], start, end, segment["total"], segment["page_size"], segment["received"])
            payloads = [(row_key(row), json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))) for row in page.items]
            fingerprint = hashlib.sha256("\n".join(payload for _, payload in payloads).encode()).hexdigest()
            try:
                with connection:
                    for key, payload in payloads:
                        old = connection.execute("SELECT payload FROM records WHERE record_key=?", (key,)).fetchone()
                        if old:
                            if old[0] != payload:
                                raise CollectorError("같은 납품요구·변경차수·품목의 내용이 달라졌습니다. 새 폴더에서 다시 수집해 주세요.")
                            raise CollectorError("다른 페이지에 같은 기록이 반복되어 수집을 중단했습니다. 페이지 기준 확인이 필요합니다.")
                        connection.execute("INSERT INTO records (record_key,segment,payload) VALUES (?,?,?)", (key, segment["idx"], payload))
                    connection.execute("INSERT INTO pages VALUES (?,?,?,?)", (segment["idx"], segment["next_page"], fingerprint, len(page.items)))
                    received = segment["received"] + len(page.items)
                    connection.execute("UPDATE segments SET total=?,page_size=?,next_page=?,received=?,complete=? WHERE idx=?",
                                       (page.total, page.page_size, segment["next_page"] + 1, received, int(received == page.total), segment["idx"]))
                    connection.execute("INSERT OR REPLACE INTO settings VALUES ('lastCollectedAt',?)", (now_kst().isoformat(timespec="seconds"),))
            except sqlite3.IntegrityError:
                raise CollectorError("같은 페이지 또는 기록이 반복되었습니다. 완료로 처리하지 않았습니다.") from None
            progress(f'저장 완료: {start.isoformat()} ~ {end.isoformat()} · {received:,}/{page.total:,}건')
            if pace and cancel.wait(pace):
                return {"status": "cancelled", "calls": calls, "database": str(database_path(config, folder))}


def test_connection(config, folder, client):
    config.validate()
    start, end = month_segments(config.start, config.end)[0]
    page = client.fetch(config, start, end, 1, 10)
    validate_page(page, 1, start, end)
    missing = sorted({key for row in page.items for key in ANALYSIS_FIELDS if row.get(key) is None or str(row.get(key)).strip() == ""})
    result = {"format": "procurement-api-sample-v1",
              "metadata": {"service": SERVICE, "operation": OPERATION,
                           "queryStart": start.isoformat(), "queryEnd": end.isoformat(),
                           "dateBasis": "납품요구접수일자", "queryDateField": "dlvrReqRcptDate",
                           "collectedAt": now_kst().isoformat(timespec="seconds"),
                           "collectionComplete": False, "recordCount": len(page.items),
                           "serverTotalCount": page.total, "missingAnalysisFields": missing,
                           "filters": {"dtilPrdctClsfcNoNm": config.commodity_name.strip()}},
              "items": page.items}
    Path(folder).mkdir(parents=True, exist_ok=True)
    target = Path(folder) / ("connection_sample_" + now_kst().strftime("%Y%m%d_%H%M%S") + ".json")
    temporary = target.with_name(target.name + ".partial")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
    temporary.replace(target)
    return {"status": "sample", "path": str(target), "count": len(page.items), "total": page.total,
            "from": start.isoformat(), "to": end.isoformat(), "missing": missing}


def result_message(result):
    if result["status"] == "complete":
        label = "기존 수집 자료 재내보내기 (새 조회 없음)" if result["calls"] == 0 else "선택한 조건의 수집 완료"
        message = f'{label}: {result["recordCount"]:,}건\n{result["path"]}\n.api.json.gz 파일을 대시보드에서 불러오세요.'
        if result["recordCount"] > 250000:
            message += "\n250,000건을 넘어 현재 대시보드에 한 번에 불러올 수 없습니다. 기간 또는 품목을 나눠 다시 수집해 주세요."
        return message
    if result["status"] == "sample":
        message = f'연결 시험 응답 수신: {result["count"]}건\n첫 조회 구간 {result["from"]} ~ {result["to"]}의 서버 전체 건수: {result["total"]:,}건\n시험 파일: {result["path"]}\n이 파일은 연결 시험용이며 대시보드 분석용으로 불러올 수 없습니다.\n다음 단계: 인증키를 다시 입력하고 「2. 수집 시작 / 이어받기」를 누르세요.\n수집 완료 후 생성되는 .api.json.gz 파일을 대시보드에서 선택하세요.'
        if result["missing"]:
            message += "\n분석 필수 항목에 빈값이 있습니다: " + ", ".join(result["missing"]) + "\n이 응답의 항목 확인이 필요합니다."
        return message
    if result["status"] == "paused":
        return f'이번 실행의 호출 한도에 도달해 일시정지했습니다. 저장된 자료: {result["recordCount"]:,}건\n{result["database"]}\n사용 계정의 남은 호출량을 확인한 뒤 같은 조건·폴더에서 이어받으세요. 아직 완료 파일은 생성하지 않았습니다.'
    return "수집을 취소했습니다. 저장을 마친 페이지는 같은 조건·폴더에서 이어받을 수 있습니다."


def run_gui():
    try:
        import tkinter as tk
        from tkinter import filedialog, messagebox, ttk
    except ImportError:
        print("Tkinter를 사용할 수 없습니다. Python의 Tk 지원을 설치하거나 --cli 모드를 사용해 주세요.")
        return 1
    root = tk.Tk()
    root.title("나라장터 API 수집기")
    root.geometry("830x715")
    root.minsize(730, 660)
    frame = ttk.Frame(root, padding=20)
    frame.pack(fill="both", expand=True)
    frame.columnconfigure(1, weight=1)
    ttk.Label(frame, text="나라장터 납품요구 상세 수집", font=("맑은 고딕", 16, "bold")).grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 8))
    ttk.Label(frame, text="인증키는 이 PC에서 조달청 API로만 전송합니다. 파일에는 저장하지 않습니다.").grid(row=1, column=0, columnspan=3, sticky="w", pady=(0, 16))
    key_var = tk.StringVar()
    start_var = tk.StringVar(value=yesterday().isoformat())
    end_var = tk.StringVar(value=yesterday().isoformat())
    name_var = tk.StringVar()
    page_var = tk.StringVar(value="500")
    budget_var = tk.StringVar(value="100")
    folder_var = tk.StringVar(value=str(Path(__file__).resolve().parent / "collected_data"))
    widgets = []

    def field(row, label, var, password=False):
        ttk.Label(frame, text=label).grid(row=row, column=0, sticky="w", padx=(0, 12), pady=6)
        entry = ttk.Entry(frame, textvariable=var, show="*" if password else "")
        entry.grid(row=row, column=1, columnspan=2, sticky="ew", pady=6)
        widgets.append(entry)
        return entry

    field(2, "인증키", key_var, True)
    ttk.Label(frame, text="Decoding 또는 Encoding 인증키를 붙여넣으세요. 시작하면 입력란은 비워집니다.").grid(row=3, column=1, columnspan=2, sticky="w")
    field(4, "시작일", start_var)
    field(5, "종료일", end_var)
    presets = ttk.Frame(frame)
    presets.grid(row=6, column=1, columnspan=2, sticky="w", pady=5)

    def preset(kind):
        start, end = recent_period(kind)
        start_var.set(start.isoformat())
        end_var.set(end.isoformat())

    for label, kind in [("최근 3개월 (이번 달 포함)", "recent3"), ("직전 3개월 (지난달까지)", "previous3")]:
        button = ttk.Button(presets, text=label, command=lambda k=kind: preset(k))
        button.pack(side="left", padx=(0, 6))
        widgets.append(button)
    field(7, "세부품명 (선택)", name_var)
    ttk.Label(frame, text="비워 두면 품목 조건 없이 조회합니다. 회사는 수집 후 대시보드에서 선택합니다.").grid(row=8, column=1, columnspan=2, sticky="w")
    ttk.Label(frame, text="페이지당 요청 건수").grid(row=9, column=0, sticky="w", pady=7)
    combo = ttk.Combobox(frame, values=("100", "500", "1000"), textvariable=page_var, state="readonly", width=10)
    combo.grid(row=9, column=1, sticky="w", pady=7)
    widgets.append(combo)
    field(10, "이번 실행 최대 호출 수", budget_var)
    ttk.Label(frame, text="1~1000회. 계정의 실제 허용량이 아니라 이 프로그램의 실행 한도입니다.").grid(row=11, column=1, columnspan=2, sticky="w")
    ttk.Label(frame, text="저장 폴더").grid(row=12, column=0, sticky="w", pady=7)
    folder_entry = ttk.Entry(frame, textvariable=folder_var)
    folder_entry.grid(row=12, column=1, sticky="ew", pady=7)
    widgets.append(folder_entry)

    def choose_folder():
        value = filedialog.askdirectory(initialdir=folder_var.get() or str(Path.cwd()))
        if value:
            folder_var.set(value)

    chooser = ttk.Button(frame, text="폴더 선택", command=choose_folder)
    chooser.grid(row=12, column=2, padx=(8, 0))
    widgets.append(chooser)
    ttk.Label(frame, text="같은 조건·폴더는 이어받습니다. 완료한 기간을 새로 조회할 때에는 새 폴더를 선택하세요.").grid(row=13, column=0, columnspan=3, sticky="w", pady=(3, 10))
    buttons = ttk.Frame(frame)
    buttons.grid(row=14, column=0, columnspan=3, sticky="w")
    status = tk.Text(frame, height=12, wrap="word", font=("맑은 고딕", 10), state="disabled")
    status.grid(row=15, column=0, columnspan=3, sticky="nsew", pady=(12, 0))
    frame.rowconfigure(15, weight=1)
    events = queue.Queue()
    cancel = threading.Event()
    active = {"running": False}

    def append(message):
        status.configure(state="normal")
        status.insert("end", message + "\n")
        status.see("end")
        status.configure(state="disabled")

    def busy(value):
        active["running"] = value
        for widget in widgets:
            widget.configure(state="disabled" if value else ("readonly" if widget is combo else "normal"))
        stop_button.configure(state="normal" if value else "disabled")

    def launch(test):
        try:
            config = Config(parse_date(start_var.get()), parse_date(end_var.get()), name_var.get().strip(), int(page_var.get()))
            config.validate()
            limit = int(budget_var.get())
            if not 1 <= limit <= 1000:
                raise CollectorError("이번 실행 최대 호출 수를 1~1000으로 입력해 주세요.")
            folder = Path(folder_var.get()).expanduser()
            if not str(folder_var.get()).strip():
                raise CollectorError("저장 폴더를 선택해 주세요.")
            client = Client(key_var.get())
        except CollectorError as error:
            messagebox.showerror("입력 확인", str(error))
            return
        except (ValueError, OSError):
            messagebox.showerror("입력 확인", "날짜, 호출 수, 저장 폴더를 확인해 주세요.")
            return
        key_var.set("")
        cancel.clear()
        busy(True)
        append("연결 시험을 시작합니다. 첫 조회 구간의 최대 10건만 확인합니다." if test else "수집을 시작합니다. 월별 조회 구간과 페이지를 순서대로 받습니다.")

        def task():
            try:
                result = test_connection(config, folder, client) if test else collect(config, folder, client, limit, cancel, lambda msg: events.put(("log", msg)))
                events.put(("done", result_message(result)))
            except CollectorError as error:
                events.put(("error", str(error)))
            except (OSError, sqlite3.Error):
                events.put(("error", "파일 또는 진행 내역을 저장하지 못했습니다. 폴더 권한·디스크 공간을 확인해 주세요. 이미 저장된 페이지는 유지됩니다."))
            except Exception:
                events.put(("error", "처리 중 오류가 발생했습니다. 완료 파일을 만들지 않았습니다. 키나 요청 주소는 기록하지 않았습니다."))
            finally:
                client.clear()

        threading.Thread(target=task, daemon=True).start()

    test_button = ttk.Button(buttons, text="1. 연결 시험 (최대 10건)", command=lambda: launch(True))
    test_button.pack(side="left", padx=(0, 8))
    widgets.append(test_button)
    collect_button = ttk.Button(buttons, text="2. 수집 시작 / 이어받기", command=lambda: launch(False))
    collect_button.pack(side="left", padx=(0, 8))
    widgets.append(collect_button)

    def stop():
        cancel.set()
        append("중지 요청을 보냈습니다. 진행 중인 요청은 최대 30초의 응답 대기 후 종료됩니다.")

    stop_button = ttk.Button(buttons, text="중지", command=stop, state="disabled")
    stop_button.pack(side="left")

    def poll():
        while True:
            try:
                kind, message = events.get_nowait()
            except queue.Empty:
                break
            append(message)
            if kind in ("done", "error"):
                busy(False)
        root.after(150, poll)

    def close():
        if active["running"]:
            cancel.set()
            append("수집을 중지 중입니다. 멈춘 뒤 창을 닫아 주세요.")
            return
        root.destroy()

    root.protocol("WM_DELETE_WINDOW", close)
    append("첫 시험은 기본값인 어제 하루로 진행하세요. 인증키를 입력하기 전에는 API에 접속하지 않습니다.")
    append("수집 결과는 조달 납품요구 실적이며 기업 전체 회계 매출이 아닙니다. 자동 예약 갱신 기능은 없습니다.")
    poll()
    root.mainloop()
    return 0


def main(argv=None):
    if sys.version_info < (3, 11):
        print("Python 3.11 이상이 필요합니다. README_KO.txt를 확인해 주세요.")
        return 1
    parser = argparse.ArgumentParser(description="나라장터 납품요구 상세 로컬 수집기 (인증키는 숨김 입력)")
    parser.add_argument("--cli", action="store_true", help="명령줄 모드")
    parser.add_argument("--test", action="store_true", help="첫 조회 구간 최대 10건 연결 시험")
    parser.add_argument("--from", dest="start", default=yesterday().isoformat())
    parser.add_argument("--to", dest="end", default=yesterday().isoformat())
    parser.add_argument("--commodity", default="", help="선택 세부품명; 비우면 품목 조건 없음")
    parser.add_argument("--page-size", type=int, default=500, choices=(100, 500, 1000))
    parser.add_argument("--max-calls", type=int, default=100)
    parser.add_argument("--folder", default=str(Path(__file__).resolve().parent / "collected_data"))
    args = parser.parse_args(argv)
    if not args.cli:
        return run_gui()
    client = None
    try:
        config = Config(parse_date(args.start), parse_date(args.end), args.commodity.strip(), args.page_size)
        config.validate()
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            key = getpass.getpass("인증키 (화면에 표시하지 않음): ")
        client = Client(key)
        key = ""
        result = test_connection(config, args.folder, client) if args.test else collect(config, args.folder, client, args.max_calls, progress=print)
        print(result_message(result))
        return 0 if result["status"] in ("sample", "complete") else 2
    except getpass.GetPassWarning:
        print("이 터미널은 숨김 입력을 지원하지 않습니다. GUI 모드를 사용해 주세요.")
    except CollectorError as error:
        print(str(error))
    except (KeyboardInterrupt, EOFError):
        print("입력 또는 수집을 중단했습니다. 저장된 페이지는 유지됩니다.")
    except (OSError, sqlite3.Error):
        print("저장 폴더와 디스크 공간을 확인해 주세요. 완료 파일을 만들지 않았습니다.")
    except Exception:
        print("처리 중 오류가 발생했습니다. 인증키와 요청 주소는 기록하지 않았습니다.")
    finally:
        if client:
            client.clear()
    return 1


if __name__ == "__main__":
    sys.exit(main())
