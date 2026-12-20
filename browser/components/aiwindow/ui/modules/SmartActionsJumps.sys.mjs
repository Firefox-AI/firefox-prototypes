/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Where the suggestions toolbar's jumps would go, so it offers only the ones
 * worth taking, says how far each goes, and counts the screens they skip.
 */

/** @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsCatalog.sys.mjs" */

import {
  addStats,
  CONFIRM_MS,
  countFrames,
  milestoneBetween,
} from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSaved.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/**
 * @typedef {object} PageJumps
 * @property {number} innerWindowId - The document measured.
 * @property {Map<string, ?number>} tops - Where each target is from the top
 *   of the viewport, or null when the page doesn't have it.
 * @property {number} room - How much further down the page can scroll.
 * @property {number} scrollY - How far down the page is scrolled.
 * @property {number} viewport - The viewport's height.
 * @property {boolean} measuring - Whether a measurement is on its way.
 * @property {(browser: MozBrowser) => void} onChange - Redraws the toolbar.
 * @property {?{at: number, from: number, landed: number, milestone: ?number,
 *   screens: number, target: string}} lastJump - The jump just taken.
 */

/** @type {WeakMap<MozBrowser, PageJumps>} */
const pages = new WeakMap();

/**
 * @param {MozBrowser} browser
 * @param {(browser: MozBrowser) => void} [onChange]
 * @returns {PageJumps}
 */
function pageJumps(browser, onChange) {
  let state = pages.get(browser);
  if (state?.innerWindowId !== browser.innerWindowID) {
    state = {
      innerWindowId: browser.innerWindowID,
      lastJump: null,
      measuring: false,
      onChange: onChange ?? state?.onChange ?? (() => {}),
      room: 0,
      scrollY: 0,
      tops: new Map(),
      viewport: 0,
    };
    pages.set(browser, state);
  } else if (onChange) {
    state.onChange = onChange;
  }
  return state;
}

/**
 * @param {MozBrowser} browser
 * @returns {?JSWindowActorParent} The page's SmartActionsPage actor.
 */
export function actorFor(browser) {
  try {
    return (
      browser.browsingContext?.currentWindowGlobal?.getActor(
        "SmartActionsPage"
      ) ?? null
    );
  } catch {
    // Not a web page.
    return null;
  }
}

/**
 * @param {PageJumps} state
 * @param {object} data - As SmartActionsPageChild measures.
 */
function applyMeasurement(state, data) {
  for (const { target, top } of data.positions) {
    state.tops.set(target, top);
  }
  state.room = data.room;
  state.scrollY = data.scrollY;
  state.viewport = data.viewport;
}

export const SmartActionsJumps = {
  /**
   * Leaves out jumps to what the page doesn't have or already shows, says how
   * many screens each other one goes, puts the longest first, and swaps in
   * how far the last one went, then the way back.
   *
   * @param {MozBrowser} browser
   * @param {ToolbarAction[]} actions
   * @param {(browser: MozBrowser) => void} onChange - Called when where the
   *   jumps go changes, like after a scroll.
   * @returns {ToolbarAction[]}
   */
  placeJumps(browser, actions, onChange) {
    const targets = actions.map(({ jumpTarget }) => jumpTarget).filter(Boolean);
    if (!targets.length) {
      return actions;
    }
    const state = pageJumps(browser, onChange);
    if (targets.some(target => !state.tops.has(target)) && !state.measuring) {
      const actor = actorFor(browser);
      if (actor) {
        state.measuring = true;
        actor
          .measure(targets)
          .then(data => {
            if (pages.get(browser) === state) {
              applyMeasurement(state, data);
              state.onChange(browser);
            }
          })
          .catch(() => {}) // The page went away meanwhile.
          .finally(() => (state.measuring = false));
      }
    }
    const out = [];
    const measured = [];
    for (const action of actions) {
      const { jumpTarget } = action;
      if (!jumpTarget) {
        out.push(action);
      } else if (state.lastJump?.target == jumpTarget) {
        out.push(this.lastJumpAction(browser, state, action));
      } else if (!state.tops.has(jumpTarget) || !state.viewport) {
        out.push(action);
      } else {
        const top = state.tops.get(jumpTarget);
        const { viewport } = state;
        if (
          top === null ||
          (top >= -viewport / 4 && top < (viewport * 3) / 4)
        ) {
          continue;
        }
        // The page stops at its end, short of a target near the bottom.
        const distance =
          top > 0 ? Math.min(top, state.room) : Math.max(top, -state.scrollY);
        if (Math.abs(distance) < (viewport * 3) / 4) {
          continue;
        }
        const screens = Math.max(1, Math.round(Math.abs(distance) / viewport));
        measured.push(out.length);
        out.push({
          ...action,
          ...(distance < 0 && {
            iconSrc: "chrome://global/skin/icons/arrow-up.svg",
          }),
          distance: {
            args: { screens },
            id: "smart-actions-jump-screens",
            up: distance < 0,
          },
          jumpScreens: distance < 0 ? -screens : screens,
        });
      }
    }
    const longestFirst = measured
      .map(index => out[index])
      .sort((a, b) => Math.abs(b.jumpScreens) - Math.abs(a.jumpScreens));
    measured.forEach((index, n) => (out[index] = longestFirst[n]));
    return out;
  },

  /**
   * @param {MozBrowser} browser
   * @param {PageJumps} state
   * @param {ToolbarAction} action - The jump just taken.
   * @returns {ToolbarAction} How far it went, then the way back.
   */
  lastJumpAction(browser, state, action) {
    const jump = state.lastJump;
    const message = screens => ({
      args: { screens, total: jump.milestone },
      id: jump.milestone
        ? "smart-actions-jump-skipped-milestone"
        : "smart-actions-jump-skipped",
    });
    if (Date.now() - jump.at < CONFIRM_MS) {
      const { args, id } = message(jump.screens);
      return {
        countUp: {
          frames: doc => countFrames(doc, jump.screens, message),
          key: `jump-${jump.at}`,
        },
        iconSrc: "chrome://global/skin/icons/check.svg",
        l10nArgs: args,
        l10nId: id,
        run: () => {},
        source: action.source,
        type: "jump_skipped",
      };
    }
    return {
      iconSrc: "chrome://global/skin/icons/arrow-up.svg",
      l10nId: "smart-actions-jump-return",
      run: async () => {
        state.lastJump = null;
        await actorFor(browser)
          ?.scrollTo(jump.from, true)
          .catch(() => {});
        state.onChange(browser);
      },
      source: "local",
      type: "jump_return",
    };
  },

  /**
   * @param {MozBrowser} browser
   * @param {object} data - Where the page's jumps go after a scroll.
   */
  onMeasured(browser, data) {
    const state = pages.get(browser);
    if (!state || state.innerWindowId !== browser.innerWindowID) {
      return;
    }
    applyMeasurement(state, data);
    // Reading on from where the jump landed ends the offer to go back.
    const jump = state.lastJump;
    if (
      jump &&
      Date.now() - jump.at >= CONFIRM_MS &&
      Math.abs(data.scrollY - jump.landed) > data.viewport
    ) {
      state.lastJump = null;
    }
    state.onChange(browser);
  },

  /**
   * Takes a jump, smoothly, and remembers how far it went.
   *
   * @param {MozBrowser} browser
   * @param {string} target
   * @param {() => void} navigate - Goes to the target.
   * @returns {Promise<?{distance: number, percent: number}>} How far it
   *   scrolled, for telemetry.
   */
  async jump(browser, target, navigate) {
    const actor = actorFor(browser);
    if (!actor) {
      navigate();
      return null;
    }
    const scrolled = await actor
      .measureScroll(navigate, { smooth: true, target })
      .catch(() => null);
    if (!scrolled) {
      return null;
    }
    const screens = Math.round(scrolled.distance / scrolled.viewport);
    if (screens >= 1) {
      const stats = addStats({ jumps: 1, screens });
      const state = pageJumps(browser);
      state.lastJump = {
        at: Date.now(),
        from: scrolled.from,
        landed: scrolled.to,
        milestone: milestoneBetween(stats.screens - screens, stats.screens),
        screens,
        target,
      };
      state.onChange(browser);
      lazy.setTimeout(() => state.onChange(browser), CONFIRM_MS);
    }
    return scrolled;
  },

  // For trying it out.
  _pageState: browser => pages.get(browser),
};
