/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Puts a research-status-bar at the top of Smart Windows for each report that
 * is running or ended unseen. A report started from a window shows in that
 * window only; reports with no window, such as ones cut off by a restart,
 * show in every Smart Window. The bars hide on the Tasks page, which shows
 * the same reports.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  RESEARCH_CHANGED_TOPIC:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  RESEARCH_STATUS:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  ResearchAgent:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  URILoadingHelper: "resource:///modules/URILoadingHelper.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "ResearchStatusBars",
      maxLogLevelPref: "browser.smartwindow.agentUI.logLevel",
    }),
  enabled: {
    pref: "browser.smartwindow.research.enabled",
    onUpdate: () => ResearchStatusBars.updateAll(),
  },
});

const CONTAINER_ID = "research-status-bars";
const TASKS_PAGE_URL = "about:smartwindowtasks";

/**
 * What each bar button does, by the action its event names. Each resolves to
 * whether the action happened.
 *
 * @type {Record<string, (win: ChromeWindow, runId: string) => Promise<boolean>>}
 */
const ACTIONS = {
  stop: (win, runId) => lazy.ResearchAgent.stopResearch(runId),
  retry: (win, runId) => lazy.ResearchAgent.retryResearch(runId),
  "view-progress": async win => {
    win.switchToTabHavingURI(TASKS_PAGE_URL, true);
    return true;
  },
  open: async (win, runId) => {
    const reportURL = lazy.ResearchAgent.reportURL(
      await lazy.ResearchAgent.getRun(runId)
    );
    if (!reportURL) {
      return false;
    }
    lazy.URILoadingHelper.openTrustedLinkIn(win, reportURL, "tab");
    await lazy.ResearchAgent.markSeen([runId]);
    return true;
  },
  dismiss: async (win, runId) => {
    const run = await lazy.ResearchAgent.getRun(runId);
    if (run?.status !== lazy.RESEARCH_STATUS.RUNNING) {
      await lazy.ResearchAgent.markSeen([runId]);
      return true;
    }
    windowStates.get(win)?.dismissed.add(attempt(run));
    ResearchStatusBars.update(win);
    return true;
  },
};

/**
 * @typedef {object} WindowState
 * @property {Set<string>} dismissed - Attempts of running reports hidden in
 *   this window.
 * @property {object} progressListener - Follows tab switches and navigation.
 * @property {number} updates - Counts update() calls, so only the latest
 *   one applies its result.
 */

/** @type {WeakMap<ChromeWindow, WindowState>} */
const windowStates = new WeakMap();
/** @type {Map<string, WeakRef<ChromeWindow>>} run id -> window it started in */
const runWindows = new Map();

const observer = {
  observe() {
    ResearchStatusBars.updateAll();
  },
};
let observing = false;

/**
 * A running bar is dismissed for one attempt, so it comes back on a retry.
 *
 * @param {object} run - A ResearchRun.
 * @returns {string}
 */
function attempt(run) {
  return `${run.id}:${run.progress[0]?.at}`;
}

/**
 * @param {ChromeWindow} win
 * @param {object} run - A ResearchRun.
 * @param {WindowState} state
 * @returns {boolean}
 */
function showsIn(win, run, state) {
  const owner = runWindows.get(run.id)?.deref();
  if (owner && !owner.closed && owner !== win) {
    return false;
  }
  if (run.status === lazy.RESEARCH_STATUS.RUNNING) {
    return !state.dismissed.has(attempt(run));
  }
  state.dismissed.delete(attempt(run));
  return run.status !== lazy.RESEARCH_STATUS.STOPPED && !run.seen;
}

/**
 * @param {ChromeWindow} win
 * @returns {boolean} Whether the window shows bars at all.
 */
function isActive(win) {
  return (
    lazy.enabled &&
    lazy.AIWindow.isAIWindowActive(win) &&
    win.gBrowser.currentURI.spec !== TASKS_PAGE_URL
  );
}

/**
 * @param {ChromeWindow} win
 * @returns {Element}
 */
function getContainer(win) {
  const doc = win.document;
  let container = doc.getElementById(CONTAINER_ID);
  if (!container) {
    container = doc.createXULElement("vbox");
    container.id = CONTAINER_ID;
    for (const [action, run] of Object.entries(ACTIONS)) {
      container.addEventListener(
        `research-status-bar:${action}`,
        async event => {
          const { status } = event.target.run;
          if (await run(win, event.detail.runId)) {
            Glean.smartWindow.researchAction.record({
              surface: "status_bar",
              action: action.replace("-", "_"),
              status,
            });
          }
        }
      );
    }
    doc.getElementById("nav-bar").after(container);
  }
  return container;
}

export const ResearchStatusBars = {
  /**
   * @param {ChromeWindow} win
   */
  init(win) {
    if (!observing) {
      Services.obs.addObserver(observer, lazy.RESEARCH_CHANGED_TOPIC);
      observing = true;
    }
    windowStates.set(win, {
      dismissed: new Set(),
      progressListener: { onLocationChange: () => this.update(win) },
      updates: 0,
    });
    win.gBrowser.addProgressListener(windowStates.get(win).progressListener);
    this.update(win);
  },

  /**
   * @param {ChromeWindow} win
   */
  uninit(win) {
    const state = windowStates.get(win);
    if (state) {
      win.gBrowser.removeProgressListener(state.progressListener);
      windowStates.delete(win);
    }
  },

  /**
   * Shows a report's bar only in the window it was started from.
   *
   * @param {ChromeWindow} win
   * @param {string} runId
   */
  trackRun(win, runId) {
    runWindows.set(runId, new WeakRef(win));
    this.updateAll();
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
   * Adds bars for reports that now show and removes those that no longer do,
   * leaving the rest in place so focus and announcements aren't disturbed.
   *
   * @param {ChromeWindow} win
   */
  async update(win) {
    const state = windowStates.get(win);
    if (!state) {
      return;
    }
    const call = ++state.updates;
    let runs = null;
    if (isActive(win)) {
      try {
        runs = await lazy.ResearchAgent.listRuns();
      } catch (error) {
        lazy.console.error("Could not list research reports", error);
      }
    }
    if (call !== state.updates || !windowStates.has(win)) {
      return;
    }
    // Only a full list says which reports are gone.
    if (runs) {
      const ids = new Set(runs.map(run => run.id));
      for (const id of runWindows.keys()) {
        if (!ids.has(id)) {
          runWindows.delete(id);
        }
      }
    }
    const shown =
      runs && isActive(win) ? runs.filter(run => showsIn(win, run, state)) : [];
    if (!shown.length && !win.document.getElementById(CONTAINER_ID)) {
      return;
    }
    const container = getContainer(win);
    const shownIds = new Set(shown.map(run => run.id));
    let removedFocus = false;
    for (const bar of [...container.children]) {
      if (!shownIds.has(bar.dataset.runId)) {
        removedFocus ||= bar.matches(":focus-within");
        bar.remove();
      }
    }
    const bars = new Map(
      [...container.children].map(bar => [bar.dataset.runId, bar])
    );
    shown.forEach((run, index) => {
      let bar = bars.get(run.id);
      if (!bar) {
        bar = win.document.createElement("research-status-bar");
        bar.dataset.runId = run.id;
      }
      bar.run = { ...run };
      if (container.children[index] !== bar) {
        container.insertBefore(bar, container.children[index] ?? null);
      }
    });
    container.hidden = !shown.length;
    if (removedFocus) {
      if (container.firstElementChild) {
        container.firstElementChild.focusAction();
      } else {
        win.gBrowser.selectedBrowser.focus();
      }
    }
  },
};
