import type { DatevExportOptions, EInvoiceDocument, SupportedLanguage } from './types.js';

function csvCell(val: string | number | undefined): string {
  const s = val === undefined || val === null ? '' : String(val);
  if (/[",\r\n;]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function germanDecimal(n: number): string {
  return n.toFixed(2).replace('.', ',');
}

function toDatevBelegdatum(isoDate: string): string {
  // DATEV Belegdatum format: DDMM (e.g. 1612 for Dec 16)
  const parts = isoDate.split('-');
  if (parts.length !== 3) return '';
  return `${parts[2]}${parts[1]}`;
}

export function exportInvoicesToCsv(
  invoices: EInvoiceDocument[],
  options: { delimiter?: ',' | ';'; includeBom?: boolean } = {},
): string {
  const sep = options.delimiter ?? ',';
  const headers = [
    'InvoiceNumber',
    'Format',
    'TypeCode',
    'IssueDate',
    'DueDate',
    'Currency',
    'SellerName',
    'SellerVAT',
    'SellerCountry',
    'BuyerName',
    'BuyerVAT',
    'BuyerCountry',
    'BuyerReference',
    'NetTotal',
    'TaxTotal',
    'GrossTotal',
    'DuePayable',
    'PayeeIBAN',
    'LineCount',
    'SourceFile',
  ];

  const rows = invoices.map((inv) =>
    [
      inv.invoiceNumber,
      inv.detectedFormat,
      inv.typeCode,
      inv.issueDate,
      inv.dueDate ?? '',
      inv.currencyCode,
      inv.seller.name,
      inv.seller.vatId ?? '',
      inv.seller.address.countryCode,
      inv.buyer.name,
      inv.buyer.vatId ?? '',
      inv.buyer.address.countryCode,
      inv.buyerReference ?? '',
      inv.totals.taxExclusiveTotal.toFixed(2),
      inv.totals.taxTotal.toFixed(2),
      inv.totals.taxInclusiveTotal.toFixed(2),
      inv.totals.duePayableAmount.toFixed(2),
      inv.paymentMeans?.iban ?? '',
      inv.lines.length,
      inv.sourceFilename ?? '',
    ]
      .map(csvCell)
      .join(sep),
  );

  const body = [headers.join(sep), ...rows].join('\r\n');
  return (options.includeBom ?? true) ? `\uFEFF${body}` : body;
}

/**
 * Generates German DATEV EXTF Buchungsstapel CSV format ready for import into DATEV Kanzlei-Rechnungswesen.
 */
export function exportInvoicesToDatevCsv(
  invoices: EInvoiceDocument[],
  options: DatevExportOptions = {},
): string {
  const direction = options.direction ?? 'incoming';
  const mainAccount =
    direction === 'outgoing'
      ? (options.revenueAccount ?? '8400')
      : (options.expenseAccount ?? '3400');
  const contraAccount =
    options.contraAccount ?? (direction === 'outgoing' ? '10000' : '70000');
  const consultant = options.consultantNumber ?? '10001';
  const client = options.clientNumber ?? '10001';
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:TZ.]/g, '').slice(0, 17);
  const year = invoices[0]?.issueDate?.slice(0, 4) || String(now.getUTCFullYear());

  // Standard DATEV EXTF Header Line 1
  const metaHeader = [
    '"EXTF"',
    '700',
    '21',
    '"Buchungsstapel"',
    '12',
    stamp,
    '',
    '"RE"',
    '"EInvoiceToolkit"',
    '',
    consultant,
    client,
    `${year}0101`,
    '4',
    `${year}0101`,
    `${year}1231`,
    '"E-Rechnung Batch"',
    '',
    '1',
    '0',
    '0',
    '"EUR"',
  ].join(';');

  // Standard DATEV Column Header Line 2 (subset of core required columns)
  const colHeaders = [
    'Umsatz (ohne Soll/Haben-Kz)',
    'Soll/Haben-Kennzeichen',
    'WKZ Umsatz',
    'Kurs',
    'Basis-Umsatz',
    'WKZ Basis-Umsatz',
    'Konto',
    'Gegenkonto (ohne BU-Schlüssel)',
    'BU-Schlüssel',
    'Belegdatum',
    'Belegfeld 1',
    'Belegfeld 2',
    'Skonto',
    'Buchungstext',
  ].join(';');

  const rows = invoices.map((inv) => {
    const isCredit = inv.typeCode === '381';
    const sh =
      direction === 'outgoing' ? (isCredit ? 'S' : 'H') : isCredit ? 'H' : 'S';
    const partnerName = direction === 'outgoing' ? inv.buyer.name : inv.seller.name;
    const buchungstext = `${partnerName} ${inv.invoiceNumber}`.slice(0, 60);
    // Automatic German DATEV BU-Schlüssel heuristic (9 = 19% Vorsteuer, 8 = 7% Vorsteuer, 3 = 19% USt, 2 = 7% USt)
    const primaryRate = inv.taxBreakdowns[0]?.rate ?? 0;
    let buCode = '';
    if (direction === 'incoming') {
      if (primaryRate === 19) buCode = '9';
      else if (primaryRate === 7) buCode = '8';
    } else {
      if (primaryRate === 19) buCode = '3';
      else if (primaryRate === 7) buCode = '2';
    }

    return [
      germanDecimal(Math.abs(inv.totals.taxInclusiveTotal)),
      `"${sh}"`,
      `"${inv.currencyCode}"`,
      '',
      '',
      '',
      mainAccount,
      contraAccount,
      buCode,
      toDatevBelegdatum(inv.issueDate),
      `"${inv.invoiceNumber.slice(0, 36).replace(/"/g, '""')}"`,
      inv.dueDate ? `"${toDatevBelegdatum(inv.dueDate)}"` : '',
      '',
      `"${buchungstext.replace(/"/g, '""')}"`,
    ].join(';');
  });

  return `\uFEFF${[metaHeader, colHeaders, ...rows].join('\r\n')}`;
}

function escHtml(s: string | undefined): string {
  if (!s) return '';
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const HTML_LABELS: Record<
  SupportedLanguage,
  {
    invoice: string;
    creditNote: string;
    seller: string;
    buyer: string;
    invoiceNo: string;
    issueDate: string;
    dueDate: string;
    buyerRef: string;
    item: string;
    qty: string;
    unitPrice: string;
    vat: string;
    net: string;
    netTotal: string;
    vatTotal: string;
    grossTotal: string;
    payable: string;
    payment: string;
  }
> = {
  en: {
    invoice: 'Invoice',
    creditNote: 'Credit Note',
    seller: 'Seller',
    buyer: 'Buyer',
    invoiceNo: 'Invoice No.',
    issueDate: 'Issue Date',
    dueDate: 'Due Date',
    buyerRef: 'Buyer Ref',
    item: 'Description',
    qty: 'Qty',
    unitPrice: 'Unit Price',
    vat: 'VAT',
    net: 'Net',
    netTotal: 'Net Total',
    vatTotal: 'VAT Total',
    grossTotal: 'Gross Total',
    payable: 'Amount Due',
    payment: 'Payment Details',
  },
  de: {
    invoice: 'Rechnung',
    creditNote: 'Gutschrift',
    seller: 'Rechnungssteller',
    buyer: 'Rechnungsempfänger',
    invoiceNo: 'Rechnungsnummer',
    issueDate: 'Rechnungsdatum',
    dueDate: 'Fälligkeitsdatum',
    buyerRef: 'Käuferreferenz',
    item: 'Beschreibung',
    qty: 'Menge',
    unitPrice: 'Einzelpreis',
    vat: 'USt',
    net: 'Netto',
    netTotal: 'Summe Netto',
    vatTotal: 'Umsatzsteuer',
    grossTotal: 'Gesamtbetrag Brutto',
    payable: 'Zahlbetrag',
    payment: 'Zahlungsinformationen',
  },
  fr: {
    invoice: 'Facture',
    creditNote: 'Avoir',
    seller: 'Vendeur',
    buyer: 'Acheteur',
    invoiceNo: 'N° Facture',
    issueDate: "Date d'émission",
    dueDate: "Date d'échéance",
    buyerRef: 'Réf. acheteur',
    item: 'Désignation',
    qty: 'Qté',
    unitPrice: 'Prix unit.',
    vat: 'TVA',
    net: 'Total HT',
    netTotal: 'Total HT',
    vatTotal: 'Total TVA',
    grossTotal: 'Total TTC',
    payable: 'Net à payer',
    payment: 'Coordonnées de paiement',
  },
  zh: {
    invoice: '电子发票',
    creditNote: '贷项通知单',
    seller: '卖方',
    buyer: '买方',
    invoiceNo: '发票号',
    issueDate: '开票日期',
    dueDate: '到期日',
    buyerRef: '买方参考号',
    item: '项目名称',
    qty: '数量',
    unitPrice: '单价',
    vat: '税率',
    net: '净额',
    netTotal: '不含税合计',
    vatTotal: '增值税合计',
    grossTotal: '含税总额',
    payable: '应付总额',
    payment: '付款信息',
  },
};

export function renderInvoiceHtml(
  inv: EInvoiceDocument,
  lang: SupportedLanguage = 'en',
): string {
  const L = HTML_LABELS[lang] ?? HTML_LABELS.en;
  const title = inv.typeCode === '381' ? L.creditNote : L.invoice;
  const cur = escHtml(inv.currencyCode);

  const linesHtml = inv.lines
    .map(
      (l) => `<tr>
      <td>${escHtml(l.id)}</td>
      <td><strong>${escHtml(l.name)}</strong>${l.description ? `<div class="muted">${escHtml(l.description)}</div>` : ''}</td>
      <td class="num">${l.quantity} ${escHtml(l.unitCode)}</td>
      <td class="num">${l.unitPrice.toFixed(2)} ${cur}</td>
      <td class="num">${l.taxRate}% (${escHtml(l.taxCategoryCode)})</td>
      <td class="num">${l.netAmount.toFixed(2)} ${cur}</td>
    </tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<title>${title} ${escHtml(inv.invoiceNumber)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1a202c; margin: 0; padding: 32px; background: #fff; }
  .sheet { max-width: 820px; margin: 0 auto; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1e3a8a; padding-bottom: 16px; margin-bottom: 24px; }
  h1 { margin: 0; font-size: 24px; color: #1e3a8a; }
  .badge { font-size: 12px; background: #eff6ff; color: #1e40af; padding: 4px 10px; border-radius: 999px; font-weight: 600; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
  .box h3 { margin: 0 0 8px; font-size: 12px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; }
  .muted { color: #64748b; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
  th { text-align: left; font-size: 12px; color: #475569; border-bottom: 1px solid #cbd5e1; padding: 8px 6px; background: #f8fafc; }
  td { padding: 10px 6px; border-bottom: 1px solid #e2e8f0; font-size: 14px; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; }
  .totals { width: 320px; margin-left: auto; }
  .totals div { display: flex; justify-content: space-between; padding: 5px 0; font-size: 14px; }
  .totals .grand { font-weight: 700; font-size: 16px; border-top: 2px solid #1e3a8a; padding-top: 8px; margin-top: 4px; color: #1e3a8a; }
  .pay { margin-top: 24px; padding: 14px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; font-size: 13px; }
</style>
</head>
<body>
<div class="sheet">
  <div class="top">
    <div>
      <h1>${title} #${escHtml(inv.invoiceNumber)}</h1>
      <div class="muted">${L.issueDate}: ${escHtml(inv.issueDate)}${inv.dueDate ? ` · ${L.dueDate}: ${escHtml(inv.dueDate)}` : ''}${inv.buyerReference ? ` · ${L.buyerRef}: ${escHtml(inv.buyerReference)}` : ''}</div>
    </div>
    <span class="badge">${escHtml(inv.detectedFormat.toUpperCase())}</span>
  </div>
  <div class="grid">
    <div class="box">
      <h3>${L.seller}</h3>
      <div><strong>${escHtml(inv.seller.name)}</strong></div>
      <div class="muted">${escHtml(inv.seller.address.street)}</div>
      <div class="muted">${escHtml([inv.seller.address.postalCode, inv.seller.address.city].filter(Boolean).join(' '))} ${escHtml(inv.seller.address.countryCode)}</div>
      ${inv.seller.vatId ? `<div class="muted">VAT: ${escHtml(inv.seller.vatId)}</div>` : ''}
    </div>
    <div class="box">
      <h3>${L.buyer}</h3>
      <div><strong>${escHtml(inv.buyer.name)}</strong></div>
      <div class="muted">${escHtml(inv.buyer.address.street)}</div>
      <div class="muted">${escHtml([inv.buyer.address.postalCode, inv.buyer.address.city].filter(Boolean).join(' '))} ${escHtml(inv.buyer.address.countryCode)}</div>
      ${inv.buyer.vatId ? `<div class="muted">VAT: ${escHtml(inv.buyer.vatId)}</div>` : ''}
    </div>
  </div>
  <table>
    <thead>
      <tr><th>#</th><th>${L.item}</th><th class="num">${L.qty}</th><th class="num">${L.unitPrice}</th><th class="num">${L.vat}</th><th class="num">${L.net}</th></tr>
    </thead>
    <tbody>
      ${linesHtml}
    </tbody>
  </table>
  <div class="totals">
    <div><span>${L.netTotal}</span><span>${inv.totals.taxExclusiveTotal.toFixed(2)} ${cur}</span></div>
    <div><span>${L.vatTotal}</span><span>${inv.totals.taxTotal.toFixed(2)} ${cur}</span></div>
    <div><span>${L.grossTotal}</span><span>${inv.totals.taxInclusiveTotal.toFixed(2)} ${cur}</span></div>
    <div class="grand"><span>${L.payable}</span><span>${inv.totals.duePayableAmount.toFixed(2)} ${cur}</span></div>
  </div>
  ${
    inv.paymentMeans
      ? `<div class="pay"><strong>${L.payment}</strong>${inv.paymentMeans.iban ? ` · IBAN: <code>${escHtml(inv.paymentMeans.iban)}</code>` : ''}${inv.paymentMeans.bic ? ` · BIC: <code>${escHtml(inv.paymentMeans.bic)}</code>` : ''}${inv.paymentMeans.paymentTerms ? `<div class="muted">${escHtml(inv.paymentMeans.paymentTerms)}</div>` : ''}</div>`
      : ''
  }
</div>
</body>
</html>`;
}
