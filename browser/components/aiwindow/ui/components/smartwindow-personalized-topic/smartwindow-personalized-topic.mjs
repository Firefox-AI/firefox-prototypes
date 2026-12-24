/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html, nothing } from "chrome://global/content/vendor/lit.all.mjs";
import { MozLitElement } from "chrome://global/content/lit-utils.mjs";
// eslint-disable-next-line import-x/no-unassigned-import
import "chrome://global/content/elements/moz-button.mjs";

/**
 * Ideas for a page someone viewed recently: a plan, stories and searches. Shown
 * by Smart Window's new tab and by New Tab.
 *
 * Emits smartwindow-personalized-topic:action with what PersonalizedNewTab.act
 * needs, apart from the topic's id and the surface. That includes a "show" once
 * someone can see a topic's ideas.
 *
 * @property {string} imageURLPrefix - Goes before a story's encoded image URL,
 *   since each page allows a different proxy.
 * @property {object} topic - What PersonalizedNewTab.getTopic gives.
 */
export class SmartwindowPersonalizedTopic extends MozLitElement {
  /** @type {?string} The id of the topic last reported as shown. */
  #shownId = null;

  static properties = {
    imageURLPrefix: { type: String, attribute: "image-url-prefix" },
    topic: { type: Object },
  };

  constructor() {
    super();
    this.imageURLPrefix = "moz-remote-image://?url=";
    this.topic = null;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    document.removeEventListener("visibilitychange", this.#reportShown);
  }

  updated() {
    this.#reportShown();
  }

  // A hidden tab can get a topic too, so it reports once it's selected.
  #reportShown = () => {
    if (!this.topic || this.topic.loading || this.topic.id == this.#shownId) {
      return;
    }
    if (document.hidden) {
      document.addEventListener("visibilitychange", this.#reportShown, {
        once: true,
      });
      return;
    }
    this.#shownId = this.topic.id;
    this.#emit({ action: "show" });
  };

  #act(event, action, index) {
    event.preventDefault();
    const { altKey, button, ctrlKey, metaKey, shiftKey } = event;
    this.#emit({
      action,
      event: { altKey, button, ctrlKey, metaKey, shiftKey },
      index,
    });
  }

  #emit(detail) {
    this.dispatchEvent(
      new CustomEvent("smartwindow-personalized-topic:action", {
        bubbles: true,
        composed: true,
        detail,
      })
    );
  }

  #storyTemplate({ image, publisher, title, url, why }, index) {
    return html`
      <li>
        <a href=${url} @click=${event => this.#act(event, "open-story", index)}>
          ${image
            ? html`<img
                src=${this.imageURLPrefix + encodeURIComponent(image)}
                alt=""
              />`
            : nothing}
          <span class="story-text">
            <span class="story-title">${title}</span>
            <span>${why}</span>
            <span class="note">${publisher}</span>
          </span>
        </a>
      </li>
    `;
  }

  render() {
    const { topic } = this;
    if (!topic) {
      return nothing;
    }
    const styles = html`<link
      rel="stylesheet"
      href="chrome://browser/content/aiwindow/components/smartwindow-personalized-topic.css"
    />`;
    if (topic.loading) {
      return html`${styles}
        <section aria-busy="true">
          <p
            class="note"
            data-l10n-id="smartwindow-personalized-topic-loading"
          ></p>
        </section>`;
    }
    const { heading, makingPlan, plan, searches, stories } = topic;
    return html`${styles}
      <section aria-labelledby="heading">
        <header>
          <h2 id="heading">${heading}</h2>
          <moz-button
            type="ghost"
            size="small"
            data-l10n-id="smartwindow-personalized-topic-hide"
            @click=${event => this.#act(event, "hide")}
          ></moz-button>
        </header>
        <div class="plan">
          <div>
            <h3>${plan.title}</h3>
            ${plan.madeFrom
              ? html`<p
                  data-l10n-id="smartwindow-personalized-topic-made-from"
                  data-l10n-args=${JSON.stringify({ title: plan.madeFrom })}
                ></p>`
              : html`<p>${plan.description}</p>`}
          </div>
          <moz-button
            type="primary"
            data-l10n-id=${makingPlan
              ? "smartwindow-personalized-topic-making-plan"
              : "smartwindow-personalized-topic-open-plan"}
            ?disabled=${makingPlan}
            @click=${event => this.#act(event, "open-plan")}
          ></moz-button>
        </div>
        ${stories.length
          ? html`<ul>
              ${stories.map((story, index) =>
                this.#storyTemplate(story, index)
              )}
            </ul>`
          : nothing}
        <div class="searches">
          ${searches.map(
            (search, index) =>
              html`<moz-button
                iconsrc="chrome://global/skin/icons/search-glass.svg"
                size="small"
                .label=${search}
                @click=${event => this.#act(event, "search", index)}
              ></moz-button>`
          )}
        </div>
        <p
          class="note"
          data-l10n-id="smartwindow-personalized-topic-reason"
        ></p>
      </section>`;
  }
}

customElements.define(
  "smartwindow-personalized-topic",
  SmartwindowPersonalizedTopic
);
