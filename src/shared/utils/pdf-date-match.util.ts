import { DateParts, formatIsoDate } from "./api-date.util";

/**
 * Extração de datas a partir do título / slug de um folheto.
 *
 * Os títulos publicados pela paróquia não seguem um padrão único, por exemplo:
 *   "Folheto 4º Domingo do Advento 201226"        -> 20/12/26
 *   "Folheto 32º Domingo do Tempo Comum 81126"   -> 8/11/26
 *   "Folheto 2º Domingo do Advento 06/12/26"     -> 06/12/26
 *   "Folheto Sagrada Familia 2712"               -> 27/12 (sem ano)
 *   "Folheto Natal do Senhor 24 e 25 dez"        -> 24/12 e 25/12
 *
 * Em vez de comparar por "proximidade" de dígitos (o que fazia, por exemplo,
 * 251226 casar com 201226), cada texto é convertido em um conjunto de datas
 * reais e o folheto só é escolhido quando a data procurada pertence a esse
 * conjunto.
 */

const MONTHS: Record<string, number> = {
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6,
  jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12
};

const MONTH_PATTERN =
  "(jan(?:eiro)?|fev(?:ereiro)?|mar(?:co)?|abr(?:il)?|mai(?:o)?|jun(?:ho)?|jul(?:ho)?|ago(?:sto)?|set(?:embro)?|out(?:ubro)?|nov(?:embro)?|dez(?:embro)?)";

/** Solenidades de data fixa, usadas apenas quando o texto não traz nenhuma data. */
const FIXED_FEASTS: Array<{ pattern: RegExp, dates: Array<[number, number]> }> = [
  { pattern: /\bnatal\b/, dates: [[12, 25]] },
  { pattern: /\bmae de deus\b/, dates: [[1, 1]] },
  { pattern: /\bimaculada conceicao\b/, dates: [[12, 8]] },
  { pattern: /\b(?:nossa senhora )?aparecida\b/, dates: [[10, 12]] },
  { pattern: /\bfieis defuntos\b/, dates: [[11, 2]] }
];

const MAX_RANGE_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeBookletText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[º°ª]/g, "o")
    .toLowerCase();
}

function toUtc(date: DateParts): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

export function daysBetween(left: DateParts, right: DateParts): number {
  return Math.round((toUtc(right) - toUtc(left)) / DAY_MS);
}

function isRealDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function expandYear(rawYear: string | undefined): number | null {
  if (!rawYear) {
    return null;
  }

  const year = Number(rawYear);
  return rawYear.length <= 2 ? 2000 + year : year;
}

/**
 * Monta uma data válida. Sem ano, usa o ano (ref-1, ref, ref+1) que deixa a
 * data mais próxima da referência. Datas fora de ref±1 ano são descartadas.
 */
function buildDate(day: number, month: number, year: number | null, reference: DateParts): DateParts | null {
  if (year !== null) {
    if (Math.abs(year - reference.year) > 1 || !isRealDate(year, month, day)) {
      return null;
    }

    return { year, month, day };
  }

  let best: DateParts | null = null;

  for (const candidateYear of [reference.year, reference.year - 1, reference.year + 1]) {
    if (!isRealDate(candidateYear, month, day)) {
      continue;
    }

    const candidate = { year: candidateYear, month, day };

    if (!best || Math.abs(daysBetween(reference, candidate)) < Math.abs(daysBetween(reference, best))) {
      best = candidate;
    }
  }

  return best;
}

function expandRange(start: DateParts, end: DateParts): DateParts[] {
  const span = daysBetween(start, end);

  if (span < 0 || span > MAX_RANGE_DAYS) {
    return [start, end];
  }

  const dates: DateParts[] = [];

  for (let offset = 0; offset <= span; offset += 1) {
    const current = new Date(toUtc(start) + offset * DAY_MS);
    dates.push({ year: current.getUTCFullYear(), month: current.getUTCMonth() + 1, day: current.getUTCDate() });
  }

  return dates;
}

/**
 * Interpreta um bloco só de dígitos (ex.: 201226, 81126, 2712). Quando há
 * mais de uma leitura válida, fica com a mais próxima da referência.
 */
function parseCompactToken(token: string, reference: DateParts): DateParts | null {
  const layouts: Array<[number, number, number | null]> = [];
  const digits = (start: number, end?: number) => Number(token.slice(start, end));

  switch (token.length) {
    case 8:
      layouts.push([digits(0, 2), digits(2, 4), digits(4)]);
      break;
    case 7:
      layouts.push([digits(0, 1), digits(1, 3), digits(3)]);
      layouts.push([digits(0, 2), digits(2, 3), digits(3)]);
      break;
    case 6:
      layouts.push([digits(0, 2), digits(2, 4), 2000 + digits(4)]);
      layouts.push([digits(0, 1), digits(1, 2), digits(2)]);
      break;
    case 5:
      layouts.push([digits(0, 1), digits(1, 3), 2000 + digits(3)]);
      layouts.push([digits(0, 2), digits(2, 3), 2000 + digits(3)]);
      break;
    case 4:
      if (Math.abs(Number(token) - reference.year) <= 1) {
        return null; // É um ano, não uma data.
      }

      layouts.push([digits(0, 2), digits(2, 4), null]);
      layouts.push([digits(0, 1), digits(1, 2), 2000 + digits(2)]);
      break;
    case 3:
      layouts.push([digits(0, 1), digits(1, 3), null]);
      layouts.push([digits(0, 2), digits(2, 3), null]);
      break;
    default:
      return null;
  }

  let best: DateParts | null = null;

  for (const [day, month, year] of layouts) {
    const candidate = buildDate(day, month, year, reference);

    if (candidate && (!best || Math.abs(daysBetween(reference, candidate)) < Math.abs(daysBetween(reference, best)))) {
      best = candidate;
    }
  }

  return best;
}

/**
 * Extrai todas as datas reconhecíveis de um texto (título, slug ou URL).
 * `reference` é usada para inferir o ano e desfazer ambiguidades: de
 * preferência a data de publicação do folheto, ou a data de hoje.
 */
export function extractBookletDates(rawText: string, reference: DateParts): DateParts[] {
  const found = new Map<string, DateParts>();
  const add = (dates: Array<DateParts | null>) => {
    for (const date of dates) {
      if (date) {
        found.set(formatIsoDate(date), date);
      }
    }
  };

  // Slugs usam "-" entre palavras; mantemos os dígitos agrupados por separadores de data.
  let text = normalizeBookletText(rawText).replace(/https?:\/\/[^/\s]+/g, " ");

  // 1) Datas com separador: 06/12/26, 6.12.2026, 06-12-26, 24/12 (opcionalmente em intervalo "29/03 a 05/04").
  const separated = /(?<!\d[/.\-]?)(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{4}|\d{2}))?(?![/.\-]?\d)/g;
  const separatedDates: Array<{ date: DateParts, start: number, end: number }> = [];

  for (const match of text.matchAll(separated)) {
    const date = buildDate(Number(match[1]), Number(match[2]), expandYear(match[3]), reference);

    if (date) {
      separatedDates.push({ date, start: match.index!, end: match.index! + match[0].length });
    }
  }

  for (let index = 0; index < separatedDates.length; index += 1) {
    const current = separatedDates[index];
    const next = separatedDates[index + 1];
    const between = next ? text.slice(current.end, next.start) : "";

    if (next && /^[\s\-]*(?:a|ate)[\s\-]*$/.test(between)) {
      add(expandRange(current.date, next.date));
      index += 1;
      continue;
    }

    add([current.date]);
  }

  // Remove o que já foi interpretado para não reaproveitar os mesmos dígitos.
  text = text.replace(separated, " ");

  // 2) Datas por extenso: "25 de dezembro", "24 e 25 dez", "24 a 26 de dez de 2026".
  const wordsText = text.replace(/[-_/]+/g, " ");
  const textual = new RegExp(
    `(?<!\\d)(\\d{1,2})((?:\\s*(?:,|e|a|ate)\\s*\\d{1,2})*)\\s*(?:de\\s+)?${MONTH_PATTERN}\\b(?:\\s*(?:de\\s+)?(\\d{4}))?`,
    "g"
  );

  for (const match of wordsText.matchAll(textual)) {
    const month = MONTHS[match[3].slice(0, 3)];
    const year = expandYear(match[4]);
    const days = [Number(match[1]), ...(match[2].match(/\d{1,2}/g) ?? []).map(Number)];
    const isRange = /\b(?:a|ate)\b/.test(match[2]) && days.length === 2;
    const dates = days.map((day) => buildDate(day, month, year, reference));

    if (isRange && dates[0] && dates[1]) {
      add(expandRange(dates[0], dates[1]));
    } else {
      add(dates);
    }
  }

  const withoutTextual = wordsText.replace(textual, " ");

  // 3) Blocos compactos só de dígitos: 201226, 81126, 2712.
  for (const match of withoutTextual.matchAll(/(?<![\d])(\d{3,8})(?![\d])/g)) {
    add([parseCompactToken(match[1], reference)]);
  }

  // 4) Solenidades de data fixa quando nada foi encontrado (ex.: "Natal do Senhor").
  if (!found.size) {
    for (const feast of FIXED_FEASTS) {
      if (feast.pattern.test(withoutTextual)) {
        add(feast.dates.map(([month, day]) => buildDate(day, month, null, reference)));
      }
    }
  }

  return [...found.values()].sort((left, right) => toUtc(left) - toUtc(right));
}

export function containsDate(dates: DateParts[], target: DateParts): boolean {
  const targetIso = formatIsoDate(target);
  return dates.some((date) => formatIsoDate(date) === targetIso);
}
