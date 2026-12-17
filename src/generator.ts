import type {
  EInvoiceDocument,
  GenerateInvoiceInput,
  InvoiceLine,
  SupportedLanguage,
  TaxBreakdown,
  ValidationResult,
} from './types.js';
import { round2, validateEInvoice } from './validators.js';
import { parseEInvoiceXml } from './parser.js';
import { generateHybridPdf } from './pdf.js';

function escXml(val: string | number | undefined): string {
  if (val === undefined || val === null) return '';
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toCiiDate(isoDate: string): string {
  return isoDate.replace(/-/g, '');
}

const FORMAT_META: Record<
  GenerateInvoiceInput['format'],
  { syntax: 'UBL' | 'CII'; customizationId: string; profileId: string }
> = {
  'xrechnung-ubl': {
    syntax: 'UBL',
    customizationId:
      'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
  'peppol-bis-3': {
    syntax: 'UBL',
    customizationId:
      'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
  'xrechnung-cii': {
    syntax: 'CII',
    customizationId:
      'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
  'zugferd-2.5': {
    syntax: 'CII',
    customizationId: 'urn:cen.eu:en16931:2017',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
  'factur-x-1.09': {
    syntax: 'CII',
    customizationId: 'urn:cen.eu:en16931:2017',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
  },
};

function computeCanonicalDocument(input: GenerateInvoiceInput): EInvoiceDocument {
  const meta = FORMAT_META[input.format];
  const currency = (input.currencyCode ?? 'EUR').toUpperCase();
  const typeCode = input.typeCode ?? '380';

  const lines: InvoiceLine[] = input.lines.map((l, idx) => {
    const allowance = l.allowanceAmount ?? 0;
    const charge = l.chargeAmount ?? 0;
    const netAmount = round2(l.quantity * l.unitPrice - allowance + charge);
    const taxCategoryCode = l.taxCategoryCode ?? (l.taxRate > 0 ? 'S' : 'Z');
    return {
      id: l.id ?? String(idx + 1),
      name: l.name,
      description: l.description,
      quantity: l.quantity,
      unitCode: l.unitCode ?? 'C62',
      unitPrice: l.unitPrice,
      netAmount,
      taxCategoryCode,
      taxRate: l.taxRate,
      allowanceAmount: allowance || undefined,
      chargeAmount: charge || undefined,
      sellerItemId: l.sellerItemId,
    };
  });

  const allowancesCharges = input.allowancesCharges ?? [];
  const lineNetTotal = round2(lines.reduce((s, l) => s + l.netAmount, 0));
  const allowanceTotal = round2(
    allowancesCharges.filter((a) => !a.chargeIndicator).reduce((s, a) => s + a.amount, 0),
  );
  const chargeTotal = round2(
    allowancesCharges.filter((a) => a.chargeIndicator).reduce((s, a) => s + a.amount, 0),
  );
  const taxExclusiveTotal = round2(lineNetTotal - allowanceTotal + chargeTotal);

  // Group tax breakdowns by categoryCode + rate
  const taxMap = new Map<string, { categoryCode: string; rate: number; basis: number }>();
  const addBasis = (cat: string, rate: number, amount: number) => {
    const key = `${cat}::${rate}`;
    const existing = taxMap.get(key) ?? { categoryCode: cat, rate, basis: 0 };
    existing.basis = round2(existing.basis + amount);
    taxMap.set(key, existing);
  };

  for (const l of lines) addBasis(l.taxCategoryCode, l.taxRate, l.netAmount);
  for (const ac of allowancesCharges) {
    const cat = ac.taxCategoryCode ?? (ac.taxRate && ac.taxRate > 0 ? 'S' : 'Z');
    const rate = ac.taxRate ?? 0;
    addBasis(cat, rate, ac.chargeIndicator ? ac.amount : -ac.amount);
  }

  const taxBreakdowns: TaxBreakdown[] = Array.from(taxMap.values()).map((entry) => ({
    categoryCode: entry.categoryCode,
    rate: entry.rate,
    taxableAmount: round2(entry.basis),
    taxAmount: round2((entry.basis * entry.rate) / 100),
  }));

  const taxTotal = round2(taxBreakdowns.reduce((s, t) => s + t.taxAmount, 0));
  const taxInclusiveTotal = round2(taxExclusiveTotal + taxTotal);
  const prepaidAmount = round2(input.prepaidAmount ?? 0);
  const duePayableAmount = round2(taxInclusiveTotal - prepaidAmount);

  return {
    syntax: meta.syntax,
    detectedFormat: input.format,
    customizationId: meta.customizationId,
    profileId: meta.profileId,
    invoiceNumber: input.invoiceNumber,
    issueDate: input.issueDate,
    dueDate: input.dueDate,
    typeCode,
    currencyCode: currency,
    buyerReference: input.buyerReference,
    purchaseOrderReference: input.purchaseOrderReference,
    notes: input.notes,
    seller: input.seller,
    buyer: input.buyer,
    paymentMeans: input.paymentMeans,
    allowancesCharges,
    taxBreakdowns,
    lines,
    totals: {
      lineNetTotal,
      allowanceTotal,
      chargeTotal,
      taxExclusiveTotal,
      taxTotal,
      taxInclusiveTotal,
      prepaidAmount,
      roundingAmount: 0,
      duePayableAmount,
    },
  };
}

function buildUblXml(doc: EInvoiceDocument): string {
  const c = escXml(doc.currencyCode);
  const linesXml = doc.lines
    .map(
      (l) => `  <cac:InvoiceLine>
    <cbc:ID>${escXml(l.id)}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="${escXml(l.unitCode)}">${l.quantity}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${c}">${l.netAmount.toFixed(2)}</cbc:LineExtensionAmount>${
      l.allowanceAmount
        ? `\n    <cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="${c}">${l.allowanceAmount.toFixed(2)}</cbc:Amount></cac:AllowanceCharge>`
        : ''
    }${
      l.chargeAmount
        ? `\n    <cac:AllowanceCharge><cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:Amount currencyID="${c}">${l.chargeAmount.toFixed(2)}</cbc:Amount></cac:AllowanceCharge>`
        : ''
    }
    <cac:Item>${l.description ? `\n      <cbc:Description>${escXml(l.description)}</cbc:Description>` : ''}
      <cbc:Name>${escXml(l.name)}</cbc:Name>${
        l.sellerItemId
          ? `\n      <cac:SellersItemIdentification><cbc:ID>${escXml(l.sellerItemId)}</cbc:ID></cac:SellersItemIdentification>`
          : ''
      }
      <cac:ClassifiedTaxCategory>
        <cbc:ID>${escXml(l.taxCategoryCode)}</cbc:ID>
        <cbc:Percent>${l.taxRate}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${c}">${l.unitPrice.toFixed(2)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`,
    )
    .join('\n');

  const taxSubtotalsXml = doc.taxBreakdowns
    .map(
      (tb) => `    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${c}">${tb.taxableAmount.toFixed(2)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${c}">${tb.taxAmount.toFixed(2)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>${escXml(tb.categoryCode)}</cbc:ID>
        <cbc:Percent>${tb.rate}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`,
    )
    .join('\n');

  const renderParty = (p: EInvoiceDocument['seller']) => `<cac:Party>${
    p.electronicAddress
      ? `\n      <cbc:EndpointID schemeID="${escXml(p.electronicAddressScheme ?? 'EM')}">${escXml(p.electronicAddress)}</cbc:EndpointID>`
      : ''
  }
      <cac:PartyName><cbc:Name>${escXml(p.tradingName ?? p.name)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>${p.address.street ? `\n        <cbc:StreetName>${escXml(p.address.street)}</cbc:StreetName>` : ''}${
        p.address.city ? `\n        <cbc:CityName>${escXml(p.address.city)}</cbc:CityName>` : ''
      }${p.address.postalCode ? `\n        <cbc:PostalZone>${escXml(p.address.postalCode)}</cbc:PostalZone>` : ''}
        <cac:Country><cbc:IdentificationCode>${escXml(p.address.countryCode.toUpperCase())}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>${
        p.vatId
          ? `\n      <cac:PartyTaxScheme><cbc:CompanyID>${escXml(p.vatId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`
          : ''
      }
      <cac:PartyLegalEntity>
        <cbc:RegistrationName>${escXml(p.name)}</cbc:RegistrationName>${
          p.legalRegistrationId ? `\n        <cbc:CompanyID>${escXml(p.legalRegistrationId)}</cbc:CompanyID>` : ''
        }
      </cac:PartyLegalEntity>${
        p.contact
          ? `\n      <cac:Contact>${p.contact.name ? `\n        <cbc:Name>${escXml(p.contact.name)}</cbc:Name>` : ''}${
              p.contact.phone ? `\n        <cbc:Telephone>${escXml(p.contact.phone)}</cbc:Telephone>` : ''
            }${p.contact.email ? `\n        <cbc:ElectronicMail>${escXml(p.contact.email)}</cbc:ElectronicMail>` : ''}
      </cac:Contact>`
          : ''
      }
    </cac:Party>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<ubl:Invoice xmlns:ubl="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>${escXml(doc.customizationId)}</cbc:CustomizationID>
  <cbc:ProfileID>${escXml(doc.profileId)}</cbc:ProfileID>
  <cbc:ID>${escXml(doc.invoiceNumber)}</cbc:ID>
  <cbc:IssueDate>${escXml(doc.issueDate)}</cbc:IssueDate>${
    doc.dueDate ? `\n  <cbc:DueDate>${escXml(doc.dueDate)}</cbc:DueDate>` : ''
  }
  <cbc:InvoiceTypeCode>${escXml(doc.typeCode)}</cbc:InvoiceTypeCode>${
    doc.notes?.map((n) => `\n  <cbc:Note>${escXml(n)}</cbc:Note>`).join('') ?? ''
  }
  <cbc:DocumentCurrencyCode>${c}</cbc:DocumentCurrencyCode>${
    doc.buyerReference ? `\n  <cbc:BuyerReference>${escXml(doc.buyerReference)}</cbc:BuyerReference>` : ''
  }${
    doc.purchaseOrderReference
      ? `\n  <cac:OrderReference><cbc:ID>${escXml(doc.purchaseOrderReference)}</cbc:ID></cac:OrderReference>`
      : ''
  }
  <cac:AccountingSupplierParty>
    ${renderParty(doc.seller)}
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    ${renderParty(doc.buyer)}
  </cac:AccountingCustomerParty>${
    doc.paymentMeans
      ? `\n  <cac:PaymentMeans>
    <cbc:PaymentMeansCode>${escXml(doc.paymentMeans.typeCode || '58')}</cbc:PaymentMeansCode>${
      doc.paymentMeans.paymentReference ? `\n    <cbc:PaymentID>${escXml(doc.paymentMeans.paymentReference)}</cbc:PaymentID>` : ''
    }${
      doc.paymentMeans.iban
        ? `\n    <cac:PayeeFinancialAccount>
      <cbc:ID>${escXml(doc.paymentMeans.iban.replace(/\s+/g, '').toUpperCase())}</cbc:ID>${
        doc.paymentMeans.accountName ? `\n      <cbc:Name>${escXml(doc.paymentMeans.accountName)}</cbc:Name>` : ''
      }${
        doc.paymentMeans.bic
          ? `\n      <cac:FinancialInstitutionBranch><cbc:ID>${escXml(doc.paymentMeans.bic)}</cbc:ID></cac:FinancialInstitutionBranch>`
          : ''
      }
    </cac:PayeeFinancialAccount>`
        : ''
    }
  </cac:PaymentMeans>`
      : ''
  }${
    doc.paymentMeans?.paymentTerms
      ? `\n  <cac:PaymentTerms><cbc:Note>${escXml(doc.paymentMeans.paymentTerms)}</cbc:Note></cac:PaymentTerms>`
      : ''
  }${doc.allowancesCharges
    .map(
      (ac) => `\n  <cac:AllowanceCharge>
    <cbc:ChargeIndicator>${ac.chargeIndicator ? 'true' : 'false'}</cbc:ChargeIndicator>${
      ac.reason ? `\n    <cbc:AllowanceChargeReason>${escXml(ac.reason)}</cbc:AllowanceChargeReason>` : ''
    }
    <cbc:Amount currencyID="${c}">${ac.amount.toFixed(2)}</cbc:Amount>
    <cac:TaxCategory>
      <cbc:ID>${escXml(ac.taxCategoryCode ?? 'S')}</cbc:ID>
      <cbc:Percent>${ac.taxRate ?? 0}</cbc:Percent>
      <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
    </cac:TaxCategory>
  </cac:AllowanceCharge>`,
    )
    .join('')}
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${c}">${doc.totals.taxTotal.toFixed(2)}</cbc:TaxAmount>
${taxSubtotalsXml}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${c}">${doc.totals.lineNetTotal.toFixed(2)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${c}">${doc.totals.taxExclusiveTotal.toFixed(2)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${c}">${doc.totals.taxInclusiveTotal.toFixed(2)}</cbc:TaxInclusiveAmount>${
      doc.totals.allowanceTotal
        ? `\n    <cbc:AllowanceTotalAmount currencyID="${c}">${doc.totals.allowanceTotal.toFixed(2)}</cbc:AllowanceTotalAmount>`
        : ''
    }${
      doc.totals.chargeTotal
        ? `\n    <cbc:ChargeTotalAmount currencyID="${c}">${doc.totals.chargeTotal.toFixed(2)}</cbc:ChargeTotalAmount>`
        : ''
    }${
      doc.totals.prepaidAmount
        ? `\n    <cbc:PrepaidAmount currencyID="${c}">${doc.totals.prepaidAmount.toFixed(2)}</cbc:PrepaidAmount>`
        : ''
    }
    <cbc:PayableAmount currencyID="${c}">${doc.totals.duePayableAmount.toFixed(2)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${linesXml}
</ubl:Invoice>
`;
}

function buildCiiXml(doc: EInvoiceDocument): string {
  const renderParty = (tag: string, p: EInvoiceDocument['seller']) => `      <ram:${tag}>
        <ram:Name>${escXml(p.name)}</ram:Name>${
          p.legalRegistrationId
            ? `\n        <ram:SpecifiedLegalOrganization><ram:ID>${escXml(p.legalRegistrationId)}</ram:ID></ram:SpecifiedLegalOrganization>`
            : ''
        }${
          p.contact
            ? `\n        <ram:DefinedTradeContact>${p.contact.name ? `\n          <ram:PersonName>${escXml(p.contact.name)}</ram:PersonName>` : ''}${
                p.contact.phone
                  ? `\n          <ram:TelephoneUniversalCommunication><ram:CompleteNumber>${escXml(p.contact.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>`
                  : ''
              }${
                p.contact.email
                  ? `\n          <ram:EmailURIUniversalCommunication><ram:URIID>${escXml(p.contact.email)}</ram:URIID></ram:EmailURIUniversalCommunication>`
                  : ''
              }
        </ram:DefinedTradeContact>`
            : ''
        }
        <ram:PostalTradeAddress>${p.address.postalCode ? `\n          <ram:PostcodeCode>${escXml(p.address.postalCode)}</ram:PostcodeCode>` : ''}${
          p.address.street ? `\n          <ram:LineOne>${escXml(p.address.street)}</ram:LineOne>` : ''
        }${p.address.city ? `\n          <ram:CityName>${escXml(p.address.city)}</ram:CityName>` : ''}
          <ram:CountryID>${escXml(p.address.countryCode.toUpperCase())}</ram:CountryID>
        </ram:PostalTradeAddress>${
          p.electronicAddress
            ? `\n        <ram:URIUniversalCommunication><ram:URIID schemeID="${escXml(p.electronicAddressScheme ?? 'EM')}">${escXml(p.electronicAddress)}</ram:URIID></ram:URIUniversalCommunication>`
            : ''
        }${
          p.vatId
            ? `\n        <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escXml(p.vatId)}</ram:ID></ram:SpecifiedTaxRegistration>`
            : ''
        }
      </ram:${tag}>`;

  const linesXml = doc.lines
    .map(
      (l) => `    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${escXml(l.id)}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct>${l.sellerItemId ? `\n        <ram:SellerAssignedID>${escXml(l.sellerItemId)}</ram:SellerAssignedID>` : ''}
        <ram:Name>${escXml(l.name)}</ram:Name>${l.description ? `\n        <ram:Description>${escXml(l.description)}</ram:Description>` : ''}
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice><ram:ChargeAmount>${l.unitPrice.toFixed(2)}</ram:ChargeAmount></ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery>
        <ram:BilledQuantity unitCode="${escXml(l.unitCode)}">${l.quantity}</ram:BilledQuantity>
      </ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>${escXml(l.taxCategoryCode)}</ram:CategoryCode>
          <ram:RateApplicablePercent>${l.taxRate}</ram:RateApplicablePercent>
        </ram:ApplicableTradeTax>${
          l.allowanceAmount
            ? `\n        <ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${l.allowanceAmount.toFixed(2)}</ram:ActualAmount></ram:SpecifiedTradeAllowanceCharge>`
            : ''
        }${
          l.chargeAmount
            ? `\n        <ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>true</udt:Indicator></ram:ChargeIndicator><ram:ActualAmount>${l.chargeAmount.toFixed(2)}</ram:ActualAmount></ram:SpecifiedTradeAllowanceCharge>`
            : ''
        }
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>${l.netAmount.toFixed(2)}</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`,
    )
    .join('\n');

  const taxesXml = doc.taxBreakdowns
    .map(
      (tb) => `      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>${tb.taxAmount.toFixed(2)}</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:BasisAmount>${tb.taxableAmount.toFixed(2)}</ram:BasisAmount>
        <ram:CategoryCode>${escXml(tb.categoryCode)}</ram:CategoryCode>
        <ram:RateApplicablePercent>${tb.rate}</ram:RateApplicablePercent>
      </ram:ApplicableTradeTax>`,
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:BusinessProcessSpecifiedDocumentContextParameter>
      <ram:ID>${escXml(doc.profileId)}</ram:ID>
    </ram:BusinessProcessSpecifiedDocumentContextParameter>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>${escXml(doc.customizationId)}</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${escXml(doc.invoiceNumber)}</ram:ID>
    <ram:TypeCode>${escXml(doc.typeCode)}</ram:TypeCode>
    <ram:IssueDateTime>
      <udt:DateTimeString format="102">${escXml(toCiiDate(doc.issueDate))}</udt:DateTimeString>
    </ram:IssueDateTime>${
      doc.notes?.map((n) => `\n    <ram:IncludedNote><ram:Content>${escXml(n)}</ram:Content></ram:IncludedNote>`).join('') ?? ''
    }
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
${linesXml}
    <ram:ApplicableHeaderTradeAgreement>${
      doc.buyerReference ? `\n      <ram:BuyerReference>${escXml(doc.buyerReference)}</ram:BuyerReference>` : ''
    }
${renderParty('SellerTradeParty', doc.seller)}
${renderParty('BuyerTradeParty', doc.buyer)}${
    doc.purchaseOrderReference
      ? `\n      <ram:BuyerOrderReferencedDocument><ram:IssuerAssignedID>${escXml(doc.purchaseOrderReference)}</ram:IssuerAssignedID></ram:BuyerOrderReferencedDocument>`
      : ''
  }
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery />
    <ram:ApplicableHeaderTradeSettlement>${
      doc.paymentMeans?.paymentReference
        ? `\n      <ram:PaymentReference>${escXml(doc.paymentMeans.paymentReference)}</ram:PaymentReference>`
        : ''
    }
      <ram:InvoiceCurrencyCode>${escXml(doc.currencyCode)}</ram:InvoiceCurrencyCode>${
        doc.paymentMeans
          ? `\n      <ram:SpecifiedTradeSettlementPaymentMeans>
        <ram:TypeCode>${escXml(doc.paymentMeans.typeCode || '58')}</ram:TypeCode>${
          doc.paymentMeans.iban
            ? `\n        <ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${escXml(doc.paymentMeans.iban.replace(/\s+/g, '').toUpperCase())}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>`
            : ''
        }${
          doc.paymentMeans.bic
            ? `\n        <ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${escXml(doc.paymentMeans.bic)}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>`
            : ''
        }
      </ram:SpecifiedTradeSettlementPaymentMeans>`
          : ''
      }
${taxesXml}${doc.allowancesCharges
    .map(
      (ac) => `\n      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>${ac.chargeIndicator ? 'true' : 'false'}</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>${ac.amount.toFixed(2)}</ram:ActualAmount>${
          ac.reason ? `\n        <ram:Reason>${escXml(ac.reason)}</ram:Reason>` : ''
        }
        <ram:CategoryTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>${escXml(ac.taxCategoryCode ?? 'S')}</ram:CategoryCode>
          <ram:RateApplicablePercent>${ac.taxRate ?? 0}</ram:RateApplicablePercent>
        </ram:CategoryTradeTax>
      </ram:SpecifiedTradeAllowanceCharge>`,
    )
    .join('')}${
    doc.dueDate || doc.paymentMeans?.paymentTerms
      ? `\n      <ram:SpecifiedTradePaymentTerms>${
          doc.paymentMeans?.paymentTerms ? `\n        <ram:Description>${escXml(doc.paymentMeans.paymentTerms)}</ram:Description>` : ''
        }${
          doc.dueDate
            ? `\n        <ram:DueDateDateTime><udt:DateTimeString format="102">${escXml(toCiiDate(doc.dueDate))}</udt:DateTimeString></ram:DueDateDateTime>`
            : ''
        }
      </ram:SpecifiedTradePaymentTerms>`
      : ''
  }
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${doc.totals.lineNetTotal.toFixed(2)}</ram:LineTotalAmount>${
          doc.totals.chargeTotal ? `\n        <ram:ChargeTotalAmount>${doc.totals.chargeTotal.toFixed(2)}</ram:ChargeTotalAmount>` : ''
        }${
          doc.totals.allowanceTotal ? `\n        <ram:AllowanceTotalAmount>${doc.totals.allowanceTotal.toFixed(2)}</ram:AllowanceTotalAmount>` : ''
        }
        <ram:TaxBasisTotalAmount>${doc.totals.taxExclusiveTotal.toFixed(2)}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="${escXml(doc.currencyCode)}">${doc.totals.taxTotal.toFixed(2)}</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${doc.totals.taxInclusiveTotal.toFixed(2)}</ram:GrandTotalAmount>${
          doc.totals.prepaidAmount ? `\n        <ram:TotalPrepaidAmount>${doc.totals.prepaidAmount.toFixed(2)}</ram:TotalPrepaidAmount>` : ''
        }
        <ram:DuePayableAmount>${doc.totals.duePayableAmount.toFixed(2)}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;
}

export interface GeneratedInvoiceOutput {
  invoice: EInvoiceDocument;
  xml: string;
  pdfBytes?: Uint8Array;
  validation: ValidationResult;
}

export async function generateEInvoice(
  input: GenerateInvoiceInput,
  options: { includeHybridPdf?: boolean; lang?: SupportedLanguage } = {},
): Promise<GeneratedInvoiceOutput> {
  const canonical = computeCanonicalDocument(input);
  const xml = canonical.syntax === 'UBL' ? buildUblXml(canonical) : buildCiiXml(canonical);

  // Round-trip self-check: parse our own generated XML & validate against EN 16931 / BR-DE / Peppol
  const parsedBack = parseEInvoiceXml(xml);
  const validation = validateEInvoice(parsedBack, options.lang ?? 'en');

  let pdfBytes: Uint8Array | undefined;
  const shouldGeneratePdf =
    options.includeHybridPdf ??
    (input.format === 'zugferd-2.5' || input.format === 'factur-x-1.09');

  if (shouldGeneratePdf) {
    pdfBytes = await generateHybridPdf(canonical, xml, 'factur-x.xml');
  }

  return {
    invoice: canonical,
    xml,
    pdfBytes,
    validation,
  };
}
