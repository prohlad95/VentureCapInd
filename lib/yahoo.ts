// Thin wrappers around Yahoo Finance's UNOFFICIAL endpoints.
//
// These are not a documented/supported public API. They're widely used by
// hobby projects because there's no free official real-time NSE/BSE API,
// but Yahoo could change or block them without notice. If this ever breaks,
// swap the implementation of `getQuotes` / `getHistory` for a paid provider
// (e.g. Twelve Data, Financial Modeling Prep) — nothing else in the app
// needs to change.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Yahoo's quote endpoint now requires a "crumb" token tied to a session
// cookie (a change they rolled out to cut down on scraping). We fetch a
// cookie, then trade it for a crumb, and reuse both for the lifetime of
// this server process. If Yahoo changes this again, this is the file to
// revisit — everything else in the app is unaffected.
let cachedCookie: string | null = null;
let cachedCrumb: string | null = null;

async function getCookieAndCrumb(): Promise<{ cookie: string; crumb: string }> {
  if (cachedCookie && cachedCrumb) {
    return { cookie: cachedCookie, crumb: cachedCrumb };
  }

  const cookieRes = await fetch("https://fc.yahoo.com", {
    headers: { "User-Agent": UA },
    redirect: "manual",
  });
  const setCookie = cookieRes.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error("Could not obtain Yahoo session cookie");
  }
  const cookie = setCookie.split(";")[0];

  const crumbRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { "User-Agent": UA, Cookie: cookie },
  });
  if (!crumbRes.ok) {
    throw new Error(`Could not obtain Yahoo crumb: ${crumbRes.status}`);
  }
  const crumb = await crumbRes.text();

  cachedCookie = cookie;
  cachedCrumb = crumb;
  return { cookie, crumb };
}

export interface Quote {
  symbol: string;
  shortName?: string;
  regularMarketPrice?: number;
  regularMarketPreviousClose?: number;
  regularMarketChangePercent?: number;
  marketCap?: number;
}

// Batch quote lookup: price, % change, market cap for many tickers in one call.
export async function getQuotes(symbols: string[]): Promise<Record<string, Quote>> {
  const { cookie, crumb } = await getCookieAndCrumb();

  const url = `https://query2.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
    symbols.join(",")
  )}&crumb=${encodeURIComponent(crumb)}`;

  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json", Cookie: cookie },
    next: { revalidate: 300 }, // cache 5 minutes
  });

  if (!res.ok) {
    // Crumb/cookie may have expired — clear cache so the next request
    // fetches a fresh one instead of retrying with a stale one forever.
    cachedCookie = null;
    cachedCrumb = null;
    throw new Error(`Yahoo quote request failed: ${res.status}`);
  }

  const data = await res.json();
  const results: Quote[] = data?.quoteResponse?.result ?? [];

  const bySymbol: Record<string, Quote> = {};
  for (const q of results) bySymbol[q.symbol] = q;
  return bySymbol;
}

export interface HistoryPoint {
  date: string; // YYYY-MM-DD
  close: number;
}

// Daily historical closes for one symbol.
export async function getHistory(symbol: string, range = "5y"): Promise<HistoryPoint[]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?range=${range}&interval=1d`;

  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    next: { revalidate: 3600 }, // cache 1 hour, this data doesn't need to be fresher
  });

  if (!res.ok) {
    throw new Error(`Yahoo chart request failed for ${symbol}: ${res.status}`);
  }

  const data = await res.json();
  const result = data?.chart?.result?.[0];
  if (!result) return [];

  const timestamps: number[] = result.timestamp ?? [];
  const closes: (number | null)[] = result.indicators?.quote?.[0]?.close ?? [];

  const points: HistoryPoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = closes[i];
    if (close == null) continue;
    const date = new Date(timestamps[i] * 1000).toISOString().slice(0, 10);
    points.push({ date, close });
  }
  return points;
}
