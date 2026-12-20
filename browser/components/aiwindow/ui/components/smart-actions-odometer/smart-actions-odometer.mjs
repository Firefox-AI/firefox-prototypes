/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, styleMap } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  SmartActionsSaved:
    "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSaved.sys.mjs",
});

/**
 * One dial per way the suggestions toolbar moved the user, in the order
 * shown, each nudging its icon that way once it has rolled.
 */
const DIALS = [
  {
    icon: "chrome://global/skin/icons/arrow-down.svg",
    id: "smart-actions-odometer-screens",
    nudge: "down",
    value: stats => stats.screens,
  },
  {
    icon: "chrome://browser/skin/back.svg",
    id: "smart-actions-odometer-presses",
    nudge: "back",
    value: stats => stats.backPresses,
  },
  {
    icon: "chrome://browser/skin/forward.svg",
    id: "smart-actions-odometer-minutes",
    nudge: "forward",
    value: stats => Math.round(stats.videoSeconds / 60),
  },
  {
    icon: "chrome://browser/skin/grid-sparkle.svg",
    id: "smart-actions-odometer-grouped",
    nudge: "sideways",
    value: stats => stats.groupedTabs,
  },
  {
    icon: "chrome://browser/skin/history.svg",
    id: "smart-actions-odometer-journeys",
    nudge: "around",
    value: stats => stats.journeyTabs,
  },
];

/**
 * An odometer, in a panel under the toolbar's totals, of how far the
 * suggestions toolbar's shortcuts moved the user: screens down, presses of Back, minutes
 * of video ahead, tabs grouped and tabs brought back. Each total rolls up
 * like a car's odometer as the panel opens.
 */
export class SmartActionsOdometer extends MozLitElement {
  static properties = {
    totals: { type: Object, state: true },
  };

  constructor() {
    super();
    this.totals = null;
  }

  connectedCallback() {
    super.connectedCallback();
    this.totals = lazy.SmartActionsSaved.totals();
  }

  /**
   * @param {number} value
   * @returns {import("chrome://global/content/vendor/lit.all.mjs").TemplateResult}
   *   Its digits, each on a wheel that turns more the further right it is.
   */
  #wheels(value) {
    const digits = String(value).split("").map(Number);
    return digits.map((digit, index) => {
      const turns = digits.length - index;
      const strip = Array.from({ length: (turns + 1) * 10 }, (_, n) => n % 10);
      // Through the CSSOM, since the page's CSP drops style attributes.
      return html`<span
        class="wheel"
        style=${styleMap({
          "--digit": digit,
          "--turns": turns,
          "--wheel": index,
        })}
        ><span class="strip"
          >${strip.map(n => html`<span>${n}</span>`)}</span
        ></span
      >`;
    });
  }

  render() {
    const dials = this.totals
      ? DIALS.map(dial => ({ ...dial, total: dial.value(this.totals) })).filter(
          ({ total }) => total > 0
        )
      : [];
    if (!dials.length) {
      return html``;
    }
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/smart-actions-odometer.css"
      />
      <section class="odometer" aria-labelledby="odometer-heading">
        <h2
          id="odometer-heading"
          data-l10n-id="smart-actions-odometer-heading"
        ></h2>
        <ul class="dials">
          ${dials.map(
            ({ icon, id, nudge, total }, index) => html`
              <li
                class="dial"
                style=${styleMap({ "--dial": index })}
                data-nudge=${nudge}
              >
                <img class="icon" src=${icon} alt="" />
                <span class="number" aria-hidden="true"
                  >${this.#wheels(total)}</span
                >
                <span class="sr-only">${total}</span>
                <span
                  class="unit"
                  data-l10n-id=${id}
                  data-l10n-args=${JSON.stringify({ value: total })}
                ></span>
              </li>
            `
          )}
        </ul>
      </section>
    `;
  }
}

customElements.define("smart-actions-odometer", SmartActionsOdometer);
