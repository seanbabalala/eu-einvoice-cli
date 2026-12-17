# EU E-Invoice CLI & TypeScript Library — by rlab.works

Fast, zero-LLM, 100% deterministic TypeScript CLI and library for European **EN 16931** electronic invoicing (XRechnung 3.0 · ZUGFeRD 2.5 · Factur-X 1.09 · Peppol BIS 3.0), built by **[rlab.works](https://rlab.works)**.

- **Free Hosted Web Workbench (Zero Retention)**: https://sente.in
- **Direct Remote MCP Server (12 Tools, Streamable HTTP)**: https://mcp.sente.in
- **ISO 20022 CAMT.053 & SEPA XML**: https://iso.sente.in
- **DMARC & Domain Monitor**: https://dmarc.sente.in
- **Regulatory Filing Alerts (SEC / FDA / Federal)**: https://alerts.sente.in
- **B2B Payment, LLM & EU VAT Calculators**: https://calc.sente.in
- **Google Sheets · WordPress · Browser Extension · n8n**: https://mcp.sente.in/ecosystems

---

## Features

- **Multi-Format Parser**: Reads UBL 2.1 (`Invoice` / `CreditNote`), UN/CEFACT CII (`CrossIndustryInvoice`), and hybrid **ZUGFeRD 2.5 / Factur-X 1.09 PDF/A-3** files (automatically extracting embedded `factur-x.xml` / `zugferd-invoice.xml`).
- **Deterministic EN 16931 + National Rules Validator**:
  - Core mandatory fields (`BR-01`–`BR-27`)
  - Exact cent-level arithmetic (`BR-CO-10`, `BR-CO-13`, `BR-CO-14`, `BR-CO-15`, `BR-CO-16`, `BR-CO-17`, `BR-CO-25`)
  - German XRechnung (`BR-DE-1`, `BR-DE-2`, `BR-DE-15` Leitweg-ID check)
  - Peppol BIS Billing 3.0 (`PEPPOL-EN16931-R010`, `R020`)
  - Checksums: ISO 13616 **IBAN Mod-97**, **27-country EU VAT format**, and **French 14-digit SIRET Luhn**
  - Localized diagnostics in **English (`en`), German (`de`), French (`fr`), and Chinese (`zh`)**
- **Accounting Exporters**: Standard Excel CSV, **German DATEV EXTF Buchungsstapel CSV** (semicolon-delimited, comma decimals, `Belegdatum`, automatic `BU-Schlüssel`), and printable DIN A4 HTML.
- **Compliant Generator**: Converts structured JSON to XRechnung 3.0 (UBL or CII), Peppol BIS 3.0, or ZUGFeRD 2.5 / Factur-X 1.09 XML + visual **Hybrid PDF/A-3** with embedded XML & XMP metadata.

---

## Quick Start (Local CLI)

```bash
git clone https://github.com/seanbabalala/eu-einvoice-cli.git
cd eu-einvoice-cli
npm install && npm run build

# Validate an XRechnung XML or ZUGFeRD/Factur-X PDF/A-3 with German error explanations
node dist/cli.js validate ./invoice.pdf --lang de

# Export a batch of invoices to German DATEV EXTF Buchungsstapel CSV
node dist/cli.js datev ./inv1.xml ./inv2.pdf --direction incoming --out EXTF_Buchungsstapel.csv

# Render a readable DIN A4 HTML view
node dist/cli.js html ./invoice.xml --lang de --out invoice.html

# Generate a compliant sample XRechnung 3.0 XML
node dist/cli.js demo --format xrechnung-ubl
```

---

## Hosted Web Tool & Cloud REST API (`sente.in`)

Need zero-install browser validation, batch export for up to **200 invoices at once**, or a low-latency Cloudflare Edge REST API for your SaaS/ERP?

```bash
curl -X POST https://sente.in/v1/validate \
  -H "Content-Type: application/json" \
  -d '{"language": "de", "xmlContent": "<?xml version=\"1.0\"?>..."}'
```

- **Web Workbench (EN / DE / FR / NL)**: https://sente.in
- **XRechnung 3.0 Validator**: https://sente.in/xrechnung-validator
- **ZUGFeRD 2.5 PDF/A-3 Viewer**: https://sente.in/zugferd-validator
- **Factur-X 1.09 Validator**: https://sente.in/factur-x-validator
- **Batch → DATEV EXTF Converter**: https://sente.in/xrechnung-to-datev-csv

---

## Using with AI Agents (Claude, Cursor, ChatGPT, n8n, Make via MCP)

All five of our deterministic compliance & open-data tools are published on **Apify Store** with native **Model Context Protocol (MCP)** support via `https://mcp.apify.com` (pay-per-event, zero infrastructure setup):

| Tool | Capabilities | Apify Store / MCP Link |
|---|---|---|
| **EU E-Invoice Toolkit** | XRechnung 3.0, ZUGFeRD 2.5, Factur-X 1.09, Peppol BIS 3.0 validate, parse, DATEV export & PDF/A-3 generate | https://apify.com/seanbabalala/eu-einvoice-toolkit |
| **EU Compliance Verifier** | Live European Commission VIES VAT check, GLEIF LEI lookup, IBAN Mod-97, French SIRET & Leitweg-ID | https://apify.com/seanbabalala/eu-compliance-verify |
| **SEC EDGAR MCP** | Normalized XBRL financials (10-K/10-Q) & token-efficient Risk Factors / MD&A extraction | https://apify.com/seanbabalala/sec-edgar-mcp |
| **WCAG 2.2 & EU EAA Auditor** | No-overlay HTML/ARIA accessibility code audit + localized EU Accessibility Statement (EN/DE/FR/ES/NL) | https://apify.com/seanbabalala/wcag-eaa-auditor |
| **ClinicalTrials.gov v2 MCP** | Structured NIH clinical trials, sponsors, phases & primary endpoints search | https://apify.com/seanbabalala/clinicaltrials-mcp |

### Claude Desktop / Cursor MCP Config Example

Connect through the official [Apify MCP Server](https://mcp.apify.com) and enable any of the Actors above:

```json
{
  "mcpServers": {
    "apify": {
      "command": "npx",
      "args": [
        "-y",
        "@apify/actors-mcp-server",
        "--actors",
        "seanbabalala/eu-einvoice-toolkit,seanbabalala/eu-compliance-verify,seanbabalala/sec-edgar-mcp,seanbabalala/wcag-eaa-auditor,seanbabalala/clinicaltrials-mcp"
      ],
      "env": {
        "APIFY_TOKEN": "<YOUR_APIFY_TOKEN>"
      }
    }
  }
}
```

## License

MIT · Built and maintained by [rlab.works](https://rlab.works) (HK SYC LIMITED).
