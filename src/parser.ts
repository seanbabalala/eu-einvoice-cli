import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type {
  AllowanceCharge,
  EInvoiceDocument,
  EInvoiceFormat,
  InvoiceLine,
  InvoiceParty,
  MonetaryTotals,
  PaymentMeans,
  TaxBreakdown,
} from './types.js';
import { round2 } from './validators.js';

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true,
});

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function textOf(node: unknown): string | undefined {
  if (node === undefined || node === null) return undefined;
  if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
    const s = String(node).trim();
    return s.length > 0 ? s : undefined;
  }
  if (typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    if ('#text' in obj && obj['#text'] !== undefined) {
      return String(obj['#text']).trim() || undefined;
    }
  }
  return undefined;
}

function numOf(node: unknown, fallback = 0): number {
  const t = textOf(node);
  if (t === undefined) return fallback;
  const cleaned = t.replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

function attrOf(node: unknown, name: string): string | undefined {
  if (node && typeof node === 'object') {
    const val = (node as Record<string, unknown>)[`@_${name}`];
    if (val !== undefined && val !== null) return String(val).trim();
  }
  return undefined;
}

function normalizeCiiDate(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 8) {
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
  }
  return raw.trim();
}

function detectFormatFromCustomization(
  syntax: 'UBL' | 'CII',
  customizationId?: string,
): EInvoiceFormat {
  const cid = (customizationId ?? '').toLowerCase();
  if (cid.includes('xrechnung')) {
    return syntax === 'UBL' ? 'xrechnung-ubl' : 'xrechnung-cii';
  }
  if (cid.includes('peppol') || cid.includes('billing:3.0')) {
    return 'peppol-bis-3';
  }
  if (cid.includes('factur-x') || cid.includes('zugferd')) {
    if (cid.includes('zugferd')) return 'zugferd-2.5';
    return 'factur-x-1.09';
  }
  if (cid.includes('en16931') && syntax === 'CII') {
    return 'zugferd-2.5';
  }
  return syntax === 'UBL' ? 'ubl-2.1' : 'cii-d16b';
}

function parseUblParty(wrapper: Record<string, unknown> | undefined): InvoiceParty {
  const party = (wrapper?.Party as Record<string, unknown>) ?? {};
  const partyName = textOf((party.PartyName as Record<string, unknown>)?.Name);
  const legalEntity = (party.PartyLegalEntity as Record<string, unknown>) ?? {};
  const legalName = textOf(legalEntity.RegistrationName);
  const legalRegId = textOf(legalEntity.CompanyID);

  const taxSchemes = asArray<Record<string, unknown>>(party.PartyTaxScheme as Record<string, unknown>);
  let vatId: string | undefined;
  let taxRegistrationId: string | undefined;
  for (const ts of taxSchemes) {
    const schemeId = textOf((ts.TaxScheme as Record<string, unknown>)?.ID)?.toUpperCase();
    const companyId = textOf(ts.CompanyID);
    if (!companyId) continue;
    if (schemeId === 'VAT' || !schemeId) {
      vatId = vatId ?? companyId;
    } else {
      taxRegistrationId = taxRegistrationId ?? companyId;
    }
  }

  const addr = (party.PostalAddress as Record<string, unknown>) ?? {};
  const contact = (party.Contact as Record<string, unknown>) ?? {};

  return {
    name: legalName ?? partyName ?? '',
    tradingName: partyName && legalName && partyName !== legalName ? partyName : undefined,
    vatId,
    taxRegistrationId,
    legalRegistrationId: legalRegId,
    electronicAddress: textOf(party.EndpointID),
    electronicAddressScheme: attrOf(party.EndpointID, 'schemeID'),
    address: {
      street: textOf(addr.StreetName),
      additionalStreet: textOf(addr.AdditionalStreetName),
      city: textOf(addr.CityName),
      postalCode: textOf(addr.PostalZone),
      countryCode: textOf((addr.Country as Record<string, unknown>)?.IdentificationCode) ?? '',
    },
    contact:
      textOf(contact.Name) || textOf(contact.Telephone) || textOf(contact.ElectronicMail)
        ? {
            name: textOf(contact.Name),
            phone: textOf(contact.Telephone),
            email: textOf(contact.ElectronicMail),
          }
        : undefined,
  };
}

function parseUblDocument(root: Record<string, unknown>, isCreditNote: boolean): EInvoiceDocument {
  const customizationId = textOf(root.CustomizationID);
  const profileId = textOf(root.ProfileID);
  const detectedFormat = detectFormatFromCustomization('UBL', customizationId);

  const notes = asArray(root.Note)
    .map((n) => textOf(n))
    .filter((n): n is string => Boolean(n));

  const pmRaw = asArray<Record<string, unknown>>(root.PaymentMeans as Record<string, unknown>)[0];
  const ptRaw = asArray<Record<string, unknown>>(root.PaymentTerms as Record<string, unknown>)[0];
  let paymentMeans: PaymentMeans | undefined;
  if (pmRaw || ptRaw) {
    const acc = (pmRaw?.PayeeFinancialAccount as Record<string, unknown>) ?? {};
    const branch = (acc.FinancialInstitutionBranch as Record<string, unknown>) ?? {};
    paymentMeans = {
      typeCode: textOf(pmRaw?.PaymentMeansCode) ?? '',
      iban: textOf(acc.ID),
      accountName: textOf(acc.Name),
      bic: textOf(branch.ID),
      paymentReference: textOf(pmRaw?.PaymentID),
      paymentTerms: textOf(ptRaw?.Note),
    };
  }

  const allowancesCharges: AllowanceCharge[] = asArray<Record<string, unknown>>(
    root.AllowanceCharge as Record<string, unknown>,
  ).map((ac) => {
    const tc = asArray<Record<string, unknown>>(ac.TaxCategory as Record<string, unknown>)[0];
    return {
      chargeIndicator: textOf(ac.ChargeIndicator)?.toLowerCase() === 'true',
      amount: numOf(ac.Amount),
      reason: textOf(ac.AllowanceChargeReason),
      taxCategoryCode: textOf(tc?.ID),
      taxRate: tc?.Percent !== undefined ? numOf(tc.Percent) : undefined,
    };
  });

  const taxTotals = asArray<Record<string, unknown>>(root.TaxTotal as Record<string, unknown>);
  const primaryTaxTotal = taxTotals[0] ?? {};
  const taxBreakdowns: TaxBreakdown[] = asArray<Record<string, unknown>>(
    primaryTaxTotal.TaxSubtotal as Record<string, unknown>,
  ).map((sub) => {
    const tc = (sub.TaxCategory as Record<string, unknown>) ?? {};
    return {
      taxableAmount: numOf(sub.TaxableAmount),
      taxAmount: numOf(sub.TaxAmount),
      categoryCode: textOf(tc.ID) ?? '',
      rate: numOf(tc.Percent),
      exemptionReason: textOf(tc.TaxExemptionReason),
    };
  });

  const rawLines = asArray<Record<string, unknown>>(
    (isCreditNote ? root.CreditNoteLine : root.InvoiceLine) as Record<string, unknown>,
  );
  const lines: InvoiceLine[] = rawLines.map((line, idx) => {
    const qtyNode = isCreditNote ? line.CreditedQuantity : line.InvoicedQuantity;
    const item = (line.Item as Record<string, unknown>) ?? {};
    const price = (line.Price as Record<string, unknown>) ?? {};
    const taxCat = asArray<Record<string, unknown>>(item.ClassifiedTaxCategory as Record<string, unknown>)[0] ?? {};
    const lineACs = asArray<Record<string, unknown>>(line.AllowanceCharge as Record<string, unknown>);
    let allowanceAmount = 0;
    let chargeAmount = 0;
    for (const ac of lineACs) {
      const isCharge = textOf(ac.ChargeIndicator)?.toLowerCase() === 'true';
      if (isCharge) chargeAmount = round2(chargeAmount + numOf(ac.Amount));
      else allowanceAmount = round2(allowanceAmount + numOf(ac.Amount));
    }

    const baseQty = numOf(price.BaseQuantity, 1) || 1;
    const unitPrice = numOf(price.PriceAmount) / baseQty;

    return {
      id: textOf(line.ID) ?? String(idx + 1),
      name: textOf(item.Name) ?? '',
      description: textOf(item.Description),
      quantity: numOf(qtyNode),
      unitCode: attrOf(qtyNode, 'unitCode') ?? 'C62',
      unitPrice,
      netAmount: numOf(line.LineExtensionAmount),
      taxCategoryCode: textOf(taxCat.ID) ?? '',
      taxRate: numOf(taxCat.Percent),
      allowanceAmount: allowanceAmount || undefined,
      chargeAmount: chargeAmount || undefined,
      sellerItemId: textOf((item.SellersItemIdentification as Record<string, unknown>)?.ID),
    };
  });

  const lmt = (root.LegalMonetaryTotal as Record<string, unknown>) ?? {};
  const totals: MonetaryTotals = {
    lineNetTotal: numOf(lmt.LineExtensionAmount),
    allowanceTotal: numOf(lmt.AllowanceTotalAmount),
    chargeTotal: numOf(lmt.ChargeTotalAmount),
    taxExclusiveTotal: numOf(lmt.TaxExclusiveAmount),
    taxTotal: numOf(primaryTaxTotal.TaxAmount),
    taxInclusiveTotal: numOf(lmt.TaxInclusiveAmount),
    prepaidAmount: numOf(lmt.PrepaidAmount),
    roundingAmount: numOf(lmt.PayableRoundingAmount),
    duePayableAmount: numOf(lmt.PayableAmount),
  };

  return {
    syntax: 'UBL',
    detectedFormat,
    customizationId,
    profileId,
    invoiceNumber: textOf(root.ID) ?? '',
    issueDate: textOf(root.IssueDate) ?? '',
    dueDate: textOf(root.DueDate),
    typeCode: textOf(isCreditNote ? root.CreditNoteTypeCode : root.InvoiceTypeCode) ?? (isCreditNote ? '381' : '380'),
    currencyCode: textOf(root.DocumentCurrencyCode) ?? '',
    buyerReference: textOf(root.BuyerReference),
    purchaseOrderReference: textOf((root.OrderReference as Record<string, unknown>)?.ID),
    notes: notes.length ? notes : undefined,
    seller: parseUblParty(root.AccountingSupplierParty as Record<string, unknown>),
    buyer: parseUblParty(root.AccountingCustomerParty as Record<string, unknown>),
    paymentMeans,
    allowancesCharges,
    taxBreakdowns,
    lines,
    totals,
  };
}

function parseCiiParty(party: Record<string, unknown> | undefined): InvoiceParty {
  const p = party ?? {};
  const addr = (p.PostalTradeAddress as Record<string, unknown>) ?? {};
  const legalOrg = (p.SpecifiedLegalOrganization as Record<string, unknown>) ?? {};
  const contact = asArray<Record<string, unknown>>(p.DefinedTradeContact as Record<string, unknown>)[0];
  const taxRegs = asArray<Record<string, unknown>>(p.SpecifiedTaxRegistration as Record<string, unknown>);

  let vatId: string | undefined;
  let taxRegistrationId: string | undefined;
  for (const tr of taxRegs) {
    const idNode = tr.ID;
    const scheme = attrOf(idNode, 'schemeID')?.toUpperCase();
    const val = textOf(idNode);
    if (!val) continue;
    if (scheme === 'VA' || scheme === 'VAT' || !scheme) {
      vatId = vatId ?? val;
    } else {
      taxRegistrationId = taxRegistrationId ?? val;
    }
  }

  const uriComm = (p.URIUniversalCommunication as Record<string, unknown>)?.URIID;

  return {
    name: textOf(p.Name) ?? '',
    tradingName: textOf(legalOrg.TradingBusinessName),
    vatId,
    taxRegistrationId,
    legalRegistrationId: textOf(legalOrg.ID),
    electronicAddress: textOf(uriComm),
    electronicAddressScheme: attrOf(uriComm, 'schemeID'),
    address: {
      street: textOf(addr.LineOne),
      additionalStreet: textOf(addr.LineTwo),
      city: textOf(addr.CityName),
      postalCode: textOf(addr.PostcodeCode),
      countryCode: textOf(addr.CountryID) ?? '',
    },
    contact: contact
      ? {
          name: textOf(contact.PersonName) ?? textOf(contact.DepartmentName),
          phone: textOf((contact.TelephoneUniversalCommunication as Record<string, unknown>)?.CompleteNumber),
          email: textOf((contact.EmailURIUniversalCommunication as Record<string, unknown>)?.URIID),
        }
      : undefined,
  };
}

function parseCiiDocument(root: Record<string, unknown>): EInvoiceDocument {
  const ctx = (root.ExchangedDocumentContext as Record<string, unknown>) ?? {};
  const customizationId = textOf(
    (ctx.GuidelineSpecifiedDocumentContextParameter as Record<string, unknown>)?.ID,
  );
  const profileId = textOf(
    (ctx.BusinessProcessSpecifiedDocumentContextParameter as Record<string, unknown>)?.ID,
  );
  const detectedFormat = detectFormatFromCustomization('CII', customizationId);

  const doc = (root.ExchangedDocument as Record<string, unknown>) ?? {};
  const issueDateNode = (doc.IssueDateTime as Record<string, unknown>)?.DateTimeString;
  const notes = asArray<Record<string, unknown>>(doc.IncludedNote as Record<string, unknown>)
    .map((n) => textOf(n.Content))
    .filter((n): n is string => Boolean(n));

  const tx = (root.SupplyChainTradeTransaction as Record<string, unknown>) ?? {};
  const agreement = (tx.ApplicableHeaderTradeAgreement as Record<string, unknown>) ?? {};
  const settlement = (tx.ApplicableHeaderTradeSettlement as Record<string, unknown>) ?? {};

  const pmRaw = asArray<Record<string, unknown>>(
    settlement.SpecifiedTradeSettlementPaymentMeans as Record<string, unknown>,
  )[0];
  const ptRaw = asArray<Record<string, unknown>>(
    settlement.SpecifiedTradePaymentTerms as Record<string, unknown>,
  )[0];
  const dueDateNode = (ptRaw?.DueDateDateTime as Record<string, unknown>)?.DateTimeString;

  let paymentMeans: PaymentMeans | undefined;
  if (pmRaw || ptRaw) {
    const acc = (pmRaw?.PayeePartyCreditorFinancialAccount as Record<string, unknown>) ?? {};
    const inst = (pmRaw?.PayeeSpecifiedCreditorFinancialInstitution as Record<string, unknown>) ?? {};
    paymentMeans = {
      typeCode: textOf(pmRaw?.TypeCode) ?? '',
      iban: textOf(acc.IBANID),
      accountName: textOf(acc.AccountName),
      bic: textOf(inst.BICID),
      paymentReference: textOf(settlement.PaymentReference),
      paymentTerms: textOf(ptRaw?.Description),
    };
  }

  const allowancesCharges: AllowanceCharge[] = asArray<Record<string, unknown>>(
    settlement.SpecifiedTradeAllowanceCharge as Record<string, unknown>,
  ).map((ac) => {
    const ind = (ac.ChargeIndicator as Record<string, unknown>)?.Indicator;
    const cat = (ac.CategoryTradeTax as Record<string, unknown>) ?? {};
    return {
      chargeIndicator: textOf(ind)?.toLowerCase() === 'true',
      amount: numOf(ac.ActualAmount),
      reason: textOf(ac.Reason),
      taxCategoryCode: textOf(cat.CategoryCode),
      taxRate: cat.RateApplicablePercent !== undefined ? numOf(cat.RateApplicablePercent) : undefined,
    };
  });

  const taxBreakdowns: TaxBreakdown[] = asArray<Record<string, unknown>>(
    settlement.ApplicableTradeTax as Record<string, unknown>,
  ).map((t) => ({
    taxableAmount: numOf(t.BasisAmount),
    taxAmount: numOf(t.CalculatedAmount),
    categoryCode: textOf(t.CategoryCode) ?? '',
    rate: numOf(t.RateApplicablePercent),
    exemptionReason: textOf(t.ExemptionReason),
  }));

  const rawLines = asArray<Record<string, unknown>>(
    tx.IncludedSupplyChainTradeLineItem as Record<string, unknown>,
  );
  const lines: InvoiceLine[] = rawLines.map((line, idx) => {
    const lineDoc = (line.AssociatedDocumentLineDocument as Record<string, unknown>) ?? {};
    const prod = (line.SpecifiedTradeProduct as Record<string, unknown>) ?? {};
    const lineAgr = (line.SpecifiedLineTradeAgreement as Record<string, unknown>) ?? {};
    const lineDel = (line.SpecifiedLineTradeDelivery as Record<string, unknown>) ?? {};
    const lineSet = (line.SpecifiedLineTradeSettlement as Record<string, unknown>) ?? {};
    const netPrice = (lineAgr.NetPriceProductTradePrice as Record<string, unknown>) ?? {};
    const lineTax = asArray<Record<string, unknown>>(lineSet.ApplicableTradeTax as Record<string, unknown>)[0] ?? {};
    const lineSum = (lineSet.SpecifiedTradeSettlementLineMonetarySummation as Record<string, unknown>) ?? {};
    const lineACs = asArray<Record<string, unknown>>(
      lineSet.SpecifiedTradeAllowanceCharge as Record<string, unknown>,
    );

    let allowanceAmount = 0;
    let chargeAmount = 0;
    for (const ac of lineACs) {
      const ind = (ac.ChargeIndicator as Record<string, unknown>)?.Indicator;
      if (textOf(ind)?.toLowerCase() === 'true') chargeAmount = round2(chargeAmount + numOf(ac.ActualAmount));
      else allowanceAmount = round2(allowanceAmount + numOf(ac.ActualAmount));
    }

    const baseQty = numOf(netPrice.BasisQuantity, 1) || 1;
    const unitPrice = numOf(netPrice.ChargeAmount) / baseQty;

    return {
      id: textOf(lineDoc.LineID) ?? String(idx + 1),
      name: textOf(prod.Name) ?? '',
      description: textOf(prod.Description),
      quantity: numOf(lineDel.BilledQuantity),
      unitCode: attrOf(lineDel.BilledQuantity, 'unitCode') ?? 'C62',
      unitPrice,
      netAmount: numOf(lineSum.LineTotalAmount),
      taxCategoryCode: textOf(lineTax.CategoryCode) ?? '',
      taxRate: numOf(lineTax.RateApplicablePercent),
      allowanceAmount: allowanceAmount || undefined,
      chargeAmount: chargeAmount || undefined,
      sellerItemId: textOf(prod.SellerAssignedID),
    };
  });

  const sum = (settlement.SpecifiedTradeSettlementHeaderMonetarySummation as Record<string, unknown>) ?? {};
  const taxTotalNode = asArray(sum.TaxTotalAmount)[0];

  const totals: MonetaryTotals = {
    lineNetTotal: numOf(sum.LineTotalAmount),
    allowanceTotal: numOf(sum.AllowanceTotalAmount),
    chargeTotal: numOf(sum.ChargeTotalAmount),
    taxExclusiveTotal: numOf(sum.TaxBasisTotalAmount),
    taxTotal: numOf(taxTotalNode),
    taxInclusiveTotal: numOf(sum.GrandTotalAmount),
    prepaidAmount: numOf(sum.TotalPrepaidAmount),
    roundingAmount: numOf(sum.RoundingAmount),
    duePayableAmount: numOf(sum.DuePayableAmount),
  };

  return {
    syntax: 'CII',
    detectedFormat,
    customizationId,
    profileId,
    invoiceNumber: textOf(doc.ID) ?? '',
    issueDate: normalizeCiiDate(textOf(issueDateNode)),
    dueDate: dueDateNode ? normalizeCiiDate(textOf(dueDateNode)) : undefined,
    typeCode: textOf(doc.TypeCode) ?? '380',
    currencyCode: textOf(settlement.InvoiceCurrencyCode) ?? '',
    buyerReference: textOf(agreement.BuyerReference),
    purchaseOrderReference: textOf(
      (agreement.BuyerOrderReferencedDocument as Record<string, unknown>)?.IssuerAssignedID,
    ),
    notes: notes.length ? notes : undefined,
    seller: parseCiiParty(agreement.SellerTradeParty as Record<string, unknown>),
    buyer: parseCiiParty(agreement.BuyerTradeParty as Record<string, unknown>),
    paymentMeans,
    allowancesCharges,
    taxBreakdowns,
    lines,
    totals,
  };
}

export function parseEInvoiceXml(xmlString: string, sourceFilename?: string): EInvoiceDocument {
  const validXml = XMLValidator.validate(xmlString);
  if (validXml !== true) {
    throw new Error(
      `Malformed XML at line ${validXml.err.line}, col ${validXml.err.col}: ${validXml.err.msg}`,
    );
  }

  const parsed = xmlParser.parse(xmlString) as Record<string, unknown>;

  if (parsed.Invoice && typeof parsed.Invoice === 'object') {
    const doc = parseUblDocument(parsed.Invoice as Record<string, unknown>, false);
    doc.sourceFilename = sourceFilename;
    return doc;
  }

  if (parsed.CreditNote && typeof parsed.CreditNote === 'object') {
    const doc = parseUblDocument(parsed.CreditNote as Record<string, unknown>, true);
    doc.sourceFilename = sourceFilename;
    return doc;
  }

  if (parsed.CrossIndustryInvoice && typeof parsed.CrossIndustryInvoice === 'object') {
    const doc = parseCiiDocument(parsed.CrossIndustryInvoice as Record<string, unknown>);
    doc.sourceFilename = sourceFilename;
    return doc;
  }

  const rootKeys = Object.keys(parsed).filter((k) => !k.startsWith('?'));
  throw new Error(
    `Unsupported e-invoice XML root element: "${rootKeys.join(', ')}". Expected UBL <Invoice>/<CreditNote> or UN/CEFACT <CrossIndustryInvoice>.`,
  );
}
