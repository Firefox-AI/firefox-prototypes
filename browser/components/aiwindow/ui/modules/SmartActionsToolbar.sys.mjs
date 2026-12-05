/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Toolbar of actions for the http(s) page shown in a Smart Window.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { ACTION_TYPES } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs";

/**
 * @import { Suggestion } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs"
 * @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs"
 */

const TOOLBAR_ID = "smart-actions-toolbar";

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  generateConversationStartersSidebar:
    "moz-src:///browser/components/aiwindow/models/ConversationSuggestions.sys.mjs",
  generateFromPrompt:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  actionCount: { pref: "browser.smartwindow.actionsToolbar.actionCount" },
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
    onUpdate: () => {
      loadedKeys = new WeakMap();
      SmartActionsToolbar.updateAll();
    },
  },
  refreshDelayMs: { pref: "browser.smartwindow.actionsToolbar.refreshDelayMs" },
});

/** @type {WeakMap<ChromeWindow, object>} */
const windowStates = new WeakMap();

// TODO: Bug 2092109 - proper cache including titles to reuse actions
/**
 * Context key each window last loaded actions for.
 *
 * @type {WeakMap<ChromeWindow, ?string>}
 */
let loadedKeys = new WeakMap();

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
 * @returns {Promise<ToolbarAction[]>}
 */
async function suggestActions(win, signal) {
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
  // Built after generating, so the page title has had time to load.
  return suggestions
    .slice(0, lazy.actionCount)
    .map(({ type, label, detail }) =>
      ACTION_TYPES[type].build(win, label, detail?.trim?.() || label)
    );
}

/**
 * @param {ChromeWindow} win
 * @param {?ToolbarAction[]} actions - null while loading.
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

  if (!actions) {
    const loading = doc.createElement("span");
    loading.className = "smart-actions-loading";
    doc.l10n.setAttributes(loading, "smart-actions-loading");
    toolbar.replaceChildren(loading);
    toolbar.hidden = false;
    return;
  }
  toolbar.replaceChildren(
    ...actions.map(action => {
      const button = doc.createElement("moz-button");
      button.type = "toolbar";
      button.size = "small";
      button.iconSrc = action.iconSrc;
      button.label = action.label;
      button.title = action.label;
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await action.run();
        } finally {
          button.disabled = false;
        }
      });
      return button;
    })
  );
  toolbar.hidden = !actions.length;
}

export const SmartActionsToolbar = {
  /**
   * @param {ChromeWindow} win
   */
  init(win) {
    windowStates.set(win, {
      controller: null,
      listening: false,
      // Tabbrowser also sends onLocationChange on tab switches.
      progressListener: { onLocationChange: () => this.update(win) },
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
   * Follows navigation only while the toolbar can show. When the context key
   * changed, hides the toolbar or loads new actions.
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
    const key = listen ? contextKey(win) : null;
    if (key === loadedKeys.get(win)) {
      return;
    }
    loadedKeys.set(win, key);
    state.controller?.abort();
    if (!key) {
      const toolbar = win.document.getElementById(TOOLBAR_ID);
      if (toolbar) {
        toolbar.hidden = true;
      }
      return;
    }

    state.controller = new AbortController();
    const { signal } = state.controller;
    render(win, null);
    win.setTimeout(async () => {
      if (signal.aborted) {
        return;
      }
      let actions = [];
      try {
        actions = await suggestActions(win, signal);
      } catch (error) {
        if (!signal.aborted) {
          console.error("Failed to suggest smart actions:", error);
        }
      }
      if (!signal.aborted) {
        render(win, actions);
      }
    }, lazy.refreshDelayMs);
  },
};
