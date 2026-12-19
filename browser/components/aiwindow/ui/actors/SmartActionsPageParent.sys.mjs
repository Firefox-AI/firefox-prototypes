/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Asks a page how far the suggestions toolbar's jumps scroll it.
 */
export class SmartActionsPageParent extends JSWindowActorParent {
  /**
   * @param {() => void} navigate - Moves within the page, like to a #fragment.
   * @returns {Promise<{distance: number, percent: number}>} How far that
   *   scrolled the page, in CSS pixels, and where it ended as a percentage of
   *   how far the page can scroll.
   */
  async measureScroll(navigate) {
    // Watching first, so the scroll can't come before the page listens.
    try {
      await this.sendQuery("SmartActionsPage:WatchScroll");
    } finally {
      navigate();
    }
    return this.sendQuery("SmartActionsPage:Scrolled");
  }
}
