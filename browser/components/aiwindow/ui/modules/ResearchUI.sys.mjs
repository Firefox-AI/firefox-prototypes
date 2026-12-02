/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The research setup card in chat: after /research the user picks tabs and
 * answers the clarifying questions, then the report starts in the background.
 * The card's step lives on the message's toolUIData so it survives re-renders
 * and restarts.
 *
 * @typedef {object} ResearchTab
 * @property {string} token - Identifies the row in selection events.
 * @property {string} url - The tab's http(s) address.
 * @property {string} title - Sanitized tab title.
 * @property {string} iconSrc - Favicon for the row.
 * @property {boolean} checked - Whether the row starts selected.
 */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  ResearchAgent:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  ResearchStatusBars:
    "moz-src:///browser/components/aiwindow/ui/modules/ResearchStatusBars.sys.mjs",
  isAllowedURLProtocol:
    "moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs",
  sanitizeUntrustedContent:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
  console: () =>
    console.createInstance({
      logModule: "ResearchUI",
      maxLogLevelPref: "browser.smartwindow.agentUI.logLevel",
    }),
  l10n: () => new Localization(["preview/aiWindow.ftl"], true),
});

const TASKS_PAGE_URL = "about:smartwindowtasks";
// Matches the default character limit of ai-clarifying-question, which this
// side enforces again since the text comes from the content process.
const MAX_CUSTOM_ANSWER_LENGTH = 500;

/** Kept in sync with UI_TYPES.RESEARCH in ai-chat-content.mjs. */
const RESEARCH_UI_TYPE = "research-card";

/** Kept in sync with UI_UPDATE_TYPES in ai-chat-content.mjs. */
const RESEARCH_UPDATE_TYPES = Object.freeze({
  CONFIRM_TABS: "research-confirm-tabs",
  ANSWER: "research-answer",
  CLOSE: "research-close",
  RETRY: "research-retry",
  OPEN_TASKS: "research-open-tasks",
});

/** Kept in sync with RESEARCH_CARD_STEPS in ai-research-card.mjs. */
const RESEARCH_STEPS = Object.freeze({
  TABS: "tabs",
  LOADING: "loading",
  QUESTIONS: "questions",
  ERROR: "error",
  STARTING: "starting",
  STARTED: "started",
});

// Steps after which the setup can no longer be closed.
const COMMITTED_STEPS = new Set([
  RESEARCH_STEPS.STARTING,
  RESEARCH_STEPS.STARTED,
]);

/**
 * The research setup in chat, from listing the tabs through the clarifying
 * questions to starting the report.
 */
export class ResearchUI {
  /**
   * Shows the tab step for `/research <topic>`, or the limit message when no
   * more tasks can start.
   *
   * @param {object} context
   * @param {{prompt: string, raw: string}} context.text - The parsed command.
   * @param {object} context.conversation - The active ChatConversation.
   * @param {ChromeWindow} [context.window] - The window to list tabs from.
   */
  static async handleCommand({ text, conversation, window }) {
    const { prompt: topic, raw } = text;
    Glean.smartWindow.researchCommand.record({
      chat_id: conversation.id,
      has_topic: !!topic,
    });
    if (raw) {
      const userMessage = conversation.addUserMessage(raw);
      conversation.emit("chat-conversation:message-update", userMessage);
    }

    if (
      (await lazy.ResearchAgent.activeTaskCount()) >=
      lazy.ResearchAgent.taskLimit
    ) {
      conversation.addAssistantWithL10nMessage(
        "smartwindow-research-limit-reached",
        { count: lazy.ResearchAgent.taskLimit },
        { l10nName: "tasks", href: TASKS_PAGE_URL }
      );
      Glean.smartWindow.researchSetupClose.record({
        chat_id: conversation.id,
        step: "none",
        reason: "task_limit",
      });
      return;
    }

    const tabs = this.#gatherTabs(window);
    if (!tabs.length) {
      conversation.addAssistantWithL10nMessage("smartwindow-research-no-tabs");
      Glean.smartWindow.researchSetupClose.record({
        chat_id: conversation.id,
        step: "none",
        reason: "no_tabs",
      });
      return;
    }
    conversation.addAssistantMessage(
      "text",
      lazy.l10n.formatValueSync(
        tabs.length === 1
          ? "smartwindow-research-setup-one-tab"
          : "smartwindow-research-setup"
      )
    );
    const toolCallId = `research-${crypto.randomUUID()}`;
    conversation.addUIToolToCurrentMessage(toolCallId, {
      uiType: RESEARCH_UI_TYPE,
      properties: {
        step: RESEARCH_STEPS.TABS,
        topic,
        tabs,
        sources: [],
        questions: [],
        currentIndex: 0,
        answers: [],
      },
    });
    this.#persist(conversation);
  }

  /**
   * @param {object} data - A tool UI update.
   * @returns {boolean} Whether the update is for a research card.
   */
  static isResearchUpdate(data) {
    return Object.values(RESEARCH_UPDATE_TYPES).includes(data.updateType);
  }

  /**
   * @param {object} data - A tool UI update from the research card.
   * @param {object} conversation - The active ChatConversation.
   * @param {ChromeWindow} window - The window the chat is in.
   * @returns {Promise<boolean>} Whether the update was handled.
   */
  static async handleUpdate(data, conversation, window) {
    const { messageId, toolCallId, updateType, updateData } = data;
    const message = conversation.messages.find(m => m.id === messageId);
    if (
      !toolCallId ||
      message?.toolUIData?.toolCallId !== toolCallId ||
      message.toolUIData.uiType !== RESEARCH_UI_TYPE
    ) {
      return false;
    }
    const { step } = message.toolUIData.properties;
    switch (updateType) {
      case RESEARCH_UPDATE_TYPES.CONFIRM_TABS:
        if (step !== RESEARCH_STEPS.TABS) {
          return false;
        }
        this.#confirmTabs(message, conversation, updateData?.tokens);
        await this.#loadQuestions(message, conversation);
        return true;
      case RESEARCH_UPDATE_TYPES.ANSWER:
        if (step !== RESEARCH_STEPS.QUESTIONS) {
          return false;
        }
        await this.#answer(message, conversation, window, updateData);
        return true;
      case RESEARCH_UPDATE_TYPES.RETRY:
        if (step !== RESEARCH_STEPS.ERROR) {
          return false;
        }
        await this.#loadQuestions(message, conversation);
        return true;
      case RESEARCH_UPDATE_TYPES.CLOSE:
        if (COMMITTED_STEPS.has(step)) {
          return false;
        }
        this.#close(message, conversation, "close");
        return true;
      case RESEARCH_UPDATE_TYPES.OPEN_TASKS:
        if (step !== RESEARCH_STEPS.STARTED || !window) {
          return false;
        }
        window.switchToTabHavingURI(TASKS_PAGE_URL, true);
        return true;
    }
    return false;
  }

  /**
   * Closes a research setup that hasn't started yet, as when the user sends
   * another message.
   *
   * @param {object} conversation - The active ChatConversation.
   * @returns {boolean} Whether a setup was closed.
   */
  static closeOpenSetup(conversation) {
    const message = conversation.messages.findLast(
      m =>
        m.toolUIData?.uiType === RESEARCH_UI_TYPE &&
        !m.isRestored &&
        !COMMITTED_STEPS.has(m.toolUIData.properties.step)
    );
    if (!message) {
      return false;
    }
    this.#close(message, conversation, "new_message");
    return true;
  }

  /**
   * The current window's http(s) tabs, in tab strip order, as many as a
   * report reads.
   *
   * @param {ChromeWindow} window
   * @returns {ResearchTab[]}
   */
  static #gatherTabs(window) {
    return window.gBrowser.tabs
      .filter(tab =>
        lazy.isAllowedURLProtocol(tab.linkedBrowser.currentURI.spec)
      )
      .slice(0, lazy.ResearchAgent.maxSources)
      .map(tab => {
        const url = tab.linkedBrowser.currentURI.spec;
        return {
          token: crypto.randomUUID(),
          url,
          title: lazy.sanitizeUntrustedContent(tab.label),
          iconSrc: `page-icon:${url}`,
          checked: true,
        };
      });
  }

  /**
   * Keeps the tabs whose tokens the card sent back, looked up in what this
   * side listed rather than taken from the content process.
   *
   * @param {object} message
   * @param {object} conversation
   * @param {string[]} [tokens]
   */
  static #confirmTabs(message, conversation, tokens) {
    const chosen = new Set(Array.isArray(tokens) ? tokens : []);
    const { tabs } = message.toolUIData.properties;
    const sources = tabs
      .filter(tab => chosen.has(tab.token))
      .map(({ url, title }) => ({ url, title }));
    message.toolUIData.properties.sources = sources;
    Glean.smartWindow.researchTabsConfirm.record({
      chat_id: conversation.id,
      tabs_offered: tabs.length,
      tabs_selected: sources.length,
    });
  }

  /**
   * @param {object} message
   * @param {object} conversation
   */
  static async #loadQuestions(message, conversation) {
    this.#setProperties(message, conversation, {
      step: RESEARCH_STEPS.LOADING,
    });
    const { topic, sources } = message.toolUIData.properties;
    let questions;
    try {
      ({ questions } = await lazy.ResearchAgent.getQuestions({
        topic,
        sources,
      }));
    } catch (error) {
      lazy.console.error("Could not get the research questions", error);
    }
    if (message.toolUIData?.properties.step !== RESEARCH_STEPS.LOADING) {
      return;
    }
    if (questions?.length) {
      this.#setL10n(message, "smartwindow-research-two-things");
    }
    this.#setProperties(
      message,
      conversation,
      questions?.length
        ? { step: RESEARCH_STEPS.QUESTIONS, questions, currentIndex: 0 }
        : { step: RESEARCH_STEPS.ERROR }
    );
  }

  /**
   * Records an answer, then shows the next question or starts the report.
   *
   * @param {object} message
   * @param {object} conversation
   * @param {ChromeWindow} window
   * @param {object} updateData - From ai-clarifying-question:answer.
   * @param {number} updateData.questionIndex
   * @param {?string} updateData.optionId - The listed answer picked, if any.
   * @param {string} [updateData.text] - The typed answer.
   */
  static async #answer(
    message,
    conversation,
    window,
    { questionIndex, optionId, text }
  ) {
    const { questions, currentIndex, answers } = message.toolUIData.properties;
    const question = questions[currentIndex];
    if (questionIndex !== currentIndex || !question) {
      return;
    }
    const option = question.options.find(({ id }) => id === optionId);
    const answer =
      option?.label ??
      String(text ?? "")
        .trim()
        .slice(0, MAX_CUSTOM_ANSWER_LENGTH);
    let answerType = "skip";
    if (option) {
      answerType = "option";
    } else if (answer) {
      answerType = "custom";
    }
    Glean.smartWindow.researchQuestionAnswer.record({
      chat_id: conversation.id,
      question_index: questionIndex,
      answer_type: answerType,
      recommended: !!option?.recommended,
    });
    const properties = {
      answers: [...answers, { question: question.question, answer }],
      currentIndex: currentIndex + 1,
    };
    if (question.id === "topic" && answer) {
      properties.topic = answer;
    }
    if (properties.currentIndex < questions.length) {
      this.#setProperties(message, conversation, properties);
      return;
    }
    this.#setProperties(message, conversation, {
      ...properties,
      step: RESEARCH_STEPS.STARTING,
    });
    await this.#start(message, conversation, window);
  }

  /**
   * @param {object} message
   * @param {object} conversation
   * @param {ChromeWindow} window - Where the report's status bar shows.
   */
  static async #start(message, conversation, window) {
    const { sources, answers } = message.toolUIData.properties;
    const topic = message.toolUIData.properties.topic || sources[0]?.title;
    let run;
    try {
      run = await lazy.ResearchAgent.startResearch({
        topic,
        sources,
        answers,
        conversationId: conversation.id,
        conversation,
      });
    } catch (error) {
      lazy.console.error("Could not start the research report", error);
      this.#setProperties(message, conversation, {
        step: RESEARCH_STEPS.ERROR,
        answers: [],
      });
      return;
    }
    if (run) {
      Glean.smartWindow.researchStart.record({
        chat_id: conversation.id,
        tabs: sources.length,
        answers: answers.filter(({ answer }) => answer).length,
      });
      if (window) {
        lazy.ResearchStatusBars.trackRun(window, run.id);
      }
      message.content.body = this.#describeForModel(run);
      this.#setProperties(message, conversation, {
        step: RESEARCH_STEPS.STARTED,
        tabs: [],
        questions: [],
      });
      return;
    }
    this.#setL10n(
      message,
      "smartwindow-research-limit-reached",
      { count: lazy.ResearchAgent.taskLimit },
      { l10nName: "tasks", href: TASKS_PAGE_URL }
    );
    Glean.smartWindow.researchSetupClose.record({
      chat_id: conversation.id,
      step: message.toolUIData.properties.step,
      reason: "task_limit",
    });
    await conversation.updateToolUI(message, null, null);
    this.#persist(conversation);
  }

  /**
   * What the chat model is told was researched, so it can answer follow-ups.
   *
   * @param {object} run - The started ResearchRun.
   * @param {string} run.topic - What is being researched.
   * @param {Array<{title: string}>} run.sources - The tabs it reads.
   * @param {Array<{answer: string}>} run.answers - Clarifying answers.
   * @returns {string}
   */
  static #describeForModel({ topic, sources, answers }) {
    return JSON.stringify({
      description:
        "The user started a research report that runs in the background. " +
        "Its progress shows in the status bar and on the Tasks page, where " +
        "it can be stopped. It can't be changed from chat.",
      topic,
      sources: sources.map(({ title }) => title),
      answers: answers.filter(({ answer }) => answer),
    });
  }

  /**
   * @param {object} message
   * @param {object} conversation
   * @param {"close"|"new_message"} reason - For telemetry.
   */
  static #close(message, conversation, reason) {
    Glean.smartWindow.researchSetupClose.record({
      chat_id: conversation.id,
      step: message.toolUIData.properties.step,
      reason,
    });
    this.#setL10n(message, "smartwindow-research-closed");
    message.content.body =
      "The user closed the research setup, so no report was started.";
    conversation.updateToolUI(message, null, null);
    this.#persist(conversation);
  }

  static #setProperties(message, conversation, properties) {
    message.toolUIData = {
      ...message.toolUIData,
      properties: { ...message.toolUIData.properties, ...properties },
    };
    conversation.emit("chat-conversation:message-update", message);
    this.#persist(conversation);
  }

  static #setL10n(message, l10nId, l10nArgs = null, link = null) {
    message.content = { ...message.content, body: "", l10nId, l10nArgs, link };
  }

  static #persist(conversation) {
    lazy.ChatStore.updateConversation(conversation).catch(error =>
      lazy.console.error("Could not save the research setup", error)
    );
  }
}
