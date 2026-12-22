import { base64Url } from './http';

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
/** 22 base62 characters: about 131 random bits. */
export const LINK_ID_LENGTH = 22;
export const LINK_ID = /^[0-9A-Za-z]{22}$/;

/** A random, unguessable link id. Rejection sampling keeps every character uniform (248 = 4 × 62). */
export function newLinkId(): string {
  let id = '';
  while (id.length < LINK_ID_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte >= 248) continue;
      id += BASE62[byte % 62];
      if (id.length === LINK_ID_LENGTH) break;
    }
  }
  return id;
}

/** A random 256-bit secret as base64url. */
export const newSecret = () => base64Url(crypto.getRandomValues(new Uint8Array(32)));
