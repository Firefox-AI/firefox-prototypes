/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, nothing } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://browser/content/aiwindow/components/ai-action-result.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://browser/content/aiwindow/components/ai-clarifying-question.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://browser/content/aiwindow/components/ai-website-confirmation.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";

const TASKS_PAGE_URL = "about:smartwindowtasks";

export const RESEARCH_CARD_STEPS = Object.freeze({
  TABS: "tabs",
  LOADING: "loading",
  QUESTIONS: "questions",
  ERROR: "error",
  STARTING: "starting",
  STARTED: "started",
});

/**
 * The research setup card in chat. Shows the step it is given and reports
 * what the user does with `ai-research-card:*` events; the owner moves it to
 * the next step.
 *
 * @property {string} step - One of RESEARCH_CARD_STEPS.
 * @property {Array<object>} tabs - Rows for the tab step, as
 *   ai-website-confirmation takes them.
 * @property {Array<object>} questions - Questions for the question step, as
 *   ai-clarifying-question takes them.
 * @property {number} currentIndex - The question being shown.
 * @property {Array<{question: string, answer: string}>} answers - What the
 *   user answered, summarized once the report has started.
 */
export class AIResearchCard extends MozLitElement {
  static properties = {
    step: { type: String, reflect: true },
    tabs: { type: Array },
    questions: { type: Array },
    currentIndex: { type: Number },
    answers: { type: Array },
  };

  static queries = {
    stepFocusTarget: "[data-step-focus]",
  };

  constructor() {
    super();
    this.step = RESEARCH_CARD_STEPS.TABS;
    this.tabs = [];
    this.questions = [];
    this.currentIndex = 0;
    this.answers = [];
  }

  #hadFocus = false;

  willUpdate(changed) {
    if (changed.has("step") || changed.has("currentIndex")) {
      this.#hadFocus = this.matches(":focus-within");
    }
  }

  async updated() {
    if (!this.#hadFocus) {
      return;
    }
    this.#hadFocus = false;
    // The control that moved the card on is gone with its step, so focus
    // follows into the new one instead of falling back to the document. Each
    // question reuses the option buttons, so focus goes to the first one for
    // the new question to be read.
    const target = this.stepFocusTarget;
    if (this.step === RESEARCH_CARD_STEPS.QUESTIONS) {
      await target?.updateComplete;
      target?.shadowRoot.querySelector("button.option")?.focus();
    } else {
      target?.focus();
    }
  }

  #dispatch(action, detail = {}) {
    this.dispatchEvent(
      new CustomEvent(`ai-research-card:${action}`, {
        bubbles: true,
        composed: true,
        detail,
      })
    );
  }

  handleTabsSubmit(event) {
    event.stopPropagation();
    this.#dispatch("confirm-tabs", {
      tokens: event.detail.selectedTabs.map(({ token }) => token),
    });
  }

  handleAnswer(event) {
    event.stopPropagation();
    const { questionIndex, optionId, text } = event.detail;
    this.#dispatch("answer", { questionIndex, optionId, text });
  }

  handleClose(event) {
    event.stopPropagation();
    this.#dispatch("close");
  }

  handleRetry() {
    this.#dispatch("retry");
  }

  // Fluent replaces the link with a copy that has no listeners, so the click
  // is caught on the paragraph that holds it.
  handleStartedClick(event) {
    if (event.target.closest('a[data-l10n-name="tasks"]')) {
      event.preventDefault();
      this.#dispatch("open-tasks");
    }
  }

  #renderStarted() {
    const answered = this.answers.filter(({ answer }) => answer);
    return html`${answered.length
        ? html`<dl class="answers-summary">
            ${answered.map(
              ({ question, answer }) =>
                html`<dt>${question}</dt>
                  <dd>${answer}</dd>`
            )}
          </dl>`
        : nothing}
      <ai-action-result
        labelL10nId="smartwindow-research-started-log"
        .rows=${[{ items: [{ url: TASKS_PAGE_URL, label: TASKS_PAGE_URL }] }]}
        .isExpanded=${true}
      ></ai-action-result>
      <p
        class="research-started"
        tabindex="-1"
        data-step-focus
        data-l10n-id="smartwindow-research-started"
        @click=${this.handleStartedClick}
      >
        <a data-l10n-name="tasks" href=${TASKS_PAGE_URL}></a>
      </p>`;
  }

  #closeButton() {
    return html`<moz-button
      class="close-button"
      type="ghost icon"
      iconSrc="chrome://global/skin/icons/close.svg"
      data-l10n-id="smartwindow-research-card-close"
      @click=${this.handleClose}
    ></moz-button>`;
  }

  #renderWaiting(l10nId, closable) {
    return html`<div class="research-status-wrapper">
      <p
        class="research-status"
        role="status"
        tabindex="-1"
        data-step-focus
        data-l10n-id=${l10nId}
      ></p>
      ${closable ? this.#closeButton() : nothing}
    </div>`;
  }

  #renderError() {
    return html`<div class="research-status-wrapper">
      <p
        class="research-status"
        role="alert"
        data-l10n-id="smartwindow-research-card-error"
      ></p>
      <moz-button
        data-step-focus
        data-l10n-id="smartwindow-research-card-retry"
        @click=${this.handleRetry}
      ></moz-button>
      ${this.#closeButton()}
    </div>`;
  }

  #renderStep() {
    switch (this.step) {
      case RESEARCH_CARD_STEPS.TABS:
        return html`<ai-website-confirmation
          .tabs=${this.tabs}
          .confirmActionL10n=${{
            disabled: "smartwindow-research-use-tabs-none",
            enabled: "smartwindow-research-use-tabs",
          }}
          @ai-website-confirmation:submit=${this.handleTabsSubmit}
          @ai-website-confirmation:close=${this.handleClose}
          @ai-website-confirmation:toggle-all=${e => e.stopPropagation()}
          @ai-website-confirmation:selection-change=${e => e.stopPropagation()}
        ></ai-website-confirmation>`;
      case RESEARCH_CARD_STEPS.QUESTIONS:
        return html`<ai-clarifying-question
          data-step-focus
          .questions=${this.questions}
          .currentIndex=${this.currentIndex}
          @ai-clarifying-question:answer=${this.handleAnswer}
          @ai-clarifying-question:close=${this.handleClose}
        ></ai-clarifying-question>`;
      case RESEARCH_CARD_STEPS.ERROR:
        return this.#renderError();
      case RESEARCH_CARD_STEPS.STARTING:
        return this.#renderWaiting("smartwindow-research-card-starting", false);
      case RESEARCH_CARD_STEPS.STARTED:
        return this.#renderStarted();
      default:
        return this.#renderWaiting("smartwindow-research-card-loading", true);
    }
  }

  render() {
    return html`<link
        rel="stylesheet"
        href="chrome://browser/content/aiwindow/components/ai-research-card.css"
      />
      ${this.#renderStep()}`;
  }
}

customElements.define("ai-research-card", AIResearchCard);
