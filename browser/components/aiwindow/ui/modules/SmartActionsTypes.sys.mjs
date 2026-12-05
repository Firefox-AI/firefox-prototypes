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
 * @property {string} iconSrc - Icon shown before the label.
 * @property {() => ?Promise<void>} run - Called on click, and not again until
 *   a returned promise settles.
 */

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  AIWindowUI:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs",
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
function jumpAction(win, label, text) {
  const fragment = text.startsWith("#")
    ? text
    : `#:~:text=${encodeURIComponent(text.replace(/\s+/g, " ")).replace(/-/g, "%2D")}`;
  return {
    label,
    iconSrc: "chrome://global/skin/icons/arrow-down.svg",
    run: () => {
      const browser = win.gBrowser.selectedBrowser;
      browser.loadURI(
        Services.io.newURI(win.gBrowser.currentURI.specIgnoringRef + fragment),
        { triggeringPrincipal: browser.contentPrincipal }
      );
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
