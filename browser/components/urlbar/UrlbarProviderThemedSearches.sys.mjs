/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * This module exports a provider returning the suggested searches of New Tab's
 * themed sections when the search string is empty.
 */

import { UrlbarProvider } from "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AboutNewTab: "resource:///modules/AboutNewTab.sys.mjs",
  UrlbarPrefs: "moz-src:///browser/components/urlbar/UrlbarPrefs.sys.mjs",
  UrlbarResult: "chrome://browser/content/urlbar/UrlbarResult.mjs",
  UrlbarShared: "chrome://browser/content/urlbar/UrlbarShared.mjs",
  UrlbarSearchUtils:
    "moz-src:///browser/components/urlbar/UrlbarSearchUtils.sys.mjs",
});

const SUGGEST_PREF = "suggest.themedSearches";
const SECTIONS_ENABLED_PREF =
  "browser.newtabpage.activity-stream.themedSections.enabled";
const FEED_NAME = "feeds.themedsectionsfeed";

/**
 * A provider that returns the themed sections' suggested searches.
 */
export class UrlbarProviderThemedSearches extends UrlbarProvider {
  /**
   * @returns {Values<typeof lazy.UrlbarShared.PROVIDER_TYPE>}
   */
  get type() {
    return lazy.UrlbarShared.PROVIDER_TYPE.PROFILE;
  }

  async isActive(queryContext) {
    return (
      !queryContext.searchString &&
      !queryContext.isPrivate &&
      !queryContext.searchMode &&
      !queryContext.restrictSource &&
      lazy.UrlbarPrefs.get(SUGGEST_PREF) &&
      Services.prefs.getBoolPref(SECTIONS_ENABLED_PREF, false)
    );
  }

  /**
   * The same priority as `UrlbarProviderTopSites`, since both are shown for an
   * empty search string.
   *
   * @returns {number}
   */
  getPriority() {
    return 1;
  }

  /**
   * @param {UrlbarQueryContext} queryContext
   * @param {(provider: UrlbarProvider, result: UrlbarResult) => void} addCallback
   */
  async startQuery(queryContext, addCallback) {
    let instance = this.queryInstance;
    let engine = lazy.UrlbarSearchUtils.getDefaultEngine(false);
    let feed = lazy.AboutNewTab.activityStream?.store.feeds.get(FEED_NAME);
    if (!engine || !feed) {
      return;
    }

    let searches;
    try {
      searches = await feed.rotatedSearches();
    } catch (error) {
      console.error("Themed searches could not be read", error);
      return;
    }
    if (instance != this.queryInstance) {
      return;
    }

    for (let search of searches) {
      addCallback(
        this,
        new lazy.UrlbarResult({
          type: lazy.UrlbarShared.RESULT_TYPE.SEARCH,
          source: lazy.UrlbarShared.RESULT_SOURCE.SEARCH,
          group: lazy.UrlbarShared.RESULT_GROUP.TEMPORAL_SUGGESTION,
          rowLabel: { id: "urlbar-group-themed-searches" },
          payload: {
            engine: engine.name,
            suggestion: search,
            lowerCaseSuggestion: search.toLocaleLowerCase(),
            title: search,
            icon: lazy.UrlbarShared.ICON.SEARCH_GLASS,
          },
        })
      );
    }
  }
}
