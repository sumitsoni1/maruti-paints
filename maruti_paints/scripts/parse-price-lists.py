#!/usr/bin/env python3
"""Turn the Asian Paints dealer price list PDFs into one structured catalogue CSV.

    python3 scripts/parse-price-lists.py price_list/ price_list/catalogue.csv

Each price is matched to its pack size by its position on the page (prices sit
under their pack-size heading), not by reading order, because many shades skip
some pack sizes. The CSV is what Inventory > Import price list reads.

Needs: pip install pdfplumber
"""
import csv
import glob
import logging
import os
import re
import sys

import pdfplumber

logging.disable(logging.CRITICAL)  # pdfminer font warnings

BRAND = 'Asian Paints'
UNIT = 'Piece'  # billed per tin / pail / bottle / piece
GST_RATE = 18
# List I has no section headings: it is the textures and special-effect range.
DEFAULT_CATEGORY = {'Dealer Price List I': 'Textures & Special Effects'}

PRICE = re.compile(r'^\d{1,7}\.\d{2}$')
# Product, shade and item codes: 0030, 6A70, OA40, B222, M002, 9248, 6718ZZ36122
CODE = re.compile(r'^(?=[0-9A-Z]*\d)(?:[0-9A-Z]{4}|[0-9A-Z]{10,12})$')
GROUP = re.compile(r'^Gr\s*-\s*\d+$')
# Case matters: 'G' and 'C' are parts of base names (AB 18 G), not units.
UNITS = {'L': 'L', 'Ltr': 'L', 'ltr': 'L', 'ml': 'ml', 'kg': 'kg', 'Kg': 'kg', 'KG': 'kg', 'g': 'g', 'gm': 'g', 'gms': 'g'}
PRICE_ZONE = 230  # pack-size headings and prices sit right of this x position
NUM = re.compile(r'^\d+(\.\d+)?$')
JOINED = re.compile(r'^(\d+(?:\.\d+)?)(L|ml|kg|Kg|KG|g|gm)$')
SKIP = re.compile(r'PRICE LIST|Asian Paints Limited|^\(All Prices|^Page \d+ of \d+$|^\d{1,2}$|W\.E\.F', re.I)

# HSN by category. Only where the classification is clear; the rest are left
# blank to be filled in Inventory > Categories (check with your CA).
HSN_RULES = [
    (r'thinner', '3814'),
    (r'putt|filler', '3214'),
    (r'stainer|colourant', '3212'),
    (r'brush|roller', '9603'),
    (r'sanding|abrasive', '6805'),
    (r'enamel|wood finish|varnish|metal primer|wood primer', '3208'),
    (r'emulsion|distemper|interior wall|exterior|wall primer|texture', '3209'),
]


def hsn_for(category, product):
    text = f'{category} {product}'.lower()
    for pattern, hsn in HSN_RULES:
        if re.search(pattern, text):
            return hsn
    return ''


def title(text):
    words = []
    for w in text.split():
        bare = re.sub(r'[^A-Za-z]', '', w)
        words.append(w if len(bare) <= 2 or not w.isupper() else w.capitalize())
    return ' '.join(words)


def product_name(text):
    text = re.sub(r'^(ASIAN PAINTS|AP)\s+', '', text.strip())
    return title(text)


def group_lines(words):
    lines = []
    for w in sorted(words, key=lambda w: (w['top'], w['x0'])):
        if lines and abs(w['top'] - lines[-1][0]['top']) <= 2.5:
            lines[-1].append(w)
        else:
            lines.append([w])
    return [sorted(l, key=lambda w: w['x0']) for l in lines]


# Greek capitals that look like Latin ones; omicron is used for zero.
GREEK = str.maketrans('\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7', 'ABEZHIKMN0PTYX')
GLUED = re.compile(r'^(\d+\.\d{2})(\d+(?:\.\d+)?)$')


def clean_words(words):
    """Fix PDF text quirks: a Greek capital omicron used for zero ('2Ο L',
    'Ο875') and other look-alike Greek letters, and a price run into the next pack size ('130.001' + 'L')."""
    out = []
    for w in words:
        w = {**w, 'text': w['text'].translate(GREEK)}
        m = GLUED.match(w['text'])
        if m:
            split = w['x0'] + (w['x1'] - w['x0']) * len(m.group(1)) / len(w['text'])
            out.append({**w, 'text': m.group(1), 'x1': split})
            out.append({**w, 'text': m.group(2), 'x0': split + 2})
        else:
            out.append(w)
    return out


def split_sizes(tokens):
    """Pull pack-size labels out of a line. Returns (labels, other tokens).
    A label is {'pack', 'x'} where x is the label's horizontal centre."""
    labels, rest, i = [], [], 0
    while i < len(tokens):
        t, nxt = tokens[i], tokens[i + 1] if i + 1 < len(tokens) else None
        m = JOINED.match(t['text'])
        if m and t['x0'] > PRICE_ZONE:
            labels.append({'pack': f"{m.group(1)} {UNITS[m.group(2)]}", 'x': (t['x0'] + t['x1']) / 2})
        elif NUM.match(t['text']) and nxt and nxt['text'] in UNITS and nxt['x0'] - t['x1'] < 8 and t['x0'] > PRICE_ZONE:
            labels.append({'pack': f"{t['text']} {UNITS[nxt['text']]}", 'x': (t['x0'] + nxt['x1']) / 2})
            i += 1
        elif t['text'] == 'Per' and nxt and nxt['text'] in ('Unit', 'Piece', 'Pc'):
            labels.append({'pack': '', 'x': (t['x0'] + nxt['x1']) / 2})
            i += 1
        else:
            rest.append(t)
        i += 1
    return labels, rest


def parse_pdf(path):
    list_name = os.path.basename(path)
    list_name = re.sub(r'^All India\s+', '', re.sub(r'\s+w\.e\.f\..*$', '', list_name, flags=re.I))
    rows, warnings = [], []
    section, product, shade, header = '', None, None, []

    with pdfplumber.open(path) as pdf:
        for page_no, page in enumerate(pdf.pages, 1):
            page = page.crop(page.bbox)  # pages are windows onto a bigger sheet
            for line in group_lines(clean_words(page.extract_words(extra_attrs=['size']))):
                text = ' '.join(w['text'] for w in line)
                if re.search(r'DETAILS OF B\s*RANCHES', text):
                    break  # the branches / depots page ends the price list
                if SKIP.search(text):
                    continue
                if min(w['size'] for w in line) >= 11.5:
                    section = title(text)
                    continue
                labels, rest = split_sizes(line)
                # '-' in the price area marks a pack size this shade doesn't come in.
                prices = [w for w in rest if PRICE.match(w['text'])]
                words = [w for w in rest if w not in prices and not (w['text'] == '-' and w['x0'] > PRICE_ZONE)]
                if prices:
                    labels = []  # a stray size on a price row is not a new heading
                if labels and not words:  # a pack-size heading for what follows
                    header = labels
                    continue
                # A word under a heading qualifies that pack size: "1 kg" + "Pouch".
                if header and words and not prices and not labels and all(w['x0'] > PRICE_ZONE for w in words):
                    for w in words:
                        cx = (w['x0'] + w['x1']) / 2
                        h = min(header, key=lambda h: abs(h['x'] - cx))
                        if abs(h['x'] - cx) <= 22:
                            h['pack'] = f"{h['pack']} {w['text']}".strip()
                    continue
                code = ''
                wt = [w['text'] for w in words]
                joined = ' '.join(wt)
                m = re.match(r'^(Gr\s*-\s*\d+)\s*(.*)$', joined)
                if m:
                    code, desc = re.sub(r'\s+', '', m.group(1)), m.group(2)
                elif wt and CODE.match(wt[0]):
                    code, desc = wt[0], ' '.join(wt[1:])
                else:
                    desc = joined
                desc = re.sub(r'\s+1\s?PC$', '', desc).strip()

                if labels:
                    header = labels
                if not prices:
                    if code or labels:  # a new product (or tool group)
                        product = {'code': code if len(code) == 4 else '', 'name': desc, 'section': section}
                        shade = None
                    elif desc and shade:
                        shade['shades'] = f"{shade['shades']} {desc}".strip()
                    elif desc and product:
                        product['name'] = f"{product['name']} {desc}"
                    continue

                if product is None:  # cover page text
                    continue
                shade = {'code': code, 'shades': desc, 'product': product, 'prices': []}
                for p in prices:
                    if p['text'] == '-':
                        continue
                    cx = (p['x0'] + p['x1']) / 2
                    best = min(header, key=lambda h: abs(h['x'] - cx)) if header else None
                    if not best or abs(best['x'] - cx) > 22:
                        warnings.append(f'{list_name} p{page_no}: no pack size for {p["text"]} in: {text}')
                        continue
                    shade['prices'].append((best['pack'], float(p['text'])))
                packs = [pk for pk, _ in shade['prices']]
                if len(packs) != len(set(packs)):
                    warnings.append(f'{list_name} p{page_no}: two prices under one pack size in: {text}')
                rows.append(shade)
    return list_name, rows, warnings


def tidy_shades(text):
    text = re.sub(r'\s+,', ',', re.sub(r'\s+', ' ', text)).strip(' ,')
    # Fix words split by the PDF's letter spacing: "Mahogan y", "Gre y".
    return re.sub(r'\b([A-Za-z]{3,}) ([a-z])\b(?=[,\s]|$)', r'\1\2', text)


def list_order(path):
    """Main list first, then I, III, VII, Colour World: when the same item is in
    two lists, the earlier list's copy is kept."""
    name = os.path.basename(path)
    for i, pattern in enumerate([r'Dealer Price List w', r'List I w', r'List III', r'List VII', r'Colour World']):
        if re.search(pattern, name, re.I):
            return i
    return 9


def main(src, out):
    files = sorted(glob.glob(os.path.join(src, '*.pdf')), key=list_order)
    if not files:
        sys.exit(f'No PDF files in {src}')
    m = re.search(r'(\d{2})[.-](\d{2})[.-](\d{4})', os.path.basename(files[0]))
    effective = f'{m.group(3)}-{m.group(2)}-{m.group(1)}' if m else ''

    # Item Key identifies an item across price lists: product code / shade code
    # / pack. Inventory imports match on it to update prices.
    by_key, records, all_warnings, conflicts = {}, [], [], []
    for path in files:
        list_name, rows, warnings = parse_pdf(path)
        all_warnings += warnings
        count, keys_here = 0, set()
        for r in rows:
            p = r['product']
            name = product_name(p['name'])
            category = p['section'] or DEFAULT_CATEGORY.get(list_name, 'Others')
            shades = tidy_shades(r['shades'])
            for pack, price in r['prices']:
                key = '/'.join([p['code'] or re.sub(r'\W+', '-', name.upper()), r['code'] or shades.upper(), pack])
                if key in keys_here:  # one product listing two "Gr-2" groups
                    key = f'{key}/{shades.upper()}'
                keys_here.add(key)
                if key in by_key:
                    kept = by_key[key]
                    if kept['Dealer Price'] != f'{price:.2f}':
                        conflicts.append(f"{name} {r['code']} {pack}: {kept['Price List']} Rs {kept['Dealer Price']}"
                                         f" (kept), {list_name} Rs {price:.2f}")
                    continue
                count += 1
                rec = {
                    'Item Key': key, 'Brand': BRAND, 'Price List': list_name, 'Effective From': effective,
                    'Category': category, 'Product Code': p['code'], 'Product': name,
                    'Shade Code': r['code'], 'Shades': shades, 'Pack': pack, 'Unit': UNIT,
                    'Dealer Price': f'{price:.2f}', 'HSN': hsn_for(category, name), 'GST%': GST_RATE,
                }
                by_key[key] = rec
                records.append(rec)
        print(f'{list_name}: {count} prices')

    with open(out, 'w', newline='', encoding='utf-8-sig') as f:
        w = csv.DictWriter(f, fieldnames=list(records[0].keys()))
        w.writeheader()
        w.writerows(records)
    print(f'{len(records)} prices written to {out}')
    for msg in all_warnings:
        print('WARNING', msg)
    for msg in conflicts:
        print('PRICE DIFFERS BETWEEN LISTS', msg)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
