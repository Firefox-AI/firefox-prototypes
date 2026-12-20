/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// How long a jump has to start scrolling, after which it counts as not found.
const SCROLL_WAIT_MS = 1000;

/**
 * @typedef {object} TargetPosition
 * @property {string} target - A #id, or text on the page.
 * @property {?number} top - Where it is from the top of the viewport, in CSS
 *   pixels, or null when the page doesn't have it.
 */

/**
 * Measures where the suggestions toolbar's jumps would go and how far they
 * scroll, and scrolls back.
 */
export class SmartActionsPageChild extends JSWindowActorChild {
  /** @type {?Promise<object>} */
  #scroll = null;

  /** @type {string[]} */
  #targets = [];

  #listening = false;

  receiveMessage({ name, data }) {
    switch (name) {
      case "SmartActionsPage:Measure":
        this.#targets = data.targets;
        this.#listen();
        return this.#measure();
      case "SmartActionsPage:ScrollTo":
        this.#smoothly(data.smooth, () =>
          this.contentWindow.scrollTo({ top: data.top })
        );
        return null;
      case "SmartActionsPage:WatchScroll":
        this.#scroll = this.#watchScroll(data ?? {});
        return null;
      case "SmartActionsPage:Scrolled":
        return this.#scroll;
    }
    return null;
  }

  handleEvent(event) {
    switch (event.type) {
      case "scrollend":
        if (this.#targets.length) {
          this.sendAsyncMessage("SmartActionsPage:Measured", this.#measure());
        }
        break;
    }
  }

  #listen() {
    if (!this.#listening) {
      this.#listening = true;
      this.contentWindow.addEventListener("scrollend", this, {
        mozSystemGroup: true,
      });
    }
  }

  /**
   * @returns {{positions: TargetPosition[], room: number, scrollY: number,
   *   viewport: number}} Where each target is, and how much further down the
   *   page can scroll.
   */
  #measure() {
    const win = this.contentWindow;
    return {
      positions: this.#targets.map(target => {
        const rect = this.#find(target)?.getBoundingClientRect();
        return { target, top: rect ? Math.round(rect.top) : null };
      }),
      room: Math.round(win.scrollMaxY - win.scrollY),
      scrollY: Math.round(win.scrollY),
      viewport: win.innerHeight,
    };
  }

  /**
   * @param {string} target
   * @returns {?(Element|Range)} What a jump to the target scrolls to.
   */
  #find(target) {
    const doc = this.document;
    if (target.startsWith("#")) {
      try {
        return doc.getElementById(decodeURIComponent(target.slice(1)));
      } catch {
        return null;
      }
    }
    if (!doc.body) {
      return null;
    }
    const finder = Cc["@mozilla.org/embedcomp/rangefind;1"].createInstance(
      Ci.nsIFind
    );
    finder.caseSensitive = false;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    const start = range.cloneRange();
    start.collapse(true);
    const end = range.cloneRange();
    end.collapse(false);
    return finder.Find(target.replace(/\s+/g, " "), range, start, end);
  }

  /**
   * Scrolls smoothly unless the user prefers reduced motion, the way the page
   * would with `scroll-behavior: smooth`.
   *
   * @param {boolean} smooth
   * @param {() => void} scroll
   */
  #smoothly(smooth, scroll) {
    const win = this.contentWindow;
    const root = this.document.documentElement;
    if (
      !smooth ||
      !root ||
      win.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      scroll();
      return;
    }
    const previous = root.style.scrollBehavior;
    root.style.scrollBehavior = "smooth";
    const restore = () => {
      win.clearTimeout(timer);
      win.removeEventListener("scrollend", restore);
      root.style.scrollBehavior = previous;
    };
    const timer = win.setTimeout(restore, 3000);
    win.addEventListener("scrollend", restore);
    scroll();
  }

  /**
   * @param {object} options
   * @param {boolean} [options.smooth] - Whether to scroll smoothly.
   * @param {string} [options.target] - What the jump goes to, flashed once
   *   there when it's an element.
   * @returns {Promise<object>} How far the page scrolls next, in CSS pixels,
   *   from where to where, where it ends as a percentage of how far it can
   *   scroll, and the viewport's height.
   */
  #watchScroll({ smooth = false, target }) {
    const win = this.contentWindow;
    const from = win.scrollY;
    if (smooth && !win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // The navigation scrolls; the page's own scroll-behavior makes it smooth.
      this.#smoothly(true, () => {});
    }
    return new Promise(resolve => {
      const done = () => {
        win.clearTimeout(timer);
        win.removeEventListener("scrollend", done);
        const element = target?.startsWith("#") && this.#find(target);
        if (
          element &&
          !win.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          element.animate(
            [
              { outline: "3px solid rgba(144, 89, 255, 0.9)" },
              { outline: "3px solid rgba(144, 89, 255, 0)" },
            ],
            { duration: 900, iterations: 2 }
          );
        }
        resolve({
          distance: Math.round(Math.abs(win.scrollY - from)),
          from: Math.round(from),
          percent: win.scrollMaxY
            ? Math.round((100 * win.scrollY) / win.scrollMaxY)
            : 0,
          to: Math.round(win.scrollY),
          viewport: win.innerHeight,
        });
      };
      const timer = win.setTimeout(done, SCROLL_WAIT_MS);
      win.addEventListener("scrollend", done);
    });
  }
}
