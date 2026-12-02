/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("the research status bar", () => {
  let gChat;
  let gWin;

  beforeEach(async () => {
    gChat = await openResearchWindow();
    gWin = gChat.win;
  });

  afterEach(async () => {
    await gChat?.cleanup();
    gChat = null;
  });

  describe("while a report runs", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await waitForStatusBar(gWin, gRun.id, "running");
    });

    it("should stop the report from Stop", async () => {
      clickStatusBarAction(gWin, gRun.id, "stop");

      await waitForResearchStatus(gRun.id, RESEARCH_STATUS.STOPPED);
      await waitForNoStatusBar(gWin, gRun.id);
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchAction),
        [{ surface: "status_bar", action: "stop", status: "running" }],
        "The stop is recorded"
      );
    });

    it("should keep the same bar while the page changes", async () => {
      const bar = getStatusBar(gWin, gRun.id);

      BrowserTestUtils.startLoadingURIString(
        gWin.gBrowser.selectedBrowser,
        "https://example.org/"
      );
      await BrowserTestUtils.browserLoaded(gWin.gBrowser.selectedBrowser);

      Assert.strictEqual(
        getStatusBar(gWin, gRun.id),
        bar,
        "The bar wasn't rebuilt, so focus on it would stay"
      );
    });

    it("should hide the bar when dismissed and keep the report running", async () => {
      getStatusBar(gWin, gRun.id)
        .shadowRoot.querySelector("moz-message-bar")
        .dismiss();

      await waitForNoStatusBar(gWin, gRun.id);
      const run = await ResearchAgent.getRun(gRun.id);
      Assert.equal(run.status, RESEARCH_STATUS.RUNNING, "The report runs on");
    });

    it("should show the bar again when a dismissed report runs again", async () => {
      getStatusBar(gWin, gRun.id)
        .shadowRoot.querySelector("moz-message-bar")
        .dismiss();
      await waitForNoStatusBar(gWin, gRun.id);
      await ResearchAgent.stopResearch(gRun.id);

      await ResearchAgent.retryResearch(gRun.id);

      await waitForStatusBar(gWin, gRun.id, "running");
    });

    it("should open the Tasks page from View progress and hide there", async () => {
      const tasksLoaded = BrowserTestUtils.waitForNewTab(
        gWin.gBrowser,
        "about:smartwindowtasks",
        true
      );

      clickStatusBarAction(gWin, gRun.id, "view-progress");

      const tab = await tasksLoaded;
      await TestUtils.waitForCondition(
        () => gWin.document.getElementById("research-status-bars").hidden,
        "The bars hide on the Tasks page"
      );
      BrowserTestUtils.removeTab(tab, { skipSessionStore: true });
      await waitForStatusBar(gWin, gRun.id, "running");
    });
  });

  describe("when a report is ready", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await finishTestResearch(gChat, gRun);
      await waitForStatusBar(gWin, gRun.id, "ready");
    });

    it("should open the report in a new tab and go away", async () => {
      const { reportURL } = await ResearchAgent.getRun(gRun.id);
      const opened = BrowserTestUtils.waitForNewTab(gWin.gBrowser, reportURL);

      clickStatusBarAction(gWin, gRun.id, "open");

      const tab = await opened;
      await waitForNoStatusBar(gWin, gRun.id);
      Assert.ok(
        (await ResearchAgent.getRun(gRun.id)).seen,
        "Opening the report counts as seeing it"
      );
      BrowserTestUtils.removeTab(tab, { skipSessionStore: true });
    });
  });

  describe("when a report fails", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await failTestResearch(gChat, gRun);
      await waitForStatusBar(gWin, gRun.id, "failed");
    });

    it("should run it again from Try again", async () => {
      clickStatusBarAction(gWin, gRun.id, "retry");

      await waitForStatusBar(gWin, gRun.id, "running");
    });
  });
});

/**
 * @param {ChromeWindow} win
 * @param {string} runId
 * @returns {?Element} The run's research-status-bar.
 */
function getStatusBar(win, runId) {
  return win.document.querySelector(
    `#research-status-bars research-status-bar[data-run-id="${runId}"]`
  );
}

/**
 * @param {ChromeWindow} win
 * @param {string} runId
 * @param {string} status - The run status the bar should show.
 */
async function waitForStatusBar(win, runId, status) {
  await TestUtils.waitForCondition(() => {
    const bar = getStatusBar(win, runId);
    return (
      bar?.run.status === status &&
      !win.document.getElementById("research-status-bars").hidden
    );
  }, `Waiting for a ${status} research bar`);
  await getStatusBar(win, runId).updateComplete;
}

/**
 * @param {ChromeWindow} win
 * @param {string} runId
 */
async function waitForNoStatusBar(win, runId) {
  await TestUtils.waitForCondition(
    () => !getStatusBar(win, runId),
    "Waiting for the research bar to go away"
  );
}

/**
 * @param {ChromeWindow} win
 * @param {string} runId
 * @param {string} action - The button's data-action.
 */
function clickStatusBarAction(win, runId, action) {
  getStatusBar(win, runId)
    .shadowRoot.querySelector(`moz-button[data-action="${action}"]`)
    .click();
}
