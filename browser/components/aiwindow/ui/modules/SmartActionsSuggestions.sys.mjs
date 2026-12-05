/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Asks a chat model what the smart actions toolbar could suggest for the page
 * shown in a Smart Window.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @typedef {object} Suggestion
 * @property {string} type - What kind of action it is, like chat.
 * @property {string} label - Button text.
 * @property {string} [detail] - Extra input for types that need more than
 *   the label, like a monitor condition.
 */

const lazy = XPCOMUtils.declareLazy({
  AuthProvider:
    "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs",
  buildConversation:
    "moz-src:///browser/components/aiwindow/models/PromptLoader.sys.mjs",
  getLocalIsoTime:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
  JsonSchema: "resource://gre/modules/JsonSchema.sys.mjs",
  makeJSONSchemaBlob:
    "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  MODEL_FEATURES: "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  parseAndExtractJSON:
    "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  renderPrompt: "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  sanitizeUntrustedContent:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
  suggestionValidator: () => new lazy.JsonSchema.Validator(SUGGESTION_SCHEMA),
  // Comma-separated placeholders the prompt leaves empty, which the menu sets.
  skipPlaceholders: {
    pref: "browser.smartwindow.actionsToolbar.skipPlaceholders",
  },
});

/**
 * One suggestion the model answers with, which runs only as one of the types
 * the toolbar can show.
 */
const SUGGESTION_SCHEMA = {
  type: "object",
  properties: {
    type: { type: "string" },
    label: { type: "string" },
    detail: { type: "string" },
  },
  required: ["type", "label"],
};

/**
 * Readers for the placeholders a prompt can use, run in this order. Only the
 * ones the prompt uses are read. {page_text|10000} keeps that many characters,
 * {page_anchors|10} that many #ids the page links to on itself,
 * {page_metadata|4000} that many characters of the JSON-LD and meta tags the
 * page declares and {open_tabs|5} that many tabs. A {#key}...{/key} section is
 * dropped when that value is empty, like {#can_watch}, which is set only when
 * the model can suggest watching. Page text goes first since it waits for the
 * page to load, so the title read after it is the loaded one.
 *
 * @type {Record<
 *   string,
 *   (
 *     win: ChromeWindow,
 *     limit: number | undefined,
 *     readPage: (sufficientLength?: number) => Promise<?object>
 *   ) => string | number | Promise<string>
 * >}
 */
const PROMPT_VALUES = {
  page_text: async (win, limit, readPage) =>
    (await readPage(limit))?.text.slice(0, limit) ?? "",
  page_anchors: async (win, limit, readPage) => {
    const page = win.gBrowser.currentURI.specIgnoringRef;
    const anchors = new Set();
    for (const href of (await readPage())?.links ?? []) {
      const url = URL.parse(href);
      if (url?.hash.length > 1 && url.href.slice(0, -url.hash.length) == page) {
        anchors.add(url.hash);
      }
    }
    return [...anchors].slice(0, limit).join("\n");
  },
  page_metadata: async (win, limit) => {
    const metadata =
      await win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        ?.getActor("PageExtractor")
        .getStructuredMetadata()
        // Like a page that navigated away, which has nothing to add.
        .catch(() => null);
    if (!metadata) {
      return "";
    }
    return [
      ...metadata.jsonLd.map(block => JSON.stringify(block)),
      // One line each, so a value can't pass for another entry.
      ...metadata.metaTags.map(
        ({ name, value }) => `${name}: ${value.replace(/\s+/g, " ")}`
      ),
    ]
      .join("\n")
      .slice(0, limit);
  },
  title: win => lazy.sanitizeUntrustedContent(win.gBrowser.selectedTab.label),
  url: win => win.gBrowser.currentURI.specIgnoringRef,
  open_tabs: (win, limit) =>
    win.gBrowser.tabs
      .filter(tab => {
        const uri = tab.linkedBrowser.currentURI;
        return !tab.selected && (uri.schemeIs("http") || uri.schemeIs("https"));
      })
      .sort((a, b) => b.lastAccessed - a.lastAccessed)
      .slice(0, limit)
      .map(tab => `- ${lazy.sanitizeUntrustedContent(tab.label)}`)
      .join("\n"),
  locale: () => Services.locale.appLocale,
  // The local time, like the chat's, and its timezone, which it doesn't say.
  time: () =>
    `${lazy.getLocalIsoTime() ?? ""} ${Intl.DateTimeFormat().resolvedOptions().timeZone}`.trim(),
};

/**
 * Fills in a prompt template for the page shown in the window and asks the
 * selected chat model for suggestions.
 *
 * @param {ChromeWindow} win
 * @param {string} prompt - The template, with placeholders PROMPT_VALUES
 *   reads.
 * @param {string[]} types - Types the model can suggest.
 * @param {number} count - How many to ask for, as {n}.
 * @param {AbortSignal} signal
 * @param {object} request - Gets the model asked and its whole answer.
 * @returns {Promise<Suggestion[]>}
 */
export async function generateFromPrompt(
  win,
  prompt,
  types,
  count,
  signal,
  request
) {
  // Limit of each placeholder the prompt uses, if it has one.
  const used = new Map();
  const template = prompt.replace(
    /\{(#?)(\w+)(?:\|(\d+))?\}/g,
    (_match, section, key, limit) => {
      used.set(key, limit ? Number(limit) : used.get(key));
      return `{${section}${key}}`;
    }
  );
  let extraction;
  const readPage = sufficientLength =>
    (extraction ??=
      win.gBrowser.selectedBrowser.browsingContext.currentWindowGlobal
        ?.getActor("PageExtractor")
        .getText({
          sufficientLength,
          cleanWhitespace: true,
          removeBoilerplate: true,
          useSimpleText: true,
        }));
  const skipped = new Set(lazy.skipPlaceholders.split(","));
  const values = {
    n: count,
    ...Object.fromEntries(
      types.map(type => [`can_${type}`, !skipped.has(`can_${type}`)])
    ),
  };
  for (const [key, read] of Object.entries(PROMPT_VALUES)) {
    if (used.has(key)) {
      values[key] = skipped.has(key)
        ? ""
        : await read(win, used.get(key), readPage);
    }
  }
  // A jump needs a section link or the page text to say where it goes.
  if (!values.page_anchors && !values.page_text) {
    delete values.can_jump;
  }
  signal.throwIfAborted();
  // TODO: Bug 2092649 - proper prompt feature instead of pref and chat model
  const conversation = await lazy.buildConversation(lazy.MODEL_FEATURES.CHAT);
  request.model = conversation.engine.model;
  conversation.addUserMessage(lazy.renderPrompt(template, values));
  const result = await conversation.run({
    token: await lazy.AuthProvider.getToken(),
    signal,
    inferenceParams: {
      response_format: lazy.makeJSONSchemaBlob("SmartActions", {
        type: "object",
        properties: {
          actions: {
            type: "array",
            items: {
              ...SUGGESTION_SCHEMA,
              properties: {
                ...SUGGESTION_SCHEMA.properties,
                type: { type: "string", enum: types },
              },
            },
          },
        },
        required: ["actions"],
      }),
    },
  });
  request.answer = result?.finalOutput ?? null;
  const actions = lazy.parseAndExtractJSON(result, {})?.actions;
  return Array.isArray(actions)
    ? actions.filter(
        action =>
          lazy.suggestionValidator.validate(action).valid &&
          types.includes(action.type) &&
          action.label.trim()
      )
    : [];
}
