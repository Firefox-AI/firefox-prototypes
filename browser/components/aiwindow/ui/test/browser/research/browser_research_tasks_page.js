/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const TASKS_PAGE = "about:smartwindowtasks";

describe("research on the Tasks page", () => {
  let gChat;
  let gTab;

  beforeEach(async () => {
    gChat = await openResearchWindow();
  });

  afterEach(async () => {
    await gChat?.cleanup();
    gChat = null;
    gTab = null;
  });

  describe("with a running report", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      gTab = await openTasksPage(gChat.win, gRun, "running");
    });

    it("should list it in the Research group", async () => {
      const group = await SpecialPowers.spawn(gTab.linkedBrowser, [], () => {
        const tasks = content.document.querySelector("ai-tasks");
        const [first] = tasks.shadowRoot.querySelectorAll(".research-group");
        return {
          heading: first.wrappedJSObject.headingL10nId,
          count: { ...first.wrappedJSObject.countL10nArgs },
        };
      });

      Assert.deepEqual(
        group,
        { heading: "ai-tasks-group-research", count: { count: 1 } },
        "The report is in the Research group"
      );
    });

    it("should show another report without a reload", async () => {
      const second = await startTestResearch("tents");

      await waitForResearchCard(gTab.linkedBrowser, second.id, "running");
    });
  });

  describe("with a failed report", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await failTestResearch(gChat, gRun);
      gTab = await openTasksPage(gChat.win, gRun, "failed");
    });

    it("should run it again from Run again", async () => {
      await clickResearchCardAction(gTab.linkedBrowser, gRun.id, "retry");

      await waitForResearchCard(gTab.linkedBrowser, gRun.id, "running");
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchAction),
        [{ surface: "tasks_page", action: "retry", status: "failed" }],
        "The retry is recorded"
      );
    });
  });

  describe("with a finished report", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await finishTestResearch(gChat, gRun);
    });

    it("should count as seen once the page shows it", async () => {
      gTab = await openTasksPage(gChat.win, gRun, "ready");

      await TestUtils.waitForCondition(
        async () => (await ResearchAgent.getRun(gRun.id)).seen,
        "The finished report is seen"
      );
    });

    it("should not count as seen while the page is in the background", async () => {
      gTab = await openTasksPage(gChat.win, gRun, "ready");
      await deleteAllResearch();
      gRun = await startTestResearch();
      gChat.win.gBrowser.selectedTab = gChat.win.gBrowser.tabs[0];
      await SpecialPowers.spawn(gTab.linkedBrowser, [], () =>
        ContentTaskUtils.waitForCondition(
          () => content.document.visibilityState === "hidden",
          "Waiting for the Tasks page to be in the background"
        )
      );

      await finishTestResearch(gChat, gRun);
      await waitForResearchCard(gTab.linkedBrowser, gRun.id, "ready");

      Assert.ok(
        !(await ResearchAgent.getRun(gRun.id)).seen,
        "A report that finished behind the page is still unseen"
      );
    });

    it("should open the report in a new tab", async () => {
      gTab = await openTasksPage(gChat.win, gRun, "ready");
      const { reportURL } = await ResearchAgent.getRun(gRun.id);
      const opened = BrowserTestUtils.waitForNewTab(
        gChat.win.gBrowser,
        reportURL
      );

      await clickResearchCardAction(gTab.linkedBrowser, gRun.id, "open");

      BrowserTestUtils.removeTab(await opened, { skipSessionStore: true });
    });
  });

  describe("with a report started from chat", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startResearchFromChat(gChat);
      await finishTestResearch(gChat, gRun);
      gTab = await openTasksPage(gChat.win, gRun, "ready");
    });

    it("should reopen the chat from its history", async () => {
      const opened = BrowserTestUtils.waitForNewTab(gChat.win.gBrowser);

      await SpecialPowers.spawn(gTab.linkedBrowser, [gRun.id], async id => {
        const item = Array.from(
          content.document
            .querySelector("ai-tasks")
            .shadowRoot.querySelectorAll("research-task-item")
        ).find(card => card.wrappedJSObject.run.id === id);
        item.shadowRoot.querySelector(".toggle").click();
        // Fluent puts its own copy of the link in place, so wait for that.
        const link = await ContentTaskUtils.waitForCondition(() => {
          const a = item.shadowRoot.querySelector('a[data-l10n-name="chat"]');
          return a?.textContent ? a : null;
        }, "Waiting for the localized link");
        link.click();
      });

      BrowserTestUtils.removeTab(await opened, { skipSessionStore: true });
    });
  });
});

/**
 * Opens the Tasks page and waits for a report's card.
 *
 * @param {ChromeWindow} win
 * @param {object} run
 * @param {string} status - The status the card should show.
 * @returns {Promise<MozTabbrowserTab>} The Tasks page's tab.
 */
async function openTasksPage(win, run, status) {
  const tab = await BrowserTestUtils.openNewForegroundTab(
    win.gBrowser,
    TASKS_PAGE
  );
  await waitForResearchCard(tab.linkedBrowser, run.id, status);
  return tab;
}

/**
 * Waits for a report's card on the Tasks page to show a status.
 *
 * @param {MozBrowser} browser - The Tasks page.
 * @param {string} runId
 * @param {string} status
 */
async function waitForResearchCard(browser, runId, status) {
  await SpecialPowers.spawn(browser, [runId, status], async (id, expected) => {
    await ContentTaskUtils.waitForCondition(
      () =>
        Array.from(
          content.document
            .querySelector("ai-tasks")
            ?.shadowRoot?.querySelectorAll("research-task-item") ?? []
        ).some(
          item =>
            item.wrappedJSObject.run?.id === id &&
            item.wrappedJSObject.run.status === expected
        ),
      `Waiting for a ${expected} research card`
    );
  });
}

/**
 * Clicks a button on a report's card on the Tasks page, expanding it first.
 *
 * @param {MozBrowser} browser - The Tasks page.
 * @param {string} runId
 * @param {string} action - The button's data-action.
 */
async function clickResearchCardAction(browser, runId, action) {
  await SpecialPowers.spawn(browser, [runId, action], async (id, name) => {
    const item = Array.from(
      content.document
        .querySelector("ai-tasks")
        .shadowRoot.querySelectorAll("research-task-item")
    ).find(card => card.wrappedJSObject.run.id === id);
    await item.updateComplete;
    if (!item.wrappedJSObject.expanded) {
      item.shadowRoot.querySelector(".toggle").click();
      await item.updateComplete;
    }
    item.shadowRoot.querySelector(`moz-button[data-action="${name}"]`).click();
  });
}
