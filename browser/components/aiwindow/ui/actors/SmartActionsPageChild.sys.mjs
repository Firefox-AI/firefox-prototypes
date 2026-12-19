/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// How long a jump has to start scrolling, after which it counts as not found.
const SCROLL_WAIT_MS = 1000;

/**
 * Measures how far the suggestions toolbar's jumps scroll the page.
 */
export class SmartActionsPageChild extends JSWindowActorChild {
  /** @type {?Promise<{distance: number, percent: number}>} */
  #scroll = null;

  receiveMessage({ name }) {
    switch (name) {
      case "SmartActionsPage:WatchScroll":
        this.#scroll = this.#watchScroll();
        return null;
      case "SmartActionsPage:Scrolled":
        return this.#scroll;
    }
    return null;
  }

  /**
   * @returns {Promise<{distance: number, percent: number}>} How far the page
   *   scrolls next, in CSS pixels, and where it ends as a percentage of how
   *   far it can scroll.
   */
  #watchScroll() {
    const win = this.contentWindow;
    const from = win.scrollY;
    return new Promise(resolve => {
      const done = () => {
        win.clearTimeout(timer);
        win.removeEventListener("scrollend", done);
        resolve({
          distance: Math.round(Math.abs(win.scrollY - from)),
          percent: win.scrollMaxY
            ? Math.round((100 * win.scrollY) / win.scrollMaxY)
            : 0,
        });
      };
      const timer = win.setTimeout(done, SCROLL_WAIT_MS);
      win.addEventListener("scrollend", done);
    });
  }
}
