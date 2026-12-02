/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  html,
  keyed,
  nothing,
} from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-message-bar.mjs";

const TASKS_PAGE_URL = "about:smartwindowtasks";

/**
 * One research report's bar at the top of a Smart Window. It shows how the
 * report is going and offers what can be done next, reported as
 * `research-status-bar:*` events carrying the run id.
 *
 * @property {object} run - The ResearchRun to show.
 */
export class ResearchStatusBar extends MozLitElement {
  static properties = {
    run: { type: Object },
  };

  #refocus = false;

  constructor() {
    super();
    this.run = null;
  }

  async focusAction() {
    await this.updateComplete;
    const button = this.renderRoot.querySelector("moz-button");
    await button?.updateComplete;
    button?.focus();
  }

  #dispatch(action) {
    this.dispatchEvent(
      new CustomEvent(`research-status-bar:${action}`, {
        bubbles: true,
        composed: true,
        detail: { runId: this.run.id },
      })
    );
  }

  #button(l10nId, action) {
    return html`<moz-button
      slot="actions"
      data-l10n-id=${l10nId}
      data-action=${action}
      @click=${() => this.#dispatch(action)}
    ></moz-button>`;
  }

  #handleDismiss(event) {
    // The bars are kept in step with the reports, so the bar is removed when
    // its report stops showing rather than straight away.
    event.preventDefault();
    this.#dispatch("dismiss");
  }

  #handleManageTasks(event) {
    event.preventDefault();
    this.#dispatch("view-progress");
  }

  /**
   * @returns {{type: string, l10nId: string, actions: Array, link: boolean}}
   */
  #state() {
    const { partial, failure } = this.run;
    switch (this.run.status) {
      case "ready":
        return {
          type: "success",
          l10nId: partial
            ? "research-status-bar-ready-partial"
            : "research-status-bar-ready",
          actions: [this.#button("research-status-bar-open-new-tab", "open")],
          link: true,
        };
      case "failed":
        return {
          type: "error",
          l10nId:
            failure === "interrupted"
              ? "research-status-bar-interrupted"
              : "research-status-bar-failed",
          actions: [this.#button("research-status-bar-retry", "retry")],
          link: true,
        };
      default:
        return {
          type: "info",
          l10nId: "research-status-bar-running",
          actions: [
            this.#button("research-status-bar-stop", "stop"),
            this.#button("research-status-bar-view-progress", "view-progress"),
          ],
          link: false,
        };
    }
  }

  willUpdate(changed) {
    if (changed.has("run")) {
      // Several bars can be stacked, so the group names its report for the
      // buttons inside it.
      this.setAttribute("role", "group");
      this.setAttribute("aria-label", this.run.topic);
      this.#refocus = this.matches(":focus-within");
    }
  }

  updated() {
    // Ending swaps in a new message bar, taking focus away with the old one.
    if (this.#refocus && !this.matches(":focus-within")) {
      this.focusAction();
    }
    this.#refocus = false;
  }

  render() {
    const { type, l10nId, actions, link } = this.#state();
    // A new bar is rendered when the report ends rather than changing the
    // live region's role in place. Only a failure interrupts.
    return html`<link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/research-status-bar.css"
      />
      ${keyed(
        type,
        html`<moz-message-bar
          type=${type}
          role=${type === "error" ? "alert" : "status"}
          dismissable
          data-l10n-id=${l10nId}
          data-l10n-args=${JSON.stringify({ topic: this.run.topic })}
          @message-bar:user-dismissed=${this.#handleDismiss}
        >
          ${link
            ? html`<a
                slot="support-link"
                href=${TASKS_PAGE_URL}
                data-l10n-id="research-status-bar-manage"
                @click=${this.#handleManageTasks}
              ></a>`
            : nothing}
          ${actions}
        </moz-message-bar>`
      )}`;
  }
}

customElements.define("research-status-bar", ResearchStatusBar);
