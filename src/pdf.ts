import {
  AFRelationship,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  rgb,
} from 'pdf-lib';
import type { EInvoiceDocument, ParseAndValidateResult, SupportedLanguage } from './types.js';
import { parseEInvoiceXml } from './parser.js';
import { validateEInvoice } from './validators.js';

const PREFERRED_XML_NAMES = [
  'factur-x.xml',
  'zugferd-invoice.xml',
  'xrechnung.xml',
  'order-x.xml',
];

function decodePdfText(obj: unknown): string | undefined {
  if (obj instanceof PDFString) return obj.decodeText();
  if (obj instanceof PDFHexString) return obj.decodeText();
  return undefined;
}

function readStreamBytes(stream: unknown): Uint8Array | undefined {
  if (stream instanceof PDFRawStream) {
    return decodePDFRawStream(stream).decode();
  }
  if (stream instanceof PDFStream) {
    return stream.getContents();
  }
  return undefined;
}

function collectFileSpecsFromNameTree(
  context: PDFContext,
  node: unknown,
  out: Array<{ filename: string; spec: PDFDict }>,
): void {
  const resolved = context.lookup(node as never);
  if (!(resolved instanceof PDFDict)) return;

  const namesArr = resolved.lookupMaybe(PDFName.of('Names'), PDFArray);
  if (namesArr) {
    for (let i = 0; i + 1 < namesArr.size(); i += 2) {
      const key = decodePdfText(namesArr.lookup(i)) ?? '';
      const val = namesArr.lookup(i + 1);
      if (val instanceof PDFDict) {
        out.push({ filename: key, spec: val });
      }
    }
  }

  const kidsArr = resolved.lookupMaybe(PDFName.of('Kids'), PDFArray);
  if (kidsArr) {
    for (let i = 0; i < kidsArr.size(); i++) {
      collectFileSpecsFromNameTree(context, kidsArr.get(i), out);
    }
  }
}

export interface ExtractedPdfXml {
  filename: string;
  xml: string;
}

export async function extractXmlFromPdf(pdfBytes: Uint8Array): Promise<ExtractedPdfXml> {
  const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const context = pdfDoc.context;
  const catalog = pdfDoc.catalog;

  const candidates: Array<{ filename: string; spec: PDFDict }> = [];

  // 1. Catalog -> Names -> EmbeddedFiles
  const namesDict = catalog.lookupMaybe(PDFName.of('Names'), PDFDict);
  if (namesDict) {
    const embeddedFiles = namesDict.get(PDFName.of('EmbeddedFiles'));
    if (embeddedFiles) {
      collectFileSpecsFromNameTree(context, embeddedFiles, candidates);
    }
  }

  // 2. Catalog -> AF (PDF/A-3 Associated Files array)
  const afArr = catalog.lookupMaybe(PDFName.of('AF'), PDFArray);
  if (afArr) {
    for (let i = 0; i < afArr.size(); i++) {
      const spec = afArr.lookup(i);
      if (spec instanceof PDFDict) {
        const fname =
          decodePdfText(spec.lookup(PDFName.of('UF'))) ??
          decodePdfText(spec.lookup(PDFName.of('F'))) ??
          `attachment-${i}.xml`;
        candidates.push({ filename: fname, spec });
      }
    }
  }

  const extracted: ExtractedPdfXml[] = [];
  const decoder = new TextDecoder('utf-8');

  for (const cand of candidates) {
    const specFilename =
      decodePdfText(cand.spec.lookup(PDFName.of('UF'))) ??
      decodePdfText(cand.spec.lookup(PDFName.of('F'))) ??
      cand.filename;

    if (!specFilename.toLowerCase().endsWith('.xml')) continue;

    const ef = cand.spec.lookupMaybe(PDFName.of('EF'), PDFDict);
    if (!ef) continue;

    const fileStream = ef.lookup(PDFName.of('UF')) ?? ef.lookup(PDFName.of('F'));
    const bytes = readStreamBytes(fileStream);
    if (!bytes || bytes.length === 0) continue;

    const xml = decoder.decode(bytes).replace(/^\uFEFF/, '').trim();
    if (xml.startsWith('<')) {
      extracted.push({ filename: specFilename, xml });
    }
  }

  if (extracted.length === 0) {
    throw new Error(
      'No embedded e-invoice XML (factur-x.xml / zugferd-invoice.xml / xrechnung.xml) found in this PDF. It appears to be a plain visual PDF rather than a hybrid PDF/A-3 e-invoice.',
    );
  }

  // Prefer canonical e-invoice filenames
  for (const preferred of PREFERRED_XML_NAMES) {
    const match = extracted.find((e) => e.filename.toLowerCase() === preferred);
    if (match) return match;
  }

  return extracted[0];
}

export function isPdfBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d    // -
  );
}

export async function parseAndValidateBytes(
  bytes: Uint8Array,
  options: { filename?: string; lang?: SupportedLanguage } = {},
): Promise<ParseAndValidateResult> {
  const lang = options.lang ?? 'en';
  let rawXml: string;
  let extractedFromPdf = false;
  let embeddedXmlFilename: string | undefined;

  if (isPdfBytes(bytes)) {
    const extracted = await extractXmlFromPdf(bytes);
    rawXml = extracted.xml;
    extractedFromPdf = true;
    embeddedXmlFilename = extracted.filename;
  } else {
    rawXml = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').trim();
  }

  const invoice = parseEInvoiceXml(rawXml, options.filename);
  invoice.extractedFromPdf = extractedFromPdf;
  invoice.embeddedXmlFilename = embeddedXmlFilename;

  const validation = validateEInvoice(invoice, lang);
  return { invoice, validation, rawXml };
}

/**
 * Sanitize text for PDF StandardFonts WinAnsi encoding (ISO-8859-1 / CP1252).
 */
function winAnsiSafe(str: string | undefined): string {
  if (!str) return '';
  return str
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u20AC/g, 'EUR ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

function buildFacturXXmpMetadata(xmlFilename: string, conformanceLevel: string): string {
  const nowIso = new Date().toISOString();
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:format>application/pdf</dc:format>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreateDate>${nowIso}</xmp:CreateDate>
      <xmp:ModifyDate>${nowIso}</xmp:ModifyDate>
      <xmp:CreatorTool>EU E-Invoice Toolkit</xmp:CreatorTool>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>${xmlFilename}</fx:DocumentFileName>
      <fx:Version>1.0</fx:Version>
      <fx:ConformanceLevel>${conformanceLevel}</fx:ConformanceLevel>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

export async function generateHybridPdf(
  invoice: EInvoiceDocument,
  xmlString: string,
  xmlFilename = 'factur-x.xml',
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Invoice ${invoice.invoiceNumber}`);
  pdfDoc.setAuthor(winAnsiSafe(invoice.seller.name));
  pdfDoc.setSubject(`EN 16931 E-Invoice (${invoice.detectedFormat})`);
  pdfDoc.setCreator('EU E-Invoice Toolkit');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const page = pdfDoc.addPage([595.28, 841.89]); // DIN A4
  const { width, height } = page.getSize();
  const margin = 48;
  let y = height - margin;

  const dark = rgb(0.11, 0.13, 0.17);
  const muted = rgb(0.42, 0.45, 0.5);
  const lineCol = rgb(0.85, 0.87, 0.9);
  const accent = rgb(0.08, 0.36, 0.65);

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size = 10,
    bold = false,
    color = dark,
  ) => {
    page.drawText(winAnsiSafe(text), {
      x,
      y: yPos,
      size,
      font: bold ? fontBold : fontRegular,
      color,
    });
  };

  // Header
  drawText(invoice.typeCode === '381' ? 'CREDIT NOTE' : 'INVOICE', margin, y, 22, true, accent);
  drawText(`Format: ${invoice.detectedFormat.toUpperCase()}`, width - margin - 165, y + 6, 9, false, muted);
  y -= 28;

  // Seller (left) & Invoice Meta (right)
  const metaX = width - margin - 190;
  drawText(invoice.seller.name, margin, y, 12, true);
  drawText(`Invoice No:  ${invoice.invoiceNumber}`, metaX, y, 10, true);
  y -= 15;

  const sellerLines = [
    invoice.seller.address.street,
    [invoice.seller.address.postalCode, invoice.seller.address.city].filter(Boolean).join(' '),
    invoice.seller.address.countryCode,
    invoice.seller.vatId ? `VAT ID: ${invoice.seller.vatId}` : undefined,
    invoice.seller.contact?.email ? `Email: ${invoice.seller.contact.email}` : undefined,
  ].filter((x): x is string => Boolean(x));

  const metaLines = [
    `Issue Date:  ${invoice.issueDate}`,
    invoice.dueDate ? `Due Date:    ${invoice.dueDate}` : undefined,
    `Currency:    ${invoice.currencyCode}`,
    invoice.buyerReference ? `Buyer Ref:   ${invoice.buyerReference}` : undefined,
    invoice.purchaseOrderReference ? `PO Ref:      ${invoice.purchaseOrderReference}` : undefined,
  ].filter((x): x is string => Boolean(x));

  const topRows = Math.max(sellerLines.length, metaLines.length);
  for (let i = 0; i < topRows; i++) {
    if (sellerLines[i]) drawText(sellerLines[i], margin, y, 9.5, false, muted);
    if (metaLines[i]) drawText(metaLines[i], metaX, y, 9.5, false, dark);
    y -= 13;
  }

  y -= 14;
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.75, color: lineCol });
  y -= 18;

  // Buyer block
  drawText('BILL TO', margin, y, 8.5, true, muted);
  y -= 14;
  drawText(invoice.buyer.name, margin, y, 11, true);
  y -= 14;
  const buyerLines = [
    invoice.buyer.address.street,
    [invoice.buyer.address.postalCode, invoice.buyer.address.city].filter(Boolean).join(' '),
    invoice.buyer.address.countryCode,
    invoice.buyer.vatId ? `VAT ID: ${invoice.buyer.vatId}` : undefined,
  ].filter((x): x is string => Boolean(x));
  for (const bl of buyerLines) {
    drawText(bl, margin, y, 9.5, false, muted);
    y -= 13;
  }

  y -= 16;

  // Line items table header
  page.drawRectangle({
    x: margin,
    y: y - 4,
    width: width - margin * 2,
    height: 20,
    color: rgb(0.95, 0.96, 0.98),
  });
  drawText('#', margin + 6, y + 2, 9, true);
  drawText('Description', margin + 28, y + 2, 9, true);
  drawText('Qty', margin + 275, y + 2, 9, true);
  drawText('Unit Price', margin + 325, y + 2, 9, true);
  drawText('VAT', margin + 395, y + 2, 9, true);
  drawText('Net Total', margin + 435, y + 2, 9, true);
  y -= 20;

  for (const line of invoice.lines.slice(0, 22)) {
    if (y < 180) break;
    const label = line.name.length > 42 ? `${line.name.slice(0, 39)}...` : line.name;
    drawText(line.id, margin + 6, y, 9);
    drawText(label, margin + 28, y, 9);
    drawText(`${line.quantity} ${line.unitCode}`, margin + 275, y, 9);
    drawText(line.unitPrice.toFixed(2), margin + 325, y, 9);
    drawText(`${line.taxRate}%`, margin + 395, y, 9);
    drawText(line.netAmount.toFixed(2), margin + 435, y, 9);
    y -= 16;
  }

  y -= 8;
  page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: 0.75, color: lineCol });
  y -= 18;

  // Totals block (right aligned)
  const totLabelX = width - margin - 200;
  const totValX = width - margin - 80;
  const cur = invoice.currencyCode;

  drawText('Net Total (BT-109):', totLabelX, y, 9.5, false, muted);
  drawText(`${invoice.totals.taxExclusiveTotal.toFixed(2)} ${cur}`, totValX, y, 9.5, false, dark);
  y -= 15;

  for (const tb of invoice.taxBreakdowns) {
    drawText(`VAT ${tb.categoryCode} (${tb.rate}%):`, totLabelX, y, 9.5, false, muted);
    drawText(`${tb.taxAmount.toFixed(2)} ${cur}`, totValX, y, 9.5, false, dark);
    y -= 15;
  }

  drawText('Gross Total (BT-112):', totLabelX, y, 10.5, true, dark);
  drawText(`${invoice.totals.taxInclusiveTotal.toFixed(2)} ${cur}`, totValX, y, 10.5, true, dark);
  y -= 17;

  drawText('Amount Due (BT-115):', totLabelX, y, 11, true, accent);
  drawText(`${invoice.totals.duePayableAmount.toFixed(2)} ${cur}`, totValX, y, 11, true, accent);
  y -= 28;

  // Payment details
  if (invoice.paymentMeans) {
    drawText('PAYMENT DETAILS', margin, y, 8.5, true, muted);
    y -= 14;
    if (invoice.paymentMeans.iban) {
      drawText(`IBAN: ${invoice.paymentMeans.iban}`, margin, y, 9.5);
      y -= 13;
    }
    if (invoice.paymentMeans.bic) {
      drawText(`BIC: ${invoice.paymentMeans.bic}`, margin, y, 9.5);
      y -= 13;
    }
    if (invoice.paymentMeans.paymentTerms) {
      drawText(`Terms: ${invoice.paymentMeans.paymentTerms}`, margin, y, 9.5, false, muted);
    }
  }

  // Attach XML as PDF/A-3 Associated File (factur-x.xml)
  const xmlBytes = new TextEncoder().encode(xmlString);
  await pdfDoc.attach(xmlBytes, xmlFilename, {
    mimeType: 'text/xml',
    description: 'EN 16931 ZUGFeRD / Factur-X structured electronic invoice',
    creationDate: new Date(),
    modificationDate: new Date(),
    afRelationship: AFRelationship.Alternative,
  });

  // Attach Factur-X PDF/A-3 XMP Metadata
  const xmp = buildFacturXXmpMetadata(xmlFilename, 'EN 16931');
  const metadataStream = pdfDoc.context.stream(xmp, {
    Type: 'Metadata',
    Subtype: 'XML',
  });
  const metadataRef = pdfDoc.context.register(metadataStream);
  pdfDoc.catalog.set(PDFName.of('Metadata'), metadataRef);

  return pdfDoc.save();
}
