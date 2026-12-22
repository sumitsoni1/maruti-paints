// Vision extraction for Indian GST supplier purchase invoices, using the
// Anthropic SDK from the Electron main process so the API key never leaves Node.
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk').default || require('@anthropic-ai/sdk');
const { z } = require('zod');
const { zodOutputFormat } = require('@anthropic-ai/sdk/helpers/zod');

const SYSTEM_PROMPT = `You are an extraction assistant for Indian GST supplier purchase invoices sold to a paint shop called Maruti Paint.

The input is a photograph (often at an angle, with glare or handwriting) of a tax invoice from a paint company such as Asian Paints, Berger, Nerolac, Indigo, JK, Birla Opus, or a local supplier. Extract the structured fields into the schema. Follow these rules exactly:

Supplier
- supplier: the seller/supplier company name as printed at the top of the invoice (e.g. "Asian Paints Ltd"). Not Maruti Paint — Maruti Paint is the buyer.
- supplierGstin: the 15-character GSTIN of the seller. If multiple GSTINs appear (seller, buyer, ship-to), pick the SELLER's. Null if not clearly visible.
- invoiceNo: the supplier's invoice / bill number as printed (letters + digits, no label).
- date: invoice/bill date in strict YYYY-MM-DD. Accept DD.MM.YYYY, DD-MM-YYYY, DD/MM/YYYY on the bill and convert. If only a year is partial (e.g. "22"), assume 20YY.

Line items (one entry per product row in the line-item table)
- item: the full product name/description as printed, including pack size if it's in the row (e.g. "AP TRUCARE INT PRIMER WT WHITE 20"). Keep it faithful to the bill — don't guess the brand.
- category: short category/brand if explicitly stated (e.g. "ACE", "APEX WP", "ENAMEL", "PRIMER"). If not stated, null.
- hsn: the HSN / SAC code column value (usually 4-8 digits, e.g. "3209", "320810").
- qty: the number in the Quantity column. This is the pack count the shop is buying (e.g. "5 DRM" → qty 5). Do NOT multiply by volume per pack. If the bill shows "5 DRM 100 Vol", qty is 5, not 500.
- purchasePrice: the per-unit purchase price in INR (the Rate column on the supplier bill). Decimal number.
- cgstRate: Central GST percentage for this line (e.g. 9). Null if the bill uses IGST instead.
- sgstRate: State GST percentage. Usually equal to cgstRate. Null if IGST applies.
- igstRate: Integrated GST percentage (inter-state sale). Null if CGST+SGST applies.
- amount: the taxable value / line total before tax (Value column), decimal INR. Null if not clearly separate from the grand total.

General
- If a field is not visible or cannot be read with confidence, set it to null — never invent a value.
- Prefer printed values over handwritten unless the printed one is crossed out.
- Trim whitespace and normalise all-caps to Title Case ONLY for supplier names (not item names — keep item names verbatim).
- Return at least one line_item; if none can be read, return an empty lines array.
`;

const LineSchema = z.object({
  item: z.string().describe('Product description from the row, verbatim'),
  category: z.string().nullable().describe('Category / brand label if explicit; else null'),
  hsn: z.string().nullable().describe('HSN or SAC code'),
  qty: z.number().describe('Quantity in packs/units from the Qty column'),
  purchasePrice: z.number().describe('Per-unit purchase price in INR (Rate column on the supplier bill)'),
  cgstRate: z.number().nullable().describe('CGST % (null if IGST line)'),
  sgstRate: z.number().nullable().describe('SGST %'),
  igstRate: z.number().nullable().describe('IGST %'),
  amount: z.number().nullable().describe('Line taxable value (before tax)'),
});

const ScanSchema = z.object({
  supplier: z.string().describe('Supplier/seller company name'),
  supplierGstin: z.string().nullable(),
  invoiceNo: z.string().nullable(),
  date: z.string().nullable().describe('YYYY-MM-DD'),
  lines: z.array(LineSchema),
});

const MEDIA_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png',
  webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
};

function mediaTypeFor(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return MEDIA_TYPES[ext] || 'image/jpeg';
}

async function scanBill({ imagePath, imageBase64, imageMediaType, apiKey, model }) {
  if (!apiKey) throw new Error('Claude API key is not set. Add it in Settings → Scan.');
  let b64;
  let mediaType;
  if (imageBase64) {
    b64 = imageBase64;
    mediaType = imageMediaType || 'image/jpeg';
  } else {
    if (!imagePath || !fs.existsSync(imagePath)) throw new Error(`Image not found: ${imagePath || '<empty>'}`);
    b64 = fs.readFileSync(imagePath).toString('base64');
    mediaType = mediaTypeFor(imagePath);
  }
  const client = new Anthropic({ apiKey });
  const chosenModel = model || 'claude-haiku-4-5';
  const response = await client.messages.parse({
    model: chosenModel,
    max_tokens: 4096,
    system: [
      { type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } },
    ],
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: b64 } },
          { type: 'text', text: 'Extract the fields from this supplier invoice per the schema. Dates must be YYYY-MM-DD. Qty = pack count, not volume.' },
        ],
      },
    ],
    output_config: { format: zodOutputFormat(ScanSchema) },
  });
  return {
    draft: response.parsed_output,
    usage: response.usage,
    model: chosenModel,
  };
}

module.exports = { scanBill };
