/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The research agent's contract with the Smart Window UI. A run writes its
 * report with AI Tab generation from the tabs the user chose, focused on the
 * topic and their answers. It doesn't search the web yet, and the clarifying
 * questions are placeholders: the models team replaces the bodies, not the
 * shape (bug 2075663).
 *
 * @typedef {object} ResearchSource
 * @property {string} url - An http(s) page the user chose to research with.
 * @property {string} title - Its title, already sanitized by the caller.
 *
 * @typedef {object} ResearchAnswer
 * @property {string} question - The question as it was shown.
 * @property {string} answer - The option label or typed text, "" if skipped.
 *
 * @typedef {object} ResearchQuestion
 * @property {string} id - Reported back with the answer.
 * @property {string} question - The question text.
 * @property {Array<{id: string, label: string, description?: string,
 *   recommended?: boolean}>} options - Listed answers, the first one
 *   recommended.
 *
 * @typedef {object} ResearchProgress
 * @property {string} l10nId - Fluent id of the step, in preview/aiWindow.ftl.
 * @property {number} at - When the step started, in ms since the epoch.
 *
 * @typedef {object} ResearchRun
 * @property {string} id - Stable across retries.
 * @property {string} topic - What the user asked to research.
 * @property {string} conversationId - The chat the research was started from.
 * @property {ResearchSource[]} sources - The tabs the user chose.
 * @property {ResearchAnswer[]} answers - Answers to the clarifying questions.
 * @property {Values<typeof RESEARCH_STATUS>} status - Where the run is.
 * @property {ResearchProgress[]} progress - Steps so far, oldest first.
 * @property {number} sourceCount - Sources the report could read.
 * @property {?string} reportURL - about:smartpage URL once a report exists.
 * @property {?string} reportConvId - The conversation the report was written
 *   in, which tells its page apart from a later one given the same slug.
 * @property {boolean} partial - Some chosen sources couldn't be read.
 * @property {?Values<typeof RESEARCH_FAILURES>} failure - Why it failed.
 * @property {boolean} seen - The user has seen how the run ended.
 * @property {number} createdAt - In ms since the epoch, like finishedAt.
 * @property {?number} finishedAt - When it last ended, null while it runs.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AITab: "moz-src:///browser/components/aiwindow/models/aitab/AITab.sys.mjs",
  MAX_AITAB_CONTEXT_TABS:
    "moz-src:///browser/components/aiwindow/models/aitab/AITab.sys.mjs",
  AITAB_PAGE_TYPES:
    "moz-src:///browser/components/aiwindow/ui/modules/AITabPageTypes.sys.mjs",
  AITabStore:
    "moz-src:///browser/components/aiwindow/ui/modules/AITabStore.sys.mjs",
  ChatConversation:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatConversation.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  ConversationStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ConversationStore.sys.mjs",
  MonitorAgent:
    "moz-src:///browser/components/aiwindow/models/agents/MonitorAgent.sys.mjs",
  ResearchStore:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchStore.sys.mjs",
  TOTAL_NUM_MONITORS:
    "moz-src:///browser/components/aiwindow/models/agents/Monitor.sys.mjs",
  persistAITabPage:
    "moz-src:///browser/components/aiwindow/models/Tools.sys.mjs",
  log: () =>
    console.createInstance({
      logModule: "ResearchAgent",
      maxLogLevelPref: "browser.smartwindow.researchAgent.logLevel",
    }),
  l10n: () => new Localization(["preview/aiWindow.ftl"], true),
});

/** Notified with a run id as data whenever that run is added, changes or is deleted. */
export const RESEARCH_CHANGED_TOPIC = "smartwindow-research-changed";

export const RESEARCH_STATUS = Object.freeze({
  RUNNING: "running",
  READY: "ready",
  FAILED: "failed",
  STOPPED: "stopped",
});

export const RESEARCH_FAILURES = Object.freeze({
  ERROR: "error",
  INTERRUPTED: "interrupted",
});

// How many of the chosen tabs the placeholder topic question offers.
const MAX_TOPIC_OPTIONS = 3;

/** @type {?Promise<Map<string, ResearchRun>>} */
let gRunsPromise = null;
/**
 * The generation of each running report. A retry starts a new one, so a
 * result from an earlier attempt can tell it is stale.
 *
 * @type {Map<string, AbortController>}
 */
const gGenerations = new Map();
/**
 * The chat a run started from, while it is open, so the report links only to
 * pages that chat has seen.
 *
 * @type {Map<string, WeakRef<object>>}
 */
const gConversations = new Map();

async function getRuns() {
  gRunsPromise ??= lazy.ResearchStore.getRuns()
    .then(async stored => {
      const runs = new Map(stored.map(run => [run.id, run]));
      for (const run of runs.values()) {
        if (run.status === RESEARCH_STATUS.RUNNING) {
          finish(run, RESEARCH_STATUS.FAILED, RESEARCH_FAILURES.INTERRUPTED);
          await lazy.ResearchStore.saveRun(run);
        }
      }
      return runs;
    })
    .catch(error => {
      gRunsPromise = null;
      throw error;
    });
  return gRunsPromise;
}

/**
 * @param {ResearchRun} run
 * @param {Values<typeof RESEARCH_STATUS>} status
 * @param {?Values<typeof RESEARCH_FAILURES>} [failure]
 */
function finish(run, status, failure = null) {
  run.status = status;
  run.failure = failure;
  run.seen = false;
  run.finishedAt = Date.now();
}

async function save(run) {
  await lazy.ResearchStore.saveRun(run);
  Services.obs.notifyObservers(null, RESEARCH_CHANGED_TOPIC, run.id);
}

/**
 * Deletes a stored report page and the generation conversation behind it,
 * which holds the text read from every source. If the page was deleted on its
 * own and its slug given to another page, that page is left alone.
 *
 * @param {?string} reportURL
 * @param {?string} reportConvId - The conversation the report was written in.
 */
async function deleteReport(reportURL, reportConvId) {
  const slug = URL.parse(reportURL)?.searchParams.get("page");
  if (!slug || !reportConvId) {
    return;
  }
  try {
    const page = await lazy.AITabStore.getBySlug(slug);
    if (page?.toolConvId === reportConvId) {
      await lazy.AITabStore.deleteBySlug(slug);
    }
    await lazy.ConversationStore.deleteConversationById(reportConvId);
  } catch (error) {
    lazy.log.error("Could not delete the research report", error);
  }
}

/**
 * The chat a run started from: the open one if there is one, else the stored
 * one, else an empty chat when it was deleted. Page reads are checked against
 * it, so generation always needs one.
 *
 * @param {ResearchRun} run
 * @returns {Promise<object>} A ChatConversation.
 */
async function chatFor(run) {
  const open = gConversations.get(run.id)?.deref();
  if (open) {
    return open;
  }
  const stored = await lazy.ChatStore.findConversationById(
    run.conversationId
  ).catch(error => {
    lazy.log.error("Could not load the research chat", error);
    return null;
  });
  return stored ?? new lazy.ChatConversation({});
}

/**
 * What the report should focus on: the topic, then each answered question.
 *
 * @param {ResearchRun} run
 * @returns {string}
 */
function reportFocus({ topic, answers }) {
  return [
    topic,
    ...answers
      .filter(({ answer }) => answer)
      .map(({ question, answer }) => `${question} ${answer}`),
  ].join("\n");
}

/**
 * Writes the run's report with AI Tab generation from its sources. Anything
 * that happens to the run meanwhile (a stop, a delete, a retry) replaces or
 * aborts `controller`, and the result is then dropped.
 *
 * @param {ResearchRun} run
 * @param {AbortController} controller - This attempt's generation.
 */
async function generate(run, controller) {
  const current = () =>
    gGenerations.get(run.id) === controller && !controller.signal.aborted;
  const result = await lazy.AITab.generateAITab(
    {
      urlList: run.sources.map(({ url }) => url),
      focus: reportFocus(run),
      pageType: lazy.AITAB_PAGE_TYPES.RESEARCH,
      howInitiated: "research",
      signal: controller.signal,
    },
    await chatFor(run)
  );
  if (!current()) {
    return;
  }
  if (result.error) {
    lazy.log.error(
      `Research report could not be written (${result.code}): ${result.error}`
    );
    gGenerations.delete(run.id);
    finish(run, RESEARCH_STATUS.FAILED, RESEARCH_FAILURES.ERROR);
    await save(run);
    return;
  }
  result.metadata.convId = run.conversationId;
  const page = await lazy.persistAITabPage(result, null, false);
  const reportURL = lazy.AITab.buildViewerURL(page.slug);
  if (!current()) {
    await deleteReport(reportURL, page.toolConvId);
    return;
  }
  gGenerations.delete(run.id);
  run.reportURL = reportURL;
  run.reportConvId = page.toolConvId;
  run.sourceCount = result.readUrls.length;
  run.partial = run.sourceCount < run.sources.length;
  finish(run, RESEARCH_STATUS.READY);
  await save(run);
}

/**
 * @returns {Promise<[Map<string, ResearchRun>, object[]]>} Every run and
 *   monitor.
 */
function loadTasks() {
  return Promise.all([getRuns(), lazy.MonitorAgent.listMonitors()]);
}

/**
 * @param {Map<string, ResearchRun>} runs
 * @param {object[]} monitors
 * @returns {number} Running research plus active monitors.
 */
function countActive(runs, monitors) {
  const running = [...runs.values()].filter(
    run => run.status === RESEARCH_STATUS.RUNNING
  ).length;
  return running + monitors.filter(monitor => monitor.enabled).length;
}

/**
 * @param {ResearchRun} run
 */
function begin(run) {
  const controller = new AbortController();
  gGenerations.set(run.id, controller);
  generate(run, controller).catch(async error => {
    if (gGenerations.get(run.id) !== controller) {
      return;
    }
    lazy.log.error("Research report failed", error);
    gGenerations.delete(run.id);
    finish(run, RESEARCH_STATUS.FAILED, RESEARCH_FAILURES.ERROR);
    await save(run).catch(e => lazy.log.error("Could not save the run", e));
  });
}

/**
 * @param {string} id
 */
function cancel(id) {
  gGenerations.get(id)?.abort();
  gGenerations.delete(id);
}

export const ResearchAgent = {
  /**
   * Running research and active monitors share one limit.
   *
   * @returns {number}
   */
  get taskLimit() {
    return lazy.TOTAL_NUM_MONITORS;
  },

  /**
   * The most tabs a report reads, which is as many as AI Tab generation reads.
   *
   * @returns {number}
   */
  get maxSources() {
    return lazy.MAX_AITAB_CONTEXT_TABS;
  },

  /**
   * @returns {Promise<number>} Running research plus active monitors.
   */
  async activeTaskCount() {
    return countActive(...(await loadTasks()));
  },

  /**
   * The clarifying questions to ask before research starts. When there is no
   * topic, the first question asks for one, offering the chosen tabs.
   *
   * @param {object} options
   * @param {string} options.topic - What the user asked to research, may be "".
   * @param {ResearchSource[]} options.sources - The tabs the user chose.
   * @returns {Promise<{questions: ResearchQuestion[]}>}
   */
  async getQuestions({ topic, sources }) {
    const option = (id, l10nId, recommended = false) => {
      const [{ value, attributes }] = lazy.l10n.formatMessagesSync([
        { id: l10nId },
      ]);
      return {
        id,
        label: value,
        description: attributes.find(({ name }) => name === "description")
          .value,
        recommended,
      };
    };
    const focus = {
      id: "focus",
      question: lazy.l10n.formatValueSync(
        "smartwindow-research-stub-question-focus"
      ),
      options: [
        option("all", "smartwindow-research-stub-option-all", true),
        option("best", "smartwindow-research-stub-option-best"),
        option("compare", "smartwindow-research-stub-option-compare"),
      ],
    };
    if (topic) {
      const depth = {
        id: "depth",
        question: lazy.l10n.formatValueSync(
          "smartwindow-research-stub-question-depth"
        ),
        options: [
          option("overview", "smartwindow-research-stub-option-overview", true),
          option("detailed", "smartwindow-research-stub-option-detailed"),
        ],
      };
      return { questions: [focus, depth] };
    }
    const fromTab = lazy.l10n.formatValueSync(
      "smartwindow-research-stub-option-from-tab"
    );
    const ask = {
      id: "topic",
      question: lazy.l10n.formatValueSync(
        "smartwindow-research-stub-question-topic"
      ),
      options: sources.slice(0, MAX_TOPIC_OPTIONS).map(({ title }, index) => ({
        id: `tab-${index}`,
        label: title,
        description: fromTab,
        recommended: index === 0,
      })),
    };
    return { questions: [ask, focus] };
  },

  /**
   * @returns {Promise<ResearchRun[]>} Newest first.
   */
  async listRuns() {
    const runs = await getRuns();
    return [...runs.values()].sort((a, b) => b.createdAt - a.createdAt);
  },

  /**
   * @param {string} id
   * @returns {Promise<?ResearchRun>}
   */
  async getRun(id) {
    return (await getRuns()).get(id) ?? null;
  },

  /**
   * @param {?ResearchRun} run
   * @returns {?string} The run's report page, if it has one.
   */
  reportURL(run) {
    const url = URL.parse(run?.reportURL);
    return url?.protocol === "about:" && url.pathname === "smartpage"
      ? url.href
      : null;
  },

  /**
   * Starts a report in the background. Refuses at the shared task limit.
   *
   * @param {object} options
   * @param {string} options.topic - What to research.
   * @param {ResearchSource[]} options.sources - Up to maxSources.
   * @param {ResearchAnswer[]} options.answers - Clarifying answers.
   * @param {string} options.conversationId - The chat it was started from.
   * @param {object} [options.conversation] - The ChatConversation itself, when
   *   the report starts from an open chat.
   * @returns {Promise<?ResearchRun>} Null at the task limit.
   */
  async startResearch({
    topic,
    sources,
    answers,
    conversationId,
    conversation,
  }) {
    // Nothing is awaited between the count and taking the slot, so two starts
    // can't both pass the limit.
    const [runs, monitors] = await loadTasks();
    if (countActive(runs, monitors) >= this.taskLimit) {
      return null;
    }
    const now = Date.now();
    /** @type {ResearchRun} */
    const run = {
      id: crypto.randomUUID(),
      topic,
      conversationId,
      sources: sources.slice(0, this.maxSources),
      answers,
      status: RESEARCH_STATUS.RUNNING,
      progress: [
        { l10nId: "smartwindow-research-progress-reading-tabs", at: now },
      ],
      sourceCount: 0,
      reportURL: null,
      reportConvId: null,
      partial: false,
      failure: null,
      seen: true,
      createdAt: now,
      finishedAt: null,
    };
    runs.set(run.id, run);
    try {
      await lazy.ResearchStore.saveRun(run);
    } catch (error) {
      runs.delete(run.id);
      throw error;
    }
    Services.obs.notifyObservers(null, RESEARCH_CHANGED_TOPIC, run.id);
    if (conversation) {
      gConversations.set(run.id, new WeakRef(conversation));
    }
    begin(run);
    return run;
  },

  /**
   * @param {string} id
   * @returns {Promise<boolean>} Whether a running report was stopped.
   */
  async stopResearch(id) {
    const run = await this.getRun(id);
    if (run?.status !== RESEARCH_STATUS.RUNNING) {
      return false;
    }
    cancel(id);
    finish(run, RESEARCH_STATUS.STOPPED);
    run.seen = true;
    await save(run);
    return true;
  },

  /**
   * Runs a failed or stopped report again from the start.
   *
   * @param {string} id
   * @returns {Promise<boolean>} False when the run can't be retried or the
   *   task limit is reached.
   */
  async retryResearch(id) {
    const [runs, monitors] = await loadTasks();
    const run = runs.get(id);
    if (
      ![RESEARCH_STATUS.FAILED, RESEARCH_STATUS.STOPPED].includes(
        run?.status
      ) ||
      countActive(runs, monitors) >= this.taskLimit
    ) {
      return false;
    }
    Object.assign(run, {
      status: RESEARCH_STATUS.RUNNING,
      progress: [
        {
          l10nId: "smartwindow-research-progress-reading-tabs",
          at: Date.now(),
        },
      ],
      sourceCount: 0,
      failure: null,
      partial: false,
      seen: true,
      finishedAt: null,
    });
    begin(run);
    await save(run);
    return true;
  },

  /**
   * Deletes a run, stopping it first, with its report page.
   *
   * @param {string} id
   */
  async deleteResearch(id) {
    const runs = await getRuns();
    const run = runs.get(id);
    if (!run) {
      return;
    }
    cancel(id);
    runs.delete(id);
    gConversations.delete(id);
    await lazy.ResearchStore.deleteRun(id);
    Services.obs.notifyObservers(null, RESEARCH_CHANGED_TOPIC, id);
    await deleteReport(run.reportURL, run.reportConvId);
  },

  /**
   * Records that the user has seen how runs ended.
   *
   * @param {string[]} ids
   */
  async markSeen(ids) {
    const runs = await getRuns();
    for (const id of ids) {
      const run = runs.get(id);
      if (run && !run.seen) {
        run.seen = true;
        await save(run);
      }
    }
  },
};
