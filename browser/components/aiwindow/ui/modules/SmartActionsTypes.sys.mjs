/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * The types of action the smart actions toolbar can show, which both its
 * local actions and the model's suggestions are.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @typedef {object} ToolbarAction
 * @property {string} [label] - Button text from a model.
 * @property {string} [l10nId] - Fluent id giving the button its label and
 *   tooltip, used instead of label.
 * @property {object} [l10nArgs] - Arguments for l10nId.
 * @property {string} iconSrc - Icon shown before the label.
 * @property {string} [popup] - What kind of popup the button opens.
 * @property {string} [type] - The Smart Window feature it offers, as a key of
 *   ACTION_TYPES, so the model's suggestions don't repeat a local one.
 * @property {string} [detail] - Where a jump goes, so the model's jump to
 *   where a local one goes doesn't show twice.
 * @property {"local" | "model"} [source] - Whether the browser found it on
 *   the device, from what it knows about the page, or the model suggested
 *   it. The button asking for suggestions has none.
 * @property {Suggestion} [suggestion] - What the model answered, for a model's
 *   action.
 * @property {() => ?Promise<void>} run - Called on click, and not again until
 *   a returned promise settles.
 */

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  AIWindowUI:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs",
  MONITOR_WIDGET_ID:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowToolbarButtons.sys.mjs",
  MonitorPanel:
    "moz-src:///browser/components/aiwindow/ui/modules/MonitorPanel.sys.mjs",
  aitabEnabled: { pref: "browser.smartwindow.aitab.enabled" },
});

/**
 * Each type of action: how to build it, and whether the Smart Window feature
 * it offers is available in the window. Types that can run their label
 * ignore the detail, so a generated detail can't make a button do something
 * other than what it says.
 *
 * @type {Record<
 *   string,
 *   {
 *     build: (
 *       win: ChromeWindow,
 *       label: string,
 *       detail: string
 *     ) => ToolbarAction,
 *     available?: (win: ChromeWindow) => boolean,
 *   }
 * >}
 */
export const ACTION_TYPES = {
  chat: { build: chatAction },
  jump: { build: jumpAction },
  search: { build: searchAction },
  smart_page: {
    build: smartPageSuggestion,
    available: () => lazy.aitabEnabled,
  },
  watch: {
    build: watchSuggestion,
    // Monitors open from the Tasks button, so there is none without it.
    available: win => !!win.document.getElementById(lazy.MONITOR_WIDGET_ID),
  },
};

/**
 * @param {ChromeWindow} win
 * @param {string} label - Button text, also the message sent.
 * @returns {ToolbarAction} Starts a sidebar chat about this page.
 */
function chatAction(win, label) {
  const url = win.gBrowser.currentURI.spec;
  return {
    label,
    iconSrc: "chrome://browser/content/aiwindow/assets/ask-icon.svg",
    run: () =>
      lazy.AIWindowUI.submitToNewSidebarChat(win, {
        text: label,
        submitType: "toolbar",
        contextMentions: [
          { type: "currentTab", url, label: win.gBrowser.selectedTab.label },
        ],
        contextPageUrl: URL.parse(url),
      }),
  };
}

/**
 * @param {ChromeWindow} win
 * @param {string} label - Button text.
 * @param {string} text - The #id of a section the page links to, or text on
 *   the page to scroll to and highlight.
 * @returns {ToolbarAction} Scrolls to that part of the page.
 */
export function jumpAction(win, label, text) {
  const fragment = text.startsWith("#")
    ? text
    : `#:~:text=${encodeURIComponent(text.replace(/\s+/g, " ")).replace(/-/g, "%2D")}`;
  return {
    label,
    detail: text,
    iconSrc: "chrome://global/skin/icons/arrow-down.svg",
    run: () => {
      const browser = win.gBrowser.selectedBrowser;
      browser.loadURI(
        Services.io.newURI(win.gBrowser.currentURI.specIgnoringRef + fragment),
        { triggeringPrincipal: browser.contentPrincipal }
      );
      // Like a skip link, so keyboard and screen reader users continue there.
      browser.focus();
    },
  };
}

/**
 * @param {ChromeWindow} win
 * @param {string} label - Button text, also the search terms.
 * @returns {ToolbarAction} Searches with the default engine.
 */
function searchAction(win, label) {
  return {
    label,
    iconSrc: "chrome://global/skin/icons/search-glass.svg",
    // TODO: Bug 2092650 - proper search access point instead of the assistant
    run: () => lazy.AIWindow.performSearch(label, win),
  };
}

/**
 * @param {ChromeWindow} win
 * @param {ToolbarAction[]} local - The toolbar's local actions.
 * @returns {string[]} Keys of ACTION_TYPES the model can suggest: those whose
 *   feature is available and that the local actions don't already offer.
 */
export function suggestionTypes(win, local) {
  // A local question leaves room for the model's own.
  const shown = new Set(
    local.filter(action => action.type != "chat").map(action => action.type)
  );
  return Object.keys(ACTION_TYPES).filter(
    type => !shown.has(type) && (ACTION_TYPES[type].available?.(win) ?? true)
  );
}

/**
 * @param {ChromeWindow} win
 * @param {string} label - Button text.
 * @param {string} condition - What to watch for, which the user reviews in
 *   the create form.
 * @returns {ToolbarAction} Opens the monitor create form for this page.
 */
export function watchSuggestion(win, label, condition) {
  return {
    type: "watch",
    label,
    iconSrc: "chrome://browser/content/aiwindow/assets/agent-watch.svg",
    popup: "dialog",
    run: () => lazy.MonitorPanel.showCreateForm(win, { condition }),
  };
}

/**
 * @param {ChromeWindow} win
 * @param {string} label - Button text, also what the page focuses on.
 * @returns {ToolbarAction} Makes a Smart Page from this page.
 */
export function smartPageSuggestion(win, label) {
  const url = win.gBrowser.currentURI.spec;
  return {
    type: "smart_page",
    label,
    iconSrc: "chrome://browser/content/aiwindow/assets/smart-page-16.svg",
    // Settles once the page is made or stopped, so a click meanwhile doesn't
    // start another.
    run: () => lazy.AIWindow.createAITab(win, [url], "toolbar", label),
  };
}
