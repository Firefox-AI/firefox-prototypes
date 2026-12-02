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
  Services.fog.testResetFOG();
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

/**
 * @param {object} metric - A Glean event metric.
 * @returns {object[]} The extras of each event it recorded.
 */
function recordedExtras(metric) {
  return (metric.testGetValue() ?? []).map(({ extra }) => extra);
}

async function deleteAllResearch() {
  for (const run of await ResearchAgent.listRuns()) {
    await ResearchAgent.deleteResearch(run.id);
  }
}

/**
 * @param {object} chat - Result of openResearchWindow
 * @returns {object} The sidebar's ChatConversation.
 */
function getConversation(chat) {
  return chat.sidebarBrowser.contentDocument.querySelector("ai-window")
    .conversation;
}

/**
 * Types a message or command in the sidebar's smartbar and sends it.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {string} text - What to send, e.g. "/research camping gear"
 */
async function sendInSidebar(chat, text) {
  await typeInSmartbar(chat.sidebarBrowser, text);
  await submitSmartbar(chat.sidebarBrowser);
}

/**
 * Waits for the research card to show a step.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {string} step - One of the card's steps, e.g. "tabs"
 */
async function waitForResearchStep(chat, step) {
  await SpecialPowers.spawn(chat.aichatBrowser, [step], async expected => {
    await ContentTaskUtils.waitForCondition(
      () =>
        content.document
          .querySelector("ai-chat-content")
          ?.shadowRoot?.querySelector(`ai-research-card[step="${expected}"]`),
      `Waiting for the research card to show ${expected}`
    );
  });
}

/**
 * Waits for the conversation to have a message with a Fluent id.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {string} l10nId
 * @returns {Promise<object>} The message.
 */
function waitForL10nMessage(chat, l10nId) {
  return TestUtils.waitForCondition(
    () =>
      getConversation(chat)?.messages.find(m => m.content?.l10nId === l10nId),
    `Waiting for a ${l10nId} message`
  );
}

/**
 * Clicks the confirm button on the card's tab step.
 *
 * @param {object} chat - Result of openResearchWindow
 */
async function confirmResearchTabs(chat) {
  await SpecialPowers.spawn(chat.aichatBrowser, [], async () => {
    const card = content.document
      .querySelector("ai-chat-content")
      .shadowRoot.querySelector("ai-research-card");
    const confirmation = card.shadowRoot.querySelector(
      "ai-website-confirmation"
    );
    await confirmation.updateComplete;
    confirmation.shadowRoot.querySelector('moz-button[type="primary"]').click();
  });
}

/**
 * Picks an option on the question the card shows.
 *
 * @param {object} chat - Result of openResearchWindow
 * @param {number} questionIndex - The question expected to be showing.
 * @param {number} [optionIndex]
 */
async function answerResearchQuestion(chat, questionIndex, optionIndex = 0) {
  await SpecialPowers.spawn(
    chat.aichatBrowser,
    [questionIndex, optionIndex],
    async (index, option) => {
      const card = content.document
        .querySelector("ai-chat-content")
        .shadowRoot.querySelector("ai-research-card");
      const question = card.shadowRoot.querySelector("ai-clarifying-question");
      await ContentTaskUtils.waitForCondition(
        () => question.wrappedJSObject.currentIndex === index,
        `Waiting for question ${index + 1}`
      );
      await question.updateComplete;
      question.shadowRoot.querySelectorAll("button.option")[option].click();
    }
  );
}

/**
 * Runs `/research camping gear` from the sidebar through to the started
 * step, picking the first option of each question.
 *
 * @param {object} chat - Result of openResearchWindow
 * @returns {Promise<object>} The run it started.
 */
async function startResearchFromChat(chat) {
  await sendInSidebar(chat, "/research camping gear");
  await waitForResearchStep(chat, "tabs");
  await confirmResearchTabs(chat);
  await waitForResearchStep(chat, "questions");
  await answerResearchQuestion(chat, 0);
  await answerResearchQuestion(chat, 1);
  await waitForResearchStep(chat, "started");
  const [run] = await ResearchAgent.listRuns();
  return run;
}
