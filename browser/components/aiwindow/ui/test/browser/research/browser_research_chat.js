/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("/research in chat", () => {
  let gChat;

  beforeEach(async () => {
    gChat = await openResearchWindow();
  });

  afterEach(async () => {
    await gChat?.cleanup();
    gChat = null;
  });

  describe("with a topic", () => {
    beforeEach(async () => {
      await sendInSidebar(gChat, "/research camping gear");
      await waitForResearchStep(gChat, "tabs");
    });

    it("should list the window's web page", async () => {
      const { tabs, confirmL10n } = await SpecialPowers.spawn(
        gChat.aichatBrowser,
        [],
        async () => {
          const confirmation = content.document
            .querySelector("ai-chat-content")
            .shadowRoot.querySelector("ai-research-card")
            .shadowRoot.querySelector("ai-website-confirmation");
          await confirmation.updateComplete;
          const confirm = confirmation.shadowRoot.querySelector(
            'moz-button[type="primary"]'
          );
          return {
            tabs: confirmation.wrappedJSObject.tabs.map(({ url }) => url),
            confirmL10n: content.document.l10n.getAttributes(confirm),
          };
        }
      );

      Assert.deepEqual(tabs, [RESEARCH_PAGE], "The card lists the page");
      Assert.deepEqual(
        confirmL10n,
        { id: "smartwindow-research-use-tabs", args: { count: 1 } },
        "The confirm button uses the research string"
      );
    });

    it("should start the report after the last question", async () => {
      const { questions } = await ResearchAgent.getQuestions({
        topic: "camping gear",
        sources: [],
      });
      const picked = questions.map(({ options }) => options[0].label);
      await confirmResearchTabs(gChat);
      await waitForResearchStep(gChat, "questions");

      await answerResearchQuestion(gChat, 0);
      await answerResearchQuestion(gChat, 1);

      await waitForResearchStep(gChat, "started");
      const started = await waitForL10nMessage(
        gChat,
        "smartwindow-research-two-things"
      );
      const summary = await SpecialPowers.spawn(
        gChat.aichatBrowser,
        [],
        async () => {
          const card = content.document
            .querySelector("ai-chat-content")
            .shadowRoot.querySelector("ai-research-card");
          await card.updateComplete;
          return Array.from(
            card.shadowRoot.querySelectorAll(".answers-summary dd"),
            dd => dd.textContent
          );
        }
      );
      Assert.deepEqual(summary, picked, "The card summarizes the answers");
      const [run] = await ResearchAgent.listRuns();
      Assert.equal(run.topic, "camping gear", "The report has the topic");
      Assert.deepEqual(
        run.sources.map(({ url }) => url),
        [RESEARCH_PAGE],
        "The report reads the chosen tab"
      );
      Assert.deepEqual(
        run.answers.map(({ answer }) => answer),
        picked,
        "The report has the picked answers"
      );
      Assert.strictEqual(
        JSON.parse(started.content.body).topic,
        "camping gear",
        "The chat model is told what is being researched"
      );
      const chat_id = getConversation(gChat).id;
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchCommand),
        [{ chat_id, has_topic: "true" }],
        "The command is recorded"
      );
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchTabsConfirm),
        [{ chat_id, tabs_offered: "1", tabs_selected: "1" }],
        "The tab choice is recorded"
      );
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchQuestionAnswer),
        [0, 1].map(index => ({
          chat_id,
          question_index: String(index),
          answer_type: "option",
          recommended: "true",
        })),
        "Each answer is recorded"
      );
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchStart),
        [{ chat_id, tabs: "1", answers: "2" }],
        "The start is recorded"
      );
    });

    it("should close from the card's X without starting a report", async () => {
      await SpecialPowers.spawn(gChat.aichatBrowser, [], async () => {
        const confirmation = content.document
          .querySelector("ai-chat-content")
          .shadowRoot.querySelector("ai-research-card")
          .shadowRoot.querySelector("ai-website-confirmation");
        confirmation.shadowRoot.querySelector(".close-button").click();
      });

      await waitForL10nMessage(gChat, "smartwindow-research-closed");
      Assert.deepEqual(
        await ResearchAgent.listRuns(),
        [],
        "No report was started"
      );
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchSetupClose),
        [{ chat_id: getConversation(gChat).id, step: "tabs", reason: "close" }],
        "The close is recorded"
      );
    });

    it("should close when another message is sent", async () => {
      await sendInSidebar(gChat, "/research tents");

      await waitForL10nMessage(gChat, "smartwindow-research-closed");
      await waitForResearchStep(gChat, "tabs");
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchSetupClose),
        [
          {
            chat_id: getConversation(gChat).id,
            step: "tabs",
            reason: "new_message",
          },
        ],
        "The close is recorded"
      );
    });
  });

  describe("once the report has started", () => {
    beforeEach(async () => {
      await startResearchFromChat(gChat);
    });

    it("should open the Tasks page from the link", async () => {
      const tasksOpened = BrowserTestUtils.waitForNewTab(
        gChat.win.gBrowser,
        "about:smartwindowtasks",
        true
      );

      await SpecialPowers.spawn(gChat.aichatBrowser, [], async () => {
        const card = content.document
          .querySelector("ai-chat-content")
          .shadowRoot.querySelector("ai-research-card");
        // Fluent puts its own copy of the link in place, so wait for that.
        const link = await ContentTaskUtils.waitForCondition(() => {
          const a = card.shadowRoot.querySelector(
            '.research-started a[data-l10n-name="tasks"]'
          );
          return a?.textContent ? a : null;
        }, "Waiting for the localized link");
        link.click();
      });

      BrowserTestUtils.removeTab(await tasksOpened, {
        skipSessionStore: true,
      });
    });
  });

  describe("without a topic", () => {
    it("should ask for one first, offering the tab", async () => {
      await sendInSidebar(gChat, "/research");
      await waitForResearchStep(gChat, "tabs");

      await confirmResearchTabs(gChat);

      await waitForResearchStep(gChat, "questions");
      const message = getConversation(gChat).messages.findLast(
        m => m.toolUIData?.uiType === "research-card"
      );
      const [first] = message.toolUIData.properties.questions;
      Assert.equal(first.id, "topic", "The first question asks for one");
      Assert.equal(first.options.length, 1, "The window's one page is offered");
    });
  });

  describe("in a window without web pages", () => {
    beforeEach(async () => {
      const browser = gChat.win.gBrowser.selectedBrowser;
      BrowserTestUtils.startLoadingURIString(browser, "about:robots");
      await BrowserTestUtils.browserLoaded(browser, false, "about:robots");
    });

    it("should ask for pages instead of starting a report", async () => {
      await sendInSidebar(gChat, "/research camping gear");

      await waitForL10nMessage(gChat, "smartwindow-research-no-tabs");
      Assert.deepEqual(
        await ResearchAgent.listRuns(),
        [],
        "No report was started"
      );
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchSetupClose),
        [
          {
            chat_id: getConversation(gChat).id,
            step: "none",
            reason: "no_tabs",
          },
        ],
        "The close is recorded"
      );
    });
  });

  describe("with research turned off", () => {
    beforeEach(async () => {
      await SpecialPowers.pushPrefEnv({
        set: [["browser.smartwindow.research.enabled", false]],
      });
    });

    afterEach(async () => {
      await SpecialPowers.popPrefEnv();
    });

    it("should send /research to the chat as a message", async () => {
      await AIWindowTestUtils.dispatchSmartbarCommit(
        gChat.sidebarBrowser,
        "/research camping gear",
        "chat"
      );

      const { request } = await gChat.mockEngine.captureRequest({
        purpose: MODEL_FEATURES.CHAT,
      });
      Assert.ok(
        JSON.stringify(request).includes("camping gear"),
        "The chat model got the message"
      );
      Assert.ok(
        !getConversation(gChat).messages.some(
          m => m.toolUIData?.uiType === "research-card"
        ),
        "No research card is shown"
      );
      Assert.equal(
        Glean.smartWindow.researchCommand.testGetValue(),
        null,
        "No research command is recorded"
      );
    });
  });

  describe("at the task limit", () => {
    beforeEach(async () => {
      while (
        (await ResearchAgent.activeTaskCount()) < ResearchAgent.taskLimit
      ) {
        await startTestResearch();
      }
    });

    it("should explain the limit instead of showing the card", async () => {
      await sendInSidebar(gChat, "/research camping gear");

      const message = await waitForL10nMessage(
        gChat,
        "smartwindow-research-limit-reached"
      );
      Assert.equal(message.toolUIData, null, "No research card is shown");
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchSetupClose),
        [
          {
            chat_id: getConversation(gChat).id,
            step: "none",
            reason: "task_limit",
          },
        ],
        "The close is recorded"
      );
    });
  });
});
