/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("Smart actions toolbar", () => {
  const page = useToolbarWindow();
  let pageUrl;

  beforeEach(async () => {
    pageUrl = newPageUrl();
    await loadInTab(page.tab, pageUrl);
  });

  const sandbox = useSandbox();

  it("asks for suggestions when clicked, in place", async () => {
    await SimpleTest.promiseFocus(page.win);
    const button = await waitForSuggestButton(page.win);
    button.focus();
    button.click();

    const loading = await waitForSuggestButton(
      page.win,
      "smart-actions-suggest-loading"
    );
    Assert.equal(
      page.win.document.activeElement,
      loading,
      "The loading button keeps the focus"
    );
    const { request, respond } = await page.engine.captureRequest({
      purpose: STARTER_PURPOSE,
    });
    Assert.ok(
      JSON.stringify(request).includes(pageUrl),
      "The model request names the current page"
    );
    respond(STARTER);
    await waitForToolbar(
      page.win,
      () => suggestionLabels(page.win).includes(STARTER),
      "Waiting for the starter"
    );
    Assert.equal(
      page.win.document.activeElement.label,
      STARTER,
      "The first suggestion takes the focus"
    );
    Assert.ok(
      !isSuggestButtonShown(page.win),
      "The suggestions replace the button"
    );
  });

  describe("when set to ask on its own", () => {
    usePrefs([[AUTO_SUGGEST_PREF, true]]);

    it("asks for suggestions on a new page", async () => {
      await loadInTab(page.tab, newPageUrl());

      await waitForSuggestButton(page.win, "smart-actions-suggest-loading");
      const { respond } = await page.engine.captureRequest({
        purpose: STARTER_PURPOSE,
      });
      respond(STARTER);
      await waitForToolbar(
        page.win,
        () => suggestionLabels(page.win).includes(STARTER),
        "Waiting for the starter without a click"
      );
    });

    it("asks for a new tab's page and shows a page's again on switching back", async () => {
      await loadInTab(page.tab, newPageUrl());
      const first = await page.engine.captureRequest({
        purpose: STARTER_PURPOSE,
      });
      first.respond(STARTER);
      await waitForToolbar(
        page.win,
        () => suggestionLabels(page.win).includes(STARTER),
        "Waiting for the first page's starter"
      );
      await page.openTab(newPageUrl());
      const other = await page.engine.captureRequest({
        purpose: STARTER_PURPOSE,
      });
      other.respond("Other starter");
      await waitForToolbar(
        page.win,
        () => suggestionLabels(page.win).includes("Other starter"),
        "Waiting for the new tab's starter"
      );

      await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);

      Assert.deepEqual(
        suggestionLabels(page.win),
        [STARTER],
        "Shows the first page's starter again"
      );
    });

    it("asks again when the prompt changes", async () => {
      await respondWithStarter(page);

      await SpecialPowers.pushPrefEnv({
        set: [[PROMPT_PREF, "Suggest for {url}"]],
      });

      try {
        const { respond } = await page.engine.captureRequest({
          purpose: "chat",
        });
        respond(
          JSON.stringify({ actions: [{ type: "chat", label: "Again" }] })
        );
        await waitForToolbar(
          page.win,
          () => suggestionLabels(page.win).includes("Again"),
          "Waiting for the new prompt's suggestion without a click"
        );
      } finally {
        await SpecialPowers.popPrefEnv();
      }
      // Going back to the starters asks again, so answer that before the next
      // test's mock engine can get the request.
      const { respond } = await page.engine.captureRequest({
        purpose: STARTER_PURPOSE,
      });
      respond(STARTER);
      await waitForToolbar(
        page.win,
        () => suggestionLabels(page.win).includes(STARTER),
        "Waiting for the starter after the prompt is cleared"
      );
    });
  });

  it("starts a new sidebar chat about the page", async () => {
    // A tab of its own, so the chat goes away with it.
    const chatTab = await page.openTab(pageUrl);
    const { button } = await respondWithStarter(page);
    const openSidebar = sandbox.spy(AIWindowUI, "openSidebar");
    Services.fog.testResetFOG();

    button.click();
    button.click();
    const { request: chatRequest } = await page.engine.captureRequest({
      purpose: "chat",
    });

    Assert.ok(
      openSidebar.calledOnceWithExactly(page.win),
      "The sidebar opens on a new chat once, however often it's clicked"
    );
    Assert.ok(
      JSON.stringify(chatRequest).includes(STARTER),
      "The chat asks the starter"
    );
    const sidebarBrowser = page.win.document.getElementById(
      AIWindowUI.BROWSER_ID
    );
    const userMessage = getChatConversation(sidebarBrowser).messages.find(
      message => message.role === MESSAGE_ROLE.USER
    );
    Assert.equal(
      userMessage.pageUrl.href,
      pageUrl,
      "The chat is about the page"
    );
    Assert.deepEqual(userMessage.content.contextMentions, [
      { type: "currentTab", url: pageUrl, label: chatTab.label },
    ]);
    Assert.equal(
      Glean.smartWindow.chatSubmit.testGetValue()?.at(-1)?.extra.submit_type,
      "toolbar",
      "The chat is recorded as submitted from the toolbar"
    );
  });

  it("keeps a page's suggestions when switching back to it", async () => {
    await respondWithStarter(page);
    await page.openTab(OTHER_URL);
    await waitForSuggestButton(page.win);

    await BrowserTestUtils.switchTab(page.win.gBrowser, page.tab);
    await waitForToolbar(
      page.win,
      () => suggestionLabels(page.win).includes(STARTER),
      "Waiting for the first tab's starter without asking again"
    );
  });

  describe("with a prompt", () => {
    // Unlike the starters, a prompt's request fails when the model does, and
    // answers after it was aborted.
    usePrefs([[PROMPT_PREF, "Suggest for {url}"]]);

    it("offers to ask again after a failure", async () => {
      (await waitForSuggestButton(page.win)).click();
      const { reject } = await page.engine.captureRequest({ purpose: "chat" });
      reject(new Error("The model is unavailable"));
      const retry = await waitForSuggestButton(
        page.win,
        "smart-actions-suggest-error"
      );

      retry.click();
      const { respond } = await page.engine.captureRequest({ purpose: "chat" });
      respond(JSON.stringify({ actions: [{ type: "chat", label: STARTER }] }));
      await waitForToolbar(
        page.win,
        () => suggestionLabels(page.win).includes(STARTER),
        "Waiting for the suggestion after asking again"
      );
    });

    it("cancels the request for a page it leaves", async () => {
      (await waitForSuggestButton(page.win)).click();
      const stale = await page.engine.captureRequest({ purpose: "chat" });

      await loadInTab(page.tab, OTHER_URL);

      Assert.throws(
        () => stale.respond(JSON.stringify({ actions: [] })),
        /Could not find a request/,
        "The model request was canceled"
      );
      await waitForSuggestButton(page.win);
    });
  });

  it("says when there are no suggestions, in place", async () => {
    (await waitForSuggestButton(page.win)).click();
    const { respond } = await page.engine.captureRequest({
      purpose: STARTER_PURPOSE,
    });

    respond("");

    await waitForSuggestButton(page.win, "smart-actions-suggest-empty");
  });
});
