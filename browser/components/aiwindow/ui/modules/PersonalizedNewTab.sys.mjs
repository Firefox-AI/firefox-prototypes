/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/**
 * Remembers recent pages of a few kinds for a few days, so a new tab can offer
 * ideas for the latest one.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * @import { StructuredMetadataReader } from "moz-src:///toolkit/components/pageextractor/StructuredMetadataReader.sys.mjs"
 */

const lazy = XPCOMUtils.declareLazy({
  AboutNewTab: "resource:///modules/AboutNewTab.sys.mjs",
  AIWindow:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindow.sys.mjs",
  AuthProvider:
    "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs",
  BrowserUtils: "resource://gre/modules/BrowserUtils.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  declaredItem:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsPageInfo.sys.mjs",
  generatePageIdeas:
    "moz-src:///browser/components/aiwindow/models/PageIdeas.sys.mjs",
  isGenerationRateLimited:
    "moz-src:///browser/components/aiwindow/models/ConversationSuggestions.sys.mjs",
  isSensitive:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSuggestions.sys.mjs",
  JSONFile: "resource://gre/modules/JSONFile.sys.mjs",
  KINDS:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsKinds.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  readStructuredMetadata:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsPageInfo.sys.mjs",
  SearchUIUtils: "moz-src:///browser/components/search/SearchUIUtils.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "PersonalizedNewTab",
      maxLogLevelPref: "browser.smartwindow.personalizedNewTab.logLevel",
    }),
  enabled: { pref: "browser.smartwindow.personalizedNewTab.enabled" },
  hasFirstrunCompleted: { pref: "browser.smartwindow.firstrun.hasCompleted" },
  keepDays: { pref: "browser.smartwindow.personalizedNewTab.keepDays" },
  learnsFromBrowsing: {
    pref: "browser.smartwindow.memories.generateFromHistory",
  },
  // Bounds what a day of opening new tabs can cost.
  maxRequestsPerDay: {
    pref: "browser.smartwindow.personalizedNewTab.maxRequestsPerDay",
  },
});

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TOPICS = 10;
// A topic whose request failed waits this long, or each new tab would retry.
const RETRY_MS = 60 * 60 * 1000;
const TRIGGER = "personalized_newtab";
const CALLOUT_TRIGGER = `asrouter-${TRIGGER}`;

/**
 * What to remember of each kind of page besides its name, and the Fluent id of
 * what its plan holds.
 *
 * @type {Record<string, {
 *   details: (reader: StructuredMetadataReader, item: object) => object,
 *   planFocusId: string,
 * }>}
 */
const PAGES = {
  movie: {
    details: (reader, movie) => ({
      director: names(reader, movie.director, 2),
      actors: names(reader, movie.actor, 4),
      genre: texts(reader, movie.genre, 3),
      released: reader.text(movie.datePublished ?? movie.dateCreated),
    }),
    planFocusId: "smart-actions-smart-page-movie-night-focus",
  },
  recipe: {
    details: (reader, recipe) => ({
      cuisine: texts(reader, recipe.recipeCuisine, 2),
      course: texts(reader, recipe.recipeCategory, 2),
      ingredients: texts(reader, recipe.recipeIngredient, 12),
    }),
    planFocusId: "smartwindow-personalized-topic-plan-recipe",
  },
  stay: {
    details: (reader, stay) => {
      const [address] = reader.objects(stay.address);
      return {
        place: reader.text(address?.addressLocality),
        country: reader.text(address?.addressCountry),
      };
    },
    planFocusId: "smartwindow-personalized-topic-plan-stay",
  },
  trip: {
    details: (reader, trip) => ({ stops: names(reader, trip.itinerary, 8) }),
    planFocusId: "smartwindow-personalized-topic-plan-trip",
  },
};

/**
 * What accepting is for, on the screen that asks for the terms.
 */
const SETUP_TITLES = {
  movie: "Plan your movie night",
  recipe: "Plan your recipe",
  stay: "Plan your stay",
  trip: "Plan your trip",
};

/**
 * @param {StructuredMetadataReader} reader
 * @param {*} values
 * @param {number} limit
 * @returns {string[]} The first texts, each cut short.
 */
function texts(reader, values, limit) {
  return [values]
    .flat()
    .map(value => reader.text(value)?.slice(0, 80))
    .filter(Boolean)
    .slice(0, limit);
}

/**
 * @param {StructuredMetadataReader} reader
 * @param {*} things - People, companies or places, which declare a name.
 * @param {number} limit
 * @returns {string[]} The first ones' names.
 */
function names(reader, things, limit) {
  return texts(
    reader,
    reader.objects(things).map(({ name }) => name),
    limit
  );
}

/**
 * A recent page someone could be doing something about.
 *
 * @typedef {object} Topic
 * @property {object} details - The few facts the page declares.
 * @property {boolean} [hidden] - Whether the person hid it.
 * @property {string} id - Random, so a new tab never needs the address.
 * @property {object} [ideas] - What generatePageIdeas gave.
 * @property {string} kind - A key of PAGES.
 * @property {{title: string, viewerURL: string}} [plan] - The Smart Page made
 *   from the page.
 * @property {number} [retryAfter] - When to ask again after a failure.
 * @property {number} seen - When the page was last loaded.
 * @property {string} title - The page's title.
 * @property {string} url - The page's address, without its fragment.
 */

/**
 * Keeps the recent pages and what was made from them, shared by every new tab.
 */
class PersonalizedNewTabSingleton {
  /** @type {Map<string, Promise<void>>} Requests for ideas by topic. */
  #asking = new Map();
  /** @type {?JSONFile} */
  #file = null;
  /** @type {Set<string>} Topics whose plan is being made. */
  #making = new Set();

  /**
   * @param {Window} win
   */
  init(win) {
    if (!lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      win.gBrowser.addTabsProgressListener(this);
    }
  }

  /**
   * @param {Window} win
   */
  uninit(win) {
    win.gBrowser.removeTabsProgressListener(this);
  }

  /**
   * Notices each page once it loads, as a tabs progress listener.
   *
   * @param {MozBrowser} browser
   * @param {nsIWebProgress} webProgress
   * @param {nsIRequest} _request
   * @param {number} flags
   */
  onStateChange(browser, webProgress, _request, flags) {
    if (
      webProgress.isTopLevel &&
      flags & Ci.nsIWebProgressListener.STATE_STOP &&
      flags & Ci.nsIWebProgressListener.STATE_IS_NETWORK
    ) {
      this.#noticePage(browser).catch(error => lazy.console.error(error));
    }
  }

  /**
   * Forgets pages deleted from history.
   *
   * @param {string} [deleted] - The page's address, or every page without it.
   */
  async forget(deleted) {
    const { data } = await this.#load();
    const kept = data.topics.filter(({ url }) => deleted && url != deleted);
    if (kept.length != data.topics.length) {
      data.topics = kept;
      this.#file.saveSoon();
    }
  }

  async #load() {
    this.#file ??= new lazy.JSONFile({
      path: PathUtils.join(PathUtils.profileDir, "personalized-newtab.json"),
      dataPostProcessor: data => ({ requests: {}, topics: [], ...data }),
    });
    await this.#file.load();
    const { data } = this.#file;
    const oldest = Date.now() - lazy.keepDays * DAY_MS;
    data.topics = data.topics.filter(({ seen }) => seen > oldest);
    return this.#file;
  }

  async #find(matches) {
    return (await this.#load()).data.topics.find(matches);
  }

  /**
   * @returns {Promise<boolean>} Whether the terms and first run are accepted,
   *   before which nothing is stored or sent.
   */
  async #hasAccepted() {
    return (
      !lazy.AIWindow.isBlocked &&
      lazy.hasFirstrunCompleted &&
      (await lazy.AuthProvider.hasAccess())
    );
  }

  /**
   * @param {MozBrowser} browser
   */
  async #noticePage(browser) {
    if (await this.#hasAccepted()) {
      const topic = lazy.learnsFromBrowsing && (await this.#readTopic(browser));
      if (topic) {
        await this.#remember(topic);
      }
    }
  }

  /**
   * @param {MozBrowser} browser
   * @returns {Promise<?Topic>} The page's topic, read on the device.
   */
  async #readTopic(browser) {
    const { contentTitle: title, currentURI: uri } = browser;
    const url = uri.specIgnoringRef;
    if (
      (!uri.schemeIs("http") && !uri.schemeIs("https")) ||
      lazy.isSensitive(title, url)
    ) {
      return null;
    }
    const metadata = await lazy.readStructuredMetadata(browser);
    const declared = metadata && lazy.declaredItem(metadata, url);
    if (!PAGES[declared?.kind]) {
      return null;
    }
    const { item, kind, reader } = declared;
    const { minutes, servings } =
      lazy.KINDS[kind].facts?.(reader, item, url) ?? {};
    const details = Object.entries({
      name: reader.text(item.name),
      minutes,
      servings,
      ...PAGES[kind].details(reader, item),
    });
    return {
      details: Object.fromEntries(
        details.filter(([, value]) => value?.length ?? value)
      ),
      id: crypto.randomUUID(),
      kind,
      seen: Date.now(),
      title,
      url,
    };
  }

  /**
   * @param {Topic} topic - Replaced by the stored one for the same page, which
   *   has its ideas.
   */
  async #remember(topic) {
    const file = await this.#load();
    const { topics } = file.data;
    const index = topics.findIndex(({ url }) => url == topic.url);
    const stored = index < 0 ? topic : topics.splice(index, 1)[0];
    stored.seen = Date.now();
    topics.unshift(stored);
    topics.length = Math.min(topics.length, MAX_TOPICS);
    file.saveSoon();
  }

  /**
   * Makes the page's plan in a new Smart Window, after getting access. For a
   * message shown on the page, by the pageKindRead trigger.
   *
   * @param {MozBrowser} browser
   */
  async planFromClassic(browser) {
    const topic = await this.#readTopic(browser);
    if (
      !topic ||
      !(await lazy.AIWindow.setUpAccess(browser, {
        title: SETUP_TITLES[topic.kind],
        trigger: CALLOUT_TRIGGER,
      }))
    ) {
      return;
    }
    if (lazy.learnsFromBrowsing) {
      await this.#remember(topic);
    }
    await this.#makePlan(
      await lazy.AIWindow.openSmartWindow(browser, CALLOUT_TRIGGER),
      topic,
      CALLOUT_TRIGGER
    );
  }

  /**
   * @param {Window} win
   * @param {Topic} topic
   * @param {string} source - Where it was asked for, for telemetry.
   */
  async #makePlan(win, topic, source) {
    const focus = await win.document.l10n.formatValue(
      PAGES[topic.kind].planFocusId
    );
    // An open tab still works on sites that refuse a background load.
    const tabs = lazy.BrowserWindowTracker.orderedWindows
      .filter(other => !lazy.PrivateBrowsingUtils.isWindowPrivate(other))
      .flatMap(other => other.gBrowser.tabs)
      .filter(
        tab => tab.linkedBrowser?.currentURI?.specIgnoringRef == topic.url
      );
    await lazy.AIWindow.createAITab(
      win,
      [topic.url],
      source,
      [focus, topic.ideas?.plan.description].filter(Boolean).join(". "),
      { grantedTabs: tabs, openWhenReady: true }
    );
  }

  /**
   * Remembers a Smart Page made from one page, wherever it was asked for, so a
   * new tab offers it instead of making another.
   *
   * @param {string} pageURL
   * @param {{title: string, viewerURL: string}} plan
   */
  async recordPlan(pageURL, { title, viewerURL }) {
    const topic = await this.#find(({ url }) => url == pageURL);
    if (topic) {
      topic.plan = { title, viewerURL };
      this.#file.saveSoon();
    }
  }

  /**
   * Does what someone selected on a new tab, and records it or that they saw it.
   *
   * @param {Window} win
   * @param {object} selection
   * @param {"hide"|"open-plan"|"open-story"|"search"|"show"} selection.action
   * @param {object} [selection.event] - Its button and modifier keys.
   * @param {string} selection.id - The topic's.
   * @param {number} [selection.index] - Which story or search.
   * @param {string} selection.surface - Where the new tab is, for telemetry.
   */
  async act(win, { action, event, id, index, surface }) {
    if (action == "open-plan") {
      if (this.#making.has(id)) {
        return;
      }
      this.#making.add(id);
    }
    try {
      const topic = await this.#find(stored => stored.id == id);
      const where = lazy.BrowserUtils.whereToOpenLink(event);
      if (!topic) {
        return;
      }
      const has_plan = !!topic.plan;
      if (action == "show") {
        Glean.smartWindow.personalizedTopicShown.record({
          has_plan,
          stories: topic.ideas.stories.length,
          surface,
        });
        return;
      }
      Glean.smartWindow.personalizedTopicAction.record({
        action,
        has_plan,
        position: index,
        surface,
      });
      switch (action) {
        case "hide":
          topic.hidden = true;
          this.#file.saveSoon();
          break;
        case "open-plan":
          if (topic.plan) {
            win.openTrustedLinkIn(topic.plan.viewerURL, where);
          } else {
            await this.#makePlan(win, topic, TRIGGER);
          }
          break;
        case "open-story":
          win.openTrustedLinkIn(topic.ideas.stories[index].url, where);
          break;
        case "search":
          await lazy.SearchUIUtils.loadSearch({
            window: win,
            searchText: topic.ideas.searches[index],
            where,
            triggeringPrincipal:
              Services.scriptSecurityManager.getSystemPrincipal(),
            sapSource: "about_newtab",
          });
          break;
      }
    } finally {
      if (action == "open-plan") {
        this.#making.delete(id);
      }
    }
  }

  /**
   * @returns {object[]} The stories New Tab already downloaded, without ads.
   */
  #stories() {
    const state = lazy.AboutNewTab.activityStream?.store.getState();
    const feeds = Object.values(state?.DiscoveryStream.feeds.data ?? {});
    return feeds.flatMap(feed =>
      (feed?.data?.recommendations ?? []).map(story => ({
        id: story.id,
        image: story.raw_image_src,
        publisher: story.publisher,
        title: story.title,
        topic: story.topic,
        url: story.url,
      }))
    );
  }

  /**
   * @param {string} pageURL
   * @returns {?object} The story that goes best with a page, if a new tab has
   *   already asked for ideas about it.
   */
  bestStory(pageURL) {
    const topic =
      lazy.learnsFromBrowsing &&
      this.#file?.dataReady &&
      this.#file.data.topics.find(({ url }) => url == pageURL);
    return (topic && !topic.hidden && topic.ideas?.stories[0]) || null;
  }

  /**
   * @param {(topic: object) => void} onLoading - Gets the topic if its ideas
   *   have to be asked for.
   * @returns {Promise<?object>} What a new tab shows for the latest page, unless
   *   it was hidden: its ideas, and its plan's madeFrom once that's made.
   */
  async getTopic(onLoading) {
    if (
      !lazy.enabled ||
      !lazy.learnsFromBrowsing ||
      !(await this.#hasAccepted())
    ) {
      return null;
    }
    const [topic] = (await this.#load()).data.topics;
    if (!topic || topic.hidden) {
      return null;
    }
    const { id } = topic;
    if (!topic.ideas) {
      if (topic.retryAfter > Date.now() || lazy.isGenerationRateLimited()) {
        return null;
      }
      onLoading({ id, loading: true });
      if (!this.#asking.has(id)) {
        this.#asking.set(
          id,
          this.#ask(topic).finally(() => this.#asking.delete(id))
        );
      }
      try {
        await this.#asking.get(id);
      } catch (error) {
        lazy.console.error("Couldn't get ideas:", error);
        return null;
      }
    }
    return {
      ...topic.ideas,
      id,
      makingPlan: this.#making.has(id),
      // A plan made before the ideas doesn't hold what they describe.
      ...(topic.plan && {
        plan: { madeFrom: topic.title, title: topic.plan.title },
      }),
    };
  }

  /**
   * @param {Topic} topic
   */
  async #ask(topic) {
    const file = await this.#load();
    const day = new Date().toDateString();
    const count = file.data.requests.day == day ? file.data.requests.count : 0;
    if (count >= lazy.maxRequestsPerDay) {
      throw new Error("Asked enough for today");
    }
    file.data.requests = { count: count + 1, day };
    try {
      topic.ideas = await lazy.generatePageIdeas(topic, this.#stories());
    } catch (error) {
      topic.retryAfter = Date.now() + RETRY_MS;
      throw error;
    } finally {
      file.saveSoon();
    }
  }
}

export const PersonalizedNewTab = new PersonalizedNewTabSingleton();
