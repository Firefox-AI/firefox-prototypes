/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/* import-globals-from ../head.js */
Services.scriptloader.loadSubScript(
  new URL("../head.js", getRootDirectory(gTestPath)).href,
  this
);
/* import-globals-from ../head_aitab.js */
Services.scriptloader.loadSubScript(
  new URL("../head_aitab.js", getRootDirectory(gTestPath)).href,
  this
);

const { ResearchAgent, RESEARCH_STATUS, RESEARCH_FAILURES } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs"
  );
const { MODEL_FEATURES } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs"
);

// Trailing slash needed, see promiseNavigateAndLoad in ../head.js
const RESEARCH_PAGE = "https://example.com/";
const REPORT_TITLE = "Camping gear for cold nights";

/**
 * Opens a Smart Window with its sidebar on a web page a report can read, with
 * the models replaced by a mock engine that has the AI Tab prompts.
 *
 * @returns {Promise<object>} The window, its sidebar and chat browsers, the
 *   mock engine manager, and a cleanup function
 */
async function openResearchWindow() {
  const chat = {
    async cleanup() {
      await deleteAllResearch();
      await cleanupAITabGeneration(chat);
    },
  };
  setupAITabGenerationMocks(chat);
  ({ win: chat.win, sidebarBrowser: chat.sidebarBrowser } =
    await openAIWindowWithSidebar(RESEARCH_PAGE));
  chat.aichatBrowser = await getAichatBrowser(chat.sidebarBrowser);
  return chat;
}

/**
 * Starts a report on the window's page. It runs until the test answers its
 * AI Tab request, with finishTestResearch or failTestResearch.
 *
 * @param {string} [topic]
 * @returns {Promise<object>} The run.
 */
async function startTestResearch(topic = "camping gear") {
  const run = await ResearchAgent.startResearch({
    topic,
    sources: [{ url: RESEARCH_PAGE, title: "Example Domain" }],
    answers: [{ question: "What matters most?", answer: "Staying warm" }],
    conversationId: crypto.randomUUID(),
  });
  if (!run) {
    throw new Error("The research run did not start");
  }
  return run;
}

/**
 * @param {object} chat - Result of openResearchWindow
 * @returns {Promise<object>} The oldest unanswered AI Tab request.
 */
function captureReportRequest(chat) {
  return chat.mockEngine.captureRequest({
    purpose: MODEL_FEATURES.AITAB,
  });
}

/**
 * Has the model write the report for the oldest unanswered request.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {object} run - The run that request is for.
 * @returns {Promise<object>} The run once it is ready.
 */
async function finishTestResearch(chat, run) {
  (await captureReportRequest(chat)).respond(
    JSON.stringify(makeAITabSurface(REPORT_TITLE))
  );
  return waitForResearchStatus(run.id, RESEARCH_STATUS.READY);
}

/**
 * Has the model answer the oldest unanswered request with something that
 * isn't a page, which fails the report.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {object} run - The run that request is for.
 * @returns {Promise<object>} The run once it has failed.
 */
async function failTestResearch(chat, run) {
  (await captureReportRequest(chat)).respond("not a page");
  return waitForResearchStatus(run.id, RESEARCH_STATUS.FAILED);
}

/**
 * @param {string} id
 * @param {string} status - One of RESEARCH_STATUS.
 * @returns {Promise<object>} The run once it has the status.
 */
async function waitForResearchStatus(id, status) {
  let run;
  await TestUtils.waitForCondition(async () => {
    run = await ResearchAgent.getRun(id);
    return run?.status === status;
  }, `Research run reaches ${status}`);
  return run;
}

async function deleteAllResearch() {
  for (const run of await ResearchAgent.listRuns()) {
    await ResearchAgent.deleteResearch(run.id);
  }
}
