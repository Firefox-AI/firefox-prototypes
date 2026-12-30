/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What New Tab in a classic window shows of Smart Window's own new tab: prompts
 * to start a chat with, digests, and journeys to jump back into. None asks a
 * model until someone selects one.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @import { AIWindow } from "chrome://browser/content/aiwindow/components/ai-window.mjs"
 */

const lazy = XPCOMUtils.declareLazy({
  AITab: "moz-src:///browser/components/aiwindow/models/aitab/AITab.sys.mjs",
  AITabStore:
    "moz-src:///browser/components/aiwindow/ui/modules/AITabStore.sys.mjs",
  AITabCreationNotification:
    "moz-src:///browser/components/aiwindow/ui/modules/AITabCreationNotification.sys.mjs",
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  AIWindowUI:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs",
  DEFAULT_DIGEST_SCHEDULE:
    "moz-src:///browser/components/aiwindow/models/memories/digests/DigestConstants.sys.mjs",
  DIGEST_STATUS:
    "moz-src:///browser/components/aiwindow/models/memories/digests/DigestConstants.sys.mjs",
  DigestActivity:
    "moz-src:///browser/components/aiwindow/ui/modules/DigestActivity.sys.mjs",
  DigestManager:
    "moz-src:///browser/components/aiwindow/models/memories/digests/DigestManager.sys.mjs",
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
  UrlUtils: "resource://gre/modules/UrlUtils.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "SmartWindowNewTab",
      maxLogLevelPref: "browser.smartwindow.personalizedNewTab.logLevel",
    }),
  digestsEnabled: {
    pref: "browser.smartwindow.memories.dailyDigest.enabled",
  },
  enabled: { pref: "browser.smartwindow.personalizedNewTab.enabled" },
  l10n: () => new Localization(["browser/aiWindow.ftl"]),
  memoriesFromConversation: {
    pref: "browser.smartwindow.memories.generateFromConversation",
  },
  memoriesFromHistory: {
    pref: "browser.smartwindow.memories.generateFromHistory",
  },
  // Which of "digests", "journeys" and "prompts" to show.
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
  /** @type {Set<string>} Digests whose report is being made. */
  #making = new Set();
  /** @type {Map<string, object>} The digests last offered, by id. */
  #digests = new Map();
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
    const [digests, journeys, prompts] = await Promise.all([
      accepted && sections.has("digests") ? this.#getDigests() : [],
      accepted && sections.has("journeys") ? this.#getJourneys() : [],
      accepted && sections.has("prompts") ? this.#getPrompts() : [],
    ]);
    return { journeys, prompts: [...digests, ...prompts] };
  }

  /**
   * @returns {boolean} Whether to use what was learned from browsing or chats.
   */
  get #memoriesOn() {
    return lazy.memoriesFromConversation || lazy.memoriesFromHistory;
  }

  /**
   * @returns {Promise<object[]>} Prompts for smartwindow-prompts: each digest,
   *   latest first, then the menu of suggested ones if there are any.
   */
  async #getDigests() {
    if (!lazy.digestsEnabled || !this.#memoriesOn) {
      return [];
    }
    const [enabled, { best, other }] = await Promise.all([
      lazy.DigestManager.getEnabledDigests(),
      lazy.DigestManager.getSuggestedDigests(),
    ]);
    const suggested = [...best, ...other].filter(
      ({ id }) => !this.#making.has(id)
    );
    this.#digests = new Map(
      [...enabled, ...suggested].map(digest => [digest.id, digest])
    );
    const prompts = enabled
      .toSorted((a, b) => b.enabled_at - a.enabled_at)
      .map(({ description, domains, id, length, schedule, status, title }) => ({
        description,
        domains,
        id,
        length,
        schedule,
        status,
        text: title,
        title,
        type: "digest",
      }));
    if (suggested.length) {
      prompts.push({
        suggestions: suggested.map(({ id, title }) => ({ id, title })),
        type: "digest-create",
      });
    }
    return prompts;
  }

  /**
   * @returns {Promise<object[]>} Cards for smartwindow-resume-section, without
   *   the memories they come from.
   */
  async #getJourneys() {
    if (!lazy.ResumeActivity.enabled || !this.#memoriesOn) {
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
   * @param {"ask"|"create_digest"|"delete_digest"|"dismiss"|"edit_digest"|"manage_memories"|"open_digest"|"open_tabs"|"resume"|"snooze"} selection.action
   * @param {object} [selection.fields] - The edited digest's.
   * @param {string} [selection.id] - The digest's or journey's.
   * @param {string} [selection.text] - The prompt's.
   */
  async act(win, { action, fields, id, text }) {
    if (action == "ask") {
      if (this.#prompts?.some(prompt => prompt.text == text)) {
        (await this.#openSmartWindow(win))?.onQuickPromptClicked(text, true);
      }
      return;
    }
    if (action == "manage_memories") {
      win.openPreferences("manageMemories");
      return;
    }
    const digest = this.#digests.get(id);
    const journey = this.#journeys.get(id);
    if (!digest && !journey) {
      return;
    }
    switch (action) {
      case "create_digest":
        await this.#makeReport(win, digest, {
          schedule: lazy.DEFAULT_DIGEST_SCHEDULE,
        });
        break;
      case "delete_digest":
        await lazy.DigestManager.disableDigest(id);
        lazy.DigestActivity.dismiss(id);
        break;
      case "edit_digest":
        await this.#editDigest(win, digest, fields);
        break;
      case "open_digest":
        await this.#openDigest(win, digest);
        break;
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
   * Opens a digest's latest report, or makes one if it has none or its page was
   * deleted.
   *
   * @param {ChromeWindow} win
   * @param {object} digest
   */
  async #openDigest(win, digest) {
    const slug = await lazy.DigestManager.getDigestReport(digest.id, {
      skipRefresh: true,
    });
    if (!slug || !(await lazy.AITabStore.getBySlug(slug))) {
      await this.#makeReport(win, digest);
      return;
    }
    await lazy.DigestManager.markDigestRead(digest.id);
    win.openTrustedLinkIn(lazy.AITab.buildViewerURL(slug), "current");
  }

  /**
   * @param {ChromeWindow} win
   * @param {object} digest
   * @param {object} fields - What the form gave, from the page.
   */
  async #editDigest(win, digest, fields) {
    const { description, domains, length, schedule } = fields;
    if (!description.trim()) {
      return;
    }
    await this.#makeReport(win, digest, {
      description,
      domains: domains.filter(
        domain =>
          lazy.UrlUtils.looksLikeOrigin(domain, { noIp: true, noPort: true }) ==
          lazy.UrlUtils.LOOKS_LIKE_ORIGIN.OTHER
      ),
      length,
      schedule,
    });
  }

  /**
   * Makes a digest's report once and opens it, with the progress and Stop
   * button of other Smart Pages. A suggestion only becomes a digest once it has
   * a report, so stopping or failing leaves the suggestion.
   *
   * @param {ChromeWindow} win
   * @param {object} digest
   * @param {object} [edits] - For DigestManager.editDigest.
   */
  async #makeReport(win, digest, edits) {
    const { id, status, title } = digest;
    if (this.#making.has(id)) {
      // Editing starts the report being made again, for the first request.
      if (edits) {
        await lazy.DigestManager.editDigest(id, edits);
      }
      return;
    }
    this.#making.add(id);
    const tab = win.gBrowser.selectedTab;
    const startURL = tab.linkedBrowser.currentURI.spec;
    let stopped = false;
    const stop = () => {
      stopped = true;
      lazy.DigestManager.cancelDigestReport(id);
    };
    win.addEventListener("unload", stop);
    const notification = new lazy.AITabCreationNotification(win);
    let page = null;
    try {
      await notification.showCreating({ onStop: stop, title });
      if (edits) {
        await lazy.DigestManager.editDigest(id, edits);
      }
      page = stopped ? null : await lazy.DigestManager.generateDigestReport(id);
      if (page && status == lazy.DIGEST_STATUS.SUGGESTED) {
        await lazy.DigestManager.enableDigest(id);
        lazy.DigestActivity.markEnabled(id);
      }
    } catch (error) {
      lazy.console.error("Couldn't make a digest's report:", error);
    } finally {
      win.removeEventListener("unload", stop);
      this.#making.delete(id);
    }
    if (stopped) {
      return;
    }
    if (!page) {
      await notification.showFailed();
      return;
    }
    const viewerURL = lazy.AITab.buildViewerURL(page.slug);
    if (
      tab == win.gBrowser.selectedTab &&
      tab.linkedBrowser.currentURI.spec == startURL
    ) {
      await lazy.DigestManager.markDigestRead(id);
      notification.open(viewerURL);
    } else {
      await notification.showReady({ title, viewerURL });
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
