/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SmartActionsJumps:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsJumps.sys.mjs",
  SmartActionsVideo:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsVideo.sys.mjs",
});

/**
 * Asks a page where the suggestions toolbar's jumps would go and how far they
 * scroll it.
 */
export class SmartActionsPageParent extends JSWindowActorParent {
  /**
   * @param {string[]} targets - #ids or text on the page.
   * @returns {Promise<object>} Where each is, as SmartActionsPageChild
   *   measures, measured again after each scroll.
   */
  measure(targets) {
    return this.sendQuery("SmartActionsPage:Measure", { targets });
  }

  /**
   * @param {() => void} navigate - Moves within the page, like to a #fragment.
   * @param {object} [options]
   * @param {boolean} [options.smooth] - Whether to scroll smoothly.
   * @param {string} [options.target] - Where it goes.
   * @returns {Promise<object>} How far that scrolled the page, in CSS pixels,
   *   from where to where, where it ended as a percentage of how far the page
   *   can scroll, and the viewport's height.
   */
  async measureScroll(navigate, options) {
    // Watching first, so the scroll can't come before the page listens.
    try {
      await this.sendQuery("SmartActionsPage:WatchScroll", options);
    } finally {
      navigate();
    }
    return this.sendQuery("SmartActionsPage:Scrolled");
  }

  receiveMessage({ name, data }) {
    const browser = this.browsingContext.top.embedderElement;
    if (name == "SmartActionsPage:Measured" && browser) {
      lazy.SmartActionsJumps.onMeasured(browser, data);
    } else if (name == "SmartActionsPage:VideoChanged" && browser) {
      lazy.SmartActionsVideo.onVideo(browser, data);
    }
  }

  /**
   * @param {number} top - Where to scroll the page to.
   * @param {boolean} smooth
   */
  scrollTo(top, smooth) {
    return this.sendQuery("SmartActionsPage:ScrollTo", { smooth, top });
  }

  /**
   * @param {number} seconds - Where to seek the page's video to.
   * @returns {Promise<?{from: number, to: number}>} Where it was and is now.
   */
  seek(seconds) {
    return this.sendQuery("SmartActionsPage:Seek", { seconds });
  }

  /**
   * @returns {Promise<Array<{seconds: number, text: string}>>} The page's
   *   video transcript, as the page extractor reads it.
   */
  transcript() {
    return this.sendQuery("SmartActionsPage:Transcript");
  }

  /**
   * @returns {Promise<?object>} The page's video chapters and where it is, as
   *   SmartActionsPageChild reads them, read again as it plays and seeks.
   */
  video() {
    return this.sendQuery("SmartActionsPage:Video");
  }
}
