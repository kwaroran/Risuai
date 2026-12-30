import { MCPClientLike } from "./internalmcp";
import type { MCPTool, RPCToolCallContent } from "./mcplib";
import { fetchNative } from "../../globalApi.svelte";
import { alertInput } from "../../alert";
import localforage from "localforage";

// Reference (read 2026-12-30): https://www.searchapi.io/docs/google and
// https://www.searchapi.io/docs/google-images. GET https://www.searchapi.io/api/v1/search with
// `engine`, `q` and the filters below, `Authorization: Bearer <key>`. Web results are
// `organic_results[]` with `title`, `link`, `snippet`, `date` and `domain`; images are `images[]`
// with `title`, `original.{link,width,height}` and `source.{name,link}`. Google phased out `num`,
// so a page is always up to 10 results and the count is trimmed here. A search that found nothing
// answers HTTP 200 with `error: "Google didn't return any results."` and no `organic_results`;
// any other `error` on a 200 is a failure. The `hl` value is validated against a fixed list.

export const SEARCHAPI_URL = "https://www.searchapi.io/api/v1/search";
export const SEARCHAPI_TIMEOUT_MS = 30000;
export const SEARCHAPI_MAX_RESULTS = 10;
const SEARCHAPI_NO_RESULTS = "Google didn't return any results.";
const SEARCHAPI_HL = new Set(["af", "ak", "sq", "am", "ar", "hy", "az", "ban", "eu", "be", "bem", "bn", "bs", "br", "bg", "km", "ca", "ceb", "chr", "ny", "zh-cn", "zh-tw", "co", "hr", "cs", "da", "nl", "en", "eo", "et", "ee", "fo", "fil", "tl", "fi", "fr", "fy", "gaa", "gl", "ka", "de", "el", "gn", "gu", "ht", "ha", "haw", "iw", "hi", "hu", "is", "ig", "id", "ia", "ga", "it", "ja", "jw", "kn", "kk", "rw", "rn", "kg", "ko", "kri", "ku", "ckb", "ky", "lo", "la", "lv", "ln", "lt", "loz", "lg", "ach", "mk", "mg", "my", "ms", "ml", "mt", "mi", "mr", "mfe", "mo", "mn", "sr-me", "ne", "pcm", "nso", "no", "nn", "oc", "or", "om", "ps", "fa", "pl", "pt", "pt-br", "pt-pt", "pa", "qu", "ro", "rm", "nyn", "ru", "gd", "sr", "sr-latn", "sh", "st", "tn", "crs", "sn", "sd", "si", "sk", "sl", "so", "es", "es-419", "su", "sw", "sv", "tg", "ta", "tt", "te", "th", "ti", "to", "lua", "tum", "tr", "tk", "tw", "ug", "uk", "ur", "uz", "vi", "cy", "wo", "xh", "yi", "yo", "zu"]);
const SEARCHAPI_HL_ALIASES: Record<string, string> = { he: "iw", zh: "zh-cn", nb: "no", jv: "jw" };

type TimePeriod = "last_hour" | "last_day" | "last_week" | "last_month" | "last_year";
type SafeSearch = "active" | "off";

interface WebSearchArgs {
    query: string;
    num?: number;
    page?: number;
    timePeriod?: TimePeriod;
    site?: string;
    fileType?: string;
    language?: string;
    country?: string;
    safe?: SafeSearch;
}

interface ImageSearchArgs {
    query: string;
    num?: number;
    page?: number;
    imageSize?: "large" | "medium" | "icon";
    imageType?: "clipart" | "line_drawing" | "gif" | "face" | "photo";
    imageColor?: "black_and_white" | "color" | "transparent";
    safe?: SafeSearch;
}

interface SearchApiCredentials {
    apiKey: string;
}

export interface SearchApiWebResult {
    position: number;
    title: string;
    link: string;
    snippet: string;
    site?: string;
    date?: string;
}

export interface SearchApiImageResult {
    position: number;
    title: string;
    link: string;
    width?: number;
    height?: number;
    source?: string;
    sourceLink?: string;
}

/** Maps a language code to the `hl` value SearchApi accepts, or throws when there is none. */
export function resolveSearchApiLanguage(language?: string): string | undefined {
    const trimmed = language?.trim().toLowerCase().replace(/_/g, "-");
    if (!trimmed) {
        return undefined;
    }
    const aliased = SEARCHAPI_HL_ALIASES[trimmed] ?? trimmed;
    if (SEARCHAPI_HL.has(aliased)) {
        return aliased;
    }
    const base = aliased.split("-")[0];
    const baseAliased = SEARCHAPI_HL_ALIASES[base] ?? base;
    if (SEARCHAPI_HL.has(baseAliased)) {
        return baseAliased;
    }
    throw new Error(`Language "${language}" is not a Google interface language code. Use a code such as "en", "pt-br" or "zh-cn".`);
}

/** Lowercases a two-letter country code for `gl`, or throws when the value is not one. */
export function resolveSearchApiCountry(country?: string): string | undefined {
    const trimmed = country?.trim().toLowerCase();
    if (!trimmed) {
        return undefined;
    }
    if (!/^[a-z]{2}$/.test(trimmed)) {
        throw new Error(`Country "${country}" is not a two-letter country code such as "us" or "br".`);
    }
    return trimmed;
}

/** Clamps the requested count to what one Google page holds (1 to 10). */
export function resolveSearchApiCount(num?: number): number {
    if (typeof num !== "number" || !Number.isFinite(num)) {
        return SEARCHAPI_MAX_RESULTS;
    }
    return Math.min(SEARCHAPI_MAX_RESULTS, Math.max(1, Math.floor(num)));
}

function hostOf(link: string): string | undefined {
    try {
        return new URL(link).hostname.toLowerCase() || undefined;
    } catch {
        return undefined;
    }
}

function isGoogleRedirect(link: string): boolean {
    const host = hostOf(link);
    return !!host && (host === "google.com" || host.endsWith(".google.com"));
}

/**
 * The site a result belongs to. Many Google links, top results included, are `google.com/goto?url=`
 * redirects, so the `domain` field is used first and the link host only for other addresses.
 */
export function resolveResultSite(result: { link?: string; domain?: string }): string | undefined {
    if (typeof result.domain === "string" && result.domain.trim()) {
        return result.domain.trim().toLowerCase();
    }
    if (typeof result.link === "string" && !isGoogleRedirect(result.link)) {
        return hostOf(result.link);
    }
    return undefined;
}

function matchesSite(site: string | undefined, wanted: string): boolean {
    const host = wanted.trim().toLowerCase().replace(/^www\./, "");
    if (!site) {
        return false;
    }
    const own = site.replace(/^www\./, "");
    return own === host || own.endsWith(`.${host}`);
}

/** Turns `organic_results` into the rows the model reads: title, link, snippet, site and date only. */
export function parseSearchApiWebResults(data: any, count: number, site?: string): SearchApiWebResult[] {
    const rows = Array.isArray(data?.organic_results) ? data.organic_results : [];
    const results: SearchApiWebResult[] = [];
    for (const row of rows) {
        if (!row || typeof row.link !== "string" || !row.link.trim()) {
            continue;
        }
        const link = row.link.trim();
        const resultSite = resolveResultSite(row);
        if (site && !matchesSite(resultSite, site)) {
            continue;
        }
        const result: SearchApiWebResult = {
            position: typeof row.position === "number" ? row.position : results.length + 1,
            title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : link,
            link: link,
            snippet: typeof row.snippet === "string" ? row.snippet : "",
        };
        if (resultSite) {
            result.site = resultSite;
        }
        if (typeof row.date === "string" && row.date.trim()) {
            result.date = row.date.trim();
        }
        results.push(result);
        if (results.length >= count) {
            break;
        }
    }
    return results;
}

/** Turns `images[]` into rows with the original image address and its source page; thumbnails are left out. */
export function parseSearchApiImageResults(data: any, count: number): SearchApiImageResult[] {
    const rows = Array.isArray(data?.images) ? data.images : [];
    const results: SearchApiImageResult[] = [];
    for (const row of rows) {
        const link = typeof row?.original?.link === "string" ? row.original.link.trim() : "";
        if (!link || link.startsWith("data:")) {
            continue;
        }
        const result: SearchApiImageResult = {
            position: typeof row.position === "number" ? row.position : results.length + 1,
            title: typeof row.title === "string" && row.title.trim() ? row.title.trim() : link,
            link: link,
        };
        if (typeof row.original.width === "number") {
            result.width = row.original.width;
        }
        if (typeof row.original.height === "number") {
            result.height = row.original.height;
        }
        if (typeof row.source?.name === "string" && row.source.name.trim()) {
            result.source = row.source.name.trim();
        }
        if (typeof row.source?.link === "string" && row.source.link.trim() && !row.source.link.startsWith("data:")) {
            result.sourceLink = row.source.link.trim();
        }
        results.push(result);
        if (results.length >= count) {
            break;
        }
    }
    return results;
}

export class SearchApiKeyRejectedError extends Error {
    constructor() {
        super("SearchApi rejected the saved API key (HTTP 401). The key was forgotten: run the tool again to enter a new one.");
        this.name = "SearchApiKeyRejectedError";
    }
}

export class SearchApiClient extends MCPClientLike {
    private initialized: boolean = false;
    private API_KEY = "";
    private credentialsStorage = localforage.createInstance({
        name: 'searchapi-credentials',
        storeName: 'credentials'
    });

    constructor() {
        super("internal:searchapi");
        this.serverInfo.serverInfo.name = "SearchApi Client";
        this.serverInfo.serverInfo.version = "1.0.0";
        this.serverInfo.instructions = "Provides Google web search and Google Images search through the SearchApi REST API. Needs a SearchApi API key.";
    }

    async checkHandshake() {
        if (!this.initialized) {
            await this.initializeCredentials();
            this.initialized = true;
        }
        return this.serverInfo;
    }

    private async initializeCredentials(): Promise<void> {
        const storedCredentials = await this.credentialsStorage.getItem<SearchApiCredentials>('searchapi-creds');

        if (storedCredentials && storedCredentials.apiKey) {
            this.API_KEY = storedCredentials.apiKey;
            return;
        }

        const apiKey = await alertInput('Please enter your SearchApi API key (from https://www.searchapi.io/):');
        if (!apiKey || apiKey.trim() === '') {
            throw new Error('SearchApi API key is required');
        }

        const credentials: SearchApiCredentials = { apiKey: apiKey.trim() };
        await this.credentialsStorage.setItem('searchapi-creds', credentials);
        this.API_KEY = credentials.apiKey;
    }

    private async forgetCredentials(): Promise<void> {
        this.API_KEY = "";
        this.initialized = false;
        await this.credentialsStorage.removeItem('searchapi-creds');
    }

    async getToolList(): Promise<MCPTool[]> {
        return [
            {
                name: "searchapi_google_search",
                description: "Search the web with Google through SearchApi. Returns up to 10 web page results per page with titles, links, snippets, the site and the date when Google shows one.",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: { type: "string", description: "The search query to execute" },
                        num: { type: "integer", description: "Number of results to return from the page (1-10, default: 10)", minimum: 1, maximum: 10, default: 10 },
                        page: { type: "integer", description: "The page of results to return, counting from 1 (default: 1)", minimum: 1, default: 1 },
                        timePeriod: { type: "string", description: "Only results from this period", enum: ["last_hour", "last_day", "last_week", "last_month", "last_year"] },
                        site: { type: "string", description: "Restrict search to a specific site (e.g., 'reddit.com')" },
                        fileType: { type: "string", description: "Restrict search to a file type (e.g., 'pdf')" },
                        language: { type: "string", description: "Google interface language code for the results (e.g., 'en', 'pt-br', 'zh-cn')" },
                        country: { type: "string", description: "Two-letter country code for the search (e.g., 'us', 'br')" },
                        safe: { type: "string", description: "SafeSearch setting", enum: ["active", "off"], default: "active" },
                    },
                    required: ["query"],
                },
            },
            {
                name: "searchapi_google_search_images",
                description: "Search Google Images through SearchApi. Returns up to 10 images per page with the image address, its size and the page it comes from.",
                inputSchema: {
                    type: "object",
                    properties: {
                        query: { type: "string", description: "The image search query to execute" },
                        num: { type: "integer", description: "Number of images to return from the page (1-10, default: 10)", minimum: 1, maximum: 10, default: 10 },
                        page: { type: "integer", description: "The page of results to return, counting from 1 (default: 1)", minimum: 1, default: 1 },
                        imageSize: { type: "string", description: "Size of images to search for", enum: ["large", "medium", "icon"] },
                        imageType: { type: "string", description: "Type of images to search for", enum: ["clipart", "line_drawing", "gif", "face", "photo"] },
                        imageColor: { type: "string", description: "Color of images to search for", enum: ["black_and_white", "color", "transparent"] },
                        safe: { type: "string", description: "SafeSearch setting", enum: ["active", "off"], default: "active" },
                    },
                    required: ["query"],
                },
            },
        ];
    }

    async callTool(toolName: string, args: any): Promise<RPCToolCallContent[]> {
        try {
            switch (toolName) {
                case "searchapi_google_search":
                    return await this.performWebSearch(args);
                case "searchapi_google_search_images":
                    return await this.performImageSearch(args);
                default:
                    return [{ type: 'text', text: `Unknown tool: ${toolName}` }];
            }
        } catch (error: unknown) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            return [{ type: 'text', text: `Error: ${errorMessage}` }];
        }
    }

    /** Runs one search and returns the parsed JSON body; every failure becomes an Error that names what to fix. */
    private async request(params: Record<string, string>): Promise<any> {
        if (!this.API_KEY) {
            await this.initializeCredentials();
            this.initialized = true;
        }
        const url = `${SEARCHAPI_URL}?${new URLSearchParams(params).toString()}`;
        let response: Response;
        try {
            response = await fetchNative(url, {
                method: 'GET',
                headers: {
                    'Accept': 'application/json',
                    'Authorization': `Bearer ${this.API_KEY}`,
                },
                requestTimeoutMs: SEARCHAPI_TIMEOUT_MS,
            });
        } catch (error: unknown) {
            if (error instanceof Error && (error.name === 'AbortError' || /abort/i.test(error.message))) {
                throw new Error(`SearchApi did not answer within ${SEARCHAPI_TIMEOUT_MS / 1000} seconds.`);
            }
            const reason = error instanceof Error ? error.message : 'unknown error';
            throw new Error(`SearchApi request failed before an answer arrived: ${reason}`);
        }

        let data: any = null;
        let bodyText = '';
        try {
            bodyText = await response.text();
            data = bodyText ? JSON.parse(bodyText) : null;
        } catch {
            data = null;
        }
        const apiError = typeof data?.error === 'string' ? data.error : '';

        if (response.status === 401) {
            await this.forgetCredentials();
            throw new SearchApiKeyRejectedError();
        }
        if (response.status === 429) {
            throw new Error('SearchApi refused the request (HTTP 429): the rate limit or the plan quota was reached. Try again later or check the plan at https://www.searchapi.io/.');
        }
        if (!response.ok) {
            const detail = apiError ? apiError.slice(0, 200) : (response.statusText || 'no details');
            throw new Error(`SearchApi error (HTTP ${response.status}): ${detail}`);
        }
        if (data === null || typeof data !== 'object') {
            throw new Error('SearchApi answered with something other than JSON.');
        }
        if (apiError && apiError !== SEARCHAPI_NO_RESULTS) {
            throw new Error(`SearchApi error: ${apiError.slice(0, 200)}`);
        }
        return data;
    }

    private async performWebSearch(args: WebSearchArgs): Promise<RPCToolCallContent[]> {
        const { query, num, page = 1, timePeriod, site, fileType, language, country, safe = "active" } = args;

        if (!query || !query.trim()) {
            return [{ type: 'text', text: 'Search query cannot be empty.' }];
        }

        const count = resolveSearchApiCount(num);
        const operators: string[] = [];
        if (site && site.trim()) operators.push(`site:${site.trim()}`);
        if (fileType && fileType.trim()) operators.push(`filetype:${fileType.trim().replace(/^\./, '')}`);
        const params: Record<string, string> = {
            engine: 'google',
            q: [query.trim(), ...operators].join(' '),
            page: String(Math.max(1, Math.floor(page))),
            safe: safe === 'off' ? 'off' : 'active',
        };
        if (timePeriod) params.time_period = timePeriod;
        const hl = resolveSearchApiLanguage(language);
        if (hl) params.hl = hl;
        const gl = resolveSearchApiCountry(country);
        if (gl) params.gl = gl;

        const data = await this.request(params);
        const results = parseSearchApiWebResults(data, count, site && site.trim() ? site.trim() : undefined);

        if (results.length === 0) {
            return [{ type: 'text', text: `No search results found for query: "${query}"` }];
        }

        const summary: Record<string, unknown> = {
            query: query,
            page: params.page,
            requested: count,
            resultsCount: results.length,
            results: results,
        };
        if (results.length < count) {
            summary.note = `Google returned ${results.length} results on this page, fewer than the ${count} requested.`;
        }

        return [{ type: 'text', text: JSON.stringify(summary, null, 2) }];
    }

    private async performImageSearch(args: ImageSearchArgs): Promise<RPCToolCallContent[]> {
        const { query, num, page = 1, imageSize, imageType, imageColor, safe = "active" } = args;

        if (!query || !query.trim()) {
            return [{ type: 'text', text: 'Search query cannot be empty.' }];
        }

        const count = resolveSearchApiCount(num);
        const params: Record<string, string> = {
            engine: 'google_images',
            q: query.trim(),
            page: String(Math.max(1, Math.floor(page))),
            safe: safe === 'off' ? 'off' : 'active',
        };
        if (imageSize) params.size = imageSize;
        if (imageType) params.image_type = imageType;
        if (imageColor) params.color = imageColor;

        const data = await this.request(params);
        const results = parseSearchApiImageResults(data, count);

        if (results.length === 0) {
            return [{ type: 'text', text: `No image results found for query: "${query}"` }];
        }

        const summary: Record<string, unknown> = {
            query: query,
            page: params.page,
            requested: count,
            resultsCount: results.length,
            results: results,
        };
        if (results.length < count) {
            summary.note = `Google returned ${results.length} images on this page, fewer than the ${count} requested.`;
        }

        return [{ type: 'text', text: JSON.stringify(summary, null, 2) }];
    }

    destroy() {
        this.initialized = false;
        this.API_KEY = "";
    }
}
