/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  actionTypes as at,
  actionCreators as ac,
} from "resource://newtab/common/Actions.mjs";
import { FIXTURE } from "resource://newtab/lib/ThemedSections/ThemedSectionsFixture.sys.mjs";
import { keywordLabel } from "resource://newtab/lib/ThemedSections/ThemedSectionsKeywords.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  AuthProvider:
    "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  NewTabUtils: "resource://gre/modules/NewTabUtils.sys.mjs",
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  SearchUIUtils: "moz-src:///browser/components/search/SearchUIUtils.sys.mjs",
  buildConversation:
    "moz-src:///browser/components/aiwindow/models/PromptLoader.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  makeJSONSchemaBlob:
    "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  parseAndExtractJSON:
    "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const PREF_ENABLED = "themedSections.enabled";
const PREF_LABEL_SOURCE = "themedSections.labelSource";
const PREF_BRANCH = "browser.newtabpage.activity-stream.";

const HISTORY_LIMIT = 100;
const MIN_SECTION_ENTRIES = 3;
const MAX_SECTIONS = 3;
const MAX_LIST_ENTRIES = 20;
const MAX_HISTORY_CARDS = 15;
const MAX_STORIES = 12;
const MAX_SEARCHES = 3;
const SEARCH_ROTATION_STEP = 5;
const MAX_NAV_TITLE_LENGTH = 40;
const LIVE_TIMEOUT_MS = 10000;
const SEARCH_SAP_SOURCE = "newtab_search_widget";
const HISTORY_VIEW_TIMEOUT_MS = 5000;
const HISTORY_VIEW_POLL_MS = 50;

const FIXTURE_PAGES = new Map(
  Object.entries(FIXTURE.pages).map(([url, label]) => [
    new URL(url).href,
    label,
  ])
);
const FIXTURE_SPECIFICS = [
  ...new Set(
    [...Object.values(FIXTURE.pages), ...Object.values(FIXTURE.searches)]
      .map(label => label.specific)
      .filter(Boolean)
  ),
];

function demoRank(specific) {
  const index = FIXTURE.sectionOrder.indexOf(specific);
  return index < 0 ? FIXTURE.sectionOrder.length : index;
}

const SYSTEM_PROMPT = `You label browsing history entries by topic.
For every entry return one broad label and one specific label.
The broad label must be one of: ${FIXTURE.broadLabels.join(", ")}.
The specific label is one or two lowercase words naming the exact topic, such as a place, a dish or a product type. Use an empty string when no exact topic fits, and always for the broad label "other".
Entries on the same topic must share exactly the same labels. Reuse one of these specific labels when it fits: ${FIXTURE_SPECIFICS.join(", ")}.
An entry with a "query" is a web search the user ran.
Then, for each specific label used by 3 or more entries, write a navTitle and 3 short web search queries. The navTitle is 2 to 3 words naming what the user is doing, such as "Paris trip" or "Cooking pasta". The queries help the user explore that topic further. Do not repeat a query the user already ran, and do not repeat a query across topics.
Reply with JSON only: {"entries":[{"i":0,"broad":"travel","specific":"paris"}],"searches":[{"specific":"paris","navTitle":"Paris trip","queries":["...","...","..."]}]}`;

const LIVE_SCHEMA = {
  type: "object",
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        properties: {
          i: { type: "integer" },
          broad: { type: "string", enum: FIXTURE.broadLabels },
          specific: { type: "string" },
        },
        required: ["i", "broad", "specific"],
      },
    },
    searches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          specific: { type: "string" },
          navTitle: { type: "string" },
          queries: { type: "array", items: { type: "string" } },
        },
        required: ["specific", "navTitle", "queries"],
      },
    },
  },
  required: ["entries", "searches"],
};

const normalize = text =>
  String(text ?? "")
    .trim()
    .toLowerCase();

const titleCase = text =>
  text.replace(/(^|\s)\S/g, letter => letter.toUpperCase());

function isValidLabel(label) {
  const specific = normalize(label?.specific);
  return (
    FIXTURE.broadLabels.includes(label?.broad) &&
    specific.split(/\s+/).filter(Boolean).length <= 2
  );
}

function matchesSection(item, section) {
  const specific = normalize(item.specific);
  return specific
    ? specific === section.specific
    : item.broad === section.broad;
}

/**
 * Builds New Tab's themed sections from the 100 most recent history entries.
 * Labels come from the shipped fixture, or from one Smart Window model call
 * per history change when themedSections.labelSource is "auto".
 */
export class ThemedSectionsFeed {
  store = null;

  /** Model calls started this session. */
  liveRunCount = 0;

  /** @type {"none"|"running"|"ok"|"failed"} */
  lastRunState = "none";

  // { labels: Map<href, {broad, specific}>, searches: Map<specific, string[]>,
  //   navTitles: Map<specific, string> }
  #live = null;
  #running = false;
  #lastRunKey = null;
  #pageOpens = 0;

  #pref(name) {
    const values = this.store?.getState()?.Prefs?.values;
    if (values && name in values) {
      return values[name];
    }
    const full = PREF_BRANCH + name;
    return name === PREF_ENABLED
      ? Services.prefs.getBoolPref(full, false)
      : Services.prefs.getStringPref(full, "fixture");
  }

  get #enabled() {
    return !!this.#pref(PREF_ENABLED);
  }

  get #liveAllowed() {
    return this.#enabled && this.#pref(PREF_LABEL_SOURCE) === "auto";
  }

  async readEntries() {
    const rows =
      await lazy.NewTabUtils.activityStreamProvider.executePlacesQuery(
        `SELECT url, title, last_visit_date / 1000 AS last_visit, preview_image_url
         FROM moz_places
         WHERE hidden = 0 AND last_visit_date > 0
           AND (SUBSTR(url, 1, 6) == "https:" OR SUBSTR(url, 1, 5) == "http:")
         ORDER BY last_visit_date DESC LIMIT :limit`,
        {
          columns: ["url", "title", "last_visit", "preview_image_url"],
          params: { limit: HISTORY_LIMIT },
        }
      );
    await lazy.SearchService.init();
    const entries = [];
    const seenQueries = new Set();
    for (const row of rows) {
      let href;
      try {
        href = new URL(row.url).href;
      } catch {
        continue;
      }
      const { engine, terms } = lazy.SearchService.parseSubmissionURL(row.url);
      const query = engine && terms ? terms.trim() : "";
      if (query) {
        const key = normalize(query);
        if (seenQueries.has(key)) {
          continue;
        }
        seenQueries.add(key);
      }
      const image = row.preview_image_url;
      entries.push({
        url: row.url,
        href,
        title: row.title || "",
        lastVisit: row.last_visit,
        image: !query && image?.startsWith("https:") ? image : "",
        siteName: lazy.NewTabUtils.shortURL({ url: row.url }),
        query,
      });
    }
    return entries;
  }

  #labelFor(entry, live) {
    const liveLabel = live?.labels.get(entry.href);
    if (liveLabel) {
      return liveLabel;
    }
    const shipped = entry.query
      ? FIXTURE.searches[normalize(entry.query)]
      : FIXTURE_PAGES.get(entry.href);
    return shipped ?? keywordLabel(entry);
  }

  async buildSections() {
    if (!this.#enabled) {
      return { labelSource: "fixture", sections: [] };
    }
    const entries = await this.readEntries();
    const live = this.#liveAllowed ? this.#live : null;

    const groups = new Map();
    for (const entry of entries) {
      const label = this.#labelFor(entry, live);
      const specific = normalize(label?.specific);
      if (!specific || label.broad === "other") {
        continue;
      }
      if (!groups.has(specific)) {
        groups.set(specific, { specific, entries: [], broads: new Map() });
      }
      const group = groups.get(specific);
      group.entries.push(entry);
      group.broads.set(label.broad, (group.broads.get(label.broad) ?? 0) + 1);
    }

    const ranked = [...groups.values()]
      .filter(group => group.entries.length >= MIN_SECTION_ENTRIES)
      .sort(
        (a, b) =>
          demoRank(a.specific) - demoRank(b.specific) ||
          b.entries[0].lastVisit - a.entries[0].lastVisit ||
          b.entries.length - a.entries.length
      )
      .slice(0, MAX_SECTIONS);

    const usedQueries = new Set();
    const sections = ranked.map(group => {
      // Map order is first seen, which is most recent: it breaks ties.
      const [broad] = [...group.broads].reduce((best, next) =>
        next[1] > best[1] ? next : best
      );
      const section = { broad, specific: group.specific };
      const stories = FIXTURE.stories
        .filter(story => matchesSection(story, section))
        .slice(0, MAX_STORIES)
        .map(({ title, publisher, url, image }) => ({
          title,
          publisher,
          url,
          image,
          icon: FIXTURE.publisherIcons[new URL(url).host] ?? "",
        }));
      const widget = FIXTURE.widgets.find(w => matchesSection(w, section));

      const ownQueries = new Set(
        group.entries.filter(e => e.query).map(e => normalize(e.query))
      );
      const searches = [];
      for (const query of [
        ...(live?.searches.get(group.specific) ?? []),
        ...(FIXTURE.suggestedSearches[group.specific] ?? []),
      ]) {
        const key = normalize(query);
        if (!key || ownQueries.has(key) || usedQueries.has(key)) {
          continue;
        }
        usedQueries.add(key);
        searches.push(query.trim());
        if (searches.length === MAX_SEARCHES) {
          break;
        }
      }

      const navTitle = live
        ? live.navTitles.get(group.specific)
        : FIXTURE.navTitles[group.specific];
      const historyOnly = !stories.length && !widget;

      return {
        ...section,
        caption: titleCase(broad),
        heading: titleCase(group.specific),
        navTitle: navTitle || titleCase(group.specific),
        historyOnly,
        historyCount: group.entries.length,
        historyKeyword:
          FIXTURE.historyKeywords[group.specific] ?? group.specific,
        entries: group.entries
          .slice(0, historyOnly ? MAX_HISTORY_CARDS : MAX_LIST_ENTRIES)
          .map(({ url, title, image, siteName, query }) => ({
            url,
            title: title || url,
            image,
            siteName,
            query,
          })),
        stories,
        widget: widget ? { id: widget.id, fallback: widget.fallback } : null,
        searches,
      };
    });

    return { labelSource: live ? "live" : "fixture", sections, entries };
  }

  /**
   * The sections' suggested searches interleaved in page order (first of each
   * section, then second of each, ...), starting at a position that moves on
   * by SEARCH_ROTATION_STEP with each New Tab page opened after the first.
   *
   * @returns {Promise<string[]>}
   */
  async rotatedSearches() {
    const { sections } = await this.buildSections();
    const searches = [];
    for (let i = 0; i < MAX_SEARCHES; i++) {
      for (const section of sections) {
        if (i < section.searches.length) {
          searches.push(section.searches[i]);
        }
      }
    }
    if (!searches.length) {
      return searches;
    }
    const start =
      (Math.max(this.#pageOpens - 1, 0) * SEARCH_ROTATION_STEP) %
      searches.length;
    return [...searches.slice(start), ...searches.slice(0, start)];
  }

  async reply(target) {
    let data = { labelSource: "fixture", sections: [] };
    let entries = null;
    try {
      ({ entries = null, ...data } = await this.buildSections());
    } catch (error) {
      console.error("Themed sections could not be built", error);
    }
    this.store.dispatch(
      ac.OnlyToOneContent({ type: at.THEMED_SECTIONS_UPDATE, data }, target)
    );
    if (entries) {
      this.maybeStartLiveRun({ entries });
    }
  }

  /**
   * Starts one model call when live labels are allowed, none is in flight and
   * the set of history entries differs from the last run's.
   *
   * @param {object} [options]
   * @param {Array} [options.entries] Entries already read for a page reply.
   * @param {boolean} [options.force] Run even if the entries have not changed.
   */
  async maybeStartLiveRun({ entries: known, force = false } = {}) {
    if (!this.#liveAllowed || this.#running) {
      return;
    }
    this.#running = true;
    try {
      const entries = known ?? (await this.readEntries());
      const key = entries
        .map(entry => entry.href)
        .sort()
        .join("\n");
      if (!entries.length || (!force && key === this.#lastRunKey)) {
        return;
      }
      if (!this.#liveAllowed) {
        return;
      }
      this.#lastRunKey = key;
      this.liveRunCount++;
      this.lastRunState = "running";
      const live = await this.#runLive(entries);
      this.#live = live;
      this.lastRunState = live ? "ok" : "failed";
    } catch (error) {
      console.error("Themed sections live labelling failed", error);
      this.#live = null;
      this.lastRunState = "failed";
    } finally {
      this.#running = false;
    }
  }

  async #runLive(entries) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise(resolve => {
      timer = lazy.setTimeout(() => {
        controller.abort();
        resolve(null);
      }, LIVE_TIMEOUT_MS);
    });
    try {
      const call = this.#labelLive(entries, controller.signal);
      // A call that fails after the timeout has already been given up on.
      call.catch(() => {});
      const answer = await Promise.race([call, timeout]);
      return this.#readAnswer(answer, entries);
    } finally {
      lazy.clearTimeout(timer);
    }
  }

  async #labelLive(entries, signal) {
    if (!(await lazy.AuthProvider.isSignedIn())) {
      return null;
    }
    const sent = entries.map((entry, i) => {
      const { host, pathname } = new URL(entry.href);
      const item = { i, title: entry.title, url: host + pathname };
      if (entry.query) {
        item.query = entry.query;
      }
      return item;
    });
    const conversation = await lazy.buildConversation("chat");
    conversation.setSystemMessage(SYSTEM_PROMPT);
    conversation.addUserMessage(`Entries:\n${JSON.stringify(sent)}`);
    const token = await lazy.AuthProvider.getToken();
    if (!token) {
      return null;
    }
    const response = await conversation.run({
      token,
      signal,
      inferenceParams: {
        temperature: 0,
        response_format: lazy.makeJSONSchemaBlob("HistoryTopics", LIVE_SCHEMA),
      },
    });
    return lazy.parseAndExtractJSON(response, null);
  }

  #readAnswer(answer, entries) {
    if (!Array.isArray(answer?.entries)) {
      return null;
    }
    const byIndex = new Map(answer.entries.map(item => [item?.i, item]));
    if (!entries.every((_, i) => byIndex.has(i))) {
      return null;
    }
    const labels = new Map();
    entries.forEach((entry, i) => {
      const label = byIndex.get(i);
      if (isValidLabel(label)) {
        labels.set(entry.href, {
          broad: label.broad,
          specific: normalize(label.specific),
        });
      }
    });
    const searches = new Map();
    const navTitles = new Map();
    for (const item of Array.isArray(answer.searches) ? answer.searches : []) {
      const specific = normalize(item?.specific);
      if (specific && Array.isArray(item.queries)) {
        searches.set(
          specific,
          item.queries.filter(query => typeof query === "string")
        );
      }
      const navTitle =
        typeof item?.navTitle === "string" ? item.navTitle.trim() : "";
      if (specific && navTitle) {
        navTitles.set(specific, navTitle.slice(0, MAX_NAV_TITLE_LENGTH));
      }
    }
    return { labels, searches, navTitles };
  }

  async openSearch(action) {
    const { search, eventInfo } = action.data || {};
    const window = action._target?.window;
    if (!search || !window) {
      return;
    }
    try {
      await lazy.SearchUIUtils.loadSearch({
        window,
        searchText: search,
        where: lazy.BrowserUtils.whereToOpenLink(eventInfo || null),
        triggeringPrincipal:
          Services.scriptSecurityManager.getSystemPrincipal(),
        sapSource: SEARCH_SAP_SOURCE,
      });
    } catch (error) {
      console.error("Themed sections failed to open a search", error);
    }
  }

  /**
   * Opens Firefox View's History page in the page's window and runs its
   * search box with the keyword.
   *
   * @param {object} action
   */
  async openHistory(action) {
    const keyword = normalize(action.data?.keyword);
    const window = action._target?.window;
    if (!keyword || !window?.FirefoxViewHandler) {
      return;
    }
    try {
      window.FirefoxViewHandler.openTab("history");
      const { linkedBrowser } = window.FirefoxViewHandler.tab;
      const deadline = Date.now() + HISTORY_VIEW_TIMEOUT_MS;
      let searchBox;
      while (!searchBox && Date.now() < deadline) {
        searchBox =
          linkedBrowser.contentDocument?.querySelector(
            "view-history"
          )?.searchTextbox;
        if (!searchBox) {
          await new Promise(resolve =>
            lazy.setTimeout(resolve, HISTORY_VIEW_POLL_MS)
          );
        }
      }
      if (!searchBox) {
        throw new Error("Firefox View's history search box did not load");
      }
      searchBox.value = keyword;
      searchBox.dispatchEvent(
        new searchBox.documentGlobal.CustomEvent("MozInputSearch:search", {
          bubbles: true,
          composed: true,
          detail: { query: keyword },
        })
      );
    } catch (error) {
      console.error("Themed sections failed to open history", error);
    }
  }

  async onAction(action) {
    switch (action.type) {
      case at.INIT:
        await this.maybeStartLiveRun();
        break;
      case at.PREF_CHANGED:
        if (action.data?.name === PREF_LABEL_SOURCE) {
          await this.maybeStartLiveRun({ force: true });
        }
        break;
      case at.THEMED_SECTIONS_REQUEST:
        this.#pageOpens++;
        await this.reply(action.meta?.fromTarget);
        break;
      case at.THEMED_SECTIONS_OPEN_SEARCH:
        await this.openSearch(action);
        break;
      case at.THEMED_SECTIONS_OPEN_HISTORY:
        await this.openHistory(action);
        break;
    }
  }
}
