export type SupportedLanguage = 'en' | 'de' | 'fr' | 'zh';

export type EInvoiceSyntax = 'UBL' | 'CII';

export type EInvoiceFormat =
  | 'xrechnung-ubl'
  | 'xrechnung-cii'
  | 'peppol-bis-3'
  | 'zugferd-2.5'
  | 'factur-x-1.09'
  | 'ubl-2.1'
  | 'cii-d16b';

export type InvoiceTypeCode = '380' | '381' | '384' | '389' | '751' | string;

export interface PostalAddress {
  street?: string;
  additionalStreet?: string;
  city?: string;
  postalCode?: string;
  countryCode: string; // ISO 3166-1 alpha-2, e.g. DE, FR, BE
}

export interface PartyContact {
  name?: string;
  phone?: string;
  email?: string;
}

export interface InvoiceParty {
  name: string;
  tradingName?: string;
  vatId?: string;
  taxRegistrationId?: string;
  legalRegistrationId?: string; // e.g., SIRET/SIREN or HRB
  electronicAddress?: string; // BT-34 / BT-49
  electronicAddressScheme?: string; // e.g., EM, 0204, 0002
  address: PostalAddress;
  contact?: PartyContact;
}

export interface PaymentMeans {
  typeCode: string; // e.g., 30 (Credit transfer), 58 (SEPA), 59 (Direct debit)
  iban?: string;
  bic?: string;
  accountName?: string;
  paymentReference?: string;
  paymentTerms?: string;
}

export interface AllowanceCharge {
  chargeIndicator: boolean; // false = allowance/discount, true = charge/surcharge
  amount: number;
  reason?: string;
  taxCategoryCode?: string; // S, Z, E, AE, K, G, O
  taxRate?: number;
}

export interface TaxBreakdown {
  taxableAmount: number;
  taxAmount: number;
  categoryCode: string; // S, Z, E, AE, K, G, O
  rate: number; // percentage, e.g., 19, 20, 7, 0
  exemptionReason?: string;
}

export interface InvoiceLine {
  id: string;
  name: string;
  description?: string;
  quantity: number;
  unitCode: string; // UN/ECE Rec 20, e.g. C62, H87, HUR, DAY
  unitPrice: number;
  netAmount: number;
  taxCategoryCode: string;
  taxRate: number;
  allowanceAmount?: number;
  chargeAmount?: number;
  sellerItemId?: string;
}

export interface MonetaryTotals {
  lineNetTotal: number; // BT-106
  allowanceTotal: number; // BT-107
  chargeTotal: number; // BT-108
  taxExclusiveTotal: number; // BT-109
  taxTotal: number; // BT-110
  taxInclusiveTotal: number; // BT-112
  prepaidAmount: number; // BT-113
  roundingAmount: number; // BT-114
  duePayableAmount: number; // BT-115
}

export interface EInvoiceDocument {
  syntax: EInvoiceSyntax;
  detectedFormat: EInvoiceFormat;
  customizationId?: string; // BT-24
  profileId?: string; // BT-23
  invoiceNumber: string; // BT-1
  issueDate: string; // BT-2 (YYYY-MM-DD)
  dueDate?: string; // BT-9 (YYYY-MM-DD)
  typeCode: InvoiceTypeCode; // BT-3 (380=Invoice, 381=CreditNote)
  currencyCode: string; // BT-5 (EUR, USD, ...)
  buyerReference?: string; // BT-10 (Leitweg-ID for German XRechnung)
  purchaseOrderReference?: string; // BT-13
  notes?: string[];
  seller: InvoiceParty;
  buyer: InvoiceParty;
  paymentMeans?: PaymentMeans;
  allowancesCharges: AllowanceCharge[];
  taxBreakdowns: TaxBreakdown[];
  lines: InvoiceLine[];
  totals: MonetaryTotals;
  sourceFilename?: string;
  extractedFromPdf?: boolean;
  embeddedXmlFilename?: string;
}

export type ValidationSeverity = 'error' | 'warning';

export interface ValidationIssue {
  ruleId: string;
  standard: 'EN16931' | 'BR-DE' | 'PEPPOL' | 'FACTUR-X' | 'SYNTAX' | 'IDENTIFIER';
  severity: ValidationSeverity;
  btField?: string;
  path?: string;
  message: string;
  fixHint: string;
}

export interface ValidationResult {
  valid: boolean;
  detectedFormat: EInvoiceFormat;
  syntax: EInvoiceSyntax;
  errorCount: number;
  warningCount: number;
  checksPerformed: number;
  arithmeticVerified: boolean;
  issues: ValidationIssue[];
}

export interface ParseAndValidateResult {
  invoice: EInvoiceDocument;
  validation: ValidationResult;
  rawXml: string;
}

export interface GenerateInvoiceInput {
  format: 'xrechnung-ubl' | 'xrechnung-cii' | 'peppol-bis-3' | 'zugferd-2.5' | 'factur-x-1.09';
  invoiceNumber: string;
  issueDate: string; // YYYY-MM-DD
  dueDate?: string;
  typeCode?: InvoiceTypeCode;
  currencyCode?: string;
  buyerReference?: string;
  purchaseOrderReference?: string;
  notes?: string[];
  seller: InvoiceParty;
  buyer: InvoiceParty;
  paymentMeans?: PaymentMeans;
  allowancesCharges?: AllowanceCharge[];
  prepaidAmount?: number;
  lines: Array<{
    id?: string;
    name: string;
    description?: string;
    quantity: number;
    unitCode?: string;
    unitPrice: number;
    taxCategoryCode?: string;
    taxRate: number;
    allowanceAmount?: number;
    chargeAmount?: number;
    sellerItemId?: string;
  }>;
}

export interface DatevExportOptions {
  revenueAccount?: string; // e.g. 8400 (SKR03) or 4400 (SKR04)
  expenseAccount?: string; // e.g. 3400 (SKR03)
  contraAccount?: string; // e.g. 10000 (Debitor) or 70000 (Kreditor)
  direction?: 'outgoing' | 'incoming';
  consultantNumber?: string;
  clientNumber?: string;
}
