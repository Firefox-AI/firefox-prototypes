/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What the suggestions toolbar's shortcuts saved so far, like presses of
 * Back, shown on the full-page assistant and atop the toolbar's menu.
 */

/** @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsCatalog.sys.mjs" */

const STATS_PREF = "browser.smartwindow.actionsToolbar.savedStats";
const EMPTY_STATS = {
  backPresses: 0,
  backs: 0,
};
// What each total adds to the list of what was saved, in the order shown.
const PARTS = [
  {
    arg: "presses",
    id: "smart-actions-saved-presses",
    value: stats => stats.backPresses,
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
      run: () => {},
      source: "local",
      type: "saved_stats",
    };
  },
};
