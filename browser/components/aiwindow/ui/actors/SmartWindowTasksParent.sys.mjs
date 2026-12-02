/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AIWindowUI:
    "moz-src:///browser/components/aiwindow/ui/modules/AIWindowUI.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  MonitorAgent:
    "moz-src:///browser/components/aiwindow/models/agents/MonitorAgent.sys.mjs",
  MONITOR_BLOCKED_STATE_CHANGED_TOPIC:
    "moz-src:///browser/components/aiwindow/models/agents/Monitor.sys.mjs",
  MonitorUIUtils:
    "moz-src:///browser/components/aiwindow/ui/modules/MonitorUIUtils.sys.mjs",
  RESEARCH_CHANGED_TOPIC:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  RESEARCH_STATUS:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  ResearchAgent:
    "moz-src:///browser/components/aiwindow/models/agents/ResearchAgent.sys.mjs",
  URILoadingHelper: "resource:///modules/URILoadingHelper.sys.mjs",
  researchEnabled: { pref: "browser.smartwindow.research.enabled" },
  TOTAL_NUM_MONITORS:
    "moz-src:///browser/components/aiwindow/models/agents/Monitor.sys.mjs",
  TOTAL_NUM_URLS_IN_MONITOR:
    "moz-src:///browser/components/aiwindow/models/agents/Monitor.sys.mjs",
  SCHEDULE_TYPES:
    "moz-src:///browser/components/aiwindow/models/agents/Schedule.sys.mjs",
});

/**
 * JSWindowActor to handle communication between SmartWindowTasks UI and MonitorAgent.
 */
export class SmartWindowTasksParent extends JSWindowActorParent {
  #messageHandlers = new Map([
    ["SmartWindowTasks:ListMonitors", this.#handleListMonitors.bind(this)],
    ["SmartWindowTasks:CreateMonitor", this.#handleCreateMonitor.bind(this)],
    ["SmartWindowTasks:DeleteMonitor", this.#handleDeleteMonitor.bind(this)],
    ["SmartWindowTasks:UpdateMonitor", this.#handleUpdateMonitor.bind(this)],
    ["SmartWindowTasks:RunMonitor", this.#handleRunMonitor.bind(this)],
    ["SmartWindowTasks:PauseMonitor", this.#handlePauseMonitor.bind(this)],
    ["SmartWindowTasks:GetConstants", this.#handleGetConstants.bind(this)],
    ["SmartWindowTasks:OpenUrl", this.#handleOpenUrl.bind(this)],
    ["SmartWindowTasks:ListResearch", this.#handleListResearch.bind(this)],
    ["SmartWindowTasks:StopResearch", this.#handleStopResearch.bind(this)],
    ["SmartWindowTasks:RetryResearch", this.#handleRetryResearch.bind(this)],
    ["SmartWindowTasks:DeleteResearch", this.#handleDeleteResearch.bind(this)],
    [
      "SmartWindowTasks:OpenResearchReport",
      this.#handleOpenResearchReport.bind(this),
    ],
    [
      "SmartWindowTasks:OpenResearchChat",
      this.#handleOpenResearchChat.bind(this),
    ],
  ]);

  #observer = {
    observe: (_subject, topic) => {
      this.sendAsyncMessage(
        topic === lazy.RESEARCH_CHANGED_TOPIC
          ? "SmartWindowTasks:ResearchChanged"
          : "SmartWindowTasks:BlockedStateChanged"
      );
    },
  };

  actorCreated() {
    Services.obs.addObserver(
      this.#observer,
      lazy.MONITOR_BLOCKED_STATE_CHANGED_TOPIC
    );
    Services.obs.addObserver(this.#observer, lazy.RESEARCH_CHANGED_TOPIC);
  }

  didDestroy() {
    Services.obs.removeObserver(
      this.#observer,
      lazy.MONITOR_BLOCKED_STATE_CHANGED_TOPIC
    );
    Services.obs.removeObserver(this.#observer, lazy.RESEARCH_CHANGED_TOPIC);
  }

  async receiveMessage({ data, name }) {
    const handler = this.#messageHandlers.get(name);

    if (!handler) {
      console.warn(`SmartWindowTasksParent received unknown message: ${name}`);
      return null;
    }

    return handler(data);
  }

  async #handleListMonitors() {
    try {
      const monitors = await lazy.MonitorAgent.listMonitors();
      // Resolve page titles
      await Promise.all(
        monitors.map(async monitor => {
          monitor.watchUrlTitles =
            await lazy.MonitorUIUtils.resolveWatchUrlTitles(monitor.watchUrls);
        })
      );
      return { success: true, monitors };
    } catch (error) {
      console.error("Failed to list monitors:", error);
      return { success: false, error: error.message, code: error.code };
    }
  }

  async #handleCreateMonitor(data) {
    try {
      const monitor = await lazy.MonitorAgent.createMonitor(data);
      return { success: true, monitor };
    } catch (error) {
      console.error("Failed to create monitor:", error);
      return { success: false, error: error.message, code: error.code };
    }
  }

  async #handleDeleteMonitor(data) {
    // Check if we're in test mode - tests can pass skipConfirmation flag
    const skipConfirmation = data.skipConfirmation === true;
    return lazy.MonitorUIUtils.deleteMonitorWithConfirmation(
      this.browsingContext,
      data.id,
      skipConfirmation
    );
  }

  async #handleUpdateMonitor(data) {
    try {
      const monitor = await lazy.MonitorAgent.updateMonitor(
        data.id,
        data.updates
      );
      return { success: true, monitor };
    } catch (error) {
      console.error("Failed to update monitor:", error);
      return { success: false, error: error.message, code: error.code };
    }
  }

  async #handleRunMonitor(data) {
    try {
      const result = await lazy.MonitorAgent.runNow(data.id);
      return { success: true, result };
    } catch (error) {
      console.error("Failed to run monitor:", error);
      return { success: false, error: error.message, code: error.code };
    }
  }

  async #handlePauseMonitor(data) {
    try {
      await lazy.MonitorAgent.pauseMonitor(data.id, data.pause);
      return { success: true };
    } catch (error) {
      console.error("Failed to pause monitor:", error);
      return { success: false, error: error.message, code: error.code };
    }
  }

  #handleOpenUrl(data) {
    return lazy.MonitorUIUtils.openMonitorUrl(
      this.browsingContext.topChromeWindow,
      data?.url
    );
  }

  /**
   * Lists research reports with what the page shows of them. While the page
   * is in front of the user, the ones that have ended count as seen.
   *
   * @returns {Promise<object>}
   */
  async #handleListResearch() {
    if (!lazy.researchEnabled) {
      return { success: true, runs: [] };
    }
    try {
      const runs = await lazy.ResearchAgent.listRuns();
      if (this.browsingContext.isActive) {
        await lazy.ResearchAgent.markSeen(
          runs
            .filter(run => run.status !== lazy.RESEARCH_STATUS.RUNNING)
            .map(run => run.id)
        );
      }
      return {
        success: true,
        runs: runs.map(
          ({
            id,
            topic,
            answers,
            status,
            progress,
            sourceCount,
            createdAt,
            finishedAt,
          }) => ({
            id,
            topic,
            answers,
            status,
            progress,
            sourceCount,
            createdAt,
            finishedAt,
          })
        ),
      };
    } catch (error) {
      console.error("Failed to list research:", error);
      return { success: false, error: error.message };
    }
  }

  async #handleStopResearch({ id }) {
    const confirmed = await lazy.MonitorUIUtils.confirmDestructiveAction(
      this.browsingContext,
      "ai-tasks-research-stop-confirmation-title",
      "ai-tasks-research-stop-confirmation-message",
      "ai-tasks-research-stop-confirm-button"
    );
    if (!confirmed) {
      return { success: true, cancelled: true };
    }
    return this.#recordResearchAction(id, "stop", () =>
      lazy.ResearchAgent.stopResearch(id)
    );
  }

  async #handleRetryResearch({ id }) {
    return this.#recordResearchAction(id, "retry", () =>
      lazy.ResearchAgent.retryResearch(id)
    );
  }

  async #handleDeleteResearch({ id }) {
    const confirmed = await lazy.MonitorUIUtils.confirmDestructiveAction(
      this.browsingContext,
      "ai-tasks-research-delete-confirmation-title",
      "ai-tasks-research-delete-confirmation-message",
      "ai-tasks-research-delete-confirm-button"
    );
    if (!confirmed) {
      return { success: true, cancelled: true };
    }
    const result = await this.#recordResearchAction(id, "delete", async () => {
      await lazy.ResearchAgent.deleteResearch(id);
      return true;
    });
    return { ...result, deleted: result.success };
  }

  async #handleOpenResearchReport({ id }) {
    return this.#recordResearchAction(id, "open", async () => {
      const reportURL = lazy.ResearchAgent.reportURL(
        await lazy.ResearchAgent.getRun(id)
      );
      if (!reportURL) {
        return false;
      }
      lazy.URILoadingHelper.openTrustedLinkIn(
        this.browsingContext.topChromeWindow,
        reportURL,
        "tab"
      );
      return true;
    });
  }

  /**
   * Runs a research action and, if it happened, records it.
   *
   * @param {string} id - The report acted on.
   * @param {string} action - What the user did, for research_action.
   * @param {() => Promise<boolean>} act - Does it; resolves to whether it
   *   happened.
   * @returns {Promise<{success: boolean}>}
   */
  async #recordResearchAction(id, action, act) {
    const run = await lazy.ResearchAgent.getRun(id);
    const status = run?.status;
    const success = !!run && (await act());
    if (success) {
      Glean.smartWindow.researchAction.record({
        surface: "tasks_page",
        action,
        status,
      });
    }
    return { success };
  }

  /**
   * Reopens the chat a report was started from, in a new tab.
   *
   * @param {object} data
   * @param {string} data.id - The report.
   * @returns {Promise<object>}
   */
  async #handleOpenResearchChat({ id }) {
    const run = await lazy.ResearchAgent.getRun(id);
    const conversation =
      run && (await lazy.ChatStore.findConversationById(run.conversationId));
    if (!conversation) {
      return { success: false };
    }
    lazy.AIWindowUI.reopenConversationInTab(
      this.browsingContext.topChromeWindow,
      conversation
    );
    return { success: true };
  }

  #handleGetConstants() {
    return {
      success: true,
      constants: {
        TOTAL_NUM_MONITORS: lazy.TOTAL_NUM_MONITORS,
        TOTAL_NUM_URLS_IN_MONITOR: lazy.TOTAL_NUM_URLS_IN_MONITOR,
        SCHEDULE_TYPES: lazy.SCHEDULE_TYPES,
        isMonitorRegionSupported:
          lazy.MonitorUIUtils.isMonitorRegionSupported(),
        isBlocked: lazy.MonitorAgent.isBlocked,
        smartWindowSupportUrl:
          Services.urlFormatter.formatURLPref("app.support.baseURL") +
          "smart-window",
      },
    };
  }
}
