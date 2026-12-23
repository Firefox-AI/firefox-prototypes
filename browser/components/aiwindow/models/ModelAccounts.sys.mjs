/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  signInWithChatGPT:
    "moz-src:///browser/components/aiwindow/models/ChatGPTAuth.sys.mjs",
  signInWithClaude:
    "moz-src:///browser/components/aiwindow/models/ClaudeAuth.sys.mjs",
  streamAccountChat:
    "moz-src:///browser/components/aiwindow/models/AccountChat.sys.mjs",
  MODELS_DATA_CHANGED_TOPIC:
    "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  enabled: {
    pref: "browser.smartwindow.accounts.enabled",
    onUpdate(_pref, _previous, enabled) {
      if (!enabled) {
        for (const provider of ["openai", "anthropic"]) {
          ModelAccounts.disconnect(provider).catch(() => {
            lazy.console.warn("Could not revoke model account access");
          });
        }
      }
      changed();
    },
  },
  console: () =>
    console.createInstance({
      logModule: "SmartWindowAccounts",
      maxLogLevelPref: "browser.smartwindow.accounts.logLevel",
    }),
  requestTimeout: { pref: "browser.smartwindow.accounts.requestTimeoutMS" },
});

/**
 * @param {object} auth - Provider authorization to revoke.
 */
async function revoke(auth) {
  if (!auth?.revoke) {
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    await auth.revoke(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const sessions = new Map();
const pending = new Map();
let defaultChoice = null;

/** Notify open settings and Smart Windows after a connection or selection changes. */
function changed() {
  Services.obs.notifyObservers(null, lazy.MODELS_DATA_CHANGED_TOPIC);
}

/**
 * @param {object} session - Private account state.
 * @param {string} path - API resource.
 * @param {object} [body] - Inference payload, omitted for the catalog.
 * @param {AbortSignal} [signal] - Cancels a single request.
 * @returns {Promise<Response>} Provider response.
 */
async function request(session, path, body, signal) {
  const combined = AbortSignal.any([session.controller.signal, signal]);
  combined.throwIfAborted();
  const token = await session.auth.accessToken(combined);
  if (!token) {
    throw new Error("Missing model account credentials");
  }
  const openAI = session.provider === "openai";
  const base = openAI
    ? "https://api.openai.com/v1/"
    : "https://api.anthropic.com/v1/";
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: combined,
    headers: {
      Authorization: "Bearer " + token,
      ...(body && { "Content-Type": "application/json" }),
      ...(!openAI && {
        "anthropic-version": "2026-10-21",
        "anthropic-dangerous-direct-browser-access": "true",
      }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    throw new Error("Model account request failed (" + response.status + ")");
  }
  return response;
}

/** Session-only provider connections for interactive Smart Window chat. */
export const ModelAccounts = {
  get enabled() {
    return lazy.enabled;
  },

  get hasClaudeCLI() {
    const path = Services.env.get("MOZ_SMARTWINDOW_ANT_CLI");
    return !!path && PathUtils.isAbsolute(path);
  },

  get defaultChoice() {
    return defaultChoice;
  },

  isAccountChoice(id) {
    return typeof id === "string" && /^(openai|anthropic):/.test(id);
  },

  isConnected(provider) {
    return sessions.has(provider);
  },

  get choices() {
    const choices = {};
    for (const [provider, { models }] of sessions) {
      for (const [model, shortName] of models) {
        choices[`${provider}:${model}`] = {
          provider,
          model,
          shortName,
          brandName: provider === "openai" ? "ChatGPT" : "Claude",
          ownerName: provider === "openai" ? "OpenAI" : "Anthropic",
        };
      }
    }
    return choices;
  },

  select(choiceId) {
    if (choiceId !== null && !Object.hasOwn(this.choices, choiceId)) {
      throw new Error("Unavailable account model");
    }
    defaultChoice = choiceId;
    changed();
  },

  async connect(
    provider,
    { openTab, apiKey, signal, onAuthenticated, retryClientId }
  ) {
    if (
      !lazy.enabled ||
      (provider !== "openai" && provider !== "anthropic") ||
      pending.has(provider) ||
      sessions.has(provider)
    ) {
      throw new Error("Cannot connect model account");
    }
    const controller = new AbortController();
    pending.set(provider, controller);
    const attempt = AbortSignal.any([controller.signal, signal]);
    const timer = setTimeout(() => controller.abort(), 300000);
    let auth;
    try {
      if (provider === "openai") {
        auth = await lazy.signInWithChatGPT(openTab, attempt, retryClientId);
      } else if (apiKey) {
        auth = { accessToken: () => apiKey };
      } else {
        auth = await lazy.signInWithClaude(attempt);
      }
      onAuthenticated?.();
      const session = { provider, auth, controller };
      const response = await request(session, "models", null, attempt);
      const catalog = await response.json();
      const list =
        provider === "openai"
          ? catalog.models.filter(m => m.visibility === "list")
          : catalog.data;
      const models = new Map();
      for (const item of list) {
        const id = provider === "openai" ? item.slug : item.id;
        if (
          typeof id === "string" &&
          /^[a-zA-Z0-9._-]{1,128}$/.test(id) &&
          typeof item.display_name === "string" &&
          item.display_name.length <= 128
        ) {
          models.set(id, item.display_name || id);
        }
      }
      if (!models.size) {
        throw new Error("No account models available");
      }
      attempt.throwIfAborted();
      sessions.set(provider, { ...session, models });
      changed();
    } catch (error) {
      controller.abort();
      await revoke(auth);
      throw error;
    } finally {
      clearTimeout(timer);
      pending.delete(provider);
    }
  },

  async disconnect(provider) {
    pending.get(provider)?.abort();
    const session = sessions.get(provider);
    if (session) {
      sessions.delete(provider);
      session.controller.abort();
      if (defaultChoice?.startsWith(provider + ":")) {
        defaultChoice = null;
      }
      changed();
      const { auth } = session;
      session.auth = null;
      await revoke(auth);
    }
  },

  buildChatEngine(choiceId) {
    const [provider, model] = choiceId.split(":");
    const session = sessions.get(provider);
    if (!session?.models.has(model) || !lazy.enabled) {
      throw new Error("Reconnect the selected model account");
    }
    return {
      model,
      modelChoiceId: choiceId,
      feature: "chat",
      isCustomEndpoint: true,
      isAccountModel: true,
      async *runWithGenerator(options) {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), lazy.requestTimeout);
        const signal = options.signal
          ? AbortSignal.any([options.signal, timeout.signal])
          : timeout.signal;
        try {
          yield* lazy.streamAccountChat(options, {
            provider,
            model,
            request: (path, body) => request(session, path, body, signal),
          });
        } finally {
          clearTimeout(timer);
        }
      },
    };
  },
};
