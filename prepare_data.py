#!/usr/bin/env python3
"""Rebuild the browser's compact procurement datasets from original CSV exports.

This command is only needed when the source data changes; the normal site build
should copy the existing packages and manifest without reopening the CSV files.
It uses Python's standard library and never edits or copies the source exports
into the repository.

Usage:
    python prepare_data.py
    python prepare_data.py --all-items-csv /path/to/all_items.csv \
        --multiscreen-csv /path/to/multiscreen.csv

Without arguments, the two uploaded files in this workspace are used. Each file
remains a separate dataset because their query periods differ. Values in every
column, including numeric values, are preserved as strings after stripping only
surrounding whitespace. Physical source line numbers are retained separately.

Output format: procurement-columnar-v1. A decoded row's value at column c is
dictionaries[c][rows[row_index][c]]. Add _record = row_index + 1 and
_line = lineNumbers[row_index] when constructing the browser's row objects.
"""

from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import os
import re
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parent
UPLOADS = Path('/workspace/scratch/ed31798f67d4/upload')
ORIGINAL_NAME = 'UI-ADOXAA-038R.나라장터쇼핑몰 납품요구 물품 내역{1.전체기간}'
FORMAT = 'procurement-columnar-v1'


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def input_encoding(path: Path) -> str:
    with path.open('rb') as stream:
        prefix = stream.read(4)
    if prefix[:2] in (b'\xff\xfe', b'\xfe\xff'):
        return 'utf-16'
    return 'utf-8-sig'


def date_iso(value: str) -> str:
    compact = value.strip().replace('-', '')
    if not re.fullmatch(r'\d{8}', compact):
        raise ValueError(f'Invalid date in source metadata or date column: {value!r}')
    return datetime.strptime(compact, '%Y%m%d').strftime('%Y-%m-%d')


def metadata_date(preamble: str, pattern: str) -> str:
    match = re.search(pattern, preamble, flags=re.IGNORECASE)
    return date_iso(match.group(1)) if match else ''


def read_columnar(source: Path) -> dict:
    before_hash = sha256_file(source)
    with source.open('r', encoding=input_encoding(source), newline='') as stream:
        preamble_lines: list[str] = []
        header_line_number = 0
        while True:
            line = stream.readline()
            if not line:
                raise ValueError(f'Could not find the procurement header in {source}')
            header_line_number += 1
            if re.match(r'^\s*"?납품요구번호"?\s*[,\t]', line):
                break
            preamble_lines.append(line)
        delimiter = '\t' if '\t' in line else ','
        columns = [value.strip() for value in next(csv.reader([line], delimiter=delimiter))]
        if len(columns) != 42:
            raise ValueError(f'Expected all 42 source columns, found {len(columns)} in {source}')
        if any(not value for value in columns) or len(set(columns)) != len(columns):
            raise ValueError(f'Empty or duplicate source column name in {source}')
        preamble = ''.join(preamble_lines)
        query_start = metadata_date(preamble, r'기준일자\s*\(From\)[^\r\n]*[\r\n]+\s*([\d-]{8,10})')
        query_end = metadata_date(preamble, r'기준일자\s*\(To\)[^\r\n]*[\r\n]+\s*([\d-]{8,10})')
        export_date = metadata_date(preamble, r'출력일자\s*:\s*([\d-]{8,10})')
        if query_start and query_end and query_start > query_end:
            raise ValueError(f'Reversed query range in {source}')
        dictionaries: list[list[str]] = [[] for _ in columns]
        dictionary_indices: list[dict[str, int]] = [{} for _ in columns]
        rows: list[list[int]] = []
        line_numbers: list[int] = []
        date_index = columns.index('납품요구일자')
        observed_start = ''
        observed_end = ''
        outside_query_rows = 0
        reader = csv.reader(stream, delimiter=delimiter)
        while True:
            physical_line = header_line_number + reader.line_num + 1
            try:
                values = next(reader)
            except StopIteration:
                break
            if not values or not any(value.strip() for value in values):
                continue
            if len(values) != len(columns):
                raise ValueError(f'Wrong column count at {source.name}:{physical_line}')
            clean_values = [value.strip() for value in values]
            encoded_row: list[int] = []
            for column, value in enumerate(clean_values):
                indices = dictionary_indices[column]
                if value not in indices:
                    indices[value] = len(dictionaries[column])
                    dictionaries[column].append(value)
                encoded_row.append(indices[value])
            rows.append(encoded_row)
            line_numbers.append(physical_line)
            observed_date = date_iso(clean_values[date_index])
            observed_start = min(observed_start, observed_date) if observed_start else observed_date
            observed_end = max(observed_end, observed_date) if observed_end else observed_date
            if (query_start and observed_date < query_start) or (query_end and observed_date > query_end):
                outside_query_rows += 1
    if sha256_file(source) != before_hash:
        raise RuntimeError(f'Source changed while it was being read: {source}')
    return {
        'format': FORMAT,
        'columns': columns,
        'dictionaries': dictionaries,
        'rows': rows,
        'lineNumbers': line_numbers,
        'metadata': {
            'filename': source.name,
            'queryStart': query_start,
            'queryEnd': query_end,
            'exportDate': export_date,
            'sourceSha256': before_hash,
            'rawRows': len(rows),
            'observedStart': observed_start,
            'observedEnd': observed_end,
            'outsideQueryRows': outside_query_rows,
        },
    }


def compact_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def write_package(package: dict, destination: Path) -> None:
    """Write deterministic gzip without allocating another full JSON copy."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(destination.suffix + '.tmp')
    try:
        with temporary.open('wb') as binary:
            with gzip.GzipFile(filename='', mode='wb', compresslevel=9,
                               fileobj=binary, mtime=0) as compressed:
                with io.TextIOWrapper(compressed, encoding='utf-8', newline='') as text:
                    text.write('{"format":' + compact_json(package['format']))
                    text.write(',"columns":' + compact_json(package['columns']))
                    text.write(',"dictionaries":[')
                    for index, dictionary in enumerate(package['dictionaries']):
                        if index:
                            text.write(',')
                        text.write(compact_json(dictionary))
                    text.write('],"rows":[')
                    for start in range(0, len(package['rows']), 1000):
                        if start:
                            text.write(',')
                        text.write(compact_json(package['rows'][start:start + 1000])[1:-1])
                    text.write('],"lineNumbers":' + compact_json(package['lineNumbers']))
                    text.write(',"metadata":' + compact_json(package['metadata']) + '}')
        os.replace(temporary, destination)
    finally:
        if temporary.exists():
            temporary.unlink()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--all-items-csv', type=Path,
                        default=UPLOADS / (ORIGINAL_NAME + ' (1).csv'))
    parser.add_argument('--multiscreen-csv', type=Path,
                        default=UPLOADS / (ORIGINAL_NAME + '.csv'))
    args = parser.parse_args()
    specs = [
        ('all_items_20261124', '전체 품목 · 2026년 11월 조회', args.all_items_csv),
        ('multiscreen_20260101_20261123', '멀티스크린컴퓨터 · 2026년 1~11월 조회', args.multiscreen_csv),
    ]
    entries = []
    for dataset_id, label, source in specs:
        package = read_columnar(source)
        relative_path = f'data/{dataset_id}.pack.gz'
        destination = ROOT / 'src' / relative_path
        write_package(package, destination)
        entries.append({'id': dataset_id, 'label': label, 'path': relative_path,
                        **package['metadata']})
        print(json.dumps({'id': dataset_id, 'path': str(destination),
                          'bytes': destination.stat().st_size,
                          'columns': len(package['columns']),
                          **package['metadata']}, ensure_ascii=False), flush=True)
        del package
    manifest = {'defaultId': 'all_items_20261124', 'datasets': entries}
    path = ROOT / 'src' / 'datasets.json'
    temporary = path.with_suffix('.json.tmp')
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


if __name__ == '__main__':
    main()
