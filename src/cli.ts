#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  exportInvoicesToCsv,
  exportInvoicesToDatevCsv,
  generateEInvoice,
  parseAndValidateBytes,
  renderInvoiceHtml,
} from './index.js';
import type { EInvoiceDocument, SupportedLanguage } from './index.js';

function printUsage(): void {
  console.log(`eu-einvoice-cli — Deterministic EN 16931 EU E-Invoice Toolkit (https://sente.in)

Usage:
  eu-einvoice validate <file.xml|file.pdf> [--lang en|de|fr|zh] [--json]
  eu-einvoice html     <file.xml|file.pdf> [--lang en|de|fr|zh] [--out invoice.html]
  eu-einvoice datev    <file1> [file2 ...] [--direction incoming|outgoing] [--out EXTF.csv]
  eu-einvoice csv      <file1> [file2 ...] [--out invoices.csv]
  eu-einvoice demo     [--format xrechnung-ubl|zugferd-2.5|factur-x-1.09|peppol-bis-3]

Hosted Web Workbench, Batch 200-file Export & REST API: https://sente.in
MCP Server / AI Agent Tools: https://apify.com/seanbabalala/eu-einvoice-toolkit`);
}

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  return undefined;
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '-h' || cmd === '--help') {
    printUsage();
    return;
  }

  const lang = (getFlag(rest, '--lang') as SupportedLanguage) || 'en';

  if (cmd === 'validate') {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file) {
      console.error('Error: Please provide an .xml or hybrid .pdf file path.');
      process.exit(1);
    }
    const bytes = new Uint8Array(fs.readFileSync(file));
    const res = await parseAndValidateBytes(bytes, { filename: path.basename(file), lang });
    if (rest.includes('--json')) {
      console.log(JSON.stringify({ invoice: res.invoice, validation: res.validation }, null, 2));
    } else {
      const v = res.validation;
      console.log(
        `${v.valid ? 'VALID' : 'INVALID'} | Format: ${v.detectedFormat} | Invoice: ${res.invoice.invoiceNumber} | Total: ${res.invoice.totals.taxInclusiveTotal.toFixed(2)} ${res.invoice.currencyCode} | Errors: ${v.errorCount}, Warnings: ${v.warningCount}`,
      );
      for (const issue of v.issues) {
        console.log(`  [${issue.severity.toUpperCase()}] ${issue.ruleId} (${issue.btField ?? '-'}): ${issue.message}`);
        console.log(`      Fix: ${issue.fixHint}`);
      }
    }
    process.exit(res.validation.valid ? 0 : 2);
  }

  if (cmd === 'html') {
    const file = rest.find((a) => !a.startsWith('--'));
    if (!file) {
      console.error('Error: Please provide an .xml or hybrid .pdf file path.');
      process.exit(1);
    }
    const bytes = new Uint8Array(fs.readFileSync(file));
    const res = await parseAndValidateBytes(bytes, { filename: path.basename(file), lang });
    const html = renderInvoiceHtml(res.invoice, lang);
    const outPath = getFlag(rest, '--out');
    if (outPath) {
      fs.writeFileSync(outPath, html, 'utf-8');
      console.log(`Saved HTML invoice to ${outPath}`);
    } else {
      console.log(html);
    }
    return;
  }

  if (cmd === 'datev' || cmd === 'csv') {
    const outPath = getFlag(rest, '--out');
    const dir = (getFlag(rest, '--direction') as 'incoming' | 'outgoing') || 'incoming';
    const files: string[] = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i].startsWith('--')) {
        i++;
        continue;
      }
      files.push(rest[i]);
    }
    if (files.length === 0) {
      console.error('Error: Provide at least one .xml or .pdf file.');
      process.exit(1);
    }
    const invoices: EInvoiceDocument[] = [];
    for (const f of files) {
      const bytes = new Uint8Array(fs.readFileSync(f));
      const res = await parseAndValidateBytes(bytes, { filename: path.basename(f), lang });
      invoices.push(res.invoice);
    }
    const output = cmd === 'datev' ? exportInvoicesToDatevCsv(invoices, { direction: dir }) : exportInvoicesToCsv(invoices);
    if (outPath) {
      fs.writeFileSync(outPath, output, 'utf-8');
      console.log(`Exported ${invoices.length} invoice(s) to ${outPath}`);
    } else {
      console.log(output);
    }
    return;
  }

  if (cmd === 'demo') {
    const fmt = (getFlag(rest, '--format') as 'xrechnung-ubl' | 'zugferd-2.5' | 'factur-x-1.09' | 'peppol-bis-3') || 'xrechnung-ubl';
    const out = await generateEInvoice(
      {
        format: fmt,
        invoiceNumber: 'DEMO-2027-0001',
        issueDate: '2027-01-10',
        dueDate: '2027-02-09',
        currencyCode: 'EUR',
        buyerReference: '991-12345-67',
        seller: {
          name: 'Muster Tech GmbH',
          vatId: 'DE123456789',
          electronicAddress: 'billing@muster-tech.example',
          electronicAddressScheme: 'EM',
          address: { street: 'Friedrichstr. 100', postalCode: '10117', city: 'Berlin', countryCode: 'DE' },
          contact: { name: 'Anna Schmidt', phone: '+49 30 123456', email: 'billing@muster-tech.example' },
        },
        buyer: {
          name: 'Nordwerk Industrie AG',
          vatId: 'DE987654321',
          electronicAddress: 'ap@nordwerk.example',
          electronicAddressScheme: 'EM',
          address: { street: 'Hafenstr. 42', postalCode: '20457', city: 'Hamburg', countryCode: 'DE' },
        },
        paymentMeans: { typeCode: '58', iban: 'DE89370400440532013000', bic: 'COBADEFFXXX' },
        lines: [{ name: 'EN 16931 Compliance Demo', quantity: 1, unitPrice: 1000, taxRate: 19 }],
      },
      { includeHybridPdf: false, lang },
    );
    console.log(out.xml);
    return;
  }

  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
