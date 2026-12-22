#!/usr/bin/env python3
"""Turn the Asian Paints 'Internal Consolidated Dealer Price List' PDFs into
one structured catalogue CSV that Inventory > Import price list reads.

Layout expected (as of Nov 2026):
  Product Code | Product Name | Shade / Code | DPL Group | Pkg (multi-line L) | Pack Code | Dealer Price

Usage:
    python3 scripts/parse-consolidated-price-list.py \
        'price_list/INTERNAL CONSOLIDATED DEALER PRICE LIST, wef 21.11.2026.pdf' \
        price_list/catalogue.csv

Needs: pip install pdfplumber
"""
import csv
import logging
import re
import sys

import pdfplumber

logging.disable(logging.CRITICAL)

BRAND = 'Asian Paints'
UNIT = 'Piece'  # billed per tin / pail / drum / bottle
GST_RATE = 18

# HSN by rough keyword match on the product name — uncertain lines stay blank
# so the shop can set the category's HSN later.
HSN_RULES = [
    (r'thinner',                        '3814'),
    (r'putt|filler|crack ?seal',        '3214'),
    (r'stainer|colourant',              '3212'),
    (r'brush|roller',                   '9603'),
    (r'sanding|abrasive',               '6805'),
    (r'enamel|wood finish|varnish|metal primer|wood primer|polish', '3208'),
    (r'emulsion|distemper|wall prim|exterior|texture|interior|shyne|lux|ultima|tractor|apex|ace|utsav|truecare|utsav', '3209'),
]
NUM = re.compile(r'^\d+(?:\.\d+)?$')


def hsn_for(product_name):
    low = product_name.lower()
    for rx, code in HSN_RULES:
        if re.search(rx, low):
            return code
    return ''


def category_for(product_name):
    # Pick a short category label from a few well-known Asian Paints ranges.
    low = product_name.lower()
    tokens = [
        ('apcolite', 'Enamels'),
        ('tractor', 'Tractor'),
        ('shyne', 'Shyne'),
        ('ace', 'Ace'),
        ('apex ultima', 'Apex Ultima'),
        ('apex', 'Apex'),
        ('ultima', 'Ultima'),
        ('royale', 'Royale'),
        ('premium', 'Premium Emulsions'),
        ('putty',   'Putty'),
        ('primer',  'Primers'),
        ('texture', 'Textures'),
        ('distemper', 'Distempers'),
        ('thinner', 'Thinners'),
        ('stainer', 'Stainers'),
        ('brush',   'Brushes'),
        ('roller',  'Rollers'),
    ]
    for key, label in tokens:
        if key in low:
            return label
    return 'Others'


def parse(pdf_path):
    """Yield one dict per SKU (product + shade + pack)."""
    rows = []
    current_product_code = None
    current_product_name = None
    current_pack_sizes = []  # the multi-line Pkg cell for this product block
    pack_counter = 0
    current_shade_name = ''  # carries forward across rows that share one shade

    with pdfplumber.open(pdf_path) as pdf:
        for page in pdf.pages:
            for table in page.extract_tables() or []:
                for row in table:
                    # Pad short rows, strip
                    row = [c.strip() if isinstance(c, str) else c for c in row]
                    while len(row) < 7:
                        row.append('')
                    pcode, pname, shade_code, dpl_group, pkg_cell, pack_code, dealer_price = row[:7]

                    # Header noise
                    if not pcode and not pname:
                        continue
                    if pname in ('Product Name',) or 'Code' == shade_code:
                        continue

                    # New-product header: pack-sizes come as multi-line in pkg_cell
                    if pcode and pname and pname.upper() == pname and len(pname) > 10 and not re.match(r'^\d', pname):
                        current_product_code = pcode
                        current_product_name = pname
                        current_pack_sizes = [l.strip() for l in (pkg_cell or '').split('\n') if l.strip()]
                        pack_counter = 0
                        current_shade_name = ''
                        continue

                    # Data row: must have a dealer price to be useful
                    if not dealer_price or not NUM.match(dealer_price):
                        # Rows that are only shade name continuation
                        if pname and not pack_code and not dealer_price:
                            current_shade_name = pname
                        continue

                    # Pack size: look up by position; fall back to blank
                    pack_size = ''
                    if pack_counter < len(current_pack_sizes):
                        pack_size = current_pack_sizes[pack_counter]
                    pack_counter += 1

                    # If this row has its own shade name, use it; else carry forward
                    shade = pname if pname else current_shade_name
                    current_shade_name = shade

                    # Format pack display: "20 L" / "0.5 L" / "50 ml"
                    pack_display = ''
                    if pack_size and NUM.match(pack_size):
                        val = float(pack_size)
                        if val >= 1:
                            pack_display = f'{int(val) if val.is_integer() else val} L'
                        else:
                            pack_display = f'{int(val * 1000)} ml'

                    item_key = f"{current_product_code}/{shade_code or '-'}/{pack_code or '-'}"
                    rows.append({
                        'itemKey': item_key,
                        'brand': BRAND,
                        'priceList': 'Internal Consolidated Dealer Price List',
                        'effectiveFrom': '2026-11-21',
                        'category': category_for(current_product_name),
                        'productCode': current_product_code,
                        'product': current_product_name,
                        'shadeCode': shade_code or pack_code or '',
                        'shades': shade,
                        'pack': pack_display or pack_size,
                        'unit': UNIT,
                        'dealerPrice': float(dealer_price),
                        'hsn': hsn_for(current_product_name),
                        'gst%': GST_RATE,
                    })
    return rows


def main(src, out):
    rows = parse(src)
    if not rows:
        print(f'{src}: 0 prices — parser needs tweaking for this PDF', file=sys.stderr)
        sys.exit(1)
    fields = list(rows[0].keys())
    with open(out, 'w', newline='') as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)
    print(f'{src}: {len(rows)} rows -> {out}')
    # Per-category tally for a sanity glance
    from collections import Counter
    cats = Counter(r['category'] for r in rows)
    for c, n in cats.most_common():
        print(f'  {n:>5}  {c}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
