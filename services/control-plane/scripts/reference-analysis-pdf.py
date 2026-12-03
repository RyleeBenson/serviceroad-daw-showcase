#!/usr/bin/env python3
"""Rasterize PDF score pages as deterministic PNGs using the local PyMuPDF install."""

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output-dir', required=True, type=Path)
    parser.add_argument('--dpi', type=int, default=144)
    parser.add_argument('--max-pages', type=int, default=24)
    args = parser.parse_args()
    if not args.input.is_file():
        parser.error('--input must be an existing PDF file.')
    if not 72 <= args.dpi <= 300 or not 1 <= args.max_pages <= 24:
        parser.error('dpi must be 72–300 and max-pages 1–24.')

    import fitz

    document = fitz.open(args.input)
    try:
        if document.is_encrypted:
            raise RuntimeError('Encrypted PDF score sources are not supported.')
        if document.page_count < 1 or document.page_count > args.max_pages:
            raise RuntimeError(f'PDF page count must be in 1–{args.max_pages}; found {document.page_count}.')
        args.output_dir.mkdir(parents=True, exist_ok=True)
        pages = []
        for page_index in range(document.page_count):
            page = document.load_page(page_index)
            pixmap = page.get_pixmap(dpi=args.dpi, colorspace=fitz.csRGB, alpha=False)
            output = args.output_dir / f'page-{page_index + 1:04d}.png'
            pixmap.save(output)
            pages.append({
                'pageNumber': page_index + 1,
                'path': str(output),
                'sha256': sha256(output),
                'width': pixmap.width,
                'height': pixmap.height,
                'dpi': args.dpi,
            })
        print(json.dumps({'pageCount': document.page_count, 'pages': pages}, separators=(',', ':')))
    finally:
        document.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
