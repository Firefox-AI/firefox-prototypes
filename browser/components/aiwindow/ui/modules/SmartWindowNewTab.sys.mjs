/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What New Tab in a classic window shows of Smart Window's own new tab: prompts
 * to start a chat with, and journeys to jump back into. Neither asks a model
 * until someone selects one.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @import { AIWindow } from "chrome://browser/content/aiwindow/components/ai-window.mjs"
 */

const lazy = XPCOMUtils.declareLazy({
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  AIWindowUI:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs",
  JourneyManager:
    "moz-src:///browser/components/aiwindow/models/memories/journeys/JourneyManager.sys.mjs",
  NewTabStarterGenerator:
    "moz-src:///browser/components/aiwindow/models/ConversationSuggestions.sys.mjs",
  parsePrefList:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  PersonalizedNewTab:
    "moz-src:///browser/components/aiwindow/ui/modules/PersonalizedNewTab.sys.mjs",
  ResumeActivity:
    "moz-src:///browser/components/aiwindow/ui/modules/ResumeActivity.sys.mjs",
  ToolTabActions:
    "moz-src:///browser/components/aiwindow/ui/modules/ToolTabActions.sys.mjs",
  enabled: { pref: "browser.smartwindow.personalizedNewTab.enabled" },
  l10n: () => new Localization(["browser/aiWindow.ftl"]),
  memoriesFromConversation: {
    pref: "browser.smartwindow.memories.generateFromConversation",
  },
  memoriesFromHistory: {
    pref: "browser.smartwindow.memories.generateFromHistory",
  },
  // Which of "journeys" and "prompts" to show.
  sections: { pref: "browser.smartwindow.personalizedNewTab.sections" },
});

const JOURNEY_EVENTS = new Set([
  "resumeCardAction",
  "resumeCardImpression",
  "resumeCardsDisplayed",
  "resumeSectionAction",
]);
const MAX_JOURNEYS = 4;
const TRIGGER = "personalized_newtab";

/**
 * Keeps what New Tab last offered, so its pages only say which was selected.
 */
class SmartWindowNewTabSingleton {
  /** @type {Map<string, object>} The journeys last offered, by memory id. */
  #journeys = new Map();
  #opening = false;
  /** @type {?Array<{text: string, type: string}>} */
  #prompts = null;

  /**
   * @returns {Promise<{journeys: object[], prompts: object[]}>} What the
   *   components show, empty until the terms and first run are accepted.
   */
  async getSections() {
    const sections = lazy.parsePrefList(lazy.sections);
    const accepted =
      lazy.enabled && (await lazy.PersonalizedNewTab.hasAccepted());
    const [journeys, prompts] = await Promise.all([
      accepted && sections.has("journeys") ? this.#getJourneys() : [],
      accepted && sections.has("prompts") ? this.#getPrompts() : [],
    ]);
    return { journeys, prompts };
  }

  /**
   * @returns {Promise<object[]>} Cards for smartwindow-resume-section, without
   *   the memories they come from.
   */
  async #getJourneys() {
    if (
      !lazy.ResumeActivity.enabled ||
      (!lazy.memoriesFromConversation && !lazy.memoriesFromHistory)
    ) {
      return [];
    }
    const journeys = (await lazy.JourneyManager.suggestJourneysToResume())
      .filter(({ content }) => content.headline.trim())
      .slice(0, MAX_JOURNEYS);
    this.#journeys = new Map(
      journeys.map(journey => [journey.memory.id, journey])
    );
    return journeys.map(
      (
        { content: { headline, previewTabs, status }, memory, telemetryData },
        rank
      ) => ({
        content: { headline, previewTabs, status },
        memory: { id: memory.id },
        rank,
        telemetryData,
      })
    );
  }

  /**
   * Picks the prompts once, so they don't change each time a tab is shown. None
   * are about open tabs, which a new Smart Window doesn't have.
   *
   * @returns {Promise<Array<{text: string, type: string}>>}
   */
  async #getPrompts() {
    if (!this.#prompts) {
      const starters = await lazy.NewTabStarterGenerator.getPrompts(0);
      const texts = await lazy.l10n.formatValues(
        starters.map(({ l10nId }) => ({ id: l10nId }))
      );
      this.#prompts = starters.map(({ type }, index) => ({
        text: texts[index],
        type,
      }));
    }
    return this.#prompts;
  }

  /**
   * Does what someone selected on New Tab.
   *
   * @param {ChromeWindow} win
   * @param {object} selection
   * @param {"ask"|"dismiss"|"open_tabs"|"resume"|"snooze"} selection.action
   * @param {string} [selection.id] - The journey's.
   * @param {string} [selection.text] - The prompt's.
   */
  async act(win, { action, id, text }) {
    if (action == "ask") {
      if (this.#prompts?.some(prompt => prompt.text == text)) {
        (await this.#openSmartWindow(win))?.onQuickPromptClicked(text, true);
      }
      return;
    }
    const journey = this.#journeys.get(id);
    if (!journey) {
      return;
    }
    switch (action) {
      case "dismiss":
        await lazy.JourneyManager.dismiss(journey);
        break;
      case "open_tabs":
        await lazy.ToolTabActions.openOrGroupTabs({
          journeyId: id,
          label: lazy.ResumeActivity.tabGroupLabel(journey.content.headline),
          tabs: journey.content.previewTabs,
          window: win,
        });
        break;
      case "resume":
        await (await this.#openSmartWindow(win))?.resumeJourney(journey);
        break;
      case "snooze":
        await lazy.ResumeActivity.snoozeJourney(journey);
        break;
    }
  }

  /**
   * Records what smartwindow-resume-section would where it has Glean.
   *
   * @param {string} metric - A smartWindow Glean event.
   * @param {object} extra
   */
  recordJourneyEvent(metric, extra) {
    if (JOURNEY_EVENTS.has(metric)) {
      Glean.smartWindow[metric].record({
        ...extra,
        location: "new_tab",
        message_seq: 0,
      });
    }
  }

  /**
   * @param {ChromeWindow} win
   * @returns {Promise<?AIWindow>} The new window's chat, or null while
   *   another selection is opening one.
   */
  async #openSmartWindow(win) {
    if (this.#opening) {
      return null;
    }
    this.#opening = true;
    try {
      const smartWindow = await lazy.AIWindow.openSmartWindow(
        win.gBrowser.selectedBrowser,
        TRIGGER
      );
      return await lazy.AIWindowUI.waitForAiWindowReady(
        smartWindow.gBrowser.selectedBrowser
      );
    } finally {
      this.#opening = false;
    }
  }
}

export const SmartWindowNewTab = new SmartWindowNewTabSingleton();
