/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Toolbar of actions for the http(s) page shown in a Smart Window. Smart
 * Window features that fit the page come first, from what the browser already
 * knows about it, so nothing leaves the device until a click. A button asks
 * the model for suggestions, which reads the page.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import {
  ACTION_TYPES,
  jumpAction,
  smartPageSuggestion,
  suggestionTypes,
  watchSuggestion,
} from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs";
import {
  KINDS,
  pageInfo,
} from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsKinds.sys.mjs";

/**
 * @import { PageInfo } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsKinds.sys.mjs"
 * @import { Suggestion } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs"
 * @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsTypes.sys.mjs"
 */

const TOOLBAR_ID = "smart-actions-toolbar";
// How many Smart Page actions a page gets, so other actions still show.
const MAX_SMART_PAGES = 3;

/**
 * @typedef {object} SuggestionRequest
 * @property {object} settings - The prefs besides the prompt that it was made
 *   with.
 * @property {Suggestion[]} [suggestions] - Absent when the request failed.
 * @property {string} [error] - Why the request failed.
 * @property {?string} [model] - The chat model asked.
 * @property {?string} [answer] - The model's answer as it came, with any
 *   suggestions that were dropped.
 * @property {number} [durationMs] - How long reading the page and asking
 *   took.
 */

const lazy = XPCOMUtils.declareLazy({
  AITab: "moz-src:///browser/components/aiwindow/models/aitab/AITab.sys.mjs",
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  generateConversationStartersSidebar:
    "moz-src:///browser/components/aiwindow/models/ConversationSuggestions.sys.mjs",
  generateFromPrompt:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  MonitorPanel:
    "moz-src:///browser/components/aiwindow/ui/modules/MonitorPanel.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  SmartActionsMenu:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsMenu.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "SmartActionsToolbar",
      maxLogLevelPref: "browser.smartwindow.actionsToolbar.logLevel",
    }),
  actionCount: { pref: "browser.smartwindow.actionsToolbar.actionCount" },
  // How many buttons fit with their whole labels.
  maxButtons: { pref: "browser.smartwindow.actionsToolbar.maxButtons" },
  // Instead of waiting for a click, which sends each new page to the model.
  autoSuggest: { pref: "browser.smartwindow.actionsToolbar.autoSuggest" },
  enabled: {
    pref: "browser.smartwindow.actionsToolbar.enabled",
    onUpdate: () => SmartActionsToolbar.updateAll(),
  },
  // Off shows only the model's suggestions, which then can offer the features
  // local actions would.
  showLocalActions: {
    pref: "browser.smartwindow.actionsToolbar.localActions",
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
  // Comma-separated placeholders the prompt leaves empty, to compare what the
  // model suggests from less of the page.
  skipPlaceholders: {
    pref: "browser.smartwindow.actionsToolbar.skipPlaceholders",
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
 * What each window's buttons are running, by what they do rather than by
 * action, since a redraw rebuilds the actions while a Smart Page is still
 * being made. A click doesn't start one of these again.
 *
 * @type {WeakMap<Document, Set<string>>}
 */
const runningActions = new WeakMap();

/**
 * @param {ChromeWindow} win
 * @param {PageInfo} info
 * @returns {?ToolbarAction} Opens the monitor create form on a page that
 *   changes over time.
 */
function watchAction(win, info) {
  if (!ACTION_TYPES.watch.available(win)) {
    return null;
  }
  const [l10nId, conditionId, l10nArgs] = KINDS[info.kind]?.watch?.(info) || [];
  return (
    l10nId && {
      ...watchSuggestion(win),
      l10nId,
      l10nArgs,
      run: async () =>
        lazy.MonitorPanel.showCreateForm(win, {
          condition: await win.document.l10n.formatValue(conditionId, l10nArgs),
        }),
    }
  );
}

/**
 * @param {MozBrowser} browser - A browser whose page now declares more.
 */
function redrawWindow(browser) {
  SmartActionsToolbar.update(browser.documentGlobal);
}

/**
 * @param {ChromeWindow} win
 * @param {string} kind
 * @returns {MozBrowser[]} The window's browsers showing a page of that kind.
 */
function sameKindBrowsers(win, kind) {
  return win.gBrowser.tabs
    .filter(
      tab =>
        !tab.closing && pageInfo(tab.linkedBrowser, redrawWindow).kind == kind
    )
    .map(tab => tab.linkedBrowser);
}

/**
 * @param {nsIURI} uri
 * @returns {string} Its site, like amazon.com for www.amazon.com.
 */
function siteName(uri) {
  return lazy.BrowserUtils.formatURIForDisplay(uri, { onlyBaseDomain: true });
}

/**
 * @param {ChromeWindow} win
 * @param {PageInfo} info
 * @returns {ToolbarAction[]} The Smart Pages to offer for the page: comparing
 *   it with the other open pages of its kind, then what its kind can make
 *   from it alone, each with a focus from what the page declares.
 */
function smartPageActions(win, info) {
  const kind = KINDS[info.kind];
  if (!ACTION_TYPES.smart_page.available(win) || !kind) {
    return [];
  }
  const url = win.gBrowser.currentURI.spec;
  const pages = (kind.smartPages?.(info) ?? [])
    .filter(Boolean)
    .map(([l10nId, l10nArgs]) => ({
      ...smartPageSuggestion(win),
      l10nId,
      l10nArgs,
      run: async () =>
        lazy.AIWindow.createAITab(
          win,
          [url],
          "toolbar",
          await win.document.l10n.formatValue(`${l10nId}-focus`, l10nArgs)
        ),
    }));
  const compare = kind.compare && compareAction(win, info);
  return [compare, ...pages].filter(Boolean).slice(0, MAX_SMART_PAGES);
}

/**
 * @param {ChromeWindow} win
 * @param {PageInfo} info
 * @returns {ToolbarAction[]} Questions about the page its kind asks in a new
 *   sidebar chat, labelled from what the page declares.
 */
function chatActions(win, info) {
  return (KINDS[info.kind]?.chats?.(info) ?? [])
    .filter(Boolean)
    .map(([l10nId, l10nArgs]) => ({
      ...ACTION_TYPES.chat.build(win, ""),
      type: "chat",
      label: undefined,
      l10nId,
      l10nArgs,
      run: async () =>
        ACTION_TYPES.chat
          .build(
            win,
            await win.document.l10n.formatValue(`${l10nId}-message`, l10nArgs)
          )
          .run(),
    }));
}

/**
 * @param {ChromeWindow} win
 * @param {PageInfo} info
 * @returns {?ToolbarAction} Makes a Smart Page comparing this page with the
 *   others of its kind open in the window, naming the one other by its brand,
 *   the first word of its name or its site, whichever first tells them apart.
 */
function compareAction(win, info) {
  const browsers = sameKindBrowsers(win, info.kind);
  const count = lazy.AITab.selectContextUrls(
    browsers.map(browser => browser.currentURI.spec)
  ).length;
  if (count >= 2) {
    const others = browsers.filter(
      browser => browser != win.gBrowser.selectedBrowser
    );
    const other = count == 2 && others.length == 1 && others[0];
    const otherInfo = other && pageInfo(other, redrawWindow);
    let name = otherInfo?.brand != info.brand && otherInfo?.brand;
    if (!name && otherInfo?.line != info.line) {
      name = otherInfo.line;
    }
    // The site comes from the address, so it's named even with nothing
    // declared, like on a store's page.
    const site = other && siteName(other.currentURI);
    if (!name && site != siteName(win.gBrowser.currentURI)) {
      name = site;
    }
    return {
      ...smartPageSuggestion(win),
      ...(name
        ? { l10nId: "smart-actions-compare-with", l10nArgs: { name } }
        : { l10nId: "smart-actions-compare", l10nArgs: { count } }),
      // The tabs can change while the button shows the same count.
      run: () =>
        lazy.AIWindow.createAITab(
          win,
          sameKindBrowsers(win, info.kind).map(
            browser => browser.currentURI.spec
          ),
          "toolbar"
        ),
    };
  }
  return null;
}

/**
 * @param {ChromeWindow} win
 * @returns {?ToolbarAction} Goes back to the search results this tab came
 *   from, when they are further back than the Back button goes.
 */
function backToResultsAction(win) {
  const browser = win.gBrowser.selectedBrowser;
  const history = browser.browsingContext.sessionHistory;
  const isResults = index =>
    !!lazy.SearchService.parseSubmissionURL(
      history.getEntryAtIndex(index).URI.spec
    )?.terms;
  // Back already goes there, or this is a search itself.
  if (
    isResults(history.index) ||
    (history.index >= 1 && isResults(history.index - 1))
  ) {
    return null;
  }
  for (let index = history.index - 2; index >= 0; index--) {
    if (isResults(index)) {
      return {
        l10nId: "smart-actions-back-to-results",
        iconSrc: "chrome://browser/skin/back.svg",
        run: () => {
          browser.gotoIndex(index);
          browser.focus();
        },
      };
    }
  }
  return null;
}

/**
 * @param {ChromeWindow} win
 * @returns {ToolbarAction[]} Actions from what the browser knows about the
 *   page and the window, so they show right away and send nothing until
 *   clicked: going back to a search, the Smart Window features that fit, and
 *   jumping to the steps of a recipe or how-to.
 */
function localActions(win) {
  // Read either way, for the debugging details.
  const info = pageInfo(win.gBrowser.selectedBrowser, redrawWindow);
  if (!lazy.showLocalActions) {
    return [];
  }
  return [
    backToResultsAction(win),
    ...smartPageActions(win, info),
    watchAction(win, info),
    info.steps && {
      ...jumpAction(win, undefined, info.steps),
      l10nId: KINDS[info.kind].jump,
    },
    ...chatActions(win, info),
  ]
    .filter(Boolean)
    .map(action => ({ ...action, source: "local" }));
}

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
 * @param {SuggestionRequest} request - Records what was sent and answered.
 * @returns {Promise<Suggestion[]>}
 */
async function requestSuggestions(win, signal, request) {
  const suggestions = lazy.prompt
    ? await lazy.generateFromPrompt(
        win,
        lazy.prompt,
        suggestionTypes(win, localActions(win)),
        lazy.actionCount,
        signal,
        request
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
  const request = {
    // Read before asking, which is also what makes changing them forget the
    // suggestions: a lazy pref only watches for changes once it's read.
    settings: { skipPlaceholders: lazy.skipPlaceholders },
  };
  const start = ChromeUtils.now();
  try {
    request.suggestions = await requestSuggestions(win, signal, request);
  } catch (error) {
    if (!signal.aborted) {
      lazy.console.error("Failed to suggest smart actions:", error);
    }
    request.error = String(error);
  }
  if (signal.aborted) {
    return;
  }
  request.durationMs = Math.round(ChromeUtils.now() - start);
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
 * @param {ToolbarAction[]} local - The toolbar's local actions, which the
 *   suggestions don't repeat.
 * @returns {ToolbarAction[]} The suggestions for the page, or the button
 *   asking for them, which stays in place while they load and asks again
 *   after a failure or an answer without any.
 */
function suggestionActions(win, state, local) {
  const types = suggestionTypes(win, local);
  const localJump = local.find(action => action.detail)?.detail;
  const request = state.requests.get(state.page);
  const suggestions = request?.suggestions?.filter(
    ({ type, detail }) =>
      types.includes(type) &&
      !(type == "jump" && localJump && detail?.trim() == localJump)
  );
  if (suggestions?.length) {
    // Built for the page shown now, so the title has had time to load.
    return suggestions.map(suggestion => ({
      ...ACTION_TYPES[suggestion.type].build(
        win,
        suggestion.label,
        suggestion.detail?.trim() || suggestion.label
      ),
      type: suggestion.type,
      source: "model",
      suggestion,
    }));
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
    const key = action.type ?? action.l10nId ?? action.label;
    if (!runningActions.has(doc)) {
      runningActions.set(doc, new Set());
    }
    const running = runningActions.get(doc);
    if (running.has(key)) {
      return;
    }
    running.add(key);
    try {
      await action.run();
    } finally {
      running.delete(key);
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
    toolbar.setAttribute("context", lazy.SmartActionsMenu.create(doc).id);
  }
  toolbar.hidden = !actions.length;

  const buttons = [...toolbar.children];
  const keyOf = action => action.l10nId ?? action.label;
  const focused = buttons.find(button => button.contains(doc.activeElement));
  const focusedKey = focused && keyOf(focused.smartAction);
  actions.forEach((action, index) => {
    const button = buttons[index] ?? toolbar.appendChild(createButton(doc));
    button.smartAction = action;
    button.iconSrc = action.iconSrc;
    button.ariaHasPopup = action.popup ?? null;
    if (action.l10nId) {
      doc.l10n.setAttributes(button, action.l10nId, action.l10nArgs);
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
  } else if (focused && keyOf(focused.smartAction) != focusedKey) {
    // An action showing up before the focused one, like one from metadata
    // read late, moves it to the next button, and the focus follows it.
    [...toolbar.children]
      .find(button => keyOf(button.smartAction) == focusedKey)
      ?.focus();
  }
}

/**
 * @param {ChromeWindow} win
 * @param {object} state
 * @param {boolean} follow
 */
function followNavigation(win, state, follow) {
  state.listening = follow;
  const { gBrowser } = win;
  if (follow) {
    gBrowser.addProgressListener(state.progressListener);
    gBrowser.addTabsProgressListener(state.tabsProgressListener);
    gBrowser.tabContainer.addEventListener("TabClose", state.onTabClose);
  } else {
    gBrowser.removeProgressListener(state.progressListener);
    gBrowser.removeTabsProgressListener(state.tabsProgressListener);
    gBrowser.tabContainer.removeEventListener("TabClose", state.onTabClose);
  }
}

export const SmartActionsToolbar = {
  /**
   * @param {ChromeWindow} win
   */
  init(win) {
    // Other tabs decide whether to compare open pages.
    const updateIfComparing = () => {
      if (
        KINDS[pageInfo(win.gBrowser.selectedBrowser, redrawWindow).kind]
          ?.compare
      ) {
        this.update(win);
      }
    };
    windowStates.set(win, {
      controller: null,
      listening: false,
      // The page the actions are for, or null when it can't have any.
      page: null,
      // Tabbrowser also sends onLocationChange on tab switches.
      progressListener: { onLocationChange: () => this.update(win) },
      tabsProgressListener: {
        onLocationChange: (browser, webProgress) => {
          if (
            webProgress.isTopLevel &&
            browser != win.gBrowser.selectedBrowser
          ) {
            updateIfComparing();
          }
        },
      },
      onTabClose: updateIfComparing,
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
      followNavigation(win, state, false);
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
      followNavigation(win, state, listen);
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
    const suggested = suggestionActions(win, state, localActions(win)).slice(
      0,
      lazy.actionCount
    );
    // Local actions come first, leaving room for the suggest button or at
    // least one suggestion.
    const local = localActions(win).slice(
      0,
      lazy.maxButtons - Math.min(1, suggested.length)
    );
    render(win, [...local, ...suggested].slice(0, lazy.maxButtons));
  },

  /**
   * Asks the model for the page's suggestions again, even while it answers.
   *
   * @param {ChromeWindow} win
   */
  suggestAgain(win) {
    const state = windowStates.get(win);
    if (state?.page) {
      state.controller?.abort();
      suggest(win, state);
    }
  },

  /**
   * @param {ChromeWindow} win
   * @returns {object} What the toolbar shows for the page and why, to share
   *   when trying out suggestions, without the page text the prompt read.
   *   Changing the prompt or what it leaves out drops the requests, so those
   *   prefs are the ones the request used.
   */
  debugDetails(win) {
    const state = windowStates.get(win);
    const toolbar = win.document.getElementById(TOOLBAR_ID);
    const request = state?.requests.get(state.page);
    return {
      page: state?.page,
      pageInfo: pageInfo(win.gBrowser.selectedBrowser, redrawWindow),
      actions: [...(toolbar?.children ?? [])].map(button => ({
        source: button.smartAction.source,
        type: button.smartAction.type,
        label: button.label,
      })),
      // The answer has the suggestions.
      request: request && { ...request, suggestions: undefined },
      prefs: {
        autoSuggest: lazy.autoSuggest,
        localActions: lazy.showLocalActions,
        actionCount: lazy.actionCount,
        prompt: Services.prefs.prefHasUserValue(
          "browser.smartwindow.actionsToolbar.prompt"
        )
          ? lazy.prompt
          : "default",
      },
    };
  },
};
