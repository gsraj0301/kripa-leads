export interface CodeFact {
  value: number;
  quote: string;
  sourceUrl: string;
}

export interface CodeTextFact {
  value: string;
  quote: string;
  sourceUrl: string;
}

export interface CodeFacts {
  founded: CodeFact | null;
  team: CodeFact | null;
  offices: CodeFact | null;
  legalForm: CodeTextFact | null;
  gstin: CodeTextFact | null;
  cin: CodeTextFact | null;
  udyam: CodeTextFact | null;
}

export interface CodeFactPage {
  url: string;
  text: string;
}

const MAX_QUOTE = 160;
const CONTEXT = 30;

const COPYRIGHT_CTX = /©|copyright|&copy;/i;
const CORPORATE_CTX = /headquarters|group company|corporate headquarters|multinational|conglomerate/i;
const TESTIMONIAL_CTX = /testimonial|client says|customer says|review/i;
const SALES_CTX = /\bsales?\b|\bsold\b|unit sales|lakh|units? of /i;
const TENURE_REJECT_CTX = /warranty|guarantee|shelf life|product life|payment terms?|loan tenure/i;

function normalizeYear(value: number, nowYear: number): number | null {
  return value >= 1800 && value <= nowYear ? value : null;
}

function cleanQuote(text: string, start: number, end: number): string {
  const raw = text.slice(start, end).replace(/\s+/g, " ").trim();
  return raw.slice(0, MAX_QUOTE);
}

function contextOf(text: string, index: number): string {
  const start = Math.max(0, index - CONTEXT);
  const end = Math.min(text.length, index + CONTEXT);
  return text.slice(start, end);
}

function rejected(context: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(context));
}

function findFirst(
  text: string,
  sourceUrl: string,
  patterns: RegExp[],
  validate: (value: number) => number | null,
  rejectPatterns: RegExp[] = [],
): CodeFact | null {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const rawValue = match[1];
    if (rawValue === undefined) continue;
    const value = Number(rawValue);
    if (!Number.isFinite(value)) continue;
    const validated = validate(value);
    if (validated === null) continue;
      if (rejected(contextOf(text, match.index), rejectPatterns)) continue;
    return {
      value: validated,
      quote: cleanQuote(text, match.index, match.index + match[0].length),
      sourceUrl,
    };
  }
  return null;
}

function findTextFact(
  text: string,
  sourceUrl: string,
  pattern: RegExp,
  transform: (matched: string) => string = (matched) => matched,
  rejectPatterns: RegExp[] = [],
): CodeTextFact | null {
  const match = pattern.exec(text);
  if (!match) return null;
  if (rejected(contextOf(text, match.index), rejectPatterns)) return null;
  const value = transform(match[0].trim());
  if (!value) return null;
  return {
    value,
    quote: cleanQuote(text, match.index, match.index + match[0].length),
    sourceUrl,
  };
}

const FOUNDING_PATTERNS = [
  /\b(?:founded|established|est\.?|since|incorporated|inc\.|started|incepted|began)\s*(?:in|on|:)?\s*(\d{4})\b/i,
  /\b(?:year of incorporation|incorporation year|established in|est in|established on)\s*[:\-]?\s*(\d{4})\b/i,
  /\b(?:journey|story|legacy|operations?)\s+(?:began|started|commenced)\s+(?:in|on)?\s*(\d{4})\b/i,
];

const TENURE_YEAR_PATTERNS = [
  /\b(\d{1,2})\s*\+\s*(?:years?|yrs?)\b/i,
  /\b(?:over|more than|nearly|about|almost)\s+(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i,
];

const TEAM_PATTERNS = [
  /\b(?:team|staff|workforce|headcount|people)\s*(?:of|size of|_strength|totalling|totaling|:)\s*(\d{1,6})\b/i,
  /\b(?:over|more than|above|at least)\s*(\d{1,6})\s+(?:employees?|staff|people|members?|team members?)\b/i,
  /\b(\d{1,6})\s*(?:\+)?\s*(?:employees?|staff|people|team members?|members?|headcount|workforce)\b/i,
];

const OFFICE_PATTERNS = [
  /\b(\d{1,5})\s*(?:\+)?\s*(?:offices?|locations?|branches?|outlets?|stores?|showrooms?|depots?|warehouses?|facilities|plants?|clinics?|hospitals?|schools?|colleges?|campuses?)\b/i,
  /\b(?:offices?|locations?|branches?|outlets?|stores?|showrooms?)\s*(?:in|across|near|throughout)\s*(\d{1,4})\s+(?:cities|states|countries|districts)\b/i,
];

const LEGAL_FORM_PATTERNS: Array<{ pattern: RegExp; value: string }> = [
  { pattern: /\b(?:private\s+limited|pvt\.?\s*ltd\.?|pvt\s+limited)\b/i, value: "Private Limited" },
  { pattern: /\b(?:limited\s+liability\s+partnership|llp)\b/i, value: "LLP" },
  { pattern: /\b(?:sole\s+proprietor|proprietorship|proprietor)\b/i, value: "Proprietorship" },
  { pattern: /\b(?:partnership\s+firm|partnership)\b/i, value: "Partnership" },
];

const GSTIN_PATTERN = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/i;
const CIN_PATTERN = /\b[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b/i;
const UDYAM_PATTERN = /\bUDYAM-[A-Z]{2}-\d{2}-\d{7}\b/i;

function findTenureYears(
  text: string,
  sourceUrl: string,
  nowYear: number,
): CodeFact | null {
  for (const pattern of TENURE_YEAR_PATTERNS) {
    const match = pattern.exec(text);
    if (!match) continue;
    const years = Number(match[1]);
    if (!Number.isFinite(years) || years < 1 || years > 100) continue;
    if (rejected(contextOf(text, match.index), [TENURE_REJECT_CTX])) continue;
    const founded = nowYear - years;
    if (founded < 1800) continue;
    return {
      value: founded,
      quote: cleanQuote(text, match.index, match.index + match[0].length),
      sourceUrl,
    };
  }
  return null;
}

function findLegalForm(text: string, sourceUrl: string): CodeTextFact | null {
  for (const { pattern, value } of LEGAL_FORM_PATTERNS) {
    const fact = findTextFact(text, sourceUrl, pattern, () => value);
    if (fact) return fact;
  }
  return null;
}

export function extractCodeFacts(pages: CodeFactPage[], nowYear = new Date().getUTCFullYear()): CodeFacts {
  let founded: CodeFact | null = null;
  let team: CodeFact | null = null;
  let offices: CodeFact | null = null;
  let legalForm: CodeTextFact | null = null;
  let gstin: CodeTextFact | null = null;
  let cin: CodeTextFact | null = null;
  let udyam: CodeTextFact | null = null;

  for (const page of pages) {
    const text = page.text ?? "";
    if (!text.trim()) continue;
    if (!founded) {
      founded = findFirst(text, page.url, FOUNDING_PATTERNS, (value) => normalizeYear(value, nowYear), [
        CORPORATE_CTX,
        TESTIMONIAL_CTX,
        COPYRIGHT_CTX,
      ]);
      if (!founded) founded = findTenureYears(text, page.url, nowYear);
    }
    if (!team) {
      team = findFirst(text, page.url, TEAM_PATTERNS, (value) =>
        value >= 1 && value <= 1_000_000 ? value : null,
      );
    }
    if (!offices) {
      offices = findFirst(text, page.url, OFFICE_PATTERNS, (value) =>
        value >= 1 && value <= 100_000 ? value : null,
        [SALES_CTX],
      );
    }
    if (!legalForm) legalForm = findLegalForm(text, page.url);
    if (!gstin) {
      gstin = findTextFact(text, page.url, GSTIN_PATTERN, (matched) => matched.toUpperCase());
    }
    if (!cin) {
      cin = findTextFact(text, page.url, CIN_PATTERN, (matched) => matched.toUpperCase());
    }
    if (!udyam) {
      udyam = findTextFact(text, page.url, UDYAM_PATTERN, (matched) => matched.toUpperCase());
    }
    if (founded && team && offices && legalForm && gstin && cin && udyam) break;
  }

  return { founded, team, offices, legalForm, gstin, cin, udyam };
}
