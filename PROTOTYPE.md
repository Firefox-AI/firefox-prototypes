# Themed New Tab sections prototype
**Branch:** themed-newtab-sections **Base:** origin/main 9975a48108ca (rebased 2026-12-29) **Built:** 2026-12-29 (build cycle 7, plus keyword matching for pages you open yourself)

## What it does
New Tab in the classic window groups the 100 most recent history entries by topic and shows up to three themed sections under the shortcuts row, in place of the widgets row and stories grid. A section with stories or a widget has a fixed history list on the left, under a fabric curtain that Kit lifts when you point at it, and a row of cards that scrolls sideways. A section with only history (no stories, no widget) shows its history as cards in one closed stack with the Firefox logo; point at it and Kit jumps out of the logo and deals the cards along the row. Every section ends with three suggested searches, which also show under "Your Recent Topics" in the address bar and in the New Tab search box when nothing is typed. Dots on the left edge of the page jump between sections. Labels come from a file shipped with the build, or from one Smart Window model call once live labelling is turned on. A page or search that neither has labelled is matched by keyword on the device (no model call), so pages you open yourself join the Paris, Pasta or Sneakers section on the next new tab.

## Try it
1. `./run.command` (classic window).
2. Load the made-up history, from the project root:
   `_prototype/2026-12-28-themed-newtab-sections/load-demo-data.sh --fixture`
   Without `--fixture` it also turns on live labels (see Setup). It closes every tab open in the test profile.
3. Open a new tab. All three sections are the same height (451px):
   - Travel / Paris: a list of 10 entries, then 12 stories and the Travel (Kayak) widget.
   - Cooking / Pasta: a list of 10 entries, then 12 stories.
   - Shopping / Sneakers: no list. One stack showing the Firefox logo, "15 pages you visited" and "Hover to show". The demo history has 18 Sneakers entries, 11 with a page image.
4. Point at the Sneakers stack: Kit jumps out of the logo and crosses the row while the cards land left to right behind it (about 1.2 s). 15 cards, newest first: the page's image, or a tinted card with the site's initial. Scroll the row sideways (trackpad, shift + wheel, or the arrow) to the 15th card, then "See history": it opens Firefox View's History page with "sneaker" in its search box (16 results in the demo). Move away and the cards stack again a third of a second later.
5. A click or tap on the stack keeps it open until focus moves elsewhere. Keyboard: Tab to the stack (it deals), Tab again to the row and then card by card; Escape stacks it again.
6. Paris and Pasta: each list is covered by a curtain with Kit and "Hover to show". Point at it: Kit raises a fold (about 1.5 s), then the hem rises and Kit rides it up (1.7 s). Move away and it drops. Keyboard: Tab to "Show recent activity", wait for the curtain, Tab into the list; Escape covers it again.
7. Scroll a row of cards with the trackpad, shift + mouse wheel, Tab, or the round arrow buttons that show when the pointer is over the row.
8. Hover or Tab to a dot on the left edge: it shows "Paris trip", "Cooking pasta" or "Shopping for sneakers". Click it to jump to that section.
9. Click a suggested search: it runs in the default search engine. Click any item: it opens that page.
10. Click into the address bar with nothing typed, on any page: 4 shortcuts, then "Your Recent Topics" with all 9 suggested searches (13 rows). Click into the search box on New Tab: its usual 5 rows, then "Your Recent Topics" with 5 suggested searches. Each new tab starts the list 5 further on (positions 0, 5, 1, 6, ...).
The demo sections keep a fixed order (Paris, Pasta, Sneakers). Run step 2 again to reset the history.

## Demo by hand
`run.command` starts Firefox with Marionette on, so Google treats every search as automated and shows its "unusual traffic" check. For a demo by hand: load the data as above, quit, then open `_prototype/2026-12-28-themed-newtab-sections/demo.command`. It starts the same build and test profile without Marionette. `load-demo-data.sh` only works under `run.command`.

## Setup
- No keys or servers. Live labels use the test profile's own Firefox account sign-in and count against its chat allowance.
- `themedSections.labelSource` is `fixture` by default: no model call is ever made. `load-demo-data.sh` clears the test profile's history, seeds the made-up history, and only then sets it to `auto`. Do not set `auto` by hand: it sends history titles and addresses to the model. If the loader says the profile can sync with a real Firefox account, stop; nothing was changed.
- Prefs under `browser.newtabpage.activity-stream.`: `themedSections.enabled` = false switches the feature off; `themedSections.coverRecentActivity` = false removes the curtains and shows the Sneakers cards already dealt, with no stack and no Kit. `browser.urlbar.suggest.themedSearches` = false removes the suggested searches from both search boxes; `browser.urlbar.suggest.temporal` (seasonal searches) is false in this build.
- After a code change: `MOZCONFIG=$HOME/.firefox-prototype-mozconfig ./mach build faster`, `rm -rf profile-default/startupCache`, quit and relaunch.
- To swap stories: replace the `STORIES` list at the top of `ThemedSectionsFixture.sys.mjs`, rebuild. A history-only section's keyword for "See history" is `historyKeywords` in the same file; without one it is the section's label.

## Choices made for you (not in your request; say if any should change)
- Cycle 4: the order of story cards and the widget in the third column; arrow buttons, edge fade and snapping; dots on the left edge with short titles.
- Cycle 5: the curtain covers every list; the keyboard and click rules, the hint text "Hover to show", and the off switch; with "reduce motion" on, Kit stays still and the curtain fades.
- Cycle 6: the label "Your Recent Topics"; the rotation scheme; rows the suggested searches leave free show recent searches, then trending; private windows never show the rows.
- Cycle 7: "See history" opens Firefox View's History page (the first of Firefox View, the History sidebar and the Library that could be opened with its search filled in). The link sits after the 15th card and only shows when the section has more than 15 history entries. Cards are 190px wide and as tall as the other sections' cards; the stack fans out six cards at most. A past search is a card too, marked "?" and "Search". Site icons are the site's initial on a tint, as in the example, not the site's own icon. With "reduce motion" on, the logo stays still and fades out, and the cards appear in place with a short fade.

## What it does not do
- Stories are 24 real articles picked by hand, not the live feed. An image that fails leaves a grey box (stories) or the tinted initial (Sneakers cards).
- The Sneakers pages are made up: the shop and magazine addresses may not exist. "See history" lists pages whose title or address contains the keyword, so two of the 18 (the Nike and Adidas pages) are not in its results. The count on the stack is the cards shown, 15 at most, and the feed only looks at the 100 most recent history entries.
- Pages you open yourself are matched by keyword against three fixed topics only (Paris, Pasta, Sneakers); no other topic forms a section. The match reads the page's title and address as stored in history, or the search words: a page with no topic word in either is left out, a page that mentions a topic in passing is put in, and a page with words from two topics goes to the one with more matches. A page whose stored title is not its real one (for example a site's "Just a moment..." check page) is left out. The word lists are in `ThemedSectionsKeywords.sys.mjs`.
- An open New Tab does not update; the next one does. Only the 100 most recent history entries are read, so older pages drop out as you browse.
- A suggested search you have run stays in the list, on the page and in both boxes.
- Pointing at either Kit clip logs "toggle is null" from Firefox's Picture-in-Picture code in the Browser Console. Nothing breaks. The fix is in Firefox code outside this prototype.
- Keyboard: Tab pressed before a curtain has cleared (about 3 s) skips that list. Each scrolling list or row is one extra Tab stop before its first item. The dots come last in Tab order. While the Sneakers cards are dealt, the stack button keeps focus but is invisible.
- No telemetry, settings UI, localisation, dismiss or reorder. Labels are hard-coded English; right-to-left layout is not handled. New Tab preloading and the about:home startup cache are off in this build. Not checked: touch, 700px width, forced colours.

## Where the code is
All under `browser/extensions/newtab/` unless noted.
- `lib/ThemedSections/ThemedSectionsFeed.sys.mjs`: reads history, labels it, builds sections (`historyOnly`, `historyCount`, `historyKeyword`, up to 15 entries for a history-only section and 20 for a list), runs the live call, `openHistory()` for "See history".
- `lib/ThemedSections/ThemedSectionsKeywords.sys.mjs`: `keywordLabel()`, the word lists that give a topic to a page or search with no shipped or live label.
- `lib/ThemedSections/ThemedSectionsFixture.sys.mjs`: shipped labels, short titles, `historyKeywords`, suggested searches, the `STORIES` list, publisher icons, widget.
- `content-src/components/ThemedSections/ThemedSections.jsx`, `_ThemedSections.scss`: sections, the scrolling row (`Track`), story cards, widget slot, section dots, the curtain (`createCurtain`, `Curtain`) and the deck (`createDeck`, `HistoryDeck`, `DeckCard`, `.themed-deck*`).
- `data/content/assets/firefox-motion-curtain.webm` (720 x 720 copy) and `firefox-motion-logo-outro_lottie.webm` (as downloaded): Kit's clips, loaded from `chrome://newtab/content/data/content/assets/`.
- `common/Actions.mjs`, `common/Reducers.sys.mjs`, `lib/ActivityStream.sys.mjs`: four actions, one reducer, three prefs, feed registration. `content-src/components/Base/Base.jsx`: renders the sections; `content-src/styles/activity-stream.scss`: import.
- `browser/components/urlbar/`: `UrlbarProviderThemedSearches.sys.mjs` and the layout changes in `UrlbarPrefs.sys.mjs` and `UrlbarMuxerStandard.sys.mjs` (cycle 6, unchanged). `browser/app/profile/firefox.js`: preload and about:home cache off, seasonal searches off.
- Demo data and loader: `_prototype/2026-12-28-themed-newtab-sections/` (`demo-data.json`, `load-demo-data.sh`, `set-label-source.py`, `real-stories.json`).
