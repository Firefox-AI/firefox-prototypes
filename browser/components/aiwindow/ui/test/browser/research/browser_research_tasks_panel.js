/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { AIWindowToolbarButtons } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/AIWindowToolbarButtons.sys.mjs"
);
const { Region } = ChromeUtils.importESModule(
  "resource://gre/modules/Region.sys.mjs"
);

const TASKS_BUTTON_ID = "smartwindow-monitor-button";
const TASKS_PANEL_ID = "smartwindow-monitor-panel";
const TEST_REGION = "US";

describe("research in the Tasks toolbar panel", () => {
  let gChat;
  let gOriginalRegion;

  beforeEach(async () => {
    await SpecialPowers.pushPrefEnv({
      set: [
        ["browser.smartwindow.agent.toolbar.enabled", true],
        [
          "browser.smartwindow.agent.supportedRegions",
          JSON.stringify([[TEST_REGION, ["en-*"]]]),
        ],
      ],
    });
    gOriginalRegion = Region.home;
    Region._setHomeRegion(TEST_REGION, false);
    AIWindowToolbarButtons.updateMonitorRegistration();
    gChat = await openResearchWindow();
  });

  afterEach(async () => {
    const panel = gChat?.win.document.getElementById(TASKS_PANEL_ID);
    if (panel) {
      panel.hidePopup();
      await TestUtils.waitForCondition(
        () => !panel.isConnected,
        "Waiting for the Tasks panel to be removed"
      );
    }
    await gChat?.cleanup();
    gChat = null;
    Region._setHomeRegion(gOriginalRegion, false);
    AIWindowToolbarButtons.updateMonitorRegistration();
    await SpecialPowers.popPrefEnv();
  });

  describe("when a report finishes", () => {
    let gRun;

    beforeEach(async () => {
      gRun = await startTestResearch();
      await finishTestResearch(gChat, gRun);
    });

    it("should put a dot on the Tasks button", async () => {
      await TestUtils.waitForCondition(
        () => tasksButton(gChat.win).hasAttribute("monitor-attention"),
        "The Tasks button gets the dot"
      );
    });

    it("should list it as new and clear the dot when the panel opens", async () => {
      await TestUtils.waitForCondition(
        () => tasksButton(gChat.win).hasAttribute("monitor-attention"),
        "The Tasks button gets the dot"
      );

      const contents = await openTasksPanel(gChat.win);

      Assert.deepEqual(
        contents.researchAttentionIds,
        [gRun.id],
        "The report is new"
      );
      const row = await TestUtils.waitForCondition(
        () => researchRow(contents, gRun.id),
        "The panel lists the report"
      );
      Assert.equal(
        row.querySelector("monitor-status-chip").getAttribute("kind"),
        "research-ready",
        "The row's badge says the report is done"
      );
      Assert.ok(
        row.querySelector(".monitor-row-match-dot"),
        "A new report has the unseen dot"
      );
      Assert.ok(
        row.querySelector(
          '[data-l10n-id="smartwindow-tasks-panel-result-report-ready"]'
        ),
        "The row says the report is ready"
      );
      Assert.equal(
        row.querySelector(".monitor-row-meta").dataset.l10nId,
        "smartwindow-tasks-panel-research-finished",
        "The row says when it finished"
      );
      Assert.ok(
        !tasksButton(gChat.win).hasAttribute("monitor-attention"),
        "Opening the panel clears the dot"
      );
      await TestUtils.waitForCondition(
        async () => (await ResearchAgent.getRun(gRun.id)).seen,
        "The report counts as seen"
      );
    });

    it("should open the report from its row", async () => {
      const contents = await openTasksPanel(gChat.win);
      const { reportURL } = await ResearchAgent.getRun(gRun.id);
      const opened = BrowserTestUtils.waitForNewTab(
        gChat.win.gBrowser,
        reportURL
      );
      const row = await TestUtils.waitForCondition(
        () => researchRow(contents, gRun.id),
        "The panel lists the report"
      );

      row.click();

      BrowserTestUtils.removeTab(await opened, { skipSessionStore: true });
      Assert.deepEqual(
        recordedExtras(Glean.smartWindow.researchAction),
        [{ surface: "toolbar_panel", action: "open", status: "ready" }],
        "The open is recorded"
      );
    });
  });

  describe("with no tasks", () => {
    it("should say so for every kind of task", async () => {
      const contents = await openTasksPanel(gChat.win);
      await TestUtils.waitForCondition(
        () => contents.researchEnabled,
        "The panel knows research is on"
      );
      await contents.updateComplete;

      Assert.ok(
        contents.shadowRoot.querySelector(
          '[data-l10n-id="smartwindow-tasks-panel-empty-title"]'
        ),
        "The panel shows the tasks empty state"
      );
    });
  });

  describe("while a report runs", () => {
    beforeEach(async () => {
      await startTestResearch();
    });

    it("should count it toward the task limit", async () => {
      const contents = await openTasksPanel(gChat.win);
      await TestUtils.waitForCondition(
        () => contents.research.length,
        "The panel has the report"
      );
      await contents.updateComplete;

      const count = contents.shadowRoot.querySelector(".monitor-footer-count");
      Assert.deepEqual(
        gChat.win.document.l10n.getAttributes(count).args,
        { used: 1, max: ResearchAgent.taskLimit },
        "The running report is counted"
      );
    });
  });
});

/**
 * @param {ChromeWindow} win
 * @returns {Element}
 */
function tasksButton(win) {
  return win.document.getElementById(TASKS_BUTTON_ID);
}

/**
 * Clicks the Tasks button and waits for its panel.
 *
 * @param {ChromeWindow} win
 * @returns {Promise<Element>} The panel's agent-monitor-panel.
 */
async function openTasksPanel(win) {
  const shown = BrowserTestUtils.waitForEvent(
    win.document.getElementById("mainPopupSet"),
    "popupshown"
  );
  EventUtils.synthesizeMouseAtCenter(tasksButton(win), {}, win);
  const panel = (await shown).target;
  const contents = panel.querySelector("agent-monitor-panel");
  await contents.updateComplete;
  return contents;
}

/**
 * @param {Element} contents - The agent-monitor-panel.
 * @param {string} runId
 * @returns {?Element} The report's row.
 */
function researchRow(contents, runId) {
  return contents.shadowRoot.querySelector(
    `.research-row[data-run-id="${runId}"]`
  );
}
