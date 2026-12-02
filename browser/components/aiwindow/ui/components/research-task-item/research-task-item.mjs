/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  html,
  ifDefined,
  nothing,
} from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-box-item.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/panel-list.mjs";

const ENDED_L10N = Object.freeze({
  ready: "research-task-item-report-ready",
  failed: "research-status-failed",
  stopped: "research-status-stopped",
});

const HISTORY_L10N = Object.freeze({
  ready: "research-task-item-history-ready",
  failed: "research-task-item-history-failed",
  stopped: "research-task-item-history-stopped",
});

/**
 * A research report's card on the Tasks page: a header row that expands to
 * the question, its progress or history and what can be done with the
 * report. Its buttons are reported as `research-task-item:*` events carrying
 * the run id.
 *
 * @property {object} run - The ResearchRun to show.
 * @property {boolean} expanded - Whether the details show. A running report
 *   starts expanded.
 */
export class ResearchTaskItem extends MozLitElement {
  static properties = {
    run: { type: Object },
    expanded: { type: Boolean },
  };

  static queries = {
    moreMenu: "panel-list",
    toggle: ".toggle",
  };

  constructor() {
    super();
    this.run = null;
    this.expanded = null;
  }

  willUpdate(changed) {
    if (changed.has("run") && this.expanded === null) {
      this.expanded = this.run.status === "running";
    }
  }

  focusToggle() {
    this.toggle.focus();
  }

  #dispatch(action) {
    this.dispatchEvent(
      new CustomEvent(`research-task-item:${action}`, {
        bubbles: true,
        composed: true,
        detail: { id: this.run.id },
      })
    );
  }

  #button(l10nId, action, type) {
    return html`<moz-button
      size="small"
      type=${ifDefined(type)}
      data-l10n-id=${l10nId}
      data-action=${action}
      @click=${() => this.#dispatch(action)}
    ></moz-button>`;
  }

  #primaryAction() {
    switch (this.run.status) {
      case "running":
        return this.#button("research-task-item-stop", "stop");
      case "ready":
        return this.#button("research-task-item-open", "open", "primary");
      default:
        return this.#button("research-task-item-retry", "retry", "primary");
    }
  }

  #description() {
    return html`<span
      slot="description"
      data-l10n-id=${this.run.status === "running"
        ? this.run.progress.at(-1).l10nId
        : ENDED_L10N[this.run.status]}
    ></span>`;
  }

  #progress() {
    return html`<section>
      <h4 data-l10n-id="research-task-item-progress"></h4>
      <ol class="timeline">
        ${this.run.progress.toReversed().map(
          (step, index) =>
            html`<li
              class="step"
              aria-current=${index === 0 ? "step" : nothing}
            >
              <span
                class="meta"
                data-l10n-id=${index === 0
                  ? "research-task-item-step-now"
                  : "research-task-item-step-done"}
                data-l10n-args=${JSON.stringify({ date: step.at })}
              ></span>
              <span data-l10n-id=${step.l10nId}></span>
            </li>`
        )}
      </ol>
    </section>`;
  }

  // Fluent replaces the link with a copy that has no listeners, so the click
  // is caught on the line that holds it.
  #handleStartedClick(event) {
    if (event.target.closest('a[data-l10n-name="chat"]')) {
      event.preventDefault();
      this.#dispatch("open-chat");
    }
  }

  #history() {
    const { finishedAt, createdAt, sourceCount } = this.run;
    return html`<section>
      <h4 data-l10n-id="research-task-item-history"></h4>
      <ol class="timeline">
        <li class="step">
          <span
            class="meta"
            data-l10n-id="research-task-item-history-time"
            data-l10n-args=${JSON.stringify({ date: finishedAt })}
          ></span>
          <span
            data-l10n-id=${HISTORY_L10N[this.run.status]}
            data-l10n-args=${JSON.stringify({ count: sourceCount })}
          ></span>
        </li>
        <li class="step">
          <span
            class="meta"
            data-l10n-id="research-task-item-history-time"
            data-l10n-args=${JSON.stringify({ date: createdAt })}
          ></span>
          <span
            data-l10n-id="research-task-item-history-started"
            @click=${this.#handleStartedClick}
          >
            <a data-l10n-name="chat" href="#"></a>
          </span>
        </li>
      </ol>
    </section>`;
  }

  #details() {
    return html`<div class="details">
      <section>
        <h4 data-l10n-id="research-task-item-question"></h4>
        <p class="secondary">${this.run.topic}</p>
        ${this.run.answers
          .filter(({ answer }) => answer)
          .map(({ answer }) => html`<p class="secondary">${answer}</p>`)}
      </section>
      ${this.run.status === "running" ? this.#progress() : this.#history()}
      <div class="actions">
        ${this.#primaryAction()}
        <moz-button
          class="more"
          type="icon ghost"
          size="small"
          iconsrc="chrome://global/skin/icons/more.svg"
          data-l10n-id="research-task-item-more"
          data-l10n-args=${JSON.stringify({ topic: this.run.topic })}
          aria-haspopup="menu"
          @click=${event => this.moreMenu.toggle(event)}
        ></moz-button>
        <panel-list>
          <panel-item
            data-action="delete"
            data-l10n-id="research-task-item-delete-menu"
            @click=${() => this.#dispatch("delete")}
          ></panel-item>
        </panel-list>
      </div>
    </div>`;
  }

  render() {
    return html`<link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/research-task-item.css"
      />
      <article class="research-task-item" aria-label=${this.run.topic}>
        <moz-box-item .label=${this.run.topic}>
          ${this.#description()}
          <moz-button
            slot="actions"
            class="toggle"
            type="icon ghost"
            iconsrc=${this.expanded
              ? "chrome://global/skin/icons/arrow-up.svg"
              : "chrome://global/skin/icons/arrow-down.svg"}
            aria-expanded=${this.expanded}
            data-l10n-id="research-task-item-toggle"
            data-l10n-args=${JSON.stringify({ topic: this.run.topic })}
            @click=${() => (this.expanded = !this.expanded)}
          ></moz-button>
        </moz-box-item>
        ${this.expanded ? this.#details() : nothing}
      </article>`;
  }
}

customElements.define("research-task-item", ResearchTaskItem);
