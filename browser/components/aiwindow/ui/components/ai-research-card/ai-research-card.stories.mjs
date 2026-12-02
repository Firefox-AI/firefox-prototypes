/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html } from "chrome://global/content/vendor/lit.all.mjs";
import "chrome://browser/content/aiwindow/components/ai-research-card.mjs";

const TABS = [
  {
    token: "tents",
    title: "Best 2-person tents of 2026",
    url: "https://example.com/tents",
    iconSrc: "chrome://global/skin/icons/defaultFavicon.svg",
    checked: true,
  },
  {
    token: "bags",
    title: "Sleeping bags rated for freezing nights",
    url: "https://example.com/bags",
    iconSrc: "chrome://global/skin/icons/defaultFavicon.svg",
    checked: true,
  },
];

const QUESTIONS = [
  {
    id: "focus",
    question: "What matters most to you?",
    options: [
      { id: "price", label: "Price", recommended: true },
      { id: "weight", label: "Weight" },
      { id: "reviews", label: "Expert reviews" },
    ],
  },
  {
    id: "depth",
    question: "How detailed should the report be?",
    options: [
      { id: "overview", label: "A quick overview", recommended: true },
      { id: "comparison", label: "A detailed comparison" },
    ],
  },
];

export default {
  title: "Domain-specific UI Widgets/AI Window/Research card",
  component: "ai-research-card",
  parameters: {
    fluent: `
smartwindow-research-use-tabs-none = Use tabs
smartwindow-research-use-tabs =
    { $count ->
        [one] Use this tab
       *[other] Use these { $count } tabs
    }
smartwindow-research-card-loading = Getting your questions ready…
smartwindow-research-card-starting = Starting your report…
smartwindow-research-card-error = Something went wrong while getting your research ready.
smartwindow-research-card-retry =
    .label = Try again
smartwindow-research-card-close =
    .title = Close research
smartwindow-research-started-log = Started working on report
smartwindow-research-started = This chat can’t change the report once it starts. To check progress or cancel it, go to <a data-l10n-name="tasks">about:smartwindowtasks</a>.
smart-window-confirm-select-all =
    .tooltiptext = Select all
    .aria-label = Select all
    .label = Select all
smart-window-confirm-deselect-all =
    .tooltiptext = Deselect all
    .aria-label = Deselect all
    .label = Deselect all
smart-window-close-confirm =
    .tooltiptext = Close confirm
    .aria-label = Close confirm
smart-window-confirm-close-tab = Close
smart-window-confirm-close-tabs =
    { $count ->
        [one] Close { $count } tab
       *[other] Close { $count } tabs
    }
ai-clarifying-question-progress = Question { $current } of { $total }
ai-clarifying-question-recommended = Recommended
ai-clarifying-question-custom-answer =
    .placeholder = Something else
    .aria-label = Something else
ai-clarifying-question-skip =
    .label = Skip
ai-clarifying-question-send =
    .label = Send
ai-clarifying-question-close =
    .title = Close questions
    `,
  },
  argTypes: {
    step: {
      options: ["tabs", "loading", "questions", "error", "starting", "started"],
      control: { type: "select" },
    },
  },
};

const Template = ({ step, tabs, currentIndex, answers = [] }) => html`
  <ai-research-card
    .step=${step}
    .tabs=${tabs}
    .questions=${QUESTIONS}
    .currentIndex=${currentIndex}
    .answers=${answers}
  ></ai-research-card>
`;

export const Tabs = Template.bind({});
Tabs.args = { step: "tabs", tabs: TABS, currentIndex: 0 };

export const SingleTab = Template.bind({});
SingleTab.args = { step: "tabs", tabs: TABS.slice(0, 1), currentIndex: 0 };

export const Loading = Template.bind({});
Loading.args = { step: "loading", tabs: [], currentIndex: 0 };

export const Questions = Template.bind({});
Questions.args = { step: "questions", tabs: [], currentIndex: 0 };

export const FailedToLoad = Template.bind({});
FailedToLoad.args = { step: "error", tabs: [], currentIndex: 0 };

export const Started = Template.bind({});
Started.args = {
  step: "started",
  tabs: [],
  currentIndex: 0,
  answers: [
    {
      question: "What should the report cover?",
      answer: "The whole cold-night kit",
    },
    {
      question:
        "Is there anything you already own that you'd like to keep using?",
      answer: "I have a 40° bag I'd rather not replace.",
    },
  ],
};
