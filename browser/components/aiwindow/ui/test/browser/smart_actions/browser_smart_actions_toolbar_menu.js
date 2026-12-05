/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const LOCAL_ACTIONS_PREF = "browser.smartwindow.actionsToolbar.localActions";
const SKIP_PREF = "browser.smartwindow.actionsToolbar.skipPlaceholders";
const EXPLORE_PREF = "browser.smartwindow.actionsToolbar.explore";
const { PromptTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PromptTestUtils.sys.mjs"
);
const RECIPE_URL = kindUrl("recipe");

useFilePrefs([["browser.smartwindow.aitab.enabled", true]]);

describe("Smart actions toolbar menu", () => {
  const page = useToolbarWindow();
  // Popped after each test, so it undoes what the menu changes too.
  usePrefs({
    set: [
      [PROMPT_PREF, "Suggest for {url}"],
      [AUTO_SUGGEST_PREF, false],
      [TOOLBAR_PREF, true],
      [LOCAL_ACTIONS_PREF, true],
      [EXPLORE_PREF, true],
    ],
    clear: [[SKIP_PREF]],
  });

  beforeEach(async () => {
    await loadInTab(page.tab, newPageUrl());
  });

  it("says a suggestion came from the model and copies it", async () => {
    const button = await suggest(page, [
      { type: "chat", label: "Make it vegan", detail: "Without the beef" },
    ]);

    const menu = await openMenu(page.win, button);
    Assert.deepEqual(
      shownItems(menu),
      [
        "smart-actions-menu-from-model",
        "smart-actions-menu-copy-action",
        "smart-actions-menu-auto-suggest",
        "smart-actions-menu-local-actions",
        "smart-actions-menu-prompt",
        "smart-actions-menu-suggest-again",
        "smart-actions-menu-copy-details",
        "smart-actions-menu-turn-off",
      ],
      "The menu has the button's items first"
    );
    await SimpleTest.promiseClipboardChange(
      JSON.stringify(
        {
          source: "model",
          type: "chat",
          label: "Make it vegan",
          detail: "Without the beef",
        },
        null,
        2
      ),
      () => chooseItem(menu, "smart-actions-menu-copy-action")
    );
  });

  it("copies debugging details with the whole answer", async () => {
    const button = await suggest(page, [
      { type: "chat", label: "Make it vegan" },
      { type: "buy", label: "Dropped as an unknown type" },
    ]);
    const pageUrl = page.win.gBrowser.currentURI.specIgnoringRef;

    const menu = await openMenu(page.win, button);
    let details;
    await SimpleTest.promiseClipboardChange(
      data => {
        details = JSON.parse(data);
        return true;
      },
      () => chooseItem(menu, "smart-actions-menu-copy-details")
    );

    Assert.equal(details.page, pageUrl, "Names the page");
    Assert.deepEqual(
      details.actions,
      [{ source: "model", type: "chat", label: "Make it vegan" }],
      "Lists what the toolbar shows"
    );
    Assert.equal(
      details.prefs.prompt,
      "Suggest for {url}",
      "Has the prompt, since it isn't the default"
    );
    Assert.deepEqual(
      details.request.settings,
      { skipPlaceholders: "page_text" },
      "Says what the prompt left out when it was asked"
    );
    Assert.ok(
      details.request.answer.includes("Dropped as an unknown type"),
      "Keeps the suggestions that were dropped"
    );
    Assert.equal(
      typeof details.request.durationMs,
      "number",
      "Says how long it took"
    );
  });

  it("asks again", async () => {
    const button = await suggest(page, [
      { type: "chat", label: "Make it vegan" },
    ]);

    await chooseItem(
      await openMenu(page.win, button),
      "smart-actions-menu-suggest-again"
    );
    const { respond } = await page.engine.captureRequest({ purpose: "chat" });
    respond(
      JSON.stringify({ actions: [{ type: "chat", label: "Double it" }] })
    );
    await waitForToolbar(
      page.win,
      () => suggestionLabels(page.win).includes("Double it"),
      "Waiting for the new suggestion"
    );
  });

  it("turns suggesting on every page on", async () => {
    const menu = await openMenu(page.win, await waitForSuggestButton(page.win));
    const item = menu.querySelector("[data-pref=autoSuggest]");
    Assert.ok(!item.hasAttribute("checked"), "Starts unchecked");
    Assert.deepEqual(
      shownItems(menu).slice(0, 1),
      ["smart-actions-menu-auto-suggest"],
      "The suggest button has no items of its own"
    );

    await chooseItem(menu, "smart-actions-menu-auto-suggest");

    Assert.ok(Services.prefs.getBoolPref(AUTO_SUGGEST_PREF), "Turned on");
  });

  it("hides the local actions", async () => {
    await loadInTab(page.tab, RECIPE_URL);
    const jump = await waitForToolbar(
      page.win,
      () =>
        page.win.document.querySelector(
          `#${TOOLBAR_ID} [data-l10n-id="smart-actions-jump-recipe"]`
        ),
      "Waiting for the recipe's actions"
    );

    const menu = await openMenu(page.win, jump);
    Assert.deepEqual(
      shownItems(menu).slice(0, 2),
      ["smart-actions-menu-from-local", "smart-actions-menu-copy-action"],
      "Says the action was found on this device"
    );
    await chooseItem(menu, "smart-actions-menu-local-actions");

    await waitForToolbar(
      page.win,
      () =>
        !page.win.document.querySelector(
          `#${TOOLBAR_ID} [data-l10n-id="smart-actions-jump-recipe"]`
        ),
      "Waiting for the local actions to go"
    );
    Assert.ok(isSuggestButtonShown(page.win), "Still offers to suggest");
  });

  it("turns the toolbar off", async () => {
    await chooseItem(
      await openMenu(page.win, await waitForSuggestButton(page.win)),
      "smart-actions-menu-turn-off"
    );

    Assert.ok(!Services.prefs.getBoolPref(TOOLBAR_PREF), "Turned off");
    await waitForToolbar(
      page.win,
      () => !isToolbarShown(page.win),
      "Waiting for the toolbar to hide"
    );
  });

  describe("without the explore pref", () => {
    usePrefs({ set: [[EXPLORE_PREF, false]] });

    it("only offers to turn the toolbar off", async () => {
      const button = await suggest(page, [
        { type: "chat", label: "Make it vegan" },
      ]);

      Assert.deepEqual(
        shownItems(await openMenu(page.win, button)),
        ["smart-actions-menu-turn-off"],
        "Has none of the team's tools"
      );
    });
  });

  describe("with the default prompt", () => {
    usePrefs({ clear: [[PROMPT_PREF]] });

    it("leaves out the page text by default", async () => {
      await loadInTab(page.tab, RECIPE_URL);

      const { content } = await askForSuggestions(page);

      Assert.ok(!content.includes("<page>"), "Leaves out the page text");
      Assert.ok(content.includes('"@type":"Recipe"'), "Has the metadata");
      Assert.ok(
        !content.includes("- jump:"),
        "Offers no jumps without a section link to jump to"
      );
    });

    it("has a checkbox for each part the prompt can leave out", async () => {
      const { prompts } = await openPromptMenu(page.win);

      Assert.deepEqual(
        [...prompts.querySelectorAll("[data-placeholder]")].map(item => [
          item.label,
          item.hasAttribute("checked"),
        ]),
        [
          ["{can_watch}", true],
          ["{can_smart_page}", true],
          ["{can_jump}", true],
          ["{page_anchors}", true],
          ["{page_text}", false],
          ["{time}", true],
          ["{page_metadata}", true],
          ["{open_tabs}", true],
        ]
      );
    });

    it("forgets the page's suggestions when the prompt changes", async () => {
      const button = await suggest(page, [
        { type: "chat", label: "Make it vegan" },
      ]);
      const { menu, prompts } = await openPromptMenu(page.win, button);

      await choosePromptItem(menu, prompts, "[data-placeholder=time]");

      await waitForSuggestButton(page.win);
      Assert.ok(
        !suggestionLabels(page.win).includes("Make it vegan"),
        "Drops the suggestion made with the old prompt"
      );
    });

    it("leaves out a part of the prompt", async () => {
      const { menu, prompts } = await openPromptMenu(page.win);

      await choosePromptItem(menu, prompts, "[data-placeholder=time]");
      const { content } = await askForSuggestions(page);

      Assert.ok(!content.includes("It's now"), "Leaves out the time");
      Assert.equal(Services.prefs.getStringPref(SKIP_PREF), "page_text,time");
    });

    it("edits the prompt", async () => {
      const { menu, prompts } = await openPromptMenu(page.win);
      const prompted = PromptTestUtils.handleNextPrompt(
        page.win,
        { modalType: Services.prompt.MODAL_TYPE_WINDOW, promptType: "prompt" },
        { buttonNumClick: 0, loginInput: "Ideas for {url}" }
      );

      await choosePromptItem(menu, prompts, "[data-command=editPrompt]");
      await prompted;

      Assert.equal(
        Services.prefs.getStringPref(PROMPT_PREF),
        "Ideas for {url}"
      );
    });

    it("uses the conversation starters instead", async () => {
      const { menu, prompts } = await openPromptMenu(page.win);

      await choosePromptItem(menu, prompts, "[data-command=useStarters]");
      await respondWithStarter(page);

      Assert.equal(Services.prefs.getStringPref(PROMPT_PREF), "");
    });
  });
});

/**
 * @param {ChromeWindow} win
 * @param {Element} target - Where to open the menu.
 * @returns {Promise<XULPopupElement>} The toolbar's context menu, once open.
 */
async function openMenu(win, target) {
  const menu = win.document.getElementById("smart-actions-context-menu");
  const shown = BrowserTestUtils.waitForPopupEvent(menu, "shown");
  EventUtils.synthesizeMouseAtCenter(target, { type: "contextmenu" }, win);
  await shown;
  return menu;
}

/**
 * @param {XULPopupElement} menu
 * @param {string} l10nId - The item to choose.
 */
async function chooseItem(menu, l10nId) {
  const hidden = BrowserTestUtils.waitForPopupEvent(menu, "hidden");
  menu.activateItem(menu.querySelector(`[data-l10n-id="${l10nId}"]`));
  await hidden;
}

/**
 * Opens the menu's prompt submenu.
 *
 * @param {ChromeWindow} win
 * @param {Element} [target] - Where to open the menu, the suggest button
 *   when left out.
 * @returns {Promise<{menu: XULPopupElement, prompts: XULPopupElement}>}
 */
async function openPromptMenu(win, target) {
  const menu = await openMenu(win, target ?? (await waitForSuggestButton(win)));
  const prompts = menu.querySelector("menu").menupopup;
  const shown = BrowserTestUtils.waitForPopupEvent(prompts, "shown");
  menu.querySelector("menu").openMenu(true);
  await shown;
  return { menu, prompts };
}

/**
 * @param {XULPopupElement} menu
 * @param {XULPopupElement} prompts - Its open prompt submenu.
 * @param {string} selector - The submenu item to choose.
 */
async function choosePromptItem(menu, prompts, selector) {
  const hidden = BrowserTestUtils.waitForPopupEvent(menu, "hidden");
  prompts.activateItem(prompts.querySelector(selector));
  await hidden;
}

/**
 * @param {XULPopupElement} menu
 * @returns {string[]} The Fluent ids of the items the menu shows.
 */
function shownItems(menu) {
  return [...menu.children]
    .filter(item => !item.hidden && item.localName != "menuseparator")
    .map(item => item.dataset.l10nId);
}

/**
 * Asks with a prompt naming only the URL and answers with the suggestions.
 *
 * @param {AIWindowTestPage} page
 * @param {Array<object>} actions - What the model answers.
 * @returns {Promise<MozButton>} The first suggestion's button.
 */
async function suggest(page, actions) {
  const { respond } = await askForSuggestions(page);
  respond(JSON.stringify({ actions }));
  return waitForToolbar(
    page.win,
    () => suggestionButtons(page.win)[0],
    "Waiting for the suggestions"
  );
}
