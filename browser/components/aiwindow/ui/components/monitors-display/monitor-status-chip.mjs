/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, nothing } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";

const STATUS_L10N_IDS = {
  watching: "ai-tasks-alert-status-watching",
  paused: "ai-tasks-alert-status-paused",
  "research-running": "research-status-running",
  "research-ready": "research-status-ready",
  "research-failed": "research-status-failed",
  "research-stopped": "research-status-stopped",
};

/**
 * Pill stating whether a task is active: a monitor watching or paused, or a
 * research report running or how it ended. Every surface that lists tasks
 * shows it, and each of those lives in its own shadow root, so the pill is an
 * element rather than a class they would each have to style.
 *
 * @property {string} kind - Which status to state, a key of STATUS_L10N_IDS.
 *   Reflected so the stylesheet can colour the pill. Anything else hides it.
 */
export class MonitorStatusChip extends MozLitElement {
  static properties = {
    kind: { type: String, reflect: true },
  };

  willUpdate() {
    this.hidden = !STATUS_L10N_IDS[this.kind];
  }

  render() {
    if (this.hidden) {
      return nothing;
    }
    return html`
      <link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/monitors-display.css"
      />
      <span data-l10n-id=${STATUS_L10N_IDS[this.kind]}></span>
    `;
  }
}

customElements.define("monitor-status-chip", MonitorStatusChip);
