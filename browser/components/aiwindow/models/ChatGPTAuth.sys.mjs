/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { HttpServer } from "chrome://remote/content/server/httpd.sys.mjs";

const ISSUER = "https://auth.openai.com";
const RESOURCE = "https://api.openai.com/v1";
const HOST_PREF = "browser.smartwindow.accounts.hostId";
const DIRECT_SCOPE = "chatgpt.tokens.use.direct";
const EXCHANGE_ERRORS = new Set([
  "access_denied",
  "invalid_client",
  "invalid_grant",
  "invalid_request",
  "invalid_request_error",
  "invalid_resource",
  "invalid_scope",
  "unauthorized_client",
  "unsupported_country_region_territory",
  "unsupported_grant_type",
]);

/** Only fixed diagnostic codes and HTTP statuses may be shown in Settings. */
export class ChatGPTAuthError extends Error {
  constructor(code) {
    super(`ChatGPT sign-in failed (${code})`);
    this.code = code;
  }
}

async function fetchJSON(path, options, stage) {
  let response;
  try {
    response = await fetch(ISSUER + path, {
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      ...options,
    });
  } catch {
    options.signal.throwIfAborted();
    throw new ChatGPTAuthError(stage + "-network");
  }
  if (!response.ok) {
    if (stage === "exchange" && response.status === 400) {
      const body = await response.json().catch(() => null);
      const code = body?.error?.code ?? body?.error ?? body?.code;
      if (EXCHANGE_ERRORS.has(code)) {
        throw new ChatGPTAuthError("exchange-" + code);
      }
    }
    throw new ChatGPTAuthError(stage + "-" + response.status);
  }
  try {
    return await response.json();
  } catch {
    options.signal.throwIfAborted();
    throw new ChatGPTAuthError(stage + "-response");
  }
}

/** @returns {string} A random URL-safe OAuth parameter. */
function randomValue() {
  return ChromeUtils.base64URLEncode(
    crypto.getRandomValues(new Uint8Array(32)),
    {
      pad: false,
    }
  );
}

/**
 * @param {string} value - Base64url encoded JSON token segment.
 * @returns {object} Decoded header or claims.
 */
function decode(value) {
  try {
    const bytes = ChromeUtils.base64URLDecode(value, { padding: "ignore" });
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return data;
    }
  } catch {
    // Never surface token contents from a decoding error.
  }
  throw new ChatGPTAuthError("identity-format");
}

/**
 * @param {string} jwt - ID token returned by the token endpoint.
 * @param {string} clientId - Issued registration ID.
 * @param {string} nonce - Value sent during authorization.
 * @param {AbortSignal} signal - Cancels key retrieval.
 * @returns {Promise<string>} Verified account subject.
 */
async function verifyIdentity(jwt, clientId, nonce, signal) {
  if (typeof jwt !== "string" || !jwt) {
    throw new ChatGPTAuthError("identity-missing");
  }
  const parts = jwt.split(".");
  const [header, payload, signature] = parts;
  const { kid, alg } = decode(header);
  if (parts.length !== 3 || !kid || alg !== "RS256") {
    throw new ChatGPTAuthError("identity-header");
  }
  const jwks = await fetchJSON("/.well-known/jwks.json", { signal }, "keys");
  const jwk =
    Array.isArray(jwks?.keys) &&
    jwks.keys.find(k => k?.kid === kid && k.kty === "RSA");
  if (!jwk) {
    throw new ChatGPTAuthError("keys-missing");
  }
  let key;
  try {
    key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );
  } catch {
    throw new ChatGPTAuthError("keys-format");
  }
  let valid;
  try {
    valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      ChromeUtils.base64URLDecode(signature, { padding: "ignore" }),
      new TextEncoder().encode(header + "." + payload)
    );
  } catch {
    throw new ChatGPTAuthError("signature-format");
  }
  if (!valid) {
    throw new ChatGPTAuthError("signature-invalid");
  }
  const claims = decode(payload);
  if (claims.iss !== ISSUER) {
    throw new ChatGPTAuthError("identity-issuer");
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    !audiences.includes(clientId) ||
    !audiences.every(audience => typeof audience === "string" && audience) ||
    ((audiences.length > 1 || claims.azp !== undefined) &&
      claims.azp !== clientId)
  ) {
    throw new ChatGPTAuthError("identity-audience");
  }
  if (claims.nonce !== nonce) {
    throw new ChatGPTAuthError("identity-nonce");
  }
  if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
    throw new ChatGPTAuthError("identity-expiry");
  }
  if (typeof claims.sub !== "string" || !claims.sub) {
    throw new ChatGPTAuthError("identity-subject");
  }
  return claims.sub;
}

/**
 * @param {object} grant - OAuth code or refresh grant.
 * @param {AbortSignal} signal - Cancels the exchange.
 * @returns {Promise<object>} Credentials with inference permission.
 */
async function exchange(grant, signal) {
  const tokens = await fetchJSON(
    "/api/accounts/oauth/token",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({ ...grant, resource: RESOURCE }),
      signal,
    },
    "exchange"
  );
  if (typeof tokens?.scope !== "string") {
    throw new ChatGPTAuthError("exchange-scope");
  }
  const scopes = tokens.scope.split(/\s+/);
  if (!scopes.includes(DIRECT_SCOPE) || !scopes.includes("resource.invoke")) {
    throw new DOMException("ChatGPT plan usage unavailable", "NotAllowedError");
  }
  if (
    !tokens.access_token ||
    typeof tokens.token_type !== "string" ||
    tokens.token_type.toLowerCase() !== "bearer" ||
    !(tokens.expires_in > 0)
  ) {
    throw new ChatGPTAuthError("exchange-credentials");
  }
  return tokens;
}

async function authorize(openTab, signal, host, registeredId) {
  const state = randomValue();
  const nonce = randomValue();
  const verifier = randomValue();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier)
  );
  signal.throwIfAborted();
  const server = new HttpServer();
  const callback = Promise.withResolvers();
  const abort = () => callback.reject(signal.reason);
  server.registerPathHandler("/auth/callback", (request, response) => {
    const params = new URLSearchParams(request.queryString);
    if (
      request.method !== "GET" ||
      request.host !== "127.0.0.1" ||
      params.get("state") !== state
    ) {
      response.setStatusLine("1.1", 400, "Bad Request");
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.setStatusLine("1.1", 204, "No Content");
    callback.resolve(params);
  });
  server.start(-1);
  let closeTab;
  let params;
  const port = server.identity.primaryPort;
  const redirect = `http://127.0.0.1:${port}/auth/callback`;
  try {
    server.identity.add("http", "127.0.0.1", port);
    const url = new URL(ISSUER + "/api/accounts/authorize");
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: registeredId ?? "dynamic_agent_client",
      ...(!registeredId && { agent_name_hint: "Firefox Smart Window" }),
      ext_agent_host_id: host,
      redirect_uri: redirect,
      resource: RESOURCE,
      scope:
        "openid profile email offline_access resource.invoke " + DIRECT_SCOPE,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: ChromeUtils.base64URLEncode(digest, { pad: false }),
    });
    signal.addEventListener("abort", abort);
    closeTab = openTab(url.href);
    params = await callback.promise;
  } finally {
    signal.removeEventListener("abort", abort);
    void server.stop();
    closeTab?.();
  }

  const clientId = params.get("client_id") ?? registeredId;
  const code = params.get("code");
  if (params.get("error") === "access_denied") {
    throw new DOMException("ChatGPT access denied", "NotAllowedError");
  }
  if (params.has("error") || !code || params.getAll("code").length !== 1) {
    throw new ChatGPTAuthError("callback-code");
  }
  if (
    !clientId ||
    clientId === "dynamic_agent_client" ||
    params.getAll("client_id").length > 1 ||
    (registeredId && registeredId !== clientId)
  ) {
    throw new ChatGPTAuthError("callback-registration");
  }
  return {
    nonce,
    grant: {
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
    },
  };
}

/**
 * @param {Function} openTab - Opens the authorization page and returns a cleanup callback.
 * @param {AbortSignal} signal - Ends a pending sign-in.
 * @param {string} [registeredId] - Registration issued before a rejected code.
 * @returns {Promise<object>} Session credentials.
 */
export async function signInWithChatGPT(openTab, signal, registeredId) {
  let host = Services.prefs.getStringPref(HOST_PREF, "");
  if (!host) {
    host = "urn:uuid:" + crypto.randomUUID();
    Services.prefs.setStringPref(HOST_PREF, host);
  }
  const { grant, nonce } = await authorize(openTab, signal, host, registeredId);
  const clientId = grant.client_id;
  let tokens;
  try {
    tokens = await exchange(grant, signal);
  } catch (error) {
    if (!registeredId && error.code === "exchange-invalid_grant") {
      error.retryClientId = clientId;
    }
    throw error;
  }
  const subject = await verifyIdentity(
    tokens.id_token,
    clientId,
    nonce,
    signal
  );
  let expires = Date.now() + tokens.expires_in * 1000;
  let refreshing;
  return {
    subject,
    async accessToken(sessionSignal) {
      if (Date.now() + 60000 >= expires) {
        refreshing ??= exchange(
          {
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: tokens.refresh_token,
          },
          sessionSignal
        )
          .then(next => {
            tokens = {
              ...next,
              refresh_token: next.refresh_token ?? tokens.refresh_token,
            };
            expires = Date.now() + tokens.expires_in * 1000;
          })
          .finally(() => {
            refreshing = null;
          });
        await refreshing;
      }
      return tokens.access_token;
    },
    async revoke(revokeSignal) {
      if (tokens.refresh_token) {
        const response = await fetch(ISSUER + "/api/accounts/oauth/revoke", {
          method: "POST",
          body: new URLSearchParams({
            token: tokens.refresh_token,
            token_type_hint: "refresh_token",
            client_id: clientId,
          }),
          credentials: "omit",
          redirect: "error",
          signal: revokeSignal,
        });
        if (!response.ok) {
          throw new Error("Unable to revoke ChatGPT access");
        }
      }
    },
  };
}
