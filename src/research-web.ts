import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { IncomingMessage } from 'node:http';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { ResearchToolError } from '../lib/research-tools';
import {
  WEB_BYTE_LIMIT,
  WEB_REDIRECT_LIMIT,
  WEB_TEXT_LIMIT,
  WEB_TIMEOUT_MS,
  type WebFetchResult,
} from '../lib/research-tools-types';
import { unsafeWebUrl } from '../lib/research-web-filter';
import { htmlText, tidy } from '../lib/web-text';

/**
 * Research's `web_fetch` in the main process: one public https page, read-only, as text. Every hop (the address and
 * each redirect) must be https on port 443 to a host name whose every resolved address is public, and the connection
 * goes to the address that was checked, so a second DNS answer cannot point it somewhere else. At most
 * WEB_REDIRECT_LIMIT redirects, WEB_BYTE_LIMIT bytes and WEB_TIMEOUT_MS for the whole read. Only text types are read.
 * The public-names check on the address happens before this (lib/research-web-filter.ts).
 */

const TEXT_TYPES =
  /^(?:text\/(?:html|plain|markdown|x-markdown|xml|csv)|application\/(?:xhtml\+xml|xml|json|[\w.+-]+\+json|[\w.+-]+\+xml))$/i;

const v4 = (address: string) => address.split('.').map(Number);

/** Whether an IP address is on the public internet: not private, loopback, link-local, shared, reserved or multicast. */
export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b, c] = v4(address);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
    if (a === 192 && b === 88 && c === 99) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    if (a === 198 && b === 51 && c === 100) return false;
    if (a === 203 && b === 0 && c === 113) return false;
    return true;
  }
  if (family !== 6) return false;
  const text = address.toLowerCase().replace(/%.*$/, '');
  // An IPv4 address written as IPv6 (mapped or compatible): its IPv4 part decides.
  const embedded = /^(?:0*:)*:?(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (embedded) return isPublicAddress(embedded[1]);
  const groups = expand(text);
  if (!groups) return false;
  const [first, second] = groups;
  if (groups.every((group) => group === 0)) return false; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return false; // ::1
  if (groups.slice(0, 5).every((group) => group === 0) && (groups[5] === 0xffff || groups[5] === 0)) return false;
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7, unique local
  if ((first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0) return false; // link-local, site-local
  if ((first & 0xff00) === 0xff00) return false; // multicast
  if (first === 0x2001 && (second === 0x0db8 || second < 0x0200)) return false; // documentation, Teredo and others
  if (first === 0x2002) return false; // 6to4: an IPv4 address inside
  if (first === 0x0064 && second === 0xff9b) return false; // NAT64
  if (first === 0x0100 && groups.slice(1, 4).every((group) => group === 0)) return false; // discard
  return (first & 0xe000) === 0x2000; // 2000::/3 is the global unicast range
}

/** An IPv6 address's eight groups, or undefined. */
function expand(text: string): number[] | undefined {
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const part = (value: string) => (value ? value.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail].map((group) =>
    /^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN
  );
  return groups.some(Number.isNaN) ? undefined : groups;
}

export interface WebFetchDeps {
  /** Every address a host resolves to. */
  resolve?: (host: string) => Promise<{ address: string; family: number }[]>;
  /** `https.get`, injectable so tests answer without a network. */
  get?: typeof https.get;
  timeoutMs?: number;
}

const fail = (message: string): never => {
  throw new ResearchToolError(message);
};

/** One hop: the response, after the host was resolved and every address checked. */
async function open(url: URL, deps: WebFetchDeps, signal: AbortSignal): Promise<IncomingMessage> {
  const host = url.hostname.replace(/\.$/, '');
  const resolve = deps.resolve ?? ((name: string) => dns.promises.lookup(name, { all: true, order: 'verbatim' }));
  let addresses: { address: string; family: number }[];
  try {
    addresses = await resolve(host);
  } catch {
    return fail(`Could not find the host ${host}.`);
  }
  if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address)))
    return fail(`The host ${host} is not on the public internet.`);
  const pinned = addresses[0];
  const get = deps.get ?? https.get;
  return new Promise<IncomingMessage>((resolveResponse, reject) => {
    const request = get(
      {
        protocol: 'https:',
        host,
        servername: host,
        port: 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        signal,
        // The connection goes to the address checked above.
        lookup: ((_name: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
          if (options?.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
          else callback(null, pinned.address, pinned.family);
        }) as unknown as typeof dns.lookup,
        headers: {
          'user-agent': 'Gnosis-Research/1.0 (read-only page reader)',
          accept: 'text/html,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.1',
          'accept-encoding': 'gzip, deflate, br',
        },
      },
      resolveResponse
    );
    request.on('error', reject);
  });
}

/**
 * The body, decompressed, up to `limit` bytes: `truncated` when there was more. The response and its decompressor run
 * in one pipeline with the read's signal, so a timeout or a failure on either side rejects the read and destroys both.
 */
async function body(
  response: IncomingMessage,
  limit: number,
  signal: AbortSignal
): Promise<{ bytes: Buffer; truncated: boolean }> {
  const encoding = (response.headers['content-encoding'] ?? '').toLowerCase().trim();
  const decompress =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? zlib.createGunzip()
      : encoding === 'deflate'
        ? zlib.createInflate()
        : encoding === 'br'
          ? zlib.createBrotliDecompress()
          : undefined;
  if (!decompress && encoding !== '' && encoding !== 'identity') {
    response.destroy();
    return fail(`The page uses an encoding Gnosis does not read (${encoding.slice(0, 40)}).`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  const collect = async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) {
      const room = limit - size;
      chunks.push(chunk.subarray(0, room));
      size += Math.min(chunk.length, room);
      if (chunk.length > room) {
        truncated = true;
        return;
      }
    }
  };
  try {
    if (decompress) await pipeline(response, decompress, collect, { signal });
    else await pipeline(response, collect, { signal });
  } catch (error) {
    // Stopping early at the limit closes the streams before they end: that is the limit, not a failure.
    if (!truncated || signal.aborted) throw error;
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

function decode(bytes: Buffer, contentType: string): string {
  const charset = /charset="?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Reads one page as text. Throws a ResearchToolError the researcher can read when the page cannot be read. */
export async function fetchWebPage(
  address: string,
  deps: WebFetchDeps = {},
  outer?: AbortSignal
): Promise<WebFetchResult> {
  const limit = AbortSignal.timeout(deps.timeoutMs ?? WEB_TIMEOUT_MS);
  const signal = outer ? AbortSignal.any([outer, limit]) : limit;
  let current = address;
  try {
    for (let hop = 0; ; hop++) {
      const unsafe = unsafeWebUrl(current);
      if (unsafe) return fail(hop ? `The page redirected somewhere Gnosis does not read: ${unsafe}.` : `${unsafe}.`);
      const url = new URL(current);
      url.hash = '';
      const response = await open(url, deps, signal);
      const status = response.statusCode ?? 0;
      if (status >= 300 && status < 400 && response.headers.location) {
        response.resume();
        if (hop >= WEB_REDIRECT_LIMIT) return fail(`The page redirected more than ${WEB_REDIRECT_LIMIT} times.`);
        current = new URL(response.headers.location, url).toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        response.resume();
        return fail(`The page answered ${status}.`);
      }
      const contentType = response.headers['content-type'] ?? '';
      const type = contentType.split(';')[0].trim();
      if (!TEXT_TYPES.test(type)) {
        response.resume();
        return fail(`The page is ${type || 'of no stated type'}, not text.`);
      }
      const read = await body(response, WEB_BYTE_LIMIT, signal);
      const raw = decode(read.bytes, contentType);
      const page = /html|xml/i.test(type) ? htmlText(raw) : { title: '', text: tidy(raw) };
      const truncated = read.truncated || page.text.length > WEB_TEXT_LIMIT;
      return {
        url: address,
        finalUrl: url.toString(),
        title: page.title.slice(0, 300),
        text: page.text.slice(0, WEB_TEXT_LIMIT),
        truncated,
      };
    }
  } catch (error) {
    if (error instanceof ResearchToolError) throw error;
    if (outer?.aborted) throw error;
    if (limit.aborted)
      return fail(`The page took longer than ${Math.round((deps.timeoutMs ?? WEB_TIMEOUT_MS) / 1000)} s.`);
    return fail(`Could not read the page (${(error instanceof Error ? error.message : String(error)).slice(0, 200)}).`);
  }
}
