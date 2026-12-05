/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

describe("Smart actions toolbar suggested features", () => {
  const FEATURES_PROMPT =
    "{#can_watch}watch{/can_watch} {#can_smart_page}smart_page{/can_smart_page}";
  const page = useFeaturesWindow();
  const sandbox = useSandbox();
  usePrefs([[PROMPT_PREF, FEATURES_PROMPT]]);

  describe("with a prompt reading the page's metadata", () => {
    usePrefs([[PROMPT_PREF, "Declares:\n{page_metadata|40}"]]);

    it("tells the model what the page declares", async () => {
      await loadInTab(page.tab, kindUrl("recipe"));

      const { content } = await askForSuggestions(page);

      Assert.equal(
        content,
        `Declares:\n${JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Recipe",
        }).slice(0, 40)}`,
        "Has the page's JSON-LD, within the limit"
      );
    });
  });

  it("tells the model it can suggest watching and Smart Pages", async () => {
    await loadInTab(page.tab, newPageUrl());

    const content = await askModel(page, []);

    Assert.equal(content, "watch smart_page", "Offers both features");
  });

  it("watches for what the model suggests", async () => {
    const showCreateForm = sandbox.stub(MonitorPanel, "showCreateForm");
    await loadInTab(page.tab, newPageUrl());
    await askModel(page, [
      {
        type: "watch",
        label: "Watch for new chapters",
        detail: "A new chapter is posted",
      },
    ]);

    clickSuggestion(page.win, "Watch for new chapters");

    Assert.deepEqual(
      showCreateForm.firstCall?.args,
      [page.win, { condition: "A new chapter is posted" }],
      "Fills in the condition the model wrote"
    );
  });

  it("makes the Smart Page the model suggests from this page", async () => {
    const createAITab = sandbox.stub(AIWindow, "createAITab").resolves();
    const url = newPageUrl();
    await loadInTab(page.tab, url);
    await askModel(page, [
      { type: "smart_page", label: "Make a packing list" },
    ]);

    clickSuggestion(page.win, "Make a packing list");

    await TestUtils.waitForCondition(
      () => createAITab.calledOnce,
      "Waiting for the Smart Page"
    );
    Assert.deepEqual(
      createAITab.firstCall.args,
      [page.win, [url], "toolbar", "Make a packing list"],
      "Makes a Smart Page from this page, focused on the label"
    );
  });

  it("leaves watching to the toolbar when it already offers it", async () => {
    await loadInTab(page.tab, kindUrl("product"));
    await waitForLocalActions(page.win, [
      ["smart-actions-watch-price", { price: "$129" }],
    ]);

    const content = await askModel(page, [
      { type: "watch", label: "Watch for a sale", detail: "It goes on sale" },
      { type: "chat", label: "Is it worth it?" },
    ]);

    Assert.equal(content, " smart_page", "Doesn't offer watching");
    Assert.deepEqual(
      suggestionLabels(page.win),
      ["Is it worth it?"],
      "Drops the model's watch suggestion"
    );
  });

  it("drops the model's jump to where the toolbar jumps", async () => {
    await loadInTab(page.tab, kindUrl("recipe"));
    await waitForLocalActions(page.win, [
      "smart-actions-smart-page-recipe",
      "smart-actions-jump-recipe",
    ]);

    await askModel(page, [
      { type: "jump", label: "Jump to the steps", detail: "#steps" },
      {
        type: "jump",
        label: "Jump to the beans",
        detail: "2 cups dried pinto beans",
      },
    ]);

    Assert.deepEqual(
      suggestionLabels(page.win),
      ["Jump to the beans"],
      "Keeps only the model's jump to somewhere else"
    );
  });

  describe("with Smart Pages off", () => {
    usePrefs([["browser.smartwindow.aitab.enabled", false]]);

    it("doesn't suggest Smart Pages when they are off", async () => {
      await loadInTab(page.tab, newPageUrl());

      const content = await askModel(page, [
        { type: "smart_page", label: "Make a packing list" },
        { type: "chat", label: "What is this?" },
      ]);

      Assert.equal(content, "watch ", "Doesn't offer Smart Pages");
      Assert.deepEqual(
        suggestionLabels(page.win),
        ["What is this?"],
        "Drops the model's Smart Page suggestion"
      );
    });
  });
});

/**
 * Asks for suggestions and answers with these actions.
 *
 * @param {AIWindowTestPage} page
 * @param {object[]} actions
 * @returns {Promise<string>} The prompt the model got.
 */
async function askModel(page, actions) {
  const { content, respond } = await askForSuggestions(page);
  respond(JSON.stringify({ actions }));
  await waitForToolbar(
    page.win,
    () =>
      !page.win.document.querySelector(
        `#${TOOLBAR_ID} [data-l10n-id="smart-actions-suggest-loading"]`
      ),
    "Waiting for the answer"
  );
  return content;
}

/**
 * @param {ChromeWindow} win
 * @param {string} label - Which suggestion's button to click.
 */
function clickSuggestion(win, label) {
  suggestionButtons(win)
    .find(button => button.label == label)
    .click();
}
