import { describe, expect, it } from 'vitest';
import {
  exportInvoicesToCsv,
  exportInvoicesToDatevCsv,
  extractXmlFromPdf,
  generateEInvoice,
  isValidEuVatId,
  isValidFrenchSiret,
  isValidIban,
  isValidLeitwegId,
  parseAndValidateBytes,
  parseEInvoiceXml,
  renderInvoiceHtml,
  validateEInvoice,
} from '../src/index.js';
import type { GenerateInvoiceInput } from '../src/index.js';

const BASE_DE_INVOICE: GenerateInvoiceInput = {
  format: 'xrechnung-ubl',
  invoiceNumber: 'INV-2027-0001',
  issueDate: '2027-01-05',
  dueDate: '2027-02-04',
  currencyCode: 'EUR',
  buyerReference: '991-12345-67',
  purchaseOrderReference: 'PO-8821',
  seller: {
    name: 'Muster Tech GmbH',
    vatId: 'DE123456789',
    electronicAddress: 'billing@muster-tech.de',
    electronicAddressScheme: 'EM',
    address: {
      street: 'Friedrichstr. 100',
      postalCode: '10117',
      city: 'Berlin',
      countryCode: 'DE',
    },
    contact: {
      name: 'Anna Schmidt',
      phone: '+49 30 123456',
      email: 'billing@muster-tech.de',
    },
  },
  buyer: {
    name: 'Nordwerk Industrie AG',
    vatId: 'DE987654321',
    electronicAddress: 'ap@nordwerk.de',
    electronicAddressScheme: 'EM',
    address: {
      street: 'Hafenstr. 42',
      postalCode: '20457',
      city: 'Hamburg',
      countryCode: 'DE',
    },
  },
  paymentMeans: {
    typeCode: '58',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    paymentTerms: '30 days net',
  },
  lines: [
    {
      name: 'Cloud Infrastructure Hosting (Jan 2027)',
      quantity: 1,
      unitCode: 'MON',
      unitPrice: 800,
      taxRate: 19,
    },
    {
      name: 'Compliance Audit Consulting',
      quantity: 2,
      unitCode: 'HUR',
      unitPrice: 100,
      taxRate: 19,
    },
  ],
};

describe('Identifier Validators', () => {
  it('validates IBAN via ISO 13616 Mod-97', () => {
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('FR7630006000011234567890189')).toBe(true);
    expect(isValidIban('BE68539007547034')).toBe(true);
    expect(isValidIban('DE89370400440532013001')).toBe(false); // bad checksum
    expect(isValidIban('DE8937040044')).toBe(false); // wrong length
  });

  it('validates EU VAT IDs across countries', () => {
    expect(isValidEuVatId('DE123456789')).toBe(true);
    expect(isValidEuVatId('FRXX123456789')).toBe(true);
    expect(isValidEuVatId('BE0123456789')).toBe(true);
    expect(isValidEuVatId('NL123456789B01')).toBe(true);
    expect(isValidEuVatId('DE12345')).toBe(false);
    expect(isValidEuVatId('BE9999999999')).toBe(false);
  });

  it('validates French SIRET with Luhn and German Leitweg-ID', () => {
    expect(isValidFrenchSiret('73282932000074')).toBe(true);
    expect(isValidFrenchSiret('73282932000075')).toBe(false);
    expect(isValidLeitwegId('991-12345-67')).toBe(true);
    expect(isValidLeitwegId('04011000-1234512345-06')).toBe(true);
    expect(isValidLeitwegId('INVALID')).toBe(false);
  });
});

describe('E-Invoice Generation, Parsing, PDF/A-3 Hybrid & Validation', () => {
  it('generates and round-trip validates XRechnung 3.0 UBL with zero errors', async () => {
    const out = await generateEInvoice(BASE_DE_INVOICE, { includeHybridPdf: false });
    expect(out.validation.valid).toBe(true);
    expect(out.validation.errorCount).toBe(0);
    expect(out.validation.arithmeticVerified).toBe(true);
    expect(out.invoice.totals.taxExclusiveTotal).toBe(1000);
    expect(out.invoice.totals.taxTotal).toBe(190);
    expect(out.invoice.totals.taxInclusiveTotal).toBe(1190);

    const reparsed = parseEInvoiceXml(out.xml);
    expect(reparsed.detectedFormat).toBe('xrechnung-ubl');
    expect(reparsed.lines).toHaveLength(2);
    expect(reparsed.totals.duePayableAmount).toBe(1190);
  });

  it('generates and validates Peppol BIS Billing 3.0 UBL', async () => {
    const out = await generateEInvoice(
      { ...BASE_DE_INVOICE, format: 'peppol-bis-3' },
      { includeHybridPdf: false },
    );
    expect(out.validation.valid).toBe(true);
    expect(out.validation.detectedFormat).toBe('peppol-bis-3');
  });

  it('generates ZUGFeRD 2.5 / Factur-X 1.09 Hybrid PDF/A-3 and extracts embedded XML cleanly', async () => {
    const out = await generateEInvoice(
      { ...BASE_DE_INVOICE, format: 'zugferd-2.5' },
      { includeHybridPdf: true },
    );
    expect(out.validation.valid).toBe(true);
    expect(out.pdfBytes).toBeDefined();
    expect(out.pdfBytes!.length).toBeGreaterThan(1000);

    const extracted = await extractXmlFromPdf(out.pdfBytes!);
    expect(extracted.filename).toBe('factur-x.xml');
    expect(extracted.xml).toContain('CrossIndustryInvoice');

    const roundTrip = await parseAndValidateBytes(out.pdfBytes!, {
      filename: 'INV-2027-0001.pdf',
      lang: 'de',
    });
    expect(roundTrip.invoice.extractedFromPdf).toBe(true);
    expect(roundTrip.invoice.invoiceNumber).toBe('INV-2027-0001');
    expect(roundTrip.validation.valid).toBe(true);
    expect(roundTrip.validation.arithmeticVerified).toBe(true);
  });

  it('detects arithmetic errors, missing XRechnung BR-DE fields, bad IBAN, and bad French SIRET', async () => {
    const out = await generateEInvoice(BASE_DE_INVOICE, { includeHybridPdf: false });
    // Corrupt total & remove BuyerReference & corrupt IBAN
    const brokenXml = out.xml
      .replace('<cbc:TaxInclusiveAmount currencyID="EUR">1190.00</cbc:TaxInclusiveAmount>', '<cbc:TaxInclusiveAmount currencyID="EUR">1250.00</cbc:TaxInclusiveAmount>')
      .replace('<cbc:BuyerReference>991-12345-67</cbc:BuyerReference>', '')
      .replace('DE89370400440532013000', 'DE89370400440532013999');

    const doc = parseEInvoiceXml(brokenXml);
    const resDe = validateEInvoice(doc, 'de');
    const ruleIds = resDe.issues.map((i) => i.ruleId);

    expect(resDe.valid).toBe(false);
    expect(resDe.arithmeticVerified).toBe(false);
    expect(ruleIds).toContain('BR-CO-15');
    expect(ruleIds).toContain('BR-DE-15');
    expect(ruleIds).toContain('ID-IBAN-MOD97');
    // Verify German message localization
    const brDe15 = resDe.issues.find((i) => i.ruleId === 'BR-DE-15')!;
    expect(brDe15.message).toContain('Leitweg-ID');

    // Verify French SIRET Luhn error detection
    const frDoc = {
      ...doc,
      seller: {
        ...doc.seller,
        address: { ...doc.seller.address, countryCode: 'FR' },
        legalRegistrationId: '73282932000075', // invalid Luhn
      },
    };
    const resFr = validateEInvoice(frDoc, 'fr');
    expect(resFr.issues.map((i) => i.ruleId)).toContain('FR-SIRET-LUHN');
  });
});

describe('Accounting Exporters (CSV, DATEV EXTF, HTML)', () => {
  it('exports standard CSV, German DATEV EXTF CSV, and XSS-safe HTML', async () => {
    const out = await generateEInvoice(
      {
        ...BASE_DE_INVOICE,
        lines: [
          {
            name: 'Consulting <script>alert(1)</script>',
            quantity: 1,
            unitCode: 'C62',
            unitPrice: 1000,
            taxRate: 19,
          },
        ],
      },
      { includeHybridPdf: false },
    );

    const csv = exportInvoicesToCsv([out.invoice]);
    expect(csv).toContain('InvoiceNumber,Format');
    expect(csv).toContain('INV-2027-0001');
    expect(csv).toContain('1190.00');

    const datev = exportInvoicesToDatevCsv([out.invoice], { direction: 'incoming' });
    expect(datev).toContain('"EXTF";700;21;"Buchungsstapel"');
    expect(datev).toContain('1190,00;"S";"EUR";;;;3400;70000;9;0501;"INV-2027-0001"');

    const html = renderInvoiceHtml(out.invoice, 'de');
    expect(html).toContain('Rechnung #INV-2027-0001');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
