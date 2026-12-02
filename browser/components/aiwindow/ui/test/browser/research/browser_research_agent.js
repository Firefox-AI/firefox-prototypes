/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { AITabStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AITabStore.sys.mjs"
);
const { AITAB_PAGE_TYPES } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AITabPageTypes.sys.mjs"
);
const { ConversationStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/ConversationStore.sys.mjs"
);
const { RESEARCH_CHANGED_TOPIC } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs"
);

describe("the research agent", () => {
  let gChat;
  let gRun;

  beforeEach(async () => {
    gChat = await openResearchWindow();
    gRun = await startTestResearch();
  });

  afterEach(async () => {
    await gChat?.cleanup();
    gChat = null;
  });

  describe("writing a report", () => {
    it("should ask AI Tab for a page about the topic and the answers", async () => {
      const { request, respond } = await captureReportRequest(gChat);

      const asked = JSON.stringify(request.args);
      Assert.ok(asked.includes("camping gear"), "The topic is the focus");
      Assert.ok(asked.includes("Staying warm"), "The answers are in the focus");
      respond(JSON.stringify(makeAITabSurface(REPORT_TITLE)));
    });

    it("should store the report as a research page", async () => {
      const run = await finishTestResearch(gChat, gRun);

      const page = await AITabStore.getBySlug(
        new URL(run.reportURL).searchParams.get("page")
      );
      Assert.equal(
        page.pageType,
        AITAB_PAGE_TYPES.RESEARCH,
        "The page is a research page"
      );
      Assert.equal(page.title, REPORT_TITLE, "The page has the model's title");
      Assert.equal(run.sourceCount, 1, "The tab was read");
      Assert.ok(!run.partial, "Nothing was missed");
      Assert.ok(!run.seen, "A finished report is unseen");
    });

    it("should delete the report page and what it read with the report", async () => {
      const run = await finishTestResearch(gChat, gRun);
      const page = await AITabStore.getBySlug(
        new URL(run.reportURL).searchParams.get("page")
      );

      await ResearchAgent.deleteResearch(run.id);

      Assert.equal(await ResearchAgent.getRun(run.id), null, "The run is gone");
      Assert.ok(
        !(await AITabStore.getBySlug(page.slug)),
        "The report page is gone"
      );
      Assert.ok(
        !(await ConversationStore.findConversationById(page.toolConvId)),
        "The conversation holding the read pages is gone"
      );
    });
  });

  describe("when the model's page doesn't validate", () => {
    beforeEach(async () => {
      await failTestResearch(gChat, gRun);
    });

    it("should fail the report", async () => {
      const run = await ResearchAgent.getRun(gRun.id);

      Assert.equal(run.failure, RESEARCH_FAILURES.ERROR, "The report errored");
      Assert.equal(run.reportURL, null, "There is no report");
    });

    it("should write it again on retry", async () => {
      const retried = await ResearchAgent.retryResearch(gRun.id);

      Assert.ok(retried, "The report was retried");
      await finishTestResearch(gChat, gRun);
    });
  });

  describe("while a report is written", () => {
    it("should stop and cancel the model request", async () => {
      const { respond } = await captureReportRequest(gChat);
      const changed = TestUtils.topicObserved(
        RESEARCH_CHANGED_TOPIC,
        (_subject, id) => id === gRun.id
      );

      const stopped = await ResearchAgent.stopResearch(gRun.id);

      await changed;
      Assert.ok(stopped, "The report was stopped");
      const run = await ResearchAgent.getRun(gRun.id);
      Assert.equal(
        run.status,
        RESEARCH_STATUS.STOPPED,
        "The report is stopped"
      );
      Assert.ok(run.seen, "Stopping it counts as seeing it");
      Assert.throws(
        () => respond(JSON.stringify(makeAITabSurface(REPORT_TITLE))),
        /Could not find a request/,
        "The model request was cancelled"
      );
    });

    it("should be gone after it is deleted", async () => {
      await ResearchAgent.deleteResearch(gRun.id);

      Assert.equal(
        await ResearchAgent.getRun(gRun.id),
        null,
        "The run no longer exists"
      );
    });

    it("should count toward the shared task limit", async () => {
      const before = await ResearchAgent.activeTaskCount();

      await startTestResearch("tents");

      Assert.equal(
        await ResearchAgent.activeTaskCount(),
        before + 1,
        "A running report is an active task"
      );
    });
  });

  describe("one below the task limit", () => {
    beforeEach(async () => {
      while (
        (await ResearchAgent.activeTaskCount()) <
        ResearchAgent.taskLimit - 1
      ) {
        await startTestResearch();
      }
    });

    it("should start only one of two reports started together", async () => {
      const options = {
        sources: [{ url: RESEARCH_PAGE, title: "Example Domain" }],
        answers: [],
        conversationId: crypto.randomUUID(),
      };

      const runs = await Promise.all([
        ResearchAgent.startResearch({ ...options, topic: "tents" }),
        ResearchAgent.startResearch({ ...options, topic: "stoves" }),
      ]);

      Assert.equal(
        runs.filter(Boolean).length,
        1,
        "Only one report took the last slot"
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

    it("should refuse to start another report", async () => {
      const run = await ResearchAgent.startResearch({
        topic: "one too many",
        sources: [{ url: RESEARCH_PAGE, title: "Example Domain" }],
        answers: [],
        conversationId: crypto.randomUUID(),
      });

      Assert.equal(run, null, "No run was started");
    });
  });
});

describe("the research agent's clarifying questions", () => {
  it("should ask for a topic first when there is none", async () => {
    const { questions } = await ResearchAgent.getQuestions({
      topic: "",
      sources: [],
    });

    Assert.equal(questions[0].id, "topic", "The first question asks for one");
    Assert.equal(questions.length, 2, "There are two questions");
  });

  it("should offer the chosen tabs as topics", async () => {
    const { questions } = await ResearchAgent.getQuestions({
      topic: "",
      sources: [
        { url: "https://example.com/tents", title: "Tents" },
        { url: "https://example.com/bags", title: "Sleeping bags" },
      ],
    });

    Assert.deepEqual(
      questions[0].options.map(({ label }) => label),
      ["Tents", "Sleeping bags"],
      "Each tab is an option"
    );
    Assert.ok(questions[0].options[0].recommended, "The first is recommended");
  });

  it("should recommend the first option of a question", async () => {
    const { questions } = await ResearchAgent.getQuestions({
      topic: "camping gear",
      sources: [],
    });

    Assert.ok(questions[0].options[0].recommended, "It is recommended");
    Assert.ok(!questions[0].options[1].recommended, "The second option is not");
  });
});
