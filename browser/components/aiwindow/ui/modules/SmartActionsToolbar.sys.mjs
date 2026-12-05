/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Toolbar of actions for the http(s) page shown in a Smart Window. A button
 * asks the model for suggestions, which reads the page.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { ACTION_TYPES } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs";

/**
 * @import { Suggestion } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs"
 * @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs"
 */

const TOOLBAR_ID = "smart-actions-toolbar";

/**
 * @typedef {object} SuggestionRequest
 * @property {Suggestion[]} [suggestions] - Absent when the request failed.
 * @property {string} [error] - Why the request failed.
 */

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  generateConversationStartersSidebar:
    "moz-src:///browser/components/aiwindow/models/ConversationSuggestions.sys.mjs",
  generateFromPrompt:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "SmartActionsToolbar",
      maxLogLevelPref: "browser.smartwindow.actionsToolbar.logLevel",
    }),
  actionCount: { pref: "browser.smartwindow.actionsToolbar.actionCount" },
  // Instead of waiting for a click, which sends each new page to the model.
  autoSuggest: { pref: "browser.smartwindow.actionsToolbar.autoSuggest" },
  enabled: {
    pref: "browser.smartwindow.actionsToolbar.enabled",
    onUpdate: () => SmartActionsToolbar.updateAll(),
  },
  // Template for the selected chat model, which answers with JSON actions that
  // each have a type, a label and an optional detail. Empty uses the sidebar
  // conversation starters instead.
  // TODO: Bug 2093449 - review the page content the default prompt includes
  prompt: {
    pref: "browser.smartwindow.actionsToolbar.prompt",
    onUpdate: forgetSuggestions,
  },
  // How long a new page stays before asking on its own, so pages left right
  // away don't ask.
  refreshDelayMs: { pref: "browser.smartwindow.actionsToolbar.refreshDelayMs" },
  // How many pages a window keeps suggestions for.
  suggestionCache: {
    pref: "browser.smartwindow.actionsToolbar.suggestionCache",
  },
});

/** @type {WeakMap<ChromeWindow, object>} */
const windowStates = new WeakMap();

/**
 * Drops every window's suggestions, for a change to what asking would send.
 */
function forgetSuggestions() {
  for (const win of ChromeUtils.nondeterministicGetWeakMapKeys(windowStates)) {
    const state = windowStates.get(win);
    state.requests.clear();
    // So update treats the page as new and asks again if it would.
    state.page = null;
  }
  SmartActionsToolbar.updateAll();
}

/**
 * Actions whose run hasn't settled, which a click doesn't run again.
 *
 * @type {WeakSet<ToolbarAction>}
 */
const runningActions = new WeakSet();

/**
 * @param {ChromeWindow} win
 * @returns {boolean} Whether the toolbar can show in this window, so whether
 *   it needs to follow navigation. Consent is checked per page instead, since
 *   granting it doesn't call update.
 */
function isActive(win) {
  return (
    lazy.enabled &&
    lazy.AIWindow.isAIWindowEnabled() &&
    lazy.AIWindow.isAIWindowActive(win)
  );
}

/**
 * @param {ChromeWindow} win
 * @returns {?string} What the actions depend on, or null when the page can't
 *   have any. Fragment changes keep the same actions.
 */
function contextKey(win) {
  const uri = win.gBrowser.currentURI;
  if (
    !lazy.AIWindow.isEnabled ||
    (!uri.schemeIs("http") && !uri.schemeIs("https"))
  ) {
    return null;
  }
  return uri.specIgnoringRef;
}

/**
 * @param {ChromeWindow} win
 * @param {AbortSignal} signal
 * @returns {Promise<Suggestion[]>}
 */
async function requestSuggestions(win, signal) {
  const suggestions = lazy.prompt
    ? await lazy.generateFromPrompt(
        win,
        lazy.prompt,
        Object.keys(ACTION_TYPES),
        lazy.actionCount,
        signal
      )
    : (
        await lazy.generateConversationStartersSidebar(
          [
            {
              title: win.gBrowser.selectedTab.label,
              url: win.gBrowser.currentURI.spec,
            },
          ],
          lazy.actionCount,
          false,
          null,
          signal
        )
      ).map(({ text, type }) => ({ type, label: text }));
  return suggestions;
}

/**
 * Asks the model for suggestions, which reads the page.
 *
 * @param {ChromeWindow} win
 * @param {object} state
 * @param {number} [delayMs] - How long to wait before asking.
 */
async function suggest(win, state, delayMs = 0) {
  const { page } = state;
  state.controller = new AbortController();
  const { signal } = state.controller;
  state.loadingPage = page;
  SmartActionsToolbar.update(win);
  if (delayMs) {
    await new Promise(resolve => win.setTimeout(resolve, delayMs));
    if (signal.aborted) {
      return;
    }
  }
  /** @type {SuggestionRequest} */
  const request = {};
  try {
    request.suggestions = await requestSuggestions(win, signal);
  } catch (error) {
    if (!signal.aborted) {
      lazy.console.error("Failed to suggest smart actions:", error);
    }
    request.error = String(error);
  }
  if (signal.aborted) {
    return;
  }
  state.loadingPage = null;
  // Kept after a failure too, so the button offers to ask again.
  state.requests.delete(page);
  state.requests.set(page, request);
  if (state.requests.size > lazy.suggestionCache) {
    state.requests.delete(state.requests.keys().next().value);
  }
  SmartActionsToolbar.update(win);
}

/**
 * @param {ChromeWindow} win
 * @param {object} state
 * @returns {ToolbarAction[]} The suggestions for the page, or the button
 *   asking for them, which stays in place while they load and asks again
 *   after a failure or an answer without any.
 */
function suggestionActions(win, state) {
  const request = state.requests.get(state.page);
  const suggestions = request?.suggestions;
  if (suggestions?.length) {
    // Built for the page shown now, so the title has had time to load.
    return suggestions.map(({ type, label, detail }) =>
      ACTION_TYPES[type].build(win, label, detail?.trim() || label)
    );
  }
  const loading = state.loadingPage == state.page;
  let l10nId = "smart-actions-suggest";
  if (loading) {
    l10nId = "smart-actions-suggest-loading";
  } else if (request?.error) {
    l10nId = "smart-actions-suggest-error";
  } else if (suggestions) {
    l10nId = "smart-actions-suggest-empty";
  }
  return [
    {
      l10nId,
      iconSrc: "chrome://browser/skin/smart-window-simplified.svg",
      run: () => {
        if (!loading) {
          suggest(win, state);
        }
      },
    },
  ];
}

/**
 * @param {Document} doc
 * @returns {MozButton} A toolbar button running its current action.
 */
function createButton(doc) {
  const button = doc.createElement("moz-button");
  button.type = "toolbar";
  button.size = "small";
  // Disabling the button while its action runs would drop the focus.
  button.addEventListener("click", async () => {
    const action = button.smartAction;
    if (runningActions.has(action)) {
      return;
    }
    runningActions.add(action);
    try {
      await action.run();
    } finally {
      runningActions.delete(action);
    }
  });
  return button;
}

/**
 * Updates the buttons in place, so a redraw keeps the focus and the labels,
 * and the button in the same place, like the first suggestion after asking
 * for them, stays focused.
 *
 * @param {ChromeWindow} win
 * @param {ToolbarAction[]} actions
 */
function render(win, actions) {
  const doc = win.document;
  let toolbar = doc.getElementById(TOOLBAR_ID);
  if (!toolbar) {
    // TODO: Bug 2092110 - proper toolbar instead of inserting it
    win.windowUtils.loadSheetUsingURIString(
      "chrome://browser/content/aiwindow/smart-actions-toolbar.css",
      Ci.nsIDOMWindowUtils.AUTHOR_SHEET
    );
    toolbar = doc.createXULElement("toolbar");
    toolbar.id = TOOLBAR_ID;
    toolbar.className = "browser-toolbar";
    toolbar.setAttribute("fullscreentoolbar", "true");
    doc.l10n.setAttributes(toolbar, "smart-actions-toolbar");
    doc.getElementById("nav-bar").after(toolbar);
  }
  toolbar.hidden = !actions.length;

  const buttons = [...toolbar.children];
  actions.forEach((action, index) => {
    const button = buttons[index] ?? toolbar.appendChild(createButton(doc));
    button.smartAction = action;
    button.iconSrc = action.iconSrc;
    if (action.l10nId) {
      doc.l10n.setAttributes(button, action.l10nId);
    } else {
      button.removeAttribute("data-l10n-id");
      button.label = action.label;
      // The whole label, when it doesn't fit. An attribute, so that Fluent
      // replaces it when the button gets a Fluent label.
      button.setAttribute("tooltiptext", action.label);
    }
  });
  const removed = buttons.slice(actions.length);
  const hadFocus = removed.some(button => button.contains(doc.activeElement));
  removed.forEach(button => button.remove());
  if (hadFocus) {
    (toolbar.lastElementChild ?? win.gBrowser.selectedBrowser).focus();
  }
}

export const SmartActionsToolbar = {
  /**
   * @param {ChromeWindow} win
   */
  init(win) {
    windowStates.set(win, {
      controller: null,
      listening: false,
      // The page the actions are for, or null when it can't have any.
      page: null,
      // Tabbrowser also sends onLocationChange on tab switches.
      progressListener: { onLocationChange: () => this.update(win) },
      /**
       * The last request for suggestions for each page, oldest first.
       *
       * @type {Map<string, SuggestionRequest>}
       */
      requests: new Map(),
      loadingPage: null,
    });
    this.update(win);
  },

  /**
   * @param {ChromeWindow} win
   */
  uninit(win) {
    const state = windowStates.get(win);
    if (!state) {
      return;
    }
    state.controller?.abort();
    if (state.listening) {
      win.gBrowser.removeProgressListener(state.progressListener);
    }
    windowStates.delete(win);
  },

  updateAll() {
    for (const win of ChromeUtils.nondeterministicGetWeakMapKeys(
      windowStates
    )) {
      if (!win.closed) {
        this.update(win);
      }
    }
  },

  /**
   * Follows navigation only while the toolbar can show, and shows the actions
   * for the page, or hides the toolbar when it has none.
   *
   * @param {ChromeWindow} win
   */
  update(win) {
    const state = windowStates.get(win);
    if (!state) {
      return;
    }
    const listen = isActive(win);
    if (listen !== state.listening) {
      state.listening = listen;
      if (listen) {
        win.gBrowser.addProgressListener(state.progressListener);
      } else {
        win.gBrowser.removeProgressListener(state.progressListener);
      }
    }
    const page = listen ? contextKey(win) : null;
    if (page !== state.page) {
      state.page = page;
      state.controller?.abort();
      state.loadingPage = null;
      if (page && lazy.autoSuggest && !state.requests.get(page)?.suggestions) {
        suggest(win, state, lazy.refreshDelayMs);
        return;
      }
    }
    if (!page) {
      const toolbar = win.document.getElementById(TOOLBAR_ID);
      if (toolbar?.contains(win.document.activeElement)) {
        win.gBrowser.selectedBrowser.focus();
      }
      if (toolbar) {
        toolbar.hidden = true;
      }
      return;
    }
    render(win, suggestionActions(win, state).slice(0, lazy.actionCount));
  },
};
