// lib/sanity.ts
import { createClient, type ClientConfig } from "@sanity/client";
import Constants from 'expo-constants';

// Resolve Expo config (supports older Expo too)
const expoConfig = Constants.expoConfig || Constants.manifest;
//ts-ignore
// const extra = (expoConfig?.extra  as any ) || {} ;
// const sanityExtra = (extra?.sanity as any) || {};
const isDev = __DEV__;

// Environment variable handling with proper fallbacks
const projectId = process.env.EXPO_PUBLIC_SANITY_PROJECT_ID || "";
const dataset = process.env.EXPO_PUBLIC_SANITY_DATASET || "";

if (!projectId) {
  console.error("❌ Sanity project ID is missing. Set EXPO_PUBLIC_SANITY_PROJECT_ID or extra.sanity.projectId in app.config.js");
  throw new Error('EXPO_PUBLIC_SANITY_PROJECT_ID is required');
}

if (!dataset) {
  console.error("❌ Sanity dataset is missing. Set EXPO_PUBLIC_SANITY_DATASET or extra.sanity.dataset in app.config.js");
  throw new Error('EXPO_PUBLIC_SANITY_DATASET is required');
}

const SANITY_HOST = `https://${projectId}.api.sanity.io`;

/**
 * All platforms route Sanity traffic through the API server's `/api/sanity`
 * gateway when a server URL is configured.
 *
 * This has two security effects:
 *   1. The Sanity write token never ships in the client bundle. The gateway
 *      signs upstream requests with a server-only token.
 *   2. Every mutation passes the server's Clerk JWT verification, ownership
 *      checks and server-controlled-field rules before reaching Sanity.
 *
 * Public reads still work without a token. If no server URL is configured
 * (for example local development without a backend), the client falls back to
 * direct anonymous reads; mutations require the gateway.
 */
const API_BASE = (process.env.EXPO_PUBLIC_SERVER_URL || "").replace(/\/$/, "");
const useGateway = API_BASE.length > 0;

let tokenGetter: (() => Promise<string | null>) | null = null;
let cachedJwt: string | null = null;

/** Registers Clerk `getToken` and keeps a fresh session JWT cached for gateway requests. */
export function setSanityAuthTokenGetter(getter: (() => Promise<string | null>) | null) {
  tokenGetter = getter;
  if (!getter) {
    cachedJwt = null;
    return;
  }
  void getter().then((t) => { cachedJwt = t; }).catch(() => {});
}

export async function refreshSanityAuthToken() {
  if (!tokenGetter) return;
  try {
    cachedJwt = await tokenGetter();
  } catch {
    // Public CMS reads still proceed without auth.
  }
}

/**
 * Points the client's HTTP layer at the gateway instead of Sanity's host.
 *
 * `_requestHandler` is the client's request hook: it sees every resolved request
 * (url, method, body) right before it goes out, so rewriting the origin here
 * covers queries and mutations alike without patching anything global.
 */
const gatewayRequestHandler: NonNullable<ClientConfig["_requestHandler"]> = (
  request,
  defaultRequester,
) => {
  if (request.url.startsWith(`${SANITY_HOST}/`)) {
    if (!cachedJwt && tokenGetter) void refreshSanityAuthToken();
    const extraHeaders: Record<string, string> = cachedJwt
      ? { Authorization: `Bearer ${cachedJwt}` }
      : {};
    return defaultRequester({
      ...request,
      headers: {
        ...(request.headers || {}),
        ...extraHeaders,
      },
      url: `${API_BASE}/api/sanity${request.url.slice(SANITY_HOST.length)}`,
    });
  }
  return defaultRequester(request);
};

// Log environment info for debugging (never print secrets)
console.log('🔧 Sanity Config:', {
  projectId: projectId ? '✅ Set' : '❌ Missing',
  dataset: dataset ? '✅ Set' : '❌ Missing',
  transport: useGateway ? 'API gateway (/api/sanity)' : 'direct (public reads only)',
  isDev,
  env: process.env.NODE_ENV
});

export const client = createClient({
  projectId,
  dataset,
  useCdn: false,
  // The server owns the write token. The client never receives it.
  token: undefined,
  ...(useGateway ? { _requestHandler: gatewayRequestHandler } : {}),
  apiVersion: "2023-05-03",
  ignoreBrowserTokenWarning: true,
});
