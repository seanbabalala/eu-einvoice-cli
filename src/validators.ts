import type {
  EInvoiceDocument,
  SupportedLanguage,
  ValidationIssue,
  ValidationResult,
  ValidationSeverity,
} from './types.js';

const ISO_CURRENCIES = new Set([
  'EUR', 'USD', 'GBP', 'CHF', 'PLN', 'CZK', 'SEK', 'DKK', 'NOK', 'HUF',
  'RON', 'BGN', 'HRK', 'ISK', 'CAD', 'AUD', 'JPY', 'CNY', 'HKD', 'SGD',
]);

const ISO_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'EL',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI',
  'ES', 'SE', 'GB', 'XI', 'CH', 'NO', 'IS', 'LI', 'US', 'CA', 'CN', 'HK', 'SG',
  'JP', 'KR', 'AU', 'NZ', 'IN', 'AE', 'TR', 'UA', 'MC', 'AD', 'SM', 'VA',
]);

const IBAN_LENGTHS: Record<string, number> = {
  AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18,
  EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21, HU: 28, IE: 22,
  IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18,
  NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27,
};

const EU_VAT_PATTERNS: Record<string, RegExp> = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  EL: /^EL\d{9}$/,
  GR: /^EL\d{9}$/,
  ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[A-HJ-NP-Z0-9]{2}\d{9}$/,
  HR: /^HR\d{11}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE(\d{7}[A-Z]{1,2}|\d[A-Z+*]\d{5}[A-Z])$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{12}$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/,
  GB: /^GB(\d{9}|\d{12}|GD\d{3}|HA\d{3})$/,
  CH: /^CHE\d{9}(MWST|TVA|IVA)?$/,
  NO: /^NO\d{9}MVA$/,
};

const VALID_TAX_CATEGORIES = new Set(['S', 'Z', 'E', 'AE', 'K', 'G', 'O', 'L', 'M']);

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function isValidIsoDate(dateStr?: string): boolean {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidIban(rawIban: string): boolean {
  const iban = rawIban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  const cc = iban.slice(0, 2);
  if (IBAN_LENGTHS[cc] && iban.length !== IBAN_LENGTHS[cc]) return false;

  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let numeric = '';
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) {
      numeric += String(code - 55);
    } else {
      numeric += ch;
    }
  }
  return BigInt(numeric) % 97n === 1n;
}

export function isValidEuVatId(rawVat: string): boolean {
  const vat = rawVat.replace(/[\s.-]+/g, '').toUpperCase();
  if (vat.length < 4) return false;
  const prefix = vat.slice(0, 2);
  const pattern = EU_VAT_PATTERNS[prefix];
  if (!pattern) return /^[A-Z]{2}[A-Z0-9]{2,15}$/.test(vat);
  return pattern.test(vat);
}

export function isValidLuhn(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function isValidFrenchSiret(raw: string): boolean {
  const s = raw.replace(/\s+/g, '');
  if (!/^\d{14}$/.test(s)) return false;
  // La Poste special case: SIREN 356000000 uses digit sum % 5 == 0
  if (s.startsWith('356000000')) {
    const digitSum = [...s].reduce((acc, c) => acc + Number(c), 0);
    return digitSum % 5 === 0;
  }
  return isValidLuhn(s);
}

export function isValidLeitwegId(raw: string): boolean {
  const s = raw.trim();
  // Official KoSIT Leitweg-ID pattern: Coarse (2-12 digits) [- Fine (1-30 alphanum)] - Checksum (2 digits)
  return /^\d{2,12}(-[A-Za-z0-9]{1,30})?-\d{2}$/.test(s);
}

type LocalizedText = Record<SupportedLanguage, { msg: string; hint: string }>;

function pickText(lang: SupportedLanguage, text: LocalizedText): { message: string; fixHint: string } {
  const t = text[lang] ?? text.en;
  return { message: t.msg, fixHint: t.hint };
}

export function validateEInvoice(
  invoice: EInvoiceDocument,
  lang: SupportedLanguage = 'en',
): ValidationResult {
  const issues: ValidationIssue[] = [];
  let checksPerformed = 0;
  let arithmeticVerified = true;

  const push = (
    ruleId: string,
    standard: ValidationIssue['standard'],
    severity: ValidationSeverity,
    btField: string | undefined,
    path: string | undefined,
    text: LocalizedText,
  ) => {
    const { message, fixHint } = pickText(lang, text);
    issues.push({ ruleId, standard, severity, btField, path, message, fixHint });
  };

  // --- EN 16931 Mandatory Header Fields ---
  checksPerformed++;
  if (!invoice.invoiceNumber?.trim()) {
    push('BR-02', 'EN16931', 'error', 'BT-1', '/Invoice/ID', {
      en: { msg: 'Invoice number (BT-1) is missing.', hint: 'Provide a unique non-empty invoice identifier.' },
      de: { msg: 'Rechnungsnummer (BT-1) fehlt.', hint: 'Geben Sie eine eindeutige, nicht leere Rechnungsnummer an.' },
      fr: { msg: 'Le numéro de facture (BT-1) est manquant.', hint: 'Renseignez un identifiant de facture unique et non vide.' },
      zh: { msg: '缺少发票编号 (BT-1)。', hint: '请提供唯一的非空发票编号。' },
    });
  }

  checksPerformed++;
  if (!isValidIsoDate(invoice.issueDate)) {
    push('BR-03', 'EN16931', 'error', 'BT-2', '/Invoice/IssueDate', {
      en: { msg: `Invalid or missing invoice issue date (BT-2): "${invoice.issueDate ?? ''}".`, hint: 'Use a valid calendar date formatted as YYYY-MM-DD.' },
      de: { msg: `Ungültiges oder fehlendes Rechnungsdatum (BT-2): "${invoice.issueDate ?? ''}".`, hint: 'Verwenden Sie ein gültiges Kalenderdatum im Format JJJJ-MM-TT.' },
      fr: { msg: `Date d'émission invalide ou manquante (BT-2) : "${invoice.issueDate ?? ''}".`, hint: 'Utilisez une date valide au format AAAA-MM-JJ.' },
      zh: { msg: `开票日期 (BT-2) 无效或缺失："${invoice.issueDate ?? ''}"。`, hint: '请使用有效的 YYYY-MM-DD 日历日期。' },
    });
  }

  checksPerformed++;
  if (invoice.dueDate && !isValidIsoDate(invoice.dueDate)) {
    push('BR-09', 'EN16931', 'error', 'BT-9', '/Invoice/DueDate', {
      en: { msg: `Invalid payment due date (BT-9): "${invoice.dueDate}".`, hint: 'Format DueDate as YYYY-MM-DD.' },
      de: { msg: `Ungültiges Fälligkeitsdatum (BT-9): "${invoice.dueDate}".`, hint: 'Formatieren Sie das Fälligkeitsdatum als JJJJ-MM-TT.' },
      fr: { msg: `Date d'échéance invalide (BT-9) : "${invoice.dueDate}".`, hint: 'Formatez la date d’échéance en AAAA-MM-JJ.' },
      zh: { msg: `付款到期日 (BT-9) 格式无效："${invoice.dueDate}"。`, hint: '请将到期日格式化为 YYYY-MM-DD。' },
    });
  }

  checksPerformed++;
  if (!invoice.typeCode?.trim()) {
    push('BR-04', 'EN16931', 'error', 'BT-3', '/Invoice/InvoiceTypeCode', {
      en: { msg: 'Invoice type code (BT-3) is missing.', hint: 'Use UNTDID 1001 code such as 380 (Commercial invoice) or 381 (Credit note).' },
      de: { msg: 'Rechnungsart-Code (BT-3) fehlt.', hint: 'Verwenden Sie z. B. 380 (Handelsrechnung) oder 381 (Gutschrift).' },
      fr: { msg: 'Le code type de facture (BT-3) est manquant.', hint: 'Utilisez un code UNTDID 1001 tel que 380 (Facture) ou 381 (Avoir).' },
      zh: { msg: '缺少发票类型代码 (BT-3)。', hint: '请填写 UNTDID 1001 代码，例如 380（商业发票）或 381（贷项通知单）。' },
    });
  }

  checksPerformed++;
  if (!ISO_CURRENCIES.has((invoice.currencyCode ?? '').toUpperCase())) {
    push('BR-05', 'EN16931', 'error', 'BT-5', '/Invoice/DocumentCurrencyCode', {
      en: { msg: `Invalid or unsupported ISO 4217 currency code (BT-5): "${invoice.currencyCode ?? ''}".`, hint: 'Provide a valid 3-letter ISO 4217 currency code such as EUR.' },
      de: { msg: `Ungültiger ISO-4217-Währungscode (BT-5): "${invoice.currencyCode ?? ''}".`, hint: 'Geben Sie einen gültigen 3-stelligen Währungscode an (z. B. EUR).' },
      fr: { msg: `Code devise ISO 4217 invalide (BT-5) : "${invoice.currencyCode ?? ''}".`, hint: 'Indiquez un code devise ISO 4217 à 3 lettres tel que EUR.' },
      zh: { msg: `币种代码 (BT-5) 无效或不受支持："${invoice.currencyCode ?? ''}"。`, hint: '请使用 3 位 ISO 4217 标准币种代码（例如 EUR）。' },
    });
  }

  // --- Seller & Buyer Mandatory Fields ---
  checksPerformed++;
  if (!invoice.seller?.name?.trim()) {
    push('BR-06', 'EN16931', 'error', 'BT-27', '/Invoice/AccountingSupplierParty/Name', {
      en: { msg: 'Seller name (BT-27) is missing.', hint: 'Provide the legal registered name of the seller.' },
      de: { msg: 'Name des Verkäufers (BT-27) fehlt.', hint: 'Geben Sie den vollständigen Firmennamen des Rechnungsstellers an.' },
      fr: { msg: 'Le nom du vendeur (BT-27) est manquant.', hint: 'Indiquez la raison sociale légale du vendeur.' },
      zh: { msg: '缺少卖方名称 (BT-27)。', hint: '请填写卖方法定注册名称。' },
    });
  }

  checksPerformed++;
  if (!invoice.buyer?.name?.trim()) {
    push('BR-07', 'EN16931', 'error', 'BT-44', '/Invoice/AccountingCustomerParty/Name', {
      en: { msg: 'Buyer name (BT-44) is missing.', hint: 'Provide the legal name of the buyer.' },
      de: { msg: 'Name des Käufers (BT-44) fehlt.', hint: 'Geben Sie den Namen des Rechnungsempfängers an.' },
      fr: { msg: 'Le nom de l’acheteur (BT-44) est manquant.', hint: 'Indiquez la raison sociale de l’acheteur.' },
      zh: { msg: '缺少买方名称 (BT-44)。', hint: '请填写买方法定名称。' },
    });
  }

  checksPerformed++;
  if (!ISO_COUNTRIES.has((invoice.seller?.address?.countryCode ?? '').toUpperCase())) {
    push('BR-09', 'EN16931', 'error', 'BT-40', '/Invoice/AccountingSupplierParty/PostalAddress/Country', {
      en: { msg: `Invalid seller country code (BT-40): "${invoice.seller?.address?.countryCode ?? ''}".`, hint: 'Use ISO 3166-1 alpha-2 country code (e.g. DE, FR, BE).' },
      de: { msg: `Ungültiger Ländercode des Verkäufers (BT-40): "${invoice.seller?.address?.countryCode ?? ''}".`, hint: 'Verwenden Sie einen ISO-3166-1-Alpha-2-Code (z. B. DE, FR, BE).' },
      fr: { msg: `Code pays vendeur invalide (BT-40) : "${invoice.seller?.address?.countryCode ?? ''}".`, hint: 'Utilisez un code pays ISO 3166-1 alpha-2 (ex. FR, DE, BE).' },
      zh: { msg: `卖方国家代码 (BT-40) 无效："${invoice.seller?.address?.countryCode ?? ''}"。`, hint: '请使用 2 位 ISO 3166-1 国家代码（如 DE、FR、BE）。' },
    });
  }

  checksPerformed++;
  if (!ISO_COUNTRIES.has((invoice.buyer?.address?.countryCode ?? '').toUpperCase())) {
    push('BR-11', 'EN16931', 'error', 'BT-55', '/Invoice/AccountingCustomerParty/PostalAddress/Country', {
      en: { msg: `Invalid buyer country code (BT-55): "${invoice.buyer?.address?.countryCode ?? ''}".`, hint: 'Use ISO 3166-1 alpha-2 country code (e.g. DE, FR, BE).' },
      de: { msg: `Ungültiger Ländercode des Käufers (BT-55): "${invoice.buyer?.address?.countryCode ?? ''}".`, hint: 'Verwenden Sie einen ISO-3166-1-Alpha-2-Code (z. B. DE, FR, BE).' },
      fr: { msg: `Code pays acheteur invalide (BT-55) : "${invoice.buyer?.address?.countryCode ?? ''}".`, hint: 'Utilisez un code pays ISO 3166-1 alpha-2 (ex. FR, DE, BE).' },
      zh: { msg: `买方国家代码 (BT-55) 无效："${invoice.buyer?.address?.countryCode ?? ''}"。`, hint: '请使用 2 位 ISO 3166-1 国家代码（如 DE、FR、BE）。' },
    });
  }

  // --- Identifier Checks (VAT, IBAN Mod-97, French SIRET) ---
  checksPerformed++;
  if (!invoice.seller?.vatId && !invoice.seller?.taxRegistrationId) {
    push('BR-S-02', 'EN16931', 'warning', 'BT-31', '/Invoice/AccountingSupplierParty/PartyTaxScheme', {
      en: { msg: 'Seller VAT ID (BT-31) or tax registration ID (BT-32) is missing.', hint: 'Include seller EU VAT ID (e.g. DE123456789) or local tax number.' },
      de: { msg: 'USt-IdNr. (BT-31) oder Steuernummer (BT-32) des Verkäufers fehlt.', hint: 'Tragen Sie die USt-IdNr. (z. B. DE123456789) oder Steuernummer ein.' },
      fr: { msg: 'Numéro de TVA (BT-31) ou identifiant fiscal vendeur manquant.', hint: 'Ajoutez le numéro de TVA intracommunautaire du vendeur.' },
      zh: { msg: '缺少卖方增值税号 (BT-31) 或税务登记号 (BT-32)。', hint: '请补充卖方欧盟 VAT ID（如 DE123456789）或本地税号。' },
    });
  }

  if (invoice.seller?.vatId) {
    checksPerformed++;
    if (!isValidEuVatId(invoice.seller.vatId)) {
      push('ID-VAT-SELLER', 'IDENTIFIER', 'error', 'BT-31', '/Invoice/AccountingSupplierParty/VAT', {
        en: { msg: `Seller VAT ID "${invoice.seller.vatId}" fails EU country format validation.`, hint: 'Check prefix and digit length (e.g. DE + 9 digits, FR + 2 chars + 9 digits).' },
        de: { msg: `Verkäufer-USt-IdNr. "${invoice.seller.vatId}" entspricht nicht dem EU-Format.`, hint: 'Prüfen Sie Länderpräfix und Stellenanzahl (z. B. DE + 9 Ziffern).' },
        fr: { msg: `Le numéro de TVA vendeur "${invoice.seller.vatId}" ne respecte pas le format UE.`, hint: 'Vérifiez le préfixe pays et le nombre de caractères (ex. FR + 2 car. + 9 chiffres).' },
        zh: { msg: `卖方 VAT 税号 "${invoice.seller.vatId}" 不符合欧盟国家格式规范。`, hint: '请核对国家前缀与位数（例如德国 DE + 9 位数字，法国 FR + 2 字符 + 9 位数字）。' },
      });
    }
  }

  if (invoice.buyer?.vatId) {
    checksPerformed++;
    if (!isValidEuVatId(invoice.buyer.vatId)) {
      push('ID-VAT-BUYER', 'IDENTIFIER', 'error', 'BT-48', '/Invoice/AccountingCustomerParty/VAT', {
        en: { msg: `Buyer VAT ID "${invoice.buyer.vatId}" fails EU country format validation.`, hint: 'Verify buyer VAT prefix and format.' },
        de: { msg: `Käufer-USt-IdNr. "${invoice.buyer.vatId}" entspricht nicht dem EU-Format.`, hint: 'Prüfen Sie Präfix und Stellenanzahl der Käufer-USt-IdNr.' },
        fr: { msg: `Le numéro de TVA acheteur "${invoice.buyer.vatId}" est invalide.`, hint: 'Vérifiez le préfixe et la structure du numéro de TVA acheteur.' },
        zh: { msg: `买方 VAT 税号 "${invoice.buyer.vatId}" 格式无效。`, hint: '请核对买方欧盟税号前缀与位数。' },
      });
    }
  }

  if (invoice.paymentMeans?.iban) {
    checksPerformed++;
    if (!isValidIban(invoice.paymentMeans.iban)) {
      push('ID-IBAN-MOD97', 'IDENTIFIER', 'error', 'BT-84', '/Invoice/PaymentMeans/PayeeFinancialAccount/ID', {
        en: { msg: `Payee IBAN "${invoice.paymentMeans.iban}" failed ISO 13616 Mod-97 checksum validation.`, hint: 'Check for typos in the IBAN digits or country length.' },
        de: { msg: `IBAN "${invoice.paymentMeans.iban}" besteht die ISO-13616-Mod-97-Prüfung nicht.`, hint: 'Prüfen Sie die IBAN auf Zahlendreher oder falsche Stellenanzahl.' },
        fr: { msg: `L'IBAN "${invoice.paymentMeans.iban}" échoue au contrôle Mod-97 ISO 13616.`, hint: 'Vérifiez les chiffres et la longueur de l’IBAN.' },
        zh: { msg: `收款 IBAN "${invoice.paymentMeans.iban}" 未通过 ISO 13616 Mod-97 校验。`, hint: '请检查 IBAN 是否输错数字或长度不符。' },
      });
    }
  }

  // French SIRET validation when France is involved and legalRegistrationId is 14 digits
  if (invoice.seller?.address?.countryCode?.toUpperCase() === 'FR' && invoice.seller?.legalRegistrationId) {
    const clean = invoice.seller.legalRegistrationId.replace(/\s+/g, '');
    if (clean.length === 14) {
      checksPerformed++;
      if (!isValidFrenchSiret(clean)) {
        push('FR-SIRET-LUHN', 'FACTUR-X', 'error', 'BT-30', '/Invoice/AccountingSupplierParty/PartyLegalEntity/CompanyID', {
          en: { msg: `French seller SIRET "${clean}" failed Luhn checksum validation.`, hint: 'Provide a valid 14-digit INSEE SIRET number.' },
          de: { msg: `Französische SIRET "${clean}" besteht die Luhn-Prüfung nicht.`, hint: 'Geben Sie eine gültige 14-stellige SIRET-Nummer an.' },
          fr: { msg: `Le SIRET vendeur "${clean}" échoue au contrôle de Luhn.`, hint: 'Renseignez un numéro SIRET INSEE valide à 14 chiffres.' },
          zh: { msg: `法国卖方 SIRET 号 "${clean}" 未通过 Luhn 校验。`, hint: '请提供有效的 14 位法国 INSEE SIRET 编号。' },
        });
      }
    }
  }

  // --- Lines Validation ---
  checksPerformed++;
  if (!invoice.lines || invoice.lines.length === 0) {
    arithmeticVerified = false;
    push('BR-16', 'EN16931', 'error', 'BG-25', '/Invoice/InvoiceLine', {
      en: { msg: 'Invoice must contain at least one invoice line (BG-25).', hint: 'Add at least one line item with quantity, unit price, and tax rate.' },
      de: { msg: 'Eine Rechnung muss mindestens eine Rechnungsposition (BG-25) enthalten.', hint: 'Fügen Sie mindestens eine Position mit Menge, Einzelpreis und Steuersatz hinzu.' },
      fr: { msg: 'La facture doit contenir au moins une ligne (BG-25).', hint: 'Ajoutez au moins une ligne avec quantité, prix unitaire et taux de TVA.' },
      zh: { msg: '发票至少需要包含一条明细行 (BG-25)。', hint: '请添加至少一条含数量、单价和税率的明细项目。' },
    });
  }

  let computedLineNetSum = 0;
  for (let i = 0; i < (invoice.lines?.length ?? 0); i++) {
    const line = invoice.lines[i];
    const linePath = `/Invoice/InvoiceLine[${i + 1}]`;
    checksPerformed++;
    if (!line.name?.trim()) {
      push('BR-25', 'EN16931', 'error', 'BT-153', `${linePath}/Item/Name`, {
        en: { msg: `Line ${line.id || i + 1} is missing item name (BT-153).`, hint: 'Provide a descriptive name for every line item.' },
        de: { msg: `Position ${line.id || i + 1} hat keinen Artikelnamen (BT-153).`, hint: 'Geben Sie für jede Position eine Bezeichnung an.' },
        fr: { msg: `La ligne ${line.id || i + 1} n'a pas de désignation (BT-153).`, hint: 'Renseignez un libellé pour chaque ligne.' },
        zh: { msg: `第 ${line.id || i + 1} 行缺少项目名称 (BT-153)。`, hint: '请为每一条明细填写清晰的项目名称。' },
      });
    }

    checksPerformed++;
    if (!VALID_TAX_CATEGORIES.has(line.taxCategoryCode)) {
      push('BR-27', 'EN16931', 'error', 'BT-151', `${linePath}/TaxCategory`, {
        en: { msg: `Line ${line.id || i + 1} has invalid VAT category code "${line.taxCategoryCode}".`, hint: 'Use standard UNCL5305 codes: S (Standard), Z (Zero), E (Exempt), AE (Reverse charge), K (Intra-EU).' },
        de: { msg: `Position ${line.id || i + 1} hat einen ungültigen Umsatzsteuer-Kategoriecode "${line.taxCategoryCode}".`, hint: 'Verwenden Sie UNCL5305-Codes wie S, Z, E, AE oder K.' },
        fr: { msg: `La ligne ${line.id || i + 1} utilise un code TVA invalide "${line.taxCategoryCode}".`, hint: 'Utilisez un code UNCL5305 standard (S, Z, E, AE, K).' },
        zh: { msg: `第 ${line.id || i + 1} 行税率类别码无效："${line.taxCategoryCode}"。`, hint: '请使用标准 UNCL5305 代码：S（标准）、Z（零税率）、E（免税）、AE（反向征收）、K（欧盟内）。' },
      });
    }

    const expectedLineNet = round2(
      line.quantity * line.unitPrice - (line.allowanceAmount ?? 0) + (line.chargeAmount ?? 0),
    );
    checksPerformed++;
    if (Math.abs(round2(line.netAmount) - expectedLineNet) > 0.02) {
      arithmeticVerified = false;
      push('BR-CO-LINE', 'EN16931', 'error', 'BT-131', `${linePath}/LineExtensionAmount`, {
        en: { msg: `Line ${line.id || i + 1} net amount (${line.netAmount.toFixed(2)}) does not match qty × price - allowance + charge (${expectedLineNet.toFixed(2)}).`, hint: `Recalculate line net amount to ${expectedLineNet.toFixed(2)}.` },
        de: { msg: `Positionsnetto in Position ${line.id || i + 1} (${line.netAmount.toFixed(2)}) weicht von Menge × Einzelpreis (${expectedLineNet.toFixed(2)}) ab.`, hint: `Korrigieren Sie den Positionsnettobetrag auf ${expectedLineNet.toFixed(2)}.` },
        fr: { msg: `Le montant net de la ligne ${line.id || i + 1} (${line.netAmount.toFixed(2)}) diffère du calcul attendu (${expectedLineNet.toFixed(2)}).`, hint: `Recalculez le montant net de la ligne à ${expectedLineNet.toFixed(2)}.` },
        zh: { msg: `第 ${line.id || i + 1} 行净额 (${line.netAmount.toFixed(2)}) 与 数量×单价−折扣+附加费 (${expectedLineNet.toFixed(2)}) 不符。`, hint: `请将该行净额修正为 ${expectedLineNet.toFixed(2)}。` },
      });
    }
    computedLineNetSum = round2(computedLineNetSum + line.netAmount);
  }

  // --- EN 16931 Document-Level Arithmetic Rules (BR-CO-10 .. BR-CO-16) ---
  checksPerformed++;
  if (Math.abs(round2(invoice.totals.lineNetTotal) - computedLineNetSum) > 0.01) {
    arithmeticVerified = false;
    push('BR-CO-10', 'EN16931', 'error', 'BT-106', '/Invoice/LegalMonetaryTotal/LineExtensionAmount', {
      en: { msg: `Sum of invoice line net amounts (BT-106 = ${invoice.totals.lineNetTotal.toFixed(2)}) does not match actual sum of lines (${computedLineNetSum.toFixed(2)}).`, hint: `Set BT-106 (LineExtensionAmount) to ${computedLineNetSum.toFixed(2)}.` },
      de: { msg: `Summe der Positionsnettobeträge (BT-106 = ${invoice.totals.lineNetTotal.toFixed(2)}) weicht von der tatsächlichen Zeilensumme (${computedLineNetSum.toFixed(2)}) ab.`, hint: `Setzen Sie BT-106 auf ${computedLineNetSum.toFixed(2)}.` },
      fr: { msg: `La somme des montants nets de lignes (BT-106 = ${invoice.totals.lineNetTotal.toFixed(2)}) ne correspond pas au total des lignes (${computedLineNetSum.toFixed(2)}).`, hint: `Corrigez BT-106 à ${computedLineNetSum.toFixed(2)}.` },
      zh: { msg: `明细行净额合计 (BT-106 = ${invoice.totals.lineNetTotal.toFixed(2)}) 与各行实算总和 (${computedLineNetSum.toFixed(2)}) 不一致。`, hint: `请将 BT-106 修正为 ${computedLineNetSum.toFixed(2)}。` },
    });
  }

  const expectedTaxExclusive = round2(
    invoice.totals.lineNetTotal - invoice.totals.allowanceTotal + invoice.totals.chargeTotal,
  );
  checksPerformed++;
  if (Math.abs(round2(invoice.totals.taxExclusiveTotal) - expectedTaxExclusive) > 0.01) {
    arithmeticVerified = false;
    push('BR-CO-13', 'EN16931', 'error', 'BT-109', '/Invoice/LegalMonetaryTotal/TaxExclusiveAmount', {
      en: { msg: `Tax exclusive total (BT-109 = ${invoice.totals.taxExclusiveTotal.toFixed(2)}) must equal BT-106 - BT-107 + BT-108 (${expectedTaxExclusive.toFixed(2)}).`, hint: `Set BT-109 to ${expectedTaxExclusive.toFixed(2)}.` },
      de: { msg: `Gesamtbetrag ohne USt (BT-109 = ${invoice.totals.taxExclusiveTotal.toFixed(2)}) muss BT-106 - BT-107 + BT-108 (${expectedTaxExclusive.toFixed(2)}) entsprechen.`, hint: `Setzen Sie BT-109 auf ${expectedTaxExclusive.toFixed(2)}.` },
      fr: { msg: `Le total HT (BT-109 = ${invoice.totals.taxExclusiveTotal.toFixed(2)}) doit égaler BT-106 - BT-107 + BT-108 (${expectedTaxExclusive.toFixed(2)}).`, hint: `Corrigez BT-109 à ${expectedTaxExclusive.toFixed(2)}.` },
      zh: { msg: `不含税总额 (BT-109 = ${invoice.totals.taxExclusiveTotal.toFixed(2)}) 应等于 BT-106 − BT-107 + BT-108 (${expectedTaxExclusive.toFixed(2)})。`, hint: `请将 BT-109 修正为 ${expectedTaxExclusive.toFixed(2)}。` },
    });
  }

  // Tax breakdowns sum & per-rate check
  let sumTaxBreakdown = 0;
  let sumTaxBasis = 0;
  for (let i = 0; i < (invoice.taxBreakdowns?.length ?? 0); i++) {
    const tb = invoice.taxBreakdowns[i];
    sumTaxBreakdown = round2(sumTaxBreakdown + tb.taxAmount);
    sumTaxBasis = round2(sumTaxBasis + tb.taxableAmount);
    const expectedTax = round2((tb.taxableAmount * tb.rate) / 100);
    checksPerformed++;
    if (Math.abs(round2(tb.taxAmount) - expectedTax) > 0.02) {
      arithmeticVerified = false;
      push('BR-CO-17', 'EN16931', 'error', 'BT-117', `/Invoice/TaxTotal/TaxSubtotal[${i + 1}]`, {
        en: { msg: `VAT amount (${tb.taxAmount.toFixed(2)}) for category ${tb.categoryCode} @ ${tb.rate}% does not match taxable basis ${tb.taxableAmount.toFixed(2)} × ${tb.rate}% (${expectedTax.toFixed(2)}).`, hint: `Update tax amount to ${expectedTax.toFixed(2)}.` },
        de: { msg: `USt-Betrag (${tb.taxAmount.toFixed(2)}) für Kategorie ${tb.categoryCode} (${tb.rate}%) weicht von ${tb.taxableAmount.toFixed(2)} × ${tb.rate}% (${expectedTax.toFixed(2)}) ab.`, hint: `Korrigieren Sie den Steuerbetrag auf ${expectedTax.toFixed(2)}.` },
        fr: { msg: `Le montant de TVA (${tb.taxAmount.toFixed(2)}) pour ${tb.categoryCode} à ${tb.rate}% ne correspond pas à ${expectedTax.toFixed(2)}.`, hint: `Corrigez la TVA de cette tranche à ${expectedTax.toFixed(2)}.` },
        zh: { msg: `税类 ${tb.categoryCode}（${tb.rate}%）税额 (${tb.taxAmount.toFixed(2)}) 与计税基数 ${tb.taxableAmount.toFixed(2)} × ${tb.rate}% (${expectedTax.toFixed(2)}) 不符。`, hint: `请将该档税额修正为 ${expectedTax.toFixed(2)}。` },
      });
    }
  }

  if (invoice.taxBreakdowns.length > 0) {
    checksPerformed++;
    if (Math.abs(round2(invoice.totals.taxTotal) - sumTaxBreakdown) > 0.01) {
      arithmeticVerified = false;
      push('BR-CO-14', 'EN16931', 'error', 'BT-110', '/Invoice/TaxTotal/TaxAmount', {
        en: { msg: `Document VAT total (BT-110 = ${invoice.totals.taxTotal.toFixed(2)}) does not equal sum of VAT breakdowns (${sumTaxBreakdown.toFixed(2)}).`, hint: `Set BT-110 to ${sumTaxBreakdown.toFixed(2)}.` },
        de: { msg: `Gesamtsteuerbetrag (BT-110 = ${invoice.totals.taxTotal.toFixed(2)}) entspricht nicht der Summe der Steueraufschlüsselung (${sumTaxBreakdown.toFixed(2)}).`, hint: `Setzen Sie BT-110 auf ${sumTaxBreakdown.toFixed(2)}.` },
        fr: { msg: `La TVA totale (BT-110 = ${invoice.totals.taxTotal.toFixed(2)}) ne correspond pas à la somme des ventilations (${sumTaxBreakdown.toFixed(2)}).`, hint: `Corrigez BT-110 à ${sumTaxBreakdown.toFixed(2)}.` },
        zh: { msg: `发票总税额 (BT-110 = ${invoice.totals.taxTotal.toFixed(2)}) 与各税率明细之和 (${sumTaxBreakdown.toFixed(2)}) 不一致。`, hint: `请将 BT-110 修正为 ${sumTaxBreakdown.toFixed(2)}。` },
      });
    }

    checksPerformed++;
    if (Math.abs(sumTaxBasis - round2(invoice.totals.taxExclusiveTotal)) > 0.02) {
      arithmeticVerified = false;
      push('BR-CO-13-BASIS', 'EN16931', 'error', 'BT-116', '/Invoice/TaxTotal/TaxableAmount', {
        en: { msg: `Sum of taxable amounts (${sumTaxBasis.toFixed(2)}) does not equal tax exclusive total BT-109 (${invoice.totals.taxExclusiveTotal.toFixed(2)}).`, hint: 'Ensure every line item and document allowance/charge is reflected in VAT breakdown taxable amounts.' },
        de: { msg: `Summe der Steuerbemessungsgrundlagen (${sumTaxBasis.toFixed(2)}) stimmt nicht mit BT-109 (${invoice.totals.taxExclusiveTotal.toFixed(2)}) überein.`, hint: 'Prüfen Sie, ob alle Positionen und Zu-/Abschläge in den Steuerbasen enthalten sind.' },
        fr: { msg: `La somme des bases imposables (${sumTaxBasis.toFixed(2)}) diffère du total HT BT-109 (${invoice.totals.taxExclusiveTotal.toFixed(2)}).`, hint: 'Vérifiez la concordance entre lignes et bases de TVA.' },
        zh: { msg: `各税档计税基数之和 (${sumTaxBasis.toFixed(2)}) 与不含税总额 BT-109 (${invoice.totals.taxExclusiveTotal.toFixed(2)}) 不符。`, hint: '请确认所有明细行与整单折扣/附加费都已计入税率分组基数。' },
      });
    }
  }

  const expectedTaxInclusive = round2(invoice.totals.taxExclusiveTotal + invoice.totals.taxTotal);
  checksPerformed++;
  if (Math.abs(round2(invoice.totals.taxInclusiveTotal) - expectedTaxInclusive) > 0.01) {
    arithmeticVerified = false;
    push('BR-CO-15', 'EN16931', 'error', 'BT-112', '/Invoice/LegalMonetaryTotal/TaxInclusiveAmount', {
      en: { msg: `Tax inclusive total (BT-112 = ${invoice.totals.taxInclusiveTotal.toFixed(2)}) must equal BT-109 + BT-110 (${expectedTaxInclusive.toFixed(2)}).`, hint: `Set BT-112 to ${expectedTaxInclusive.toFixed(2)}.` },
      de: { msg: `Gesamtbetrag mit USt (BT-112 = ${invoice.totals.taxInclusiveTotal.toFixed(2)}) muss BT-109 + BT-110 (${expectedTaxInclusive.toFixed(2)}) entsprechen.`, hint: `Setzen Sie BT-112 auf ${expectedTaxInclusive.toFixed(2)}.` },
      fr: { msg: `Le total TTC (BT-112 = ${invoice.totals.taxInclusiveTotal.toFixed(2)}) doit égaler BT-109 + BT-110 (${expectedTaxInclusive.toFixed(2)}).`, hint: `Corrigez BT-112 à ${expectedTaxInclusive.toFixed(2)}.` },
      zh: { msg: `含税总额 (BT-112 = ${invoice.totals.taxInclusiveTotal.toFixed(2)}) 应等于 BT-109 + BT-110 (${expectedTaxInclusive.toFixed(2)})。`, hint: `请将 BT-112 修正为 ${expectedTaxInclusive.toFixed(2)}。` },
    });
  }

  const expectedPayable = round2(
    invoice.totals.taxInclusiveTotal - invoice.totals.prepaidAmount + invoice.totals.roundingAmount,
  );
  checksPerformed++;
  if (Math.abs(round2(invoice.totals.duePayableAmount) - expectedPayable) > 0.01) {
    arithmeticVerified = false;
    push('BR-CO-16', 'EN16931', 'error', 'BT-115', '/Invoice/LegalMonetaryTotal/PayableAmount', {
      en: { msg: `Amount due for payment (BT-115 = ${invoice.totals.duePayableAmount.toFixed(2)}) must equal BT-112 - BT-113 + BT-114 (${expectedPayable.toFixed(2)}).`, hint: `Set BT-115 to ${expectedPayable.toFixed(2)}.` },
      de: { msg: `Zahlbetrag (BT-115 = ${invoice.totals.duePayableAmount.toFixed(2)}) muss BT-112 - BT-113 + BT-114 (${expectedPayable.toFixed(2)}) entsprechen.`, hint: `Setzen Sie BT-115 auf ${expectedPayable.toFixed(2)}.` },
      fr: { msg: `Le net à payer (BT-115 = ${invoice.totals.duePayableAmount.toFixed(2)}) doit égaler BT-112 - BT-113 + BT-114 (${expectedPayable.toFixed(2)}).`, hint: `Corrigez BT-115 à ${expectedPayable.toFixed(2)}.` },
      zh: { msg: `应付金额 (BT-115 = ${invoice.totals.duePayableAmount.toFixed(2)}) 应等于 BT-112 − BT-113 + BT-114 (${expectedPayable.toFixed(2)})。`, hint: `请将 BT-115 修正为 ${expectedPayable.toFixed(2)}。` },
    });
  }

  // --- German XRechnung Specific Business Rules (BR-DE) ---
  const isXRechnung =
    invoice.detectedFormat === 'xrechnung-ubl' || invoice.detectedFormat === 'xrechnung-cii';
  if (isXRechnung) {
    checksPerformed++;
    if (!invoice.buyerReference?.trim()) {
      push('BR-DE-15', 'BR-DE', 'error', 'BT-10', '/Invoice/BuyerReference', {
        en: { msg: 'XRechnung requires a Buyer Reference / Leitweg-ID (BT-10).', hint: 'Populate BuyerReference (BT-10) with the Leitweg-ID (for B2G) or buyer routing reference (for B2B).' },
        de: { msg: 'XRechnung erfordert zwingend eine Käuferreferenz / Leitweg-ID (BT-10).', hint: 'Füllen Sie BT-10 (BuyerReference) mit der Leitweg-ID (B2G) oder Käuferreferenz (B2B).' },
        fr: { msg: 'XRechnung exige obligatoirement une référence acheteur / Leitweg-ID (BT-10).', hint: 'Renseignez BT-10 (BuyerReference).' },
        zh: { msg: '德国 XRechnung 强制要求填写买方参考号 / Leitweg-ID (BT-10)。', hint: '请在 BT-10 中填入政府机构的 Leitweg-ID 或 B2B 买方路由编号。' },
      });
    } else if (invoice.buyerReference.includes('-') && /^\d/.test(invoice.buyerReference)) {
      checksPerformed++;
      if (!isValidLeitwegId(invoice.buyerReference)) {
        push('BR-DE-15-FORMAT', 'BR-DE', 'warning', 'BT-10', '/Invoice/BuyerReference', {
          en: { msg: `BuyerReference "${invoice.buyerReference}" looks like a Leitweg-ID but does not match the standard pattern (<2-12 digits>[-<fine>]-<2 check digits>).`, hint: 'Double-check the Leitweg-ID against the public authority specification.' },
          de: { msg: `Käuferreferenz "${invoice.buyerReference}" ähnelt einer Leitweg-ID, weicht aber vom Standardmuster ab.`, hint: 'Prüfen Sie Grob-, Feinadressierung und 2-stellige Prüfziffer.' },
          fr: { msg: `La référence "${invoice.buyerReference}" ne suit pas le format standard Leitweg-ID.`, hint: 'Vérifiez le format officiel Leitweg-ID allemand.' },
          zh: { msg: `买方参考号 "${invoice.buyerReference}" 疑似 Leitweg-ID，但不符合标准分段格式。`, hint: '请核对粗地址段、细地址段及末尾 2 位校验码。' },
        });
      }
    }

    checksPerformed++;
    if (!invoice.paymentMeans?.typeCode) {
      push('BR-DE-1', 'BR-DE', 'error', 'BG-16', '/Invoice/PaymentMeans', {
        en: { msg: 'XRechnung requires payment instructions (BG-16 PaymentMeans).', hint: 'Add PaymentMeans with code 58 (SEPA) or 30 (Credit Transfer) and payee IBAN.' },
        de: { msg: 'XRechnung erfordert zwingend Zahlungsanweisungen (BG-16).', hint: 'Ergänzen Sie PaymentMeans (z. B. Code 58 SEPA mit IBAN).' },
        fr: { msg: 'XRechnung impose les instructions de paiement (BG-16).', hint: 'Ajoutez PaymentMeans (ex. code 58 SEPA + IBAN).' },
        zh: { msg: 'XRechnung 强制要求提供付款方式说明 (BG-16)。', hint: '请补充付款方式代码（如 58 SEPA 转账）及收款 IBAN。' },
      });
    }

    checksPerformed++;
    const c = invoice.seller?.contact;
    if (!c?.name?.trim() || !c?.phone?.trim() || !c?.email?.trim()) {
      push('BR-DE-2', 'BR-DE', 'error', 'BG-6', '/Invoice/AccountingSupplierParty/Contact', {
        en: { msg: 'XRechnung requires complete Seller Contact details: name (BT-41), phone (BT-42), and email (BT-43).', hint: 'Fill seller.contact.name, seller.contact.phone, and seller.contact.email.' },
        de: { msg: 'XRechnung erfordert vollständige Verkäufer-Kontaktdaten: Name (BT-41), Telefon (BT-42) und E-Mail (BT-43).', hint: 'Ergänzen Sie Name, Telefonnummer und E-Mail des Ansprechpartners.' },
        fr: { msg: 'XRechnung impose le contact complet du vendeur : nom (BT-41), téléphone (BT-42), e-mail (BT-43).', hint: 'Renseignez nom, téléphone et e-mail dans le bloc contact vendeur.' },
        zh: { msg: 'XRechnung 强制要求完整的卖方联系人信息：姓名 (BT-41)、电话 (BT-42) 和邮箱 (BT-43)。', hint: '请补全 seller.contact 下的 name、phone 和 email。' },
      });
    }

    checksPerformed++;
    if (!invoice.dueDate && !invoice.paymentMeans?.paymentTerms) {
      push('BR-CO-25', 'BR-DE', 'error', 'BT-9/BT-20', '/Invoice/DueDate', {
        en: { msg: 'When payable amount > 0, either Payment Due Date (BT-9) or Payment Terms (BT-20) must be provided.', hint: 'Add dueDate (YYYY-MM-DD) or paymentTerms.' },
        de: { msg: 'Bei positivem Zahlbetrag muss entweder Fälligkeitsdatum (BT-9) oder Zahlungsbedingungen (BT-20) angegeben sein.', hint: 'Ergänzen Sie BT-9 oder BT-20.' },
        fr: { msg: 'Une date d’échéance (BT-9) ou des conditions de paiement (BT-20) sont obligatoires.', hint: 'Renseignez BT-9 ou BT-20.' },
        zh: { msg: '应付金额大于 0 时，必须至少提供到期日 (BT-9) 或付款条款 (BT-20) 之一。', hint: '请补充 dueDate 或 paymentTerms。' },
      });
    }
  }

  // --- Peppol BIS Billing 3.0 Rules ---
  if (invoice.detectedFormat === 'peppol-bis-3') {
    checksPerformed++;
    if (!invoice.seller?.electronicAddress) {
      push('PEPPOL-EN16931-R020', 'PEPPOL', 'error', 'BT-34', '/Invoice/AccountingSupplierParty/EndpointID', {
        en: { msg: 'Peppol BIS 3.0 requires Seller Electronic Address (BT-34 EndpointID).', hint: 'Provide seller electronic address with EAS schemeID (e.g. 0204, 0088, EM).' },
        de: { msg: 'Peppol BIS 3.0 erfordert die elektronische Adresse des Verkäufers (BT-34).', hint: 'Ergänzen Sie EndpointID und schemeID für den Verkäufer.' },
        fr: { msg: 'Peppol BIS 3.0 exige l’adresse électronique du vendeur (BT-34 EndpointID).', hint: 'Renseignez EndpointID + schemeID côté vendeur.' },
        zh: { msg: 'Peppol BIS 3.0 强制要求填写卖方电子地址 (BT-34 EndpointID)。', hint: '请补充卖方 EndpointID 及其 EAS schemeID（如 EM、0088、0208）。' },
      });
    }
    checksPerformed++;
    if (!invoice.buyer?.electronicAddress) {
      push('PEPPOL-EN16931-R010', 'PEPPOL', 'error', 'BT-49', '/Invoice/AccountingCustomerParty/EndpointID', {
        en: { msg: 'Peppol BIS 3.0 requires Buyer Electronic Address (BT-49 EndpointID).', hint: 'Provide buyer electronic address with EAS schemeID.' },
        de: { msg: 'Peppol BIS 3.0 erfordert die elektronische Adresse des Käufers (BT-49).', hint: 'Ergänzen Sie EndpointID und schemeID für den Käufer.' },
        fr: { msg: 'Peppol BIS 3.0 exige l’adresse électronique de l’acheteur (BT-49 EndpointID).', hint: 'Renseignez EndpointID + schemeID côté acheteur.' },
        zh: { msg: 'Peppol BIS 3.0 强制要求填写买方电子地址 (BT-49 EndpointID)。', hint: '请补充买方 EndpointID 及其 EAS schemeID。' },
      });
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  return {
    valid: errorCount === 0,
    detectedFormat: invoice.detectedFormat,
    syntax: invoice.syntax,
    errorCount,
    warningCount,
    checksPerformed,
    arithmeticVerified,
    issues,
  };
}
