/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Records the smart actions toolbar's telemetry, naming actions without what
 * a model's suggestion says.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const VISIBLE_PREF = "browser.smartwindow.actionsToolbar.visible";

/**
 * @import { Suggestion, SuggestionRequest } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs"
 * @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsCatalog.sys.mjs"
 */

const lazy = XPCOMUtils.declareLazy({
  CryptoUtils: "moz-src:///services/crypto/modules/utils.sys.mjs",
  openAIEngine:
    "moz-src:///browser/components/aiwindow/models/openAIEngine.sys.mjs",
  parsePrefList:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  autoSuggest: {
    pref: "browser.smartwindow.actionsToolbar.autoSuggest",
    onUpdate: () => SmartActionsGlean.updateSettings(),
  },
  disabledActions: {
    pref: "browser.smartwindow.actionsToolbar.disabledActions",
    onUpdate: () => SmartActionsGlean.updateSettings(),
  },
  enabled: {
    pref: "browser.smartwindow.actionsToolbar.enabled",
    onUpdate: () => SmartActionsGlean.updateSettings(),
  },
  visible: {
    pref: VISIBLE_PREF,
    onUpdate: () => {
      SmartActionsGlean.updateSettings();
      Glean.smartWindow.actionsToolbarVisibility.record({
        source: settingSource ?? "other",
        visible: lazy.visible,
      });
    },
  },
});

/**
 * The ids of the buttons last recorded as shown on each of a window's
 * surfaces, with its page, and when.
 *
 * @type {WeakMap<ChromeWindow, Record<string, {at: number, key: string}>>}
 */
const recordedShown = new WeakMap();
// The action types whose run resolves to extra keys for the click.
const RUN_RESULTS = new Set(["chat", "jump", "search"]);
// Where the toolbar is changing the visible pref from, which notifies its
// observers before setBoolPref returns.
let settingSource = null;

/**
 * The label hash of each model suggestion, which shows on every redraw.
 *
 * @type {WeakMap<Suggestion, string>}
 */
const labelHashes = new WeakMap();

/**
 * @param {Suggestion} suggestion
 * @returns {string} The first 4 hex digits of the SHA-256 of the trimmed,
 *   lowercased label, which counts common suggestions without recording what
 *   they say.
 */
function labelHash(suggestion) {
  let hash = labelHashes.get(suggestion);
  if (!hash) {
    hash = lazy.CryptoUtils.sha256(suggestion.label.trim().toLowerCase()).slice(
      0,
      4
    );
    labelHashes.set(suggestion, hash);
  }
  return hash;
}

/**
 * @param {Error} error
 * @returns {string} The kind of failure, as memories generation records it.
 */
function errorType(error) {
  if (lazy.openAIEngine.is429Error(error)) {
    return "rate_limited";
  }
  if (lazy.openAIEngine.isRetryableError(error)) {
    return "transient";
  }
  if (
    typeof error?.status == "number" ||
    /\d{3} status code/.test(error?.message ?? "")
  ) {
    return "server_rejected";
  }
  return "firefox_internal";
}

/**
 * @param {ToolbarAction} action
 * @returns {{id: string, source: string, type: string}} How telemetry names
 *   the action: a local action and the button asking for suggestions by their
 *   Fluent id, a model's suggestion by a hash of its label.
 */
function describeAction(action) {
  if (action.source == "model") {
    return {
      id: labelHash(action.suggestion),
      source: "model",
      type: action.suggestion.type,
    };
  }
  if (!action.source) {
    return { id: action.l10nId, source: "suggest", type: "suggest" };
  }
  return {
    id: action.l10nId,
    source: "local",
    type: action.type ?? action.l10nId.replace("smart-actions-", ""),
  };
}

export const SmartActionsGlean = {
  updateSettings() {
    Glean.smartWindow.actionsToolbarAutoSuggest.set(lazy.autoSuggest);
    Glean.smartWindow.actionsToolbarDisabledActions.set([
      ...lazy.parsePrefList(lazy.disabledActions),
    ]);
    Glean.smartWindow.actionsToolbarEnabled.set(lazy.enabled);
    Glean.smartWindow.actionsToolbarVisible.set(lazy.visible);
  },

  /**
   * @param {SuggestionRequest} request
   * @param {object} options
   * @param {boolean} options.aborted - Whether cancellation interrupted the request.
   * @param {boolean} options.automatic - Whether the request began without a click.
   * @param {Error} [options.error] - What the request failed with, if it did.
   * @param {string} options.pageKind - The page kind when the request began.
   * @param {Suggestion[]} [options.suggestions] - The accepted suggestions, if answered.
   */
  recordRequest(request, { aborted, automatic, error, pageKind, suggestions }) {
    let result;
    if (request.skipped) {
      result = "skipped";
    } else if (suggestions) {
      result = suggestions.length ? "suggested" : "empty";
    } else {
      result = aborted ? "aborted" : "error";
    }
    Glean.smartWindow.actionsToolbarRequest.record({
      automatic,
      duration_ms: request.durationMs ?? 0,
      ...(result == "error" && { error_type: errorType(error) }),
      ...(request.flowId && { flow_id: request.flowId }),
      page_kind: pageKind,
      prompt_version: request.promptVersion ?? "",
      result,
      ...(request.skipped && { skip_reason: request.skipped }),
      suggestions: suggestions?.length ?? 0,
    });
  },

  /**
   * Records the buttons shown for a window's page when they differ from the
   * ones last recorded on that surface, leaving out the button waiting for an
   * answer.
   *
   * @param {ChromeWindow} win
   * @param {string} page - What the actions are for.
   * @param {ToolbarAction[]} actions
   * @param {object} options
   * @param {boolean} options.cached - Whether the page's request was made on
   *   an earlier view of it.
   * @param {string} options.pageKind - What the page declares it is.
   * @param {"bar"|"sidebar"} [options.surface] - Where they show.
   * @param {string} [options.slot] - What on the surface shows them, when
   *   it isn't the only place, like the sidebar's own journey starter.
   */
  recordShown(
    win,
    page,
    actions,
    { cached, pageKind, surface = "bar", slot = surface }
  ) {
    if (
      !actions.length ||
      actions.some(({ l10nId }) => l10nId == "smart-actions-suggest-loading")
    ) {
      return;
    }
    const described = actions.map(describeAction);
    const ids = described.map(({ id }) => id).join(",");
    const key = `${page} ${ids}`;
    if (!recordedShown.has(win)) {
      recordedShown.set(win, {});
    }
    const recorded = recordedShown.get(win);
    if (recorded[slot]?.key == key) {
      return;
    }
    recorded[slot] = { at: ChromeUtils.now(), key };
    Glean.smartWindow.actionsToolbarShown.record({
      cached: cached && described.some(({ source }) => source == "model"),
      count: actions.length,
      ids,
      page_kind: pageKind,
      sources: described.map(({ source }) => source).join(","),
      surface,
      types: described.map(({ type }) => type).join(","),
    });
  },

  /**
   * Records a click, once a chat, jump or search it runs says how it went.
   *
   * @param {ToolbarAction} action - What was clicked.
   * @param {object} click
   * @param {number} click.count - How many buttons show.
   * @param {"keyboard"|"pointer"} [click.input] - How it was clicked, when
   *   known.
   * @param {string} click.pageKind - What the page declares it is.
   * @param {number} click.position - The button's position, from 1.
   * @param {string} [click.slot] - What on the surface showed it, as for
   *   recordShown.
   * @param {"bar"|"sidebar"} click.surface - Where it was clicked.
   * @param {ChromeWindow} click.win - The window it was clicked in.
   * @param {?Promise<?object|void>} run - The action running, when the click
   *   ran it.
   */
  async recordClick(
    action,
    { count, input, pageKind, position, slot, surface, win },
    run
  ) {
    const shown = recordedShown.get(win)?.[slot ?? surface];
    const extra = {
      ...describeAction(action),
      ...action.telemetry,
      count,
      ...(input && { input }),
      page_kind: pageKind,
      position,
      ...(shown && { shown_ms: Math.round(ChromeUtils.now() - shown.at) }),
      surface,
    };
    // The others resolve only once they finish, like a Smart Page made.
    const reported =
      RUN_RESULTS.has(extra.type) && (await run?.catch(() => null));
    for (const [key, value] of Object.entries(reported || {})) {
      if (value !== null && value !== undefined) {
        extra[key] = value;
      }
    }
    Glean.smartWindow.actionsToolbarClick.record(extra);
  },

  /**
   * @param {XULElement} item - The chosen menu item.
   * @param {string} menu - Which menu, as in actions_toolbar_menu_shown.
   */
  recordMenuCommand(item, menu) {
    const { l10nId, placeholder } = item.dataset;
    const type = item.getAttribute("type");
    Glean.smartWindow.actionsToolbarMenuCommand.record({
      ...((type == "checkbox" || type == "radio") && {
        checked: item.hasAttribute("checked"),
      }),
      id: l10nId ?? `placeholder:${placeholder}`,
      menu,
    });
  },

  /**
   * @param {string} menu - options_button, context or toolbar_menu.
   * @param {object} options
   * @param {boolean} options.experimental - Whether it has experimental items.
   * @param {?ToolbarAction} [options.on] - The action of the button it was
   *   opened on.
   */
  recordMenuShown(menu, { experimental, on }) {
    Glean.smartWindow.actionsToolbarMenuShown.record({
      button: on ? describeAction(on).source : "none",
      experimental,
      menu,
    });
  },

  /**
   * Sets whether the toolbar always shows, from one of its own controls.
   *
   * @param {boolean} visible
   * @param {string} source - Which control, like toolbar_menu, recorded in
   *   actions_toolbar_visibility.
   */
  setVisible(visible, source) {
    settingSource = source;
    try {
      Services.prefs.setBoolPref(VISIBLE_PREF, visible);
    } finally {
      settingSource = null;
    }
  },
};
