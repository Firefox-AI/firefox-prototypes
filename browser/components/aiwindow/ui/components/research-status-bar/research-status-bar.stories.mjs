/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { html } from "chrome://global/content/vendor/lit.all.mjs";
import "chrome://browser/content/aiwindow/components/research-status-bar.mjs";

const RUN = {
  id: "run",
  topic: "a cold-night camping kit",
  status: "running",
  progress: [{ l10nId: "smartwindow-research-progress-reading-tabs", at: 0 }],
  partial: false,
  failure: null,
};

export default {
  title: "Domain-specific UI Widgets/AI Window/Research status bar",
  component: "research-status-bar",
  parameters: {
    fluent: `
-brand-short-name = Firefox
smartwindow-research-progress-reading-tabs = Reading your tabs
research-status-bar-running =
    .heading = Researching { $topic }.
    .message = You can keep chatting.
research-status-bar-ready =
    .heading = Your report is ready: { $topic }.
research-status-bar-ready-partial =
    .heading = Your report is ready: { $topic }.
    .message = Some pages couldn’t be read.
research-status-bar-failed =
    .heading = Your report on { $topic } couldn’t be finished.
research-status-bar-interrupted =
    .heading = Your report on { $topic } stopped when { -brand-short-name } closed.
research-status-bar-manage = Manage and view all tasks
research-status-bar-stop =
    .label = Stop
research-status-bar-view-progress =
    .label = View progress
research-status-bar-open-new-tab =
    .label = Open in new tab
research-status-bar-retry =
    .label = Try again
    `,
  },
};

const Template = run =>
  html`<research-status-bar .run=${run}></research-status-bar>`;

export const Running = Template.bind({});
Running.args = RUN;

export const Ready = Template.bind({});
Ready.args = { ...RUN, status: "ready" };

export const ReadyPartial = Template.bind({});
ReadyPartial.args = { ...RUN, status: "ready", partial: true };

export const Failed = Template.bind({});
Failed.args = { ...RUN, status: "failed", failure: "error" };

export const Interrupted = Template.bind({});
Interrupted.args = { ...RUN, status: "failed", failure: "interrupted" };
