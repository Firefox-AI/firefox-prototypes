/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Context menu of the smart actions toolbar. Everyone can turn the toolbar
 * off from it. With the explore pref, the team can also try out what it
 * suggests on real pages and share what the model answered.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs"
 */

const PREFS = {
  autoSuggest: "browser.smartwindow.actionsToolbar.autoSuggest",
  enabled: "browser.smartwindow.actionsToolbar.enabled",
  explore: "browser.smartwindow.actionsToolbar.explore",
  localActions: "browser.smartwindow.actionsToolbar.localActions",
  prompt: "browser.smartwindow.actionsToolbar.prompt",
  skipPlaceholders: "browser.smartwindow.actionsToolbar.skipPlaceholders",
};

const lazy = XPCOMUtils.declareLazy({
  SmartActionsToolbar:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsToolbar.sys.mjs",
  ClipboardHelper: {
    service: "@mozilla.org/widget/clipboardhelper;1",
    iid: Ci.nsIClipboardHelper,
  },
  autoSuggest: { pref: PREFS.autoSuggest },
  explore: { pref: PREFS.explore },
  localActions: { pref: PREFS.localActions },
  prompt: { pref: PREFS.prompt },
  skipPlaceholders: { pref: PREFS.skipPlaceholders },
});

/**
 * Items with data-explore show only with the explore pref. Of those, items
 * with data-for show only for a button whose action has that source, or any
 * source for "action". The prompt submenu gets a checkbox before its
 * separator for each {#key} section of the prompt, which can be left out.
 */
const MARKUP = `
  <menupopup id="smart-actions-context-menu">
    <menuitem data-explore="" data-for="local" disabled="true" role="note"
              data-l10n-id="smart-actions-menu-from-local"/>
    <menuitem data-explore="" data-for="model" disabled="true" role="note"
              data-l10n-id="smart-actions-menu-from-model"/>
    <menuitem data-explore="" data-for="action" data-command="copyAction"
              data-l10n-id="smart-actions-menu-copy-action"/>
    <menuseparator data-explore="" data-for="action"/>
    <menuitem data-explore="" type="checkbox" data-pref="autoSuggest"
              data-l10n-id="smart-actions-menu-auto-suggest"/>
    <menuitem data-explore="" type="checkbox" data-pref="localActions"
              data-l10n-id="smart-actions-menu-local-actions"/>
    <menu data-explore="" data-l10n-id="smart-actions-menu-prompt">
      <menupopup>
        <menuseparator/>
        <menuitem type="checkbox" data-command="useStarters"
                  data-l10n-id="smart-actions-menu-starters"/>
        <menuitem data-command="editPrompt"
                  data-l10n-id="smart-actions-menu-edit-prompt"/>
      </menupopup>
    </menu>
    <menuitem data-explore="" data-command="suggestAgain"
              data-l10n-id="smart-actions-menu-suggest-again"/>
    <menuseparator data-explore=""/>
    <menuitem data-explore="" data-command="copyDetails"
              data-l10n-id="smart-actions-menu-copy-details"/>
    <menuseparator data-explore=""/>
    <menuitem data-command="turnOff"
              data-l10n-id="smart-actions-menu-turn-off"/>
  </menupopup>`;

/**
 * @param {object} value
 */
function copyJSON(value) {
  lazy.ClipboardHelper.copyString(JSON.stringify(value, null, 2));
}

/**
 * @returns {Set<string>} Placeholders the prompt leaves empty.
 */
function skippedPlaceholders() {
  return new Set(lazy.skipPlaceholders.split(",").filter(Boolean));
}

/**
 * Asks for a new prompt. Its one-line field drops line breaks, which the model
 * does without. An empty one goes back to the default prompt.
 *
 * @param {ChromeWindow} win
 */
async function editPrompt(win) {
  const [title, text] = await win.document.l10n.formatValues([
    "smart-actions-edit-prompt-title",
    "smart-actions-edit-prompt-text",
  ]);
  const result = await Services.prompt.asyncPrompt(
    win.browsingContext,
    Services.prompt.MODAL_TYPE_WINDOW,
    title,
    text,
    lazy.prompt,
    null,
    false
  );
  if (!result.getProperty("ok")) {
    return;
  }
  const value = result.getProperty("value");
  if (!value) {
    Services.prefs.clearUserPref(PREFS.prompt);
  } else if (value != lazy.prompt) {
    Services.prefs.setStringPref(PREFS.prompt, value);
  }
}

/**
 * What each data-command item does, given the item and what the button the
 * menu opened on showed then.
 *
 * @type {Record<
 *   string,
 *   (
 *     win: ChromeWindow,
 *     item: XULElement,
 *     shown: ?{ action: ToolbarAction, label: string }
 *   ) => void
 * >}
 */
const COMMANDS = {
  copyAction: (win, item, { action, label }) =>
    copyJSON({
      source: action.source,
      ...(action.suggestion ?? { type: action.type, label }),
    }),
  useStarters: (win, item) => {
    if (item.hasAttribute("checked")) {
      Services.prefs.setStringPref(PREFS.prompt, "");
    } else {
      Services.prefs.clearUserPref(PREFS.prompt);
    }
  },
  editPrompt,
  suggestAgain: win => lazy.SmartActionsToolbar.suggestAgain(win),
  copyDetails: win => copyJSON(lazy.SmartActionsToolbar.debugDetails(win)),
  // TODO: Bug 2090057 - a way back for users once the toolbar is on by default
  turnOff: () => Services.prefs.setBoolPref(PREFS.enabled, false),
};

/**
 * Replaces the prompt submenu's checkboxes with one for each section the
 * prompt has.
 *
 * @param {XULPopupElement} popup - The prompt submenu.
 */
function fillPromptMenu(popup) {
  for (const item of popup.querySelectorAll("[data-placeholder]")) {
    item.remove();
  }
  const separator = popup.querySelector("menuseparator");
  const skipped = skippedPlaceholders();
  const keys = new Set(
    Array.from(lazy.prompt.matchAll(/\{#(\w+)\}/g), ([, key]) => key)
  );
  for (const key of keys) {
    const item = popup.ownerDocument.createXULElement("menuitem");
    item.setAttribute("type", "checkbox");
    // The placeholder's name, as the prompt has it, so not translated.
    item.setAttribute("label", `{${key}}`);
    item.dataset.placeholder = key;
    item.toggleAttribute("checked", !skipped.has(key));
    separator.before(item);
  }
  separator.hidden = !keys.size;
  popup
    .querySelector("[data-command=useStarters]")
    .toggleAttribute("checked", !lazy.prompt);
}

export const SmartActionsMenu = {
  /**
   * @param {Document} doc - A browser window's document.
   * @returns {XULPopupElement} The menu, added to the window.
   */
  create(doc) {
    const win = doc.defaultView;
    const menu = win.MozXULElement.parseXULToFragment(MARKUP).firstElementChild;
    doc.getElementById("mainPopupSet").append(menu);
    // The button's action can change while the menu is open.
    let shown = null;
    menu.addEventListener("popupshowing", event => {
      if (event.target != menu) {
        fillPromptMenu(event.target);
        return;
      }
      const button = menu.triggerNode?.closest("moz-button");
      shown = button && { action: button.smartAction, label: button.label };
      const source = shown?.action.source;
      for (const item of menu.querySelectorAll("[data-explore]")) {
        const { for: shownFor } = item.dataset;
        item.hidden =
          !lazy.explore ||
          (!!shownFor &&
            (!source || (shownFor != "action" && shownFor != source)));
      }
      const prefs = {
        autoSuggest: lazy.autoSuggest,
        localActions: lazy.localActions,
      };
      for (const item of menu.querySelectorAll("[data-pref]")) {
        item.toggleAttribute("checked", prefs[item.dataset.pref]);
      }
    });
    menu.addEventListener("command", ({ target }) => {
      const { command, pref, placeholder } = target.dataset;
      if (pref) {
        Services.prefs.setBoolPref(PREFS[pref], target.hasAttribute("checked"));
      } else if (placeholder) {
        const skipped = skippedPlaceholders();
        if (target.hasAttribute("checked")) {
          skipped.delete(placeholder);
        } else {
          skipped.add(placeholder);
        }
        Services.prefs.setStringPref(
          PREFS.skipPlaceholders,
          [...skipped].join(",")
        );
      } else {
        COMMANDS[command](win, target, shown);
      }
    });
    return menu;
  },
};
