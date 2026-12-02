/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html } from "chrome://global/content/vendor/lit.all.mjs";
import "chrome://browser/content/aiwindow/components/research-task-item.mjs";

const RUN = {
  id: "run",
  topic: "a cold-night camping kit",
  status: "running",
  progress: [{ l10nId: "smartwindow-research-progress-reading-tabs", at: 0 }],
  sourceCount: 22,
  answers: [
    { question: "What matters most to you?", answer: "Staying warm and light" },
  ],
  createdAt: Date.UTC(2026, 10, 30, 15),
  finishedAt: Date.UTC(2026, 10, 30, 15, 20),
};

export default {
  title: "Domain-specific UI Widgets/AI Window/Research task item",
  component: "research-task-item",
  parameters: {
    fluent: `
smartwindow-research-progress-reading-tabs = Reading your tabs
research-status-failed = Couldn’t finish
research-status-stopped = Cancelled
research-task-item-report-ready = Report ready
research-task-item-question = Question
research-task-item-progress = Progress
research-task-item-history = History
research-task-item-step-now = Now
research-task-item-step-done = Done · { DATETIME($date, timeStyle: "short") }
research-task-item-history-time = { DATETIME($date, month: "short", day: "numeric", hour: "numeric", minute: "numeric") }
research-task-item-history-ready =
    { $count ->
        [one] Report ready · { $count } page read
       *[other] Report ready · { $count } pages read
    }
research-task-item-history-stopped =
    { $count ->
        [one] Cancelled. { $count } page read
       *[other] Cancelled. { $count } pages read
    }
research-task-item-history-failed =
    { $count ->
        [one] Couldn’t finish. { $count } page read
       *[other] Couldn’t finish. { $count } pages read
    }
research-task-item-history-started = Started from <a data-l10n-name="chat">chat</a>
research-task-item-toggle =
    .title = Details
    .aria-label = Details for { $topic }
research-task-item-more =
    .title = More options
    .aria-label = More options for { $topic }
research-task-item-delete-menu = Delete
research-task-item-stop =
    .label = Stop
research-task-item-open =
    .label = Open report
research-task-item-retry =
    .label = Run again
    `,
  },
};

const Template = ({ run, expanded }) =>
  html`<research-task-item
    .run=${run}
    .expanded=${expanded}
  ></research-task-item>`;

export const Running = Template.bind({});
Running.args = { run: RUN, expanded: true };

export const Ready = Template.bind({});
Ready.args = { run: { ...RUN, status: "ready" }, expanded: false };

export const Failed = Template.bind({});
Failed.args = { run: { ...RUN, status: "failed" }, expanded: false };

export const Stopped = Template.bind({});
Stopped.args = { run: { ...RUN, status: "stopped" }, expanded: false };
