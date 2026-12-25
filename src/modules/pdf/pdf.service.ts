import { Missallete } from "../../shared/models/base.model";
import {
  addDays,
  API_TIMEZONE,
  DateParts,
  formatIsoDate,
  getApiTodayDateParts,
  getDatePartsInTimeZone,
  getWeekday
} from "../../shared/utils/api-date.util";
import {
  containsDate,
  daysBetween,
  extractBookletDates,
  normalizeBookletText
} from "../../shared/utils/pdf-date-match.util";

export type FolhetoListingEntry = {
  url: string,
  title: string,
  /** Mês de publicação, inferido do caminho wp-content/uploads/AAAA/MM das imagens do card. */
  publishedAround: DateParts | null,
  dates: DateParts[]
}

type CachedListing = {
  expiresAt: number,
  promise: Promise<FolhetoListingEntry[] | null>
}

export class PdfService {
  private static readonly CATEGORY_URL = "https://paroquiasaojosebp.com/categorias/folheto-liturgico/";
  private static readonly REQUEST_TIMEOUT_MS = 12000;
  private static readonly LISTING_CACHE_MS = 5 * 60 * 1000;
  /**
   * Folheto de domingo sem data legível só é aceito se publicado (mês do upload,
   * aproximado para o dia 15) até esta distância do domingo procurado.
   */
  private static readonly UNDATED_SUNDAY_MAX_DAYS = 25;

  private static listingCache: CachedListing | null = null;

  public async getToday(): Promise<Missallete | null> {
    return this.getByDateParts(getApiTodayDateParts());
  }

  public async getNextSunday(): Promise<Missallete | null> {
    const today = getApiTodayDateParts();
    const daysUntilSunday = (7 - getWeekday(today)) % 7;
    return this.getByDateParts(addDays(today, daysUntilSunday));
  }

  public async getByDate(date: Date): Promise<Missallete | null> {
    return this.getByDateParts(getDatePartsInTimeZone(new Date(date), API_TIMEZONE));
  }

  /**
   * Procura na lista da paróquia o folheto da data informada. Serve tanto para
   * domingos quanto para solenidades em dias de semana (Natal, etc.).
   */
  public async getByDateParts(date: DateParts): Promise<Missallete | null> {
    const entries = await this.getListingEntries();

    if (!entries?.length) {
      return null;
    }

    const entry = this.findEntryForDate(entries, date)
      ?? (this.isSunday(date) ? this.findUndatedSundayEntry(entries, date) : null);

    if (!entry) {
      return null;
    }

    const postHtml = await this.fetchHtml(entry.url, PdfService.CATEGORY_URL);
    const pdfUrl = postHtml ? this.extractFirstPdfUrl(postHtml, entry.url) : null;

    if (!pdfUrl) {
      return null;
    }

    return {
      type: "pdf",
      date: formatIsoDate(date),
      content: pdfUrl,
      title: this.cleanTitle(entry.title)
    };
  }

  /**
   * Entre os folhetos cujo título/slug contém a data procurada, prefere o mais
   * específico (menos datas) e, em empate, o mais recente da lista.
   */
  public findEntryForDate(entries: FolhetoListingEntry[], date: DateParts): FolhetoListingEntry | null {
    let best: FolhetoListingEntry | null = null;

    for (const entry of entries) {
      if (!containsDate(entry.dates, date)) {
        continue;
      }

      if (!best || entry.dates.length < best.dates.length) {
        best = entry;
      }
    }

    return best;
  }

  /**
   * Último recurso para domingos: um folheto "de domingo" cujo título não traz
   * nenhuma data legível, mas publicado perto daquele domingo. Folhetos com
   * outra data explícita nunca são usados, evitando mostrar o da semana errada.
   */
  private findUndatedSundayEntry(entries: FolhetoListingEntry[], date: DateParts): FolhetoListingEntry | null {
    if (!this.isDateWithinDaysFromToday(date, 2)) {
      return null;
    }

    return entries.find((entry) => {
      if (entry.dates.length || !/\bdomingo\b/.test(normalizeBookletText(`${entry.title} ${entry.url}`))) {
        return false;
      }

      if (!entry.publishedAround) {
        return false;
      }

      return Math.abs(daysBetween(entry.publishedAround, date)) <= PdfService.UNDATED_SUNDAY_MAX_DAYS;
    }) ?? null;
  }

  private async getListingEntries(): Promise<FolhetoListingEntry[] | null> {
    const now = Date.now();
    const cached = PdfService.listingCache;

    if (cached && cached.expiresAt > now) {
      return cached.promise;
    }

    const promise = this.fetchHtml(PdfService.CATEGORY_URL, PdfService.CATEGORY_URL)
      .then((html) => (html ? this.parseListingEntries(html, PdfService.CATEGORY_URL) : null));

    PdfService.listingCache = { expiresAt: now + PdfService.LISTING_CACHE_MS, promise };

    const entries = await promise;

    if (!entries?.length) {
      // Não guarda falhas em cache: a próxima chamada tenta de novo.
      PdfService.listingCache = null;
    }

    return entries;
  }

  public parseListingEntries(html: string, baseUrl: string, reference: DateParts = getApiTodayDateParts()): FolhetoListingEntry[] {
    const entries: FolhetoListingEntry[] = [];
    const seenUrls = new Set<string>();

    const addEntry = (rawUrl: string, title: string, publishedAround: DateParts | null) => {
      if (!rawUrl || !/folheto/i.test(rawUrl)) {
        return;
      }

      const url = this.toAbsoluteUrl(rawUrl, baseUrl);

      if (seenUrls.has(url) || url.includes("/categorias/")) {
        return;
      }

      seenUrls.add(url);

      const slug = this.getSlug(url);
      const dateReference = publishedAround ?? reference;
      const dates = extractBookletDates(`${title} ${slug}`, dateReference);

      entries.push({ url, title: title || slug.replace(/-/g, " "), publishedAround, dates });
    };

    // Cada folheto da listagem é um <article> com data-href, título e imagem.
    for (const articleMatch of html.matchAll(/<article\b[\s\S]*?<\/article>/gi)) {
      const article = articleMatch[0];
      const href = /data-href=["']([^"']+)["']/i.exec(article)?.[1]
        ?? /<a\s[^>]*href=["']([^"']*folheto[^"']*)["']/i.exec(article)?.[1];

      if (!href) {
        continue;
      }

      addEntry(href, this.extractArticleTitle(article), this.extractUploadMonth(article));
    }

    // Fallbacks para mudanças de layout: data-href soltos e JSON-LD.
    for (const match of html.matchAll(/data-href=["']([^"']+)["']/gi)) {
      addEntry(match[1] ?? "", "", null);
    }

    for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(match[1] ?? "") as Record<string, unknown>;
        const graphs = Array.isArray(parsed["@graph"]) ? parsed["@graph"] : [parsed];

        for (const graph of graphs) {
          const items = (graph as { mainEntity?: { itemListElement?: Array<{ url?: string, name?: string }> } })
            ?.mainEntity?.itemListElement;

          for (const item of Array.isArray(items) ? items : []) {
            if (typeof item?.url === "string") {
              addEntry(item.url, typeof item.name === "string" ? item.name : "", null);
            }
          }
        }
      } catch {
        // Ignora blocos JSON-LD inválidos.
      }
    }

    return entries;
  }

  private extractArticleTitle(articleHtml: string): string {
    for (const match of articleHtml.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)) {
      const title = this.decodeEntities(this.stripTags(match[1] ?? ""));

      if (title && !/^leia mais$/i.test(title) && /folheto/i.test(title)) {
        return title;
      }
    }

    return "";
  }

  private extractUploadMonth(articleHtml: string): DateParts | null {
    const match = /wp-content\/uploads\/(\d{4})\/(\d{2})\//i.exec(articleHtml.replace(/\\\//g, "/"));

    if (!match) {
      return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);

    return month >= 1 && month <= 12 ? { year, month, day: 15 } : null;
  }

  private getSlug(url: string): string {
    try {
      return decodeURIComponent(new URL(url).pathname).replace(/^\/+|\/+$/g, "");
    } catch {
      return url;
    }
  }

  private cleanTitle(title: string): string {
    return title.replace(/^folheto\s+/i, "").trim();
  }

  private async fetchHtml(url: string, refererUrl: string): Promise<string | null> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      controller.abort();
    }, PdfService.REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8,en;q=0.7",
          "Cache-Control": "no-cache",
          Pragma: "no-cache",
          Referer: refererUrl,
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
        }
      });

      if (!response.ok) {
        this.logExternalFetchIssue("non-ok-status", url, response.status);
        return null;
      }

      const html = await response.text();

      if (this.looksLikeBlockedPage(html)) {
        this.logExternalFetchIssue("blocked-page", url, response.status);
        return null;
      }

      return html;
    } catch (_error) {
      this.logExternalFetchIssue("fetch-error", url);
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  private looksLikeBlockedPage(html: string): boolean {
    const blockedSignals = /access denied|forbidden|cloudflare|security check|attention required|verify you are human|captcha/i;

    if (!blockedSignals.test(html)) {
      return false;
    }

    // Some valid WordPress pages include "captcha" in scripts/settings.
    // Treat as blocked only when known content markers are missing.
    const hasExpectedContent = /wp-content|<article|class="entry|folheto|\.pdf|\d{2}[\.\/-]\d{2}[\.\/-]\d{4}/i.test(html);

    return !hasExpectedContent;
  }

  private logExternalFetchIssue(reason: string, url: string, status?: number): void {
    if (process.env.DEBUG_EXTERNAL_FETCH !== "true") {
      return;
    }

    const statusLabel = status ? ` status=${status}` : "";
    console.warn(`[PdfService] ${reason}${statusLabel} url=${url}`);
  }

  private extractFirstPdfUrl(html: string, baseUrl: string): string | null {
    const normalizedHtml = html.replace(/\\\//g, "/");
    const pdfAttributeMatchers = [
      /["']source["']\s*:\s*["']([^"']+\.pdf(?:\?[^"']*)?)["']/i,
      /href=["']([^"']+\.pdf(?:\?[^"']*)?)["']/i,
      /["'](https?:\/\/[^"'\s]+\.pdf(?:\?[^"'\s]*)?)["']/i
    ];

    for (const matcher of pdfAttributeMatchers) {
      const match = matcher.exec(normalizedHtml);

      if (match?.[1]) {
        return this.toAbsoluteUrl(match[1], baseUrl);
      }
    }

    return null;
  }

  private stripTags(value: string): string {
    return value
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  private decodeEntities(value: string): string {
    return value
      .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, "\"")
      .replace(/&#039;|&apos;/g, "'");
  }

  private decodeJsStringEscapes(value: string): string {
    return value
      .replace(/\\\//g, "/")
      .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\t/g, "\t")
      .replace(/\\\\/g, "\\");
  }

  private toAbsoluteUrl(url: string, baseUrl: string): string {
    return new URL(this.decodeJsStringEscapes(url), baseUrl).toString();
  }

  private isSunday(date: DateParts): boolean {
    return getWeekday(date) === 0;
  }

  private isDateWithinDaysFromToday(date: DateParts, maxDaysDistance: number): boolean {
    const dayDifference = daysBetween(getApiTodayDateParts(), date);
    return dayDifference >= 0 && dayDifference <= maxDaysDistance;
  }
}
