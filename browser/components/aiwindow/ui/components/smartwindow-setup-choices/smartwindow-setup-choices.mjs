/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-checkbox.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://browser/content/aiwindow/components/smartwindow-option-select.mjs";

const MEMORIES_IDS = {
  both: ["memories-chats", "memories-browsing"],
  browsing: ["memories-browsing"],
  chats: ["memories-chats"],
  none: [],
};
const DEFAULT_WINDOW_ID = "set-default-window";

export const MEMORIES_OPTIONS = [
  {
    value: "both",
    l10nId: "smartwindow-onboarding-memories-both",
    descriptionL10nId: "smartwindow-onboarding-memories-both-description",
  },
  {
    value: "browsing",
    l10nId: "smartwindow-onboarding-memories-browsing",
    descriptionL10nId: "smartwindow-onboarding-memories-browsing-description",
  },
  {
    value: "chats",
    l10nId: "smartwindow-onboarding-memories-chats",
    descriptionL10nId: "smartwindow-onboarding-memories-chats-description",
  },
  {
    value: "none",
    l10nId: "smartwindow-onboarding-memories-none",
    descriptionL10nId: "smartwindow-onboarding-memories-none-description",
  },
];

/**
 * First run's learning and default window choices, small enough for a
 * Spotlight. Emits smartwindow-setup-choices:change with the ids that are on.
 *
 * @property {string} selected - Comma-separated ids of the choices that are on.
 */
export class SmartwindowSetupChoices extends MozLitElement {
  static properties = { selected: { type: String } };

  constructor() {
    super();
    this.selected = "";
  }

  get #ids() {
    return this.selected.split(",").filter(Boolean);
  }

  get #memories() {
    const ids = this.#ids.filter(id => id != DEFAULT_WINDOW_ID);
    return Object.keys(MEMORIES_IDS).find(
      choice =>
        MEMORIES_IDS[choice].length == ids.length &&
        MEMORIES_IDS[choice].every(id => ids.includes(id))
    );
  }

  #change(memories, isDefault) {
    const selected = [
      ...MEMORIES_IDS[memories],
      ...(isDefault ? [DEFAULT_WINDOW_ID] : []),
    ];
    this.selected = selected.join(",");
    this.dispatchEvent(
      new CustomEvent("smartwindow-setup-choices:change", {
        bubbles: true,
        composed: true,
        detail: { selected },
      })
    );
  }

  render() {
    const isDefault = this.#ids.includes(DEFAULT_WINDOW_ID);
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/smartwindow-setup-choices.css"
      />
      <div class="choice" role="group" aria-labelledby="memories-label">
        <span
          id="memories-label"
          data-l10n-id="smartwindow-onboarding-memories-label"
        ></span>
        <smartwindow-option-select
          .options=${MEMORIES_OPTIONS}
          .value=${this.#memories}
          @smartwindow-option-select:change=${event => {
            event.stopPropagation();
            this.#change(event.detail.value, isDefault);
          }}
        ></smartwindow-option-select>
      </div>
      <moz-checkbox
        data-l10n-id="smartwindow-onboarding-default-window"
        .checked=${isDefault}
        @change=${event => this.#change(this.#memories, event.target.checked)}
      ></moz-checkbox>
    `;
  }
}

customElements.define("smartwindow-setup-choices", SmartwindowSetupChoices);
