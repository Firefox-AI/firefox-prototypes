/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What the suggestions toolbar's shortcuts saved so far, like presses of
 * Back, shown on the full-page assistant and atop the toolbar's menu.
 */

/** @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsCatalog.sys.mjs" */

const STATS_PREF = "browser.smartwindow.actionsToolbar.savedStats";
const ODOMETER_PANEL_ID = "smart-actions-odometer-panel";
const ODOMETER_URL =
  "chrome://browser/content/aiwindow/components/smart-actions-odometer.mjs";
// Totals worth a word of celebration.
const MILESTONES = [10, 25, 50, 100, 250, 500, 1000];

/**
 * How long a shortcut's button says what it saved before offering the way
 * back.
 */
export const CONFIRM_MS = 2500;
const EMPTY_STATS = {
  backPresses: 0,
  backs: 0,
  groupedTabs: 0,
  groups: 0,
  journeyTabs: 0,
  journeys: 0,
  jumps: 0,
  screens: 0,
  seeks: 0,
  videoSeconds: 0,
};
// What each total adds to the list of what was saved, in the order shown.
const PARTS = [
  {
    arg: "screens",
    id: "smart-actions-saved-screens",
    value: stats => stats.screens,
  },
  {
    arg: "minutes",
    id: "smart-actions-saved-minutes",
    value: stats => Math.round(stats.videoSeconds / 60),
  },
  {
    arg: "presses",
    id: "smart-actions-saved-presses",
    value: stats => stats.backPresses,
  },
  {
    arg: "tabs",
    id: "smart-actions-saved-grouped",
    value: stats => stats.groupedTabs,
  },
  {
    arg: "tabs",
    id: "smart-actions-saved-journeys",
    value: stats => stats.journeyTabs,
  },
];

/**
 * @returns {typeof EMPTY_STATS} What the shortcuts have saved so far.
 */
function readStats() {
  try {
    return {
      ...EMPTY_STATS,
      ...JSON.parse(Services.prefs.getStringPref(STATS_PREF, "{}")),
    };
  } catch {
    return { ...EMPTY_STATS };
  }
}

/**
 * @param {Partial<typeof EMPTY_STATS>} added - Counts to add.
 * @returns {typeof EMPTY_STATS} The totals.
 */
export function addStats(added) {
  const stats = readStats();
  for (const [key, value] of Object.entries(added)) {
    stats[key] += value;
  }
  Services.prefs.setStringPref(STATS_PREF, JSON.stringify(stats));
  return stats;
}

/**
 * @param {number} before
 * @param {number} after
 * @returns {?number} A milestone the total just passed.
 */
export function milestoneBetween(before, after) {
  return MILESTONES.findLast(mark => before < mark && after >= mark) ?? null;
}

/**
 * @param {Document} doc
 * @param {number} to - The number to count up to.
 * @param {(value: number) => {id: string, args: object}} message - The label
 *   showing a value.
 * @returns {Promise<string[]>} The labels counting up to `to`.
 */
export async function countFrames(doc, to, message) {
  const steps = Math.min(to, 12);
  const values = Array.from({ length: steps }, (_, step) =>
    Math.max(1, Math.round((to * (step + 1)) / steps))
  );
  const messages = await doc.l10n.formatMessages(values.map(message));
  return messages.map(
    ({ attributes }) => attributes.find(({ name }) => name == "label")?.value
  );
}

/**
 * @param {Document} doc
 * @param {typeof EMPTY_STATS} stats
 * @returns {Promise<string>} What they saved, like "7 screens, 12 minutes of
 *   video and 2 presses of Back".
 */
async function savedParts(doc, stats) {
  const shown = PARTS.filter(part => part.value(stats) > 0);
  const parts = await doc.l10n.formatValues(
    shown.map(part => ({
      args: { [part.arg]: part.value(stats) },
      id: part.id,
    }))
  );
  return new Intl.ListFormat(Services.locale.appLocaleAsBCP47, {
    type: "conjunction",
  }).format(parts);
}

export const SmartActionsSaved = {
  /**
   * @param {number} presses - How many times Back would have gone where
   *   Back to results went.
   */
  recordBack(presses) {
    if (presses > 1) {
      addStats({ backPresses: presses, backs: 1 });
    }
  },

  /**
   * @param {number} tabs - How many tabs a suggested group took.
   */
  recordGroup(tabs) {
    addStats({ groupedTabs: tabs, groups: 1 });
  },

  /**
   * @param {number} tabs - How many tabs picking up a journey brought back.
   */
  recordJourney(tabs) {
    addStats({ journeyTabs: tabs, journeys: 1 });
  },

  /**
   * @param {Document} doc
   * @returns {Promise<?string>} What the shortcuts have saved so far, for the
   *   bar's menu.
   */
  async savedSoFar(doc) {
    const stats = readStats();
    return PARTS.some(part => part.value(stats) > 0)
      ? savedParts(doc, stats)
      : null;
  },

  /**
   * Opens a panel under the button with an odometer of the totals, rolling
   * up each time it opens.
   *
   * @param {?Element} anchor - The button that opens it.
   */
  async showOdometer(anchor) {
    if (!anchor) {
      return;
    }
    const doc = anchor.ownerDocument;
    const win = doc.defaultView;
    if (!win.customElements.get("smart-actions-odometer")) {
      const script = doc.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "script"
      );
      script.type = "module";
      script.src = ODOMETER_URL;
      doc.head.append(script);
      await win.customElements.whenDefined("smart-actions-odometer");
    }
    let panel = doc.getElementById(ODOMETER_PANEL_ID);
    if (!panel) {
      panel = doc.createXULElement("panel");
      panel.id = ODOMETER_PANEL_ID;
      panel.setAttribute("type", "arrow");
      panel.setAttribute("role", "dialog");
      doc.getElementById("mainPopupSet").append(panel);
    }
    panel.replaceChildren(doc.createElement("smart-actions-odometer"));
    panel.openPopup(anchor, "bottomleft topleft");
  },

  /**
   * @returns {typeof EMPTY_STATS} The totals so far, for the odometer.
   */
  totals() {
    return readStats();
  },

  /**
   * @param {Document} doc
   * @returns {Promise<?ToolbarAction>} What the shortcuts have saved so far,
   *   for the full-page assistant, which has no page to suggest for.
   */
  async statsAction(doc) {
    const stats = readStats();
    const largest = Math.max(...PARTS.map(part => part.value(stats)));
    if (largest <= 0) {
      return null;
    }
    const parts = await savedParts(doc, stats);
    return {
      countUp: {
        // Every total counts up together, the largest setting the pace.
        frames: async frameDoc => {
          const steps = Math.min(largest, 12);
          const labels = [];
          for (let step = 1; step <= steps; step++) {
            const scaled = Object.fromEntries(
              Object.entries(stats).map(([key, value]) => [
                key,
                Math.round((value * step) / steps),
              ])
            );
            const [message] = await frameDoc.l10n.formatMessages([
              {
                args: { parts: await savedParts(frameDoc, scaled) },
                id: "smart-actions-saved-stats",
              },
            ]);
            labels.push(
              message.attributes.find(({ name }) => name == "label")?.value
            );
          }
          return labels;
        },
        key: `stats-${parts}`,
      },
      iconSrc: "chrome://browser/skin/smart-window-simplified.svg",
      l10nArgs: { parts },
      l10nId: "smart-actions-saved-stats",
      popup: "dialog",
      run: event =>
        this.showOdometer(event?.target?.closest("moz-button") ?? null),
      source: "local",
      type: "saved_stats",
    };
  },
};
