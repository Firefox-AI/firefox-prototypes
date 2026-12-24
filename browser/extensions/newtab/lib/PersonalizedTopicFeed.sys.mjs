/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

/** @import {Store} from "resource://newtab/lib/Store.sys.mjs" */

import {
  actionTypes as at,
  actionCreators as ac,
} from "resource://newtab/common/Actions.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  PersonalizedNewTab:
    "moz-src:///browser/components/aiwindow/ui/modules/PersonalizedNewTab.sys.mjs",
});

/**
 * Gets ideas for what someone was just doing, from Smart Window's code.
 */
export class PersonalizedTopicFeed {
  /** @type {Store} */
  store = null;

  #update(topic) {
    const { topic: current } = this.store.getState().PersonalizedTopic;
    // Returning to a tab usually changes nothing, and every tab gets this.
    if (JSON.stringify(topic) !== JSON.stringify(current)) {
      this.store.dispatch(
        ac.BroadcastToContent({
          type: at.PERSONALIZED_TOPIC_UPDATE,
          data: { topic },
        })
      );
    }
  }

  async #refresh() {
    this.#update(
      await lazy.PersonalizedNewTab.getTopic(topic => this.#update(topic))
    );
  }

  async onAction({ _target, data, type }) {
    switch (type) {
      case at.PERSONALIZED_TOPIC_REQUEST:
        await this.#refresh();
        break;
      case at.PERSONALIZED_TOPIC_ACTION: {
        const acting = lazy.PersonalizedNewTab.act(_target.window, {
          ...data,
          surface: "new_tab",
        });
        // Shows a plan being made, then what the action changed.
        await this.#refresh();
        await acting;
        await this.#refresh();
        break;
      }
    }
  }
}
