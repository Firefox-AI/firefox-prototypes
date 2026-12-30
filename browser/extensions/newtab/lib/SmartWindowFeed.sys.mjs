/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** @import {Store} from "resource://newtab/lib/Store.sys.mjs" */

import {
  actionTypes as at,
  actionCreators as ac,
} from "resource://newtab/common/Actions.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  SmartWindowNewTab:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartWindowNewTab.sys.mjs",
});

// What changes the sections while a tab is showing them.
const TOPICS = [
  "smartwindow-digest-dismissed",
  "smartwindow-digest-enabled",
  "smartwindow-suggestions-updated",
];

/**
 * Gets the prompts and journeys Smart Window's own new tab shows, from its code.
 */
export class SmartWindowFeed {
  /** @type {Store} */
  store = null;

  observe() {
    this.#refresh().catch(console.error);
  }

  async #refresh() {
    const data = await lazy.SmartWindowNewTab.getSections();
    // Returning to a tab usually changes nothing, and every tab gets this.
    if (
      JSON.stringify(data) !== JSON.stringify(this.store.getState().SmartWindow)
    ) {
      this.store.dispatch(
        ac.BroadcastToContent({ type: at.SMART_WINDOW_UPDATE, data })
      );
    }
  }

  async onAction({ _target, data, type }) {
    switch (type) {
      case at.INIT:
        TOPICS.forEach(topic => Services.obs.addObserver(this, topic));
        break;
      case at.UNINIT:
        TOPICS.forEach(topic => Services.obs.removeObserver(this, topic));
        break;
      case at.SMART_WINDOW_REQUEST:
        await this.#refresh();
        break;
      case at.SMART_WINDOW_JOURNEY_EVENT:
        lazy.SmartWindowNewTab.recordJourneyEvent(data.metric, data.extra);
        break;
      case at.SMART_WINDOW_ACTION:
        await lazy.SmartWindowNewTab.act(_target.window, data);
        await this.#refresh();
        break;
    }
  }
}
