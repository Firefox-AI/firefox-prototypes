/**
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */

import {
  AboutNewTabComponentRegistry,
  BaseAboutNewTabComponentRegistrant,
} from "moz-src:///browser/components/newtab/AboutNewTabComponents.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

/**
 * Adds Smart Window's ideas for a page viewed recently to New Tab, and what its
 * own new tab shows around them, while they are enabled.
 */
export class PersonalizedTopicRegistrant extends BaseAboutNewTabComponentRegistrant {
  #lazy = XPCOMUtils.declareLazy({
    enabled: {
      pref: "browser.smartwindow.personalizedNewTab.enabled",
      onUpdate: () => this.updated(),
    },
  });

  getComponents() {
    if (!this.#lazy.enabled) {
      return [];
    }
    return [
      {
        type: AboutNewTabComponentRegistry.TYPES.PERSONALIZED_TOPIC,
        l10nURLs: ["preview/aiWindow.ftl"],
        componentURL:
          "chrome://browser/content/aiwindow/components/smartwindow-personalized-topic.mjs",
        tagName: "smartwindow-personalized-topic",
        attributes: {
          "image-url-prefix":
            "https://img-getpocket.cdn.mozilla.net/192x192/filters:format(webp):quality(75):no_upscale():strip_exif()/",
        },
      },
      {
        type: AboutNewTabComponentRegistry.TYPES.SMART_WINDOW_JOURNEYS,
        l10nURLs: ["preview/aiWindow.ftl"],
        componentURL:
          "chrome://browser/content/aiwindow/components/smartwindow-resume-section.mjs",
        tagName: "smartwindow-resume-section",
      },
      {
        type: AboutNewTabComponentRegistry.TYPES.SMART_WINDOW_PROMPTS,
        l10nURLs: ["browser/aiWindow.ftl", "preview/aiWindow.ftl"],
        componentURL:
          "chrome://browser/content/aiwindow/components/smartwindow-prompts.mjs",
        moduleURLs: [
          "chrome://browser/content/aiwindow/components/smartwindow-digest-create-menu.mjs",
          "chrome://browser/content/aiwindow/components/smartwindow-digest-prompt.mjs",
        ],
        tagName: "smartwindow-prompts",
      },
    ];
  }
}
