/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  buildExperimentEdges,
  evaluateActivityGrouping,
  finalizeExperimentGroup,
  matchContentGroups,
  readActivityEvaluationRecords,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesActivityEvaluation.sys.mjs"
);
const { buildSessions } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesSessions.sys.mjs"
);
const {
  MODEL_FEATURES,
  openAIEngine,
  _setRemoteClientForTesting,
  _clearRemoteClientForTesting,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs"
);
const { AuthProvider } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs"
);
const { sinon } = ChromeUtils.importESModule(
  "resource://testing-common/Sinon.sys.mjs"
);
const {
  ChatConversation,
  ChatMessage,
  ChatStore,
  CONVERSATION_STATUS,
  MESSAGE_ROLE,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs"
);
const { embeddingsGeneratorFactory } = ChromeUtils.importESModule(
  "chrome://global/content/ml/EmbeddingsGenerator.sys.mjs"
);
const cutoff = 1_700_000_000_000;
const end = cutoff + 4 * 60 * 60 * 1000;

add_task(async function test_seeded_activity_records() {
  const base = "https://activity.example/";
  const visitTimes = [
    ["context", cutoff - 1],
    ["exact", cutoff],
    ["near", cutoff + 100],
    ["ambiguous", cutoff + 2000],
    ["ambiguous", cutoff + 2400],
    ["resume", cutoff - 6000],
    ["end", end],
  ];
  await PlacesTestUtils.addVisits(
    visitTimes.map(([page, time]) => ({
      url: base + page,
      visitDate: new Date(time),
    }))
  );
  const metadata = [
    ["context", cutoff - 1, cutoff + 50],
    ["exact", cutoff, cutoff + 50],
    ["exact", cutoff + 4, cutoff + 50],
    ["near", cutoff + 104, cutoff + 150],
    ["ambiguous", cutoff + 2150, cutoff + 3000],
    ["resume", cutoff - 5000, cutoff + 20],
    ["end", end, end],
  ];
  for (const [page, createdAt] of metadata) {
    await insertPlacesMetadata(base + page, createdAt, 40);
  }
  await PlacesUtils.withConnectionWrapper(
    "activity-test-metadata",
    async db => {
      for (const [page, createdAt, updatedAt] of metadata) {
        await db.execute(
          `UPDATE moz_places_metadata SET updated_at = :updatedAt
         WHERE created_at = :createdAt
           AND place_id = (SELECT id FROM moz_places WHERE url = :url)`,
          { updatedAt, createdAt, url: base + page }
        );
      }
    }
  );
  const messages = [
    [MESSAGE_ROLE.USER, cutoff - 1, true],
    [MESSAGE_ROLE.USER, cutoff, true],
    [MESSAGE_ROLE.USER, cutoff + 10, false],
    [MESSAGE_ROLE.ASSISTANT, cutoff + 20, true],
    [MESSAGE_ROLE.USER, end, true],
    [MESSAGE_ROLE.ASSISTANT, end, true],
    [MESSAGE_ROLE.TOOL, cutoff + 30, true],
  ];
  const conversation = new ChatConversation({ createdDate: cutoff - 1 });
  conversation.messages = messages.map(
    ([role, createdDate, isActiveBranch], ordinal) =>
      new ChatMessage({
        id: `activity-message-${ordinal}`,
        convId: conversation.id,
        role,
        createdDate,
        ordinal,
        isActiveBranch,
        turnIndex: ordinal,
        content: {
          type: "text",
          body: ordinal === 1 ? "a".repeat(1001) : "Recorded message",
        },
        pageUrl: ordinal === 1 ? new URL(base + "chat-page") : null,
      })
  );
  await ChatStore.updateConversation(conversation);
  const deleted = new ChatConversation({
    createdDate: cutoff,
    status: CONVERSATION_STATUS.DELETED,
  });
  deleted.messages = [
    new ChatMessage({
      convId: deleted.id,
      role: MESSAGE_ROLE.USER,
      createdDate: cutoff,
      ordinal: 0,
      turnIndex: 0,
      content: { type: "text", body: "Deleted conversation" },
    }),
  ];
  await ChatStore.updateConversation(deleted);

  const { visits, interactions, userMessages, diagnostics } =
    await readActivityEvaluationRecords(cutoff, end);
  const db = await PlacesUtils.promiseDBConnection();
  const visitKeys = await db.execute(
    `SELECT CAST(id AS TEXT) AS key FROM moz_historyvisits
     WHERE visit_date >= :cutoff AND visit_date < :end ORDER BY visit_date`,
    { cutoff: cutoff * 1000, end: end * 1000 }
  );
  Assert.deepEqual(
    visits.map(({ id }) => id),
    visitKeys.map(row => row.getResultByName("key"))
  );
  Assert.deepEqual(
    visits.map(({ anchorMs }) => anchorMs - cutoff),
    [0, 100, 2000, 2400]
  );

  const storedInteractions = new Map(
    (
      await db.execute(
        "SELECT created_at, CAST(id AS TEXT) AS key FROM moz_places_metadata"
      )
    ).map(row => [
      row.getResultByName("created_at"),
      row.getResultByName("key"),
    ])
  );
  Assert.deepEqual(
    interactions.map(({ id, createdAt, anchorMs }) => [
      id,
      createdAt - cutoff,
      anchorMs - cutoff,
    ]),
    [
      [storedInteractions.get(cutoff - 5000), -5000, 20],
      [storedInteractions.get(cutoff), 0, 0],
      [storedInteractions.get(cutoff + 4), 4, 4],
      [storedInteractions.get(cutoff + 104), 104, 100],
      [storedInteractions.get(cutoff + 2150), 2150, 2150],
    ]
  );
  Assert.deepEqual(
    interactions.map(({ attachedVisitId, createdBeforeWindow }) => [
      attachedVisitId,
      createdBeforeWindow,
    ]),
    [
      [null, true],
      [visits[0].id, false],
      [null, false],
      [visits[1].id, false],
      [null, false],
    ]
  );
  Assert.deepEqual(
    [
      diagnostics.matchedInteractions,
      diagnostics.unmatchedInteractions,
      diagnostics.ambiguousInteractions,
      diagnostics.secondAggregateOnVisit,
      diagnostics.createdBeforeWindow,
      diagnostics.skippedByReason.contextTwin,
      diagnostics.skippedRecords,
    ],
    [2, 3, 1, 1, 1, 1, 1]
  );
  Assert.deepEqual(userMessages, [
    {
      id: "activity-message-1",
      convId: conversation.id,
      anchorMs: cutoff,
      pageURL: base + "chat-page",
      text: "a".repeat(1000),
    },
  ]);
  const activityChat = await ChatStore.getActivityMessages(cutoff, end);
  Assert.deepEqual(
    activityChat.messages.map(({ id }) => id),
    ["activity-message-0", "activity-message-1", "activity-message-3"],
    "Pre-cutoff active messages are available for evidence classification"
  );
  const result = await evaluateActivityGrouping({
    variant: "V1",
    cutoffMs: cutoff,
    endMs: end,
  });
  Assert.equal(result.actions.length, 1);
  Assert.equal(result.actions[0].time_spent, 200);
  Assert.equal(result.actions[0].sources.length, 10);
  Assert.deepEqual(result.sourceRecords.places_interaction[3], {
    id: storedInteractions.get(cutoff + 104),
    url: base + "near",
    timestampMs: cutoff + 104,
  });
  Assert.deepEqual(result.sourceRecords.chat_message, [
    { id: "activity-message-1", convId: conversation.id, timestampMs: cutoff },
  ]);
  await ChatStore.destroyDatabase();
  await PlacesUtils.history.clear();
});

add_task(async function test_prepared_places_lineage() {
  const base = "https://lineage.example/";
  const fixture = [
    ["root", -10000, "root", null],
    ["other-parent", -8000, "parent", null],
    ["parent", -5000, "parent", "root"],
    ["first-child", 0, "first", "parent"],
    ["redirect-source", 10, "source", "parent"],
    ["redirect-target", 20, "target", "redirect-source", "REDIRECT_TEMPORARY"],
    ["no-parent", 30, "download", "missing", "DOWNLOAD"],
    ["end", end - cutoff, "end", null],
  ];
  await PlacesTestUtils.addVisits(
    fixture.map(([, offset, page, , transition]) => ({
      url: base + page,
      visitDate: new Date(cutoff + offset),
      title: "Recorded " + page,
      transition: PlacesUtils.history["TRANSITION_" + (transition ?? "LINK")],
    }))
  );
  await insertPlacesMetadata(base + "first", cutoff, 10);
  const visitKeys = new Map();
  let referrerPlaceId;
  await PlacesUtils.withConnectionWrapper("seed-activity-lineage", async db => {
    const rows = await db.execute(
      `SELECT CAST(id AS TEXT) AS id, CAST(place_id AS TEXT) AS place_id, visit_date
       FROM moz_historyvisits`
    );
    const byTime = new Map(
      rows.map(row => [row.getResultByName("visit_date") / 1000, row])
    );
    for (const [key, offset] of fixture) {
      visitKeys.set(key, byTime.get(cutoff + offset).getResultByName("id"));
    }
    visitKeys.set("missing", "9007199254740993");
    for (const [key, , , parent] of fixture) {
      if (parent) {
        await db.execute(
          "UPDATE moz_historyvisits SET from_visit = :parent WHERE id = :id",
          { id: visitKeys.get(key), parent: visitKeys.get(parent) }
        );
      }
    }
    referrerPlaceId = byTime.get(cutoff - 5000).getResultByName("place_id");
    const firstPlaceId = byTime.get(cutoff).getResultByName("place_id");
    await db.execute(
      "UPDATE moz_places SET description = 'Recorded description' WHERE id = :id",
      { id: firstPlaceId }
    );
    await db.execute(
      "UPDATE moz_places_metadata SET referrer_place_id = :referrer WHERE place_id = :id",
      { id: firstPlaceId, referrer: referrerPlaceId }
    );
  });

  const { visits, interactions, diagnostics } =
    await readActivityEvaluationRecords(cutoff, end);
  const byId = new Map(visits.map(visit => [visit.id, visit]));
  const root = byId.get(visitKeys.get("root"));
  const parent = byId.get(visitKeys.get("parent"));
  const first = byId.get(visitKeys.get("first-child"));
  const source = byId.get(visitKeys.get("redirect-source"));
  const download = byId.get(visitKeys.get("no-parent"));
  Assert.ok(root.contextOnly && parent.contextOnly);
  Assert.equal(parent.parentVisitId, root.id);
  Assert.equal(first.parentVisitId, parent.id);
  Assert.equal(
    source.parentVisitId,
    parent.id,
    "Both children share the stored parent"
  );
  Assert.ok(first.parentAmbiguous && source.parentAmbiguous);
  Assert.ok(source.redirectSource);
  Assert.ok(download.download);
  Assert.equal(download.parentVisitId, visitKeys.get("missing"));
  Assert.equal(first.title, "Recorded first");
  Assert.equal(first.description, "Recorded description");
  Assert.equal(interactions[0].referrerPlaceId, referrerPlaceId);
  Assert.equal(interactions[0].description, "Recorded description");
  Assert.ok(!byId.has(visitKeys.get("end")));
  Assert.ok(!byId.has(visitKeys.get("other-parent")));
  Assert.equal(diagnostics.missingNavigationParents, 1);
  Assert.equal(diagnostics.parentAmbiguous, 2);
  Assert.equal(diagnostics.redirectVisits, 1);
  await PlacesUtils.history.clear();
});

add_task(async function test_prepared_browsing_evidence() {
  const urls = [
    "https://article.example/guide#first",
    "https://article.example/guide#second",
    "https://search.yahoo.com/search?p=topic+one#results",
    "https://article.example/query?q=not+a+search",
  ];
  await PlacesTestUtils.addVisits(
    urls.map((url, i) => ({ url, visitDate: new Date(cutoff + i + 1) }))
  );
  await PlacesUtils.withConnectionWrapper("seed-activity-titles", async db => {
    await db.execute("UPDATE moz_places SET title = NULL");
  });
  const { visits } = await readActivityEvaluationRecords(cutoff, end);
  Assert.deepEqual(
    visits.map(({ url }) => url),
    urls
  );
  Assert.deepEqual(
    visits.map(({ anchorMs }) => anchorMs - cutoff),
    [1, 2, 3, 4]
  );
  Assert.notEqual(visits[0].id, visits[1].id);
  Assert.equal(visits[0].pageURL, "https://article.example/guide");
  Assert.equal(visits[0].pageURL, visits[1].pageURL);
  Assert.equal(visits[0].displayTitle, "article.example/guide");
  Assert.equal(visits[2].searchQuery, "topic one");
  Assert.equal(visits[2].displayTitle, "topic one");
  Assert.equal(visits[3].searchQuery, "");
  Assert.equal(visits[3].displayTitle, "article.example/query");
  const { sourceRecords } = await evaluateActivityGrouping({
    variant: "V1",
    cutoffMs: cutoff,
    endMs: end,
  });
  Assert.deepEqual(
    sourceRecords.places_visit,
    visits.map(({ id, url, anchorMs }) => ({
      id,
      url,
      timestampMs: anchorMs,
    }))
  );
  await PlacesUtils.history.clear();
});

add_task(async function test_attachment_tie_breaks_by_key() {
  const url = "https://attachment.example/";
  await PlacesTestUtils.addVisits({ url, visitDate: new Date(cutoff + 500) });
  await insertPlacesMetadata(url, cutoff + 600, 30);
  await insertPlacesMetadata(url, cutoff + 400, 10);
  const { visits, interactions, diagnostics } =
    await readActivityEvaluationRecords(cutoff, end);
  const byKey = interactions.toSorted((a, b) => (a.id < b.id ? -1 : 1));
  Assert.equal(byKey[0].attachedVisitId, visits[0].id);
  Assert.equal(byKey[0].anchorMs, cutoff + 500);
  Assert.equal(byKey[1].attachedVisitId, null);
  Assert.equal(byKey[1].anchorMs, byKey[1].createdAt);
  Assert.equal(diagnostics.secondAggregateOnVisit, 1);
  const { actions } = await evaluateActivityGrouping({
    variant: "V1",
    cutoffMs: cutoff,
    endMs: end,
  });
  Assert.equal(actions.length, 1);
  Assert.equal(actions[0].time_spent, 40);
  await PlacesUtils.history.clear();
});

add_task(async function test_prepared_chat_evidence() {
  const base = "https://chat-evidence.example/";
  const conversation = new ChatConversation({
    createdDate: cutoff - 10,
    seenUrls: [base + "before", base + "mention", base + "ledger"],
    serpUrlsForAnonymousFetch: [base + "serp"],
  });
  const records = [
    {
      id: "before",
      role: MESSAGE_ROLE.USER,
      createdDate: cutoff - 10,
      turnIndex: 0,
      content: { type: "text", body: base + "before" },
    },
    {
      id: "unresolved",
      role: MESSAGE_ROLE.ASSISTANT,
      parentMessageId: "before",
      createdDate: cutoff + 1,
      turnIndex: 0,
      content: { type: "text", body: base + "unresolved" },
    },
    {
      id: "question",
      role: MESSAGE_ROLE.USER,
      createdDate: cutoff + 2,
      turnIndex: 1,
      pageUrl: new URL(base + "page#fragment"),
      content: {
        type: "text",
        body: "a".repeat(1001) + " " + base + "user-link.",
        contextMentions: [
          { url: base + "mention#fragment", type: "tab" },
          { url: base + "deleted", type: "tab", historyDeleted: true },
        ],
      },
    },
    {
      id: "answer",
      role: MESSAGE_ROLE.ASSISTANT,
      parentMessageId: "question",
      createdDate: cutoff + 3,
      turnIndex: 1,
      content: { type: "text", body: `[resource](${base}response)` },
      citations: [{ url: base + "citation", title: "Citation" }],
      historyResults: [{ url: base + "history", title: "History result" }],
    },
  ];
  conversation.messages = records.map(
    (record, ordinal) =>
      new ChatMessage({ ...record, convId: conversation.id, ordinal })
  );
  await ChatStore.updateConversation(conversation);

  const { userMessages, chatEvidence, diagnostics } =
    await readActivityEvaluationRecords(cutoff, end);
  Assert.deepEqual(userMessages, [
    {
      id: "question",
      convId: conversation.id,
      anchorMs: cutoff + 2,
      pageURL: base + "page",
      text: "a".repeat(1000),
    },
  ]);
  const byPage = new Map(
    chatEvidence.map(record => [record.url.slice(base.length), record])
  );
  const summarize = path => {
    const {
      source,
      scope,
      timestampMs,
      ownerMessageId,
      sourceMessageId,
      direction,
      evidenceClass,
    } = byPage.get(path);
    return [
      source,
      scope,
      timestampMs,
      ownerMessageId,
      sourceMessageId,
      direction,
      evidenceClass,
    ];
  };
  Assert.deepEqual(summarize("user-link"), [
    "user-link",
    "message",
    cutoff + 2,
    "question",
    "question",
    "either",
    "strong",
  ]);
  Assert.deepEqual(summarize("page"), [
    "chat-page",
    "message",
    cutoff + 2,
    "question",
    "question",
    "backward",
    "strong",
  ]);
  Assert.deepEqual(summarize("response"), [
    "response-link",
    "message",
    cutoff + 3,
    "question",
    "answer",
    "forward",
    "strong",
  ]);
  Assert.deepEqual(summarize("citation"), [
    "citation",
    "message",
    cutoff + 3,
    "question",
    "answer",
    "forward",
    "strong",
  ]);
  Assert.deepEqual(summarize("unresolved"), [
    "response-link",
    "message",
    cutoff + 1,
    null,
    "unresolved",
    "forward",
    "unresolved_owner",
  ]);
  Assert.deepEqual(summarize("ledger"), [
    "seen-url",
    "conversation",
    null,
    null,
    null,
    "either",
    "ledger_only",
  ]);
  Assert.deepEqual(summarize("before"), [
    "seen-url",
    "conversation",
    null,
    null,
    null,
    "either",
    "weak",
  ]);
  Assert.equal(byPage.get("history").evidenceClass, "ineligible");
  Assert.equal(byPage.get("serp").evidenceClass, "ledger_only");
  Assert.ok(!byPage.has("deleted"));
  Assert.deepEqual(diagnostics.chatEvidence, {
    bySource: {
      "context-mention": 1,
      "user-link": 1,
      "chat-page": 1,
      "response-link": 2,
      citation: 1,
      "history-result": 1,
      "seen-url": 3,
      "search-result-url": 1,
    },
    byClass: {
      strong: 5,
      ineligible: 1,
      unresolved_owner: 1,
      weak: 2,
      ledger_only: 2,
    },
  });
  await ChatStore.destroyDatabase();
});

add_task(function test_experiment_finalization_preserves_connectivity() {
  const records = {
    visits: [
      { id: "1", anchorMs: 0, contextOnly: true },
      { id: "2", anchorMs: 1, redirectSource: true },
      { id: "3", anchorMs: 2, contextOnly: true },
    ],
    interactions: [
      { id: "2", anchorMs: 1, activeMs: 20, attachedVisitId: "2" },
      { id: "4", anchorMs: 3, activeMs: 0 },
      { id: "5", anchorMs: 4, activeMs: 7 },
    ],
    userMessages: [{ id: "chat", anchorMs: 5 }],
  };
  const actions = buildSessions(records, {
    buildEdges(uses) {
      const [context, redirect, , attached, measuredZero, measured, chat] =
        uses;
      return [
        { from: measuredZero, to: context },
        { from: context, to: redirect },
        { from: redirect, to: attached },
        { from: redirect, to: chat },
        { from: chat, to: measured },
      ];
    },
    finalizePolicy(members) {
      const { retained, removed } = finalizeExperimentGroup(members);
      if (retained.length) {
        const zero = retained.find(({ ref }) => ref.id === "4");
        const unmeasured = retained.find(({ ref }) => ref.id === "chat");
        Assert.equal(zero.ref.activeMs, 0);
        Assert.equal(unmeasured.ref.activeMs, undefined);
        Assert.equal(zero.activeTimeMs, unmeasured.activeTimeMs);
        Assert.deepEqual(
          removed.map(({ reason }) => reason),
          ["context", "redirect-source", "redirect-interaction"]
        );
      }
      return retained;
    },
  });
  Assert.deepEqual(actions, [
    {
      started_at: 3,
      ended_at: 5,
      time_spent: 7,
      sources: [
        { source_type: "places_interaction", source_id: "4" },
        { source_type: "places_interaction", source_id: "5" },
        { source_type: "chat_message", source_id: "chat" },
      ],
    },
  ]);
});

add_task(async function test_v1_temporal_edges() {
  const options = { variant: "V1", cutoffMs: cutoff, endMs: end };
  const { diagnostics, ...empty } = await evaluateActivityGrouping(options);
  Assert.deepEqual(empty, {
    settings: { ...options, gapMs: 300_000 },
    actions: [],
    sourceRecords: {
      places_visit: [],
      places_interaction: [],
      chat_message: [],
    },
  });
  Assert.deepEqual(diagnostics.exclusions, []);
  await PlacesTestUtils.addVisits(
    [0, 300_000, 600_000, 900_001].map((offset, i) => ({
      url: `https://edges.example/${i}`,
      visitDate: new Date(cutoff + offset),
    }))
  );
  const { actions, sourceRecords } = await evaluateActivityGrouping(options);
  Assert.deepEqual(
    actions.map(action => [
      action.started_at - cutoff,
      action.ended_at - cutoff,
    ]),
    [
      [0, 600_000],
      [900_001, 900_001],
    ]
  );
  Assert.deepEqual(
    actions.map(action => action.sources.map(ref => ref.source_id)),
    [
      sourceRecords.places_visit.slice(0, 3).map(({ id }) => id),
      [sourceRecords.places_visit[3].id],
    ]
  );
  await PlacesUtils.history.clear();
});

const redirectBase = "https://redirect.example/";

/**
 * Seed a context ancestor of "left" and a "source" visit with an interaction
 * that redirects to "target".
 *
 * @returns {Promise<Map<string, string>>} Visit IDs by page name.
 */
async function seedRedirectFixture() {
  const base = redirectBase;
  const rows = [
    ["ancestor", -10],
    ["left", 0],
    ["source", 300_000],
    ["target", 600_000],
  ];
  await PlacesTestUtils.addVisits(
    rows.map(([page, offset]) => ({
      url: base + page,
      visitDate: new Date(cutoff + offset),
      transition:
        page === "target"
          ? PlacesUtils.history.TRANSITION_REDIRECT_PERMANENT
          : PlacesUtils.history.TRANSITION_LINK,
    }))
  );
  await insertPlacesMetadata(base + "source", cutoff + 300_005, 70);

  const byPage = new Map();
  await PlacesUtils.withConnectionWrapper(
    "activity-redirect-parents",
    async db => {
      for (const row of await db.execute(
        "SELECT CAST(v.id AS TEXT) AS id, p.url FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id"
      )) {
        byPage.set(
          row.getResultByName("url").slice(base.length),
          row.getResultByName("id")
        );
      }
      for (const [child, parent] of [
        ["left", "ancestor"],
        ["target", "source"],
      ]) {
        await db.execute(
          "UPDATE moz_historyvisits SET from_visit = :parent WHERE id = :child",
          { child: byPage.get(child), parent: byPage.get(parent) }
        );
      }
    }
  );
  return byPage;
}

add_task(async function test_v1_redirect_exclusion_and_join() {
  const base = redirectBase;
  const byPage = await seedRedirectFixture();
  const { interactions } = await readActivityEvaluationRecords(cutoff, end);
  Assert.equal(interactions[0].anchorMs, cutoff + 300_000);
  const { actions, sourceRecords, diagnostics } =
    await evaluateActivityGrouping({
      variant: "V1",
      cutoffMs: cutoff,
      endMs: end,
    });
  Assert.deepEqual(actions, [
    {
      started_at: cutoff,
      ended_at: cutoff + 600_000,
      time_spent: 0,
      sources: [
        { source_type: "places_visit", source_id: byPage.get("left") },
        { source_type: "places_visit", source_id: byPage.get("target") },
      ],
    },
  ]);
  Assert.deepEqual(sourceRecords, {
    places_visit: [
      { id: byPage.get("left"), timestampMs: cutoff, url: base + "left" },
      {
        id: byPage.get("target"),
        timestampMs: cutoff + 600_000,
        url: base + "target",
      },
    ],
    places_interaction: [],
    chat_message: [],
  });
  Assert.deepEqual(diagnostics.exclusions, [
    {
      source_type: "places_visit",
      source_id: byPage.get("source"),
      reason: "redirect-source",
      timestampMs: cutoff + 300_000,
      url: base + "source",
    },
    {
      source_type: "places_interaction",
      source_id: interactions[0].id,
      reason: "redirect-interaction",
      timestampMs: cutoff + 300_005,
      url: base + "source",
    },
    {
      source_type: "places_visit",
      source_id: byPage.get("ancestor"),
      reason: "context",
    },
  ]);
  await PlacesUtils.history.clear();
});

add_task(async function test_v2_redirect_navigation_and_join() {
  const base = redirectBase;
  const byPage = await seedRedirectFixture();
  await PlacesUtils.withConnectionWrapper("v2-redirect-parent", db =>
    db.execute(
      "UPDATE moz_historyvisits SET from_visit = :parent WHERE id = :child",
      { parent: byPage.get("left"), child: byPage.get("source") }
    )
  );
  await PlacesTestUtils.addVisits({
    url: base + "isolated",
    visitDate: new Date(cutoff + 1_200_000),
  });
  await insertPlacesMetadata(base + "target", cutoff + 600_005, 40);
  const { interactions } = await readActivityEvaluationRecords(cutoff, end);
  const interactionIdByPage = new Map(
    interactions.map(({ id, url }) => [url.slice(base.length), id])
  );
  const v2 = await evaluateActivityGrouping({
    variant: "V2",
    cutoffMs: cutoff,
    endMs: end,
  });
  Assert.deepEqual(v2.settings.rules, {
    N1: { maxGapMs: 900_000 },
    N2: { maxGapMs: 900_000 },
    N3: { maxGapMs: 900_000 },
    H1: { maxGapMs: 900_000 },
    H2: { maxGapMs: null },
    H3: { maxGapMs: 900_000 },
  });
  Assert.deepEqual(v2.diagnostics.edgesByReason, {
    navigation: 3,
    "interaction-attachment": 2,
  });
  Assert.deepEqual(
    v2.diagnostics.edges
      .filter(edge => edge.reason === "navigation")
      .map(({ from, to }) => [from, to].map(ref => [ref.source_type, ref.id])),
    [
      ["ancestor", "left"],
      ["left", "source"],
      ["source", "target"],
    ].map(pair => pair.map(page => ["places_visit", byPage.get(page)]))
  );
  Assert.deepEqual(
    v2.diagnostics.exclusions.toSorted((a, b) =>
      a.reason < b.reason ? -1 : 1
    ),
    [
      {
        source_type: "places_visit",
        source_id: byPage.get("ancestor"),
        reason: "context",
      },
      {
        source_type: "places_interaction",
        source_id: interactionIdByPage.get("source"),
        reason: "redirect-interaction",
        timestampMs: cutoff + 300_005,
        url: base + "source",
      },
      {
        source_type: "places_visit",
        source_id: byPage.get("source"),
        reason: "redirect-source",
        timestampMs: cutoff + 300_000,
        url: base + "source",
      },
    ]
  );
  Assert.deepEqual(v2.sourceRecords.places_interaction, [
    {
      id: interactionIdByPage.get("target"),
      timestampMs: cutoff + 600_005,
      url: base + "target",
    },
  ]);
  const isolatedId = v2.sourceRecords.places_visit.find(
    ({ url }) => url === base + "isolated"
  ).id;
  Assert.deepEqual(
    v2.actions.map(({ sources }) => sources),
    [
      [
        { source_type: "places_visit", source_id: byPage.get("left") },
        { source_type: "places_visit", source_id: byPage.get("target") },
        {
          source_type: "places_interaction",
          source_id: interactionIdByPage.get("target"),
        },
      ],
      [{ source_type: "places_visit", source_id: isolatedId }],
    ]
  );
  Assert.deepEqual(
    [
      v2.actions[0].started_at,
      v2.actions[0].ended_at,
      v2.actions[0].time_spent,
    ],
    [cutoff, cutoff + 600_000, 40]
  );
  await PlacesUtils.history.clear();
});

/**
 * Seed the redirect fixture with "source" linked to "left", plus three
 * unlinked pages whose URLs carry a private query.
 */
async function seedSemanticFixture() {
  const byPage = await seedRedirectFixture();
  await PlacesUtils.withConnectionWrapper("semantic-redirect-parent", db =>
    db.execute(
      "UPDATE moz_historyvisits SET from_visit = :parent WHERE id = :child",
      { parent: byPage.get("left"), child: byPage.get("source") }
    )
  );
  await PlacesTestUtils.addVisits(
    ["first", "second", "unlinked"].map((page, index) => ({
      url: redirectBase + page + "?private=value",
      title: page,
      visitDate: new Date(cutoff + 1_000_000 + index),
    }))
  );
}

const semanticModel = "test-model";
const semanticSystemPrompt = "Connect groups by common outcome.";

/**
 * Run a test with a stubbed grouping prompt, engine, and token. The stubs and
 * Places history are cleared afterwards, even if the test fails.
 *
 * @param {function(sinon.SinonStub): Promise} test Receives the engine's
 *   `run` stub, which returns no edges by default.
 * @param {string} [version] The prompt version.
 */
async function withGroupingModel(test, version = "1.1") {
  const record = {
    feature: MODEL_FEATURES.MEMORIES_ACTIVITY_GROUPING,
    model: semanticModel,
    version,
  };
  _setRemoteClientForTesting({
    get: async () => [
      {
        ...record,
        kind: "params",
        is_default: true,
        modules: [{ name: "system-instructions", version }],
      },
      {
        ...record,
        kind: "module",
        module: "system-instructions",
        prompts: semanticSystemPrompt,
      },
    ],
  });
  const sandbox = sinon.createSandbox();
  const run = sandbox.stub().resolves({
    finalOutput: version === "1.0" ? "[]" : '{"edges":[]}',
  });
  sandbox.stub(openAIEngine, "build").resolves({ model: semanticModel, run });
  sandbox.stub(AuthProvider, "getToken").resolves("test-token");
  try {
    await test(run);
  } finally {
    sandbox.restore();
    _clearRemoteClientForTesting();
    await PlacesUtils.history.clear();
  }
}

/**
 * @param {sinon.SinonStub} run The engine's `run` stub.
 * @returns {object[]} The groups sent in the latest user message.
 */
function lastModelInput(run) {
  return JSON.parse(run.lastCall.args[0].args[1].content);
}

const v5Options = { variant: "V5", cutoffMs: cutoff, endMs: end };

add_task(async function test_c3b_sends_only_content_to_the_model() {
  await seedSemanticFixture();
  await withGroupingModel(async run => {
    const v2 = await evaluateActivityGrouping({ ...v5Options, variant: "V2" });
    const result = await evaluateActivityGrouping(v5Options);

    Assert.deepEqual(result.actions, v2.actions, "No edges means no merge");
    Assert.deepEqual(result.settings.rules, {
      ...v2.settings.rules,
      C1: { maxGapMs: null },
      C3b: {},
    });
    Assert.equal(result.C3b.model, semanticModel);
    Assert.equal(result.C3b.promptVersion, "1.1");
    const format = run.lastCall.args[0].inferenceParams.response_format;
    Assert.equal(format.type, "json_schema");
    Assert.equal(format.json_schema.strict, true);
    Assert.deepEqual(result.C3b.inferenceParameters.response_format, format);
    const [system] = run.lastCall.args[0].args;
    Assert.equal(run.lastCall.args[0].token, "test-token");
    Assert.equal(system.content, semanticSystemPrompt);

    const groups = lastModelInput(run);
    Assert.equal(groups.length, 4);
    Assert.deepEqual(Object.keys(groups[1]), ["id", "evidence"]);
    Assert.deepEqual(Object.keys(groups[1].evidence[0]), [
      "title",
      "searchQuery",
      "description",
      "hostAndPath",
    ]);
    Assert.ok(groups[1].evidence[0].hostAndPath.includes("/first"));
    Assert.ok(!JSON.stringify(groups).includes("private=value"));
  });
});

add_task(async function test_c3b_merges_groups_read_before_inference() {
  await seedSemanticFixture();
  await withGroupingModel(async run => {
    const v2 = await evaluateActivityGrouping({ ...v5Options, variant: "V2" });
    const noMerge = await evaluateActivityGrouping(v5Options);
    const [main, first, second] = lastModelInput(run).map(({ id }) => id);
    const edges = [
      [main, first],
      [first, second],
    ];
    run.callsFake(async () => {
      // A visit recorded during inference must not change the result.
      await PlacesTestUtils.addVisits({
        url: redirectBase + "changed",
        visitDate: new Date(cutoff + 1_100_000),
      });
      return {
        finalOutput: JSON.stringify({
          edges: edges.map(([from, to]) => ({ from, to })),
        }),
      };
    });

    const merged = await evaluateActivityGrouping(v5Options);
    Assert.deepEqual(merged.C3b.edges, edges);
    Assert.deepEqual(merged.C3b.groups, noMerge.C3b.groups);
    Assert.deepEqual(
      merged.actions.map(({ sources }) => sources),
      [
        v2.actions.slice(0, 3).flatMap(({ sources }) => sources),
        v2.actions[3].sources,
      ]
    );
  });
});

add_task(async function test_c3b_accepts_prompt_1_0_arrays() {
  await seedSemanticFixture();
  await withGroupingModel(async run => {
    await evaluateActivityGrouping(v5Options);
    const [first, second] = lastModelInput(run);
    const edges = [[first.id, second.id]];
    run.resolves({ finalOutput: JSON.stringify(edges) });
    const result = await evaluateActivityGrouping(v5Options);
    Assert.deepEqual(result.C3b.edges, edges);
    Assert.ok(!("response_format" in run.lastCall.args[0].inferenceParams));
  }, "1.0");
});

add_task(async function test_c3b_rejects_invalid_model_output() {
  await seedSemanticFixture();
  await withGroupingModel(async run => {
    await evaluateActivityGrouping(v5Options);
    const [main, , , unlinked] = lastModelInput(run).map(({ id }) => id);
    for (const [finalOutput, error] of [
      ['{"edges":[', /unparseable JSON/],
      ["[]", /response schema mismatch/],
      [JSON.stringify({ edges: [{ from: main }] }), /response schema mismatch/],
      [
        JSON.stringify({ edges: [{ from: main, to: "unknown" }] }),
        /Invalid semantic edge endpoint/,
      ],
      [
        JSON.stringify({ edges: [{ from: unlinked, to: unlinked }] }),
        /Invalid semantic edge endpoint/,
      ],
    ]) {
      run.resolves({ finalOutput });
      await Assert.rejects(evaluateActivityGrouping(v5Options), error);
    }
    run.rejects(new Error("model unavailable"));
    await Assert.rejects(
      evaluateActivityGrouping(v5Options),
      /model unavailable/
    );
  });
});

add_task(async function test_c1_merges_urls_before_semantic_grouping() {
  await seedSemanticFixture();
  await PlacesTestUtils.addVisits({
    url: redirectBase + "first?private=value#fragment",
    visitDate: new Date(cutoff + 2_000_000),
  });
  await withGroupingModel(async run => {
    const v2 = await evaluateActivityGrouping({ ...v5Options, variant: "V2" });
    Assert.ok(!("same-resource" in v2.diagnostics.edgesByReason));
    const v3 = await evaluateActivityGrouping({ ...v5Options, variant: "V3" });
    Assert.deepEqual(v3.settings.rules, { C1: { maxGapMs: null }, C3b: {} });
    Assert.deepEqual(v3.diagnostics.edgesByReason, {
      "interaction-attachment": 1,
      "url-identity": 1,
    });
    const groupsWithFirst = lastModelInput(run).filter(({ evidence }) =>
      evidence.some(({ hostAndPath }) => hostAndPath?.includes("/first"))
    );
    Assert.equal(groupsWithFirst.length, 1, "V3 sends repeat visits together");
    Assert.equal(groupsWithFirst[0].evidence.length, 2);

    await withContextualEmbedder(async () => {
      for (const variant of ["V5", "V6", "V7"]) {
        const result = await evaluateActivityGrouping({
          ...v5Options,
          variant,
        });
        Assert.deepEqual(result.settings.rules.C1, { maxGapMs: null });
        Assert.equal(result.diagnostics.edgesByReason["url-identity"], 1);
      }
    });
  });
});

add_task(async function test_o1_sends_one_use_per_group() {
  await seedSemanticFixture();
  await withGroupingModel(async run => {
    const v4Options = { ...v5Options, variant: "V4" };
    const v4 = await evaluateActivityGrouping(v4Options);
    Assert.deepEqual(v4.settings.rules, { O1: {} });
    Assert.deepEqual(v4.diagnostics.edgesByReason, {
      "interaction-attachment": 1,
    });
    const uses = lastModelInput(run);
    Assert.ok(uses.every(({ evidence }) => evidence.length === 1));
    Assert.ok(v4.O1.groups.every(({ members }) => members.length === 1));

    const usePair = [uses[0].id, uses[1].id];
    run.resolves({
      finalOutput: JSON.stringify({
        edges: [{ from: usePair[0], to: usePair[1] }],
      }),
    });
    const merged = await evaluateActivityGrouping(v4Options);
    Assert.deepEqual(merged.O1.edges, [usePair]);
    Assert.equal(merged.actions.length, v4.actions.length - 1);
  });
});

/**
 * Run C3a with the real contextual embedder and a stubbed ML engine.
 *
 * @param {Function} test Receives the engine run stub.
 */
async function withContextualEmbedder(test) {
  const embedder = embeddingsGeneratorFactory.forGeneral();
  Assert.equal(embedder.options.engineConfigId, "onnx");
  const sandbox = sinon.createSandbox();
  const run = sandbox.stub().callsFake(({ args: [texts] }) => ({
    output: texts.map(() => [1, ...Array(embedder.embeddingSize - 1).fill(0)]),
  }));
  embedder.setEngine({
    run,
    pipelineOptions: {
      modelId: "test-embedding",
      modelRevision: "main",
      backend: "onnx",
    },
  });
  sandbox.stub(embeddingsGeneratorFactory, "forGeneral").returns(embedder);
  try {
    await test(run, embedder.embeddingSize);
  } finally {
    sandbox.restore();
  }
}

add_task(async function test_c3a_evaluates_with_contextual_embeddings() {
  await seedSemanticFixture();
  await withGroupingModel(async llmRun => {
    await withContextualEmbedder(async embeddingRun => {
      for (const variant of ["V6", "V7"]) {
        const result = await evaluateActivityGrouping({
          ...v5Options,
          variant,
          config: { embeddingMinCosine: 0.7 },
        });
        Assert.ok(result.settings.rules.C3a, `${variant} enables C3a`);
        Assert.equal(result.settings.config.embeddingMinCosine, 0.7);
        Assert.equal(result.C3a.method, "contextual-embedding");
        Assert.equal(result.C3a.embeddingMinCosine, 0.7);
        Assert.equal(result.C3a.embeddingModel.modelId, "test-embedding");
        Assert.greater(result.C3a.edges.length, 0);
        Assert.equal(result.actions.length, 1);
        Assert.ok(embeddingRun.lastCall.args[0].args[0].includes("first"));
      }
      Assert.ok(llmRun.notCalled, "C3a uses the on-device model");
      embeddingRun.resolves({ output: [] });
      await Assert.rejects(
        evaluateActivityGrouping({ ...v5Options, variant: "V7" }),
        /Invalid activity embedding batch/
      );
    });
  });
});

add_task(async function test_semantic_arms_record_sensitivity_defaults() {
  await seedSemanticFixture();
  await withGroupingModel(async () => {
    await withContextualEmbedder(async () => {
      for (const variant of ["V5", "V7"]) {
        const result = await evaluateActivityGrouping({
          ...v5Options,
          variant,
          config: {},
        });
        Assert.equal(result.settings.config.h3wMaxGapMs, 900_000);
        Assert.equal(result.settings.config.lineageContextAncestors, true);
        Assert.deepEqual(result.settings.rules.N1, { maxGapMs: 900_000 });
        Assert.ok(!result.settings.rules.H3w, `${variant} leaves H3w off`);
        Assert.ok(
          !result.settings.config.enabledRules.includes("H3w"),
          `${variant} does not enable H3w by default`
        );
      }
    });
  });
});

add_task(async function test_c3a_does_not_chain_unrelated_groups() {
  const groups = [
    ["lodging"],
    ["lodging", "hotel near galleries"],
    ["museums"],
    [" "],
  ].map((texts, index) => ({
    id: `g${index + 1}`,
    evidence: texts.map(text => ({ source_type: "chat_message", text })),
  }));
  await withContextualEmbedder(async (run, dimension) => {
    const vectors = [
      [1, 0],
      [0.28, 0.96],
      [0, 1],
    ].map(vector => [...vector, ...Array(dimension - vector.length).fill(0)]);
    run.resolves({ output: vectors });
    const result = await matchContentGroups(groups, 0.55);
    Assert.deepEqual(run.firstCall.args[0].args, [
      ["lodging", "hotel near galleries", "museums"],
    ]);
    Assert.equal(result.candidatePairCount, 2);
    Assert.deepEqual(result.edges, [["g1", "g2"]]);
    run.resetHistory();
    Assert.deepEqual(
      (await matchContentGroups(groups.slice(3), 0.55)).edges,
      []
    );
    Assert.ok(run.notCalled);
  });
});

/**
 * @param {string} id Typed record identifier.
 * @param {number} anchorMs Fixture anchor.
 * @param {object} fields Optional prepared evidence.
 * @returns {object} Prepared visit.
 */
function edgeVisit(id, anchorMs, fields = {}) {
  return {
    id,
    anchorMs,
    source_type: "places_visit",
    placeId: id,
    pageURL: id,
    ...fields,
  };
}

/**
 * @param {string} id Typed record identifier.
 * @param {number} anchorMs Fixture anchor.
 * @param {object} fields Optional prepared evidence.
 * @returns {object} Prepared interaction.
 */
function edgeInteraction(id, anchorMs, fields = {}) {
  return { id, anchorMs, source_type: "places_interaction", ...fields };
}

/**
 * @param {object[]} edges Edges from buildExperimentEdges.
 * @returns {string[][]} Endpoint IDs and reason for each edge.
 */
function edgeTuples(edges) {
  return edges.map(({ from, to, reason }) => [from.id, to.id, reason]);
}

add_task(function test_v2_navigation_edges() {
  const uses = [
    edgeVisit("v-context-parent", -900_000, { contextOnly: true }),
    edgeVisit("v-child-at-gap", 0, { parentVisitId: "v-context-parent" }),
    edgeVisit("v-child-past-gap", 1, { parentVisitId: "v-context-parent" }),
    edgeVisit("v-unknown-parent", 10, { parentVisitId: "v-missing" }),
    edgeVisit("v-child-before-parent", 12, {
      parentVisitId: "v-later-parent",
    }),
    edgeVisit("v-later-parent", 100),
  ];
  const edges = buildExperimentEdges(uses, [], {
    rules: { N1: { maxGapMs: 900_000 } },
  });
  Assert.deepEqual(edgeTuples(edges), [
    ["v-context-parent", "v-child-at-gap", "navigation"],
  ]);
});

add_task(function test_v2_referrer_edges() {
  const uses = [
    edgeVisit("v-referrer", 0, { placeId: "p-referrer" }),
    edgeVisit("v-unique", 900_000),
    edgeInteraction("i-later-referrer", 900_001, { placeId: "p-referrer" }),
    edgeVisit("v-shared-a", 1_000_000, { placeId: "p-shared" }),
    edgeInteraction("i-shared-b", 1_000_001, { placeId: "p-shared" }),
    edgeVisit("v-ambiguous", 1_000_002),
    edgeVisit("v-stale-referrer", 2_000_000, { placeId: "p-stale" }),
    edgeVisit("v-past-gap", 2_900_001),
    edgeVisit("v-near-referrer", 2_999_999, { placeId: "p-near" }),
    edgeVisit("v-has-parent", 3_000_000, { parentVisitId: "v-missing" }),
    edgeInteraction("i-unique", 900_000, {
      attachedVisitId: "v-unique",
      referrerPlaceId: "p-referrer",
    }),
    edgeInteraction("i-ambiguous", 1_000_002, {
      attachedVisitId: "v-ambiguous",
      referrerPlaceId: "p-shared",
    }),
    edgeInteraction("i-past-gap", 2_900_001, {
      attachedVisitId: "v-past-gap",
      referrerPlaceId: "p-stale",
    }),
    edgeInteraction("i-has-parent", 3_000_000, {
      attachedVisitId: "v-has-parent",
      referrerPlaceId: "p-near",
    }),
  ];
  const edges = buildExperimentEdges(uses, [], {
    rules: { N2: { maxGapMs: 900_000 } },
  });
  Assert.deepEqual(edgeTuples(edges), [
    ["v-unique", "i-unique", "interaction-attachment"],
    ["v-referrer", "v-unique", "interaction-referrer"],
    ["v-ambiguous", "i-ambiguous", "interaction-attachment"],
    ["v-past-gap", "i-past-gap", "interaction-attachment"],
    ["v-has-parent", "i-has-parent", "interaction-attachment"],
  ]);
});

add_task(function test_v2_same_resource_edges() {
  const page = "https://example.com/page";
  const uses = [
    edgeVisit("v-first", 100, { pageURL: page, url: page + "#one" }),
    edgeVisit("v-at-gap", 900_100, { pageURL: page, url: page + "#two" }),
    edgeInteraction("i-at-gap", 1_800_100, {
      placeId: "p-other",
      pageURL: page,
    }),
    edgeVisit("v-past-gap", 2_700_101, { pageURL: page }),
  ];
  const edges = buildExperimentEdges(uses, [], {
    rules: { N3: { maxGapMs: 900_000 } },
  });
  Assert.deepEqual(edgeTuples(edges), [
    ["v-first", "v-at-gap", "same-resource"],
    ["v-at-gap", "i-at-gap", "same-resource"],
  ]);
});

add_task(function test_v2_chat_edge_rules() {
  const uses = [
    ...[
      ["v-page-earlier", 0, "page"],
      ["v-page-latest", 5, "page"],
      ["v-page-same-time", 1_000_000, "page"],
      ["v-tie", 10, "tie"],
      ["v-two-convs", 11, "two-convs"],
      ["v-excluded", 12, "excluded"],
      ["v-at-gap", 900_012, "boundary"],
      ["v-past-gap", 900_013, "boundary"],
      ["v-forward", 14, "forward"],
    ].map(([id, time, pageURL]) => edgeVisit(id, time, { pageURL })),
    ...[
      ["m-from-page", 1_000_000, "chat", "page"],
      ["m-first", 100_000, "chat"],
      ["m-past-gap", 1_900_001, "chat"],
      ["m-other-conv", 0, "other"],
    ].map(([id, anchorMs, convId, pageURL]) => ({
      id,
      anchorMs,
      convId,
      pageURL,
      source_type: "chat_message",
    })),
  ];
  const evidence = [
    ["tie", 11, "m-from-page"],
    ["tie", 9, "m-first", { source: "user-link" }],
    ["tie", 25, "m-from-page"],
    ["two-convs", 10, "m-from-page"],
    ["two-convs", 11, "m-other-conv", { convId: "other" }],
    [
      "excluded",
      13,
      "m-from-page",
      { source: "citation", direction: "forward" },
    ],
    ["excluded", 12, "m-from-page", { source: "history-result" }],
    ["excluded", 12, "m-from-page", { source: "chat-page" }],
    [
      "excluded",
      12,
      "m-from-page",
      { scope: "conversation", evidenceClass: "ledger_only" },
    ],
    ["excluded", 12, "m-unresolved"],
    [
      "boundary",
      12,
      "m-from-page",
      { source: "response-link", direction: "forward" },
    ],
    [
      "forward",
      14,
      "m-from-page",
      { source: "citation", direction: "forward" },
    ],
  ].map(([url, timestampMs, ownerMessageId, overrides]) => ({
    url,
    timestampMs,
    ownerMessageId,
    sourceMessageId: `source-${ownerMessageId}`,
    convId: "chat",
    source: "context-mention",
    scope: "message",
    evidenceClass: "strong",
    direction: "either",
    ...overrides,
  }));
  const edges = buildExperimentEdges(uses, evidence, {
    rules: {
      H1: { maxGapMs: 900_000 },
      H2: { maxGapMs: null },
      H3: { maxGapMs: 900_000 },
    },
  });
  Assert.deepEqual(edgeTuples(edges), [
    ["m-first", "m-from-page", "conversation"],
    ["v-page-latest", "m-from-page", "chat-page"],
    ["v-tie", "m-first", "chat-user-link"],
    ["v-forward", "m-from-page", "chat-citation"],
    ["v-at-gap", "m-from-page", "chat-response-link"],
  ]);
});

add_task(function test_h3w_ledger_edges() {
  const visits = [
    ["v-at-gap", 2_100_000, "at-gap"],
    ["v-before-nearest", 1_300_000, "before-nearest"],
    ["v-past-gap", 2_100_001, "past-gap"],
    ["v-h3-wins", 1_050_000, "h3-wins"],
    ["v-h3-two-convs", 1_050_000, "h3-two-convs"],
    ["v-ledger-two-convs", 1_050_000, "ledger-two-convs"],
    ["v-weak", 1_050_000, "weak"],
  ];
  const uses = [
    ...visits.map(([id, time, pageURL]) => edgeVisit(id, time, { pageURL })),
    ...[
      ["m-a", 1_000_000, "chat"],
      ["m-b", 1_500_000, "chat"],
      ["m-other", 1_000_000, "other"],
    ].map(([id, anchorMs, convId]) => ({
      id,
      anchorMs,
      convId,
      source_type: "chat_message",
    })),
  ];
  const message = (url, owner, convId = "chat") => ({
    url,
    timestampMs: 1_000_000,
    ownerMessageId: owner,
    sourceMessageId: owner,
    convId,
    source: "context-mention",
    scope: "message",
    evidenceClass: "strong",
    direction: "either",
  });
  const ledger = (
    url,
    source,
    convId = "chat",
    evidenceClass = "ledger_only"
  ) => ({
    url,
    timestampMs: null,
    ownerMessageId: null,
    sourceMessageId: null,
    convId,
    source,
    scope: "conversation",
    evidenceClass,
    direction: "either",
  });
  const evidence = [
    ledger("at-gap", "seen-url"),
    ledger("before-nearest", "search-result-url"),
    ledger("past-gap", "seen-url"),
    message("h3-wins", "m-a"),
    ledger("h3-wins", "seen-url"),
    message("h3-two-convs", "m-a"),
    message("h3-two-convs", "m-other", "other"),
    ledger("h3-two-convs", "seen-url"),
    ledger("ledger-two-convs", "seen-url"),
    ledger("ledger-two-convs", "seen-url", "other"),
    ledger("weak", "seen-url", "chat", "weak"),
  ];
  const h3 = { H3: { maxGapMs: 900_000 } };
  Assert.deepEqual(
    edgeTuples(buildExperimentEdges(uses, evidence, { rules: h3 })),
    [["v-h3-wins", "m-a", "chat-context-mention"]]
  );
  const edges = buildExperimentEdges(uses, evidence, {
    rules: { ...h3, H3w: { maxGapMs: 600_000 } },
  });
  Assert.deepEqual(edgeTuples(edges), [
    ["v-h3-wins", "m-a", "chat-context-mention"],
    ["v-before-nearest", "m-b", "chat-search-result-url"],
    ["v-at-gap", "m-b", "chat-seen-url"],
  ]);
});

add_task(async function test_lineage_context_ancestors() {
  const base = "https://bridge.example/";
  const fixture = [
    ["ancestor", -60_000],
    ["left", 60_000],
    ["right", 120_000],
  ];
  await PlacesTestUtils.addVisits(
    fixture.map(([page, offset]) => ({
      url: base + page,
      visitDate: new Date(cutoff + offset),
    }))
  );
  await PlacesUtils.withConnectionWrapper("seed-ancestor-bridge", db =>
    db.execute(
      `UPDATE moz_historyvisits SET from_visit = (
         SELECT v.id FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
         WHERE p.url = :ancestor)
       WHERE place_id IN (SELECT id FROM moz_places WHERE url IN (:left, :right))`,
      {
        ancestor: base + "ancestor",
        left: base + "left",
        right: base + "right",
      }
    )
  );
  const options = { variant: "V2", cutoffMs: cutoff, endMs: end };
  const bridged = await evaluateActivityGrouping({ ...options, config: {} });
  const split = await evaluateActivityGrouping({
    ...options,
    config: { lineageContextAncestors: false },
  });
  Assert.equal(bridged.settings.config.lineageContextAncestors, true);
  Assert.deepEqual(bridged.settings.rules.N1, { maxGapMs: 900_000 });
  Assert.equal(split.settings.config.lineageContextAncestors, false);
  Assert.deepEqual(split.settings.rules.N1, {
    maxGapMs: 900_000,
    contextAncestors: false,
  });
  Assert.equal(bridged.diagnostics.edgesByReason.navigation, 2);
  Assert.ok(!split.diagnostics.edgesByReason.navigation);
  Assert.equal(bridged.actions.length, 1);
  Assert.equal(split.actions.length, 2);
  const visitIds = result =>
    result.sourceRecords.places_visit.map(({ id }) => id).sort();
  Assert.equal(visitIds(bridged).length, 2);
  Assert.deepEqual(visitIds(split), visitIds(bridged));
  Assert.deepEqual(
    split.diagnostics.exclusions,
    bridged.diagnostics.exclusions
  );
  Assert.deepEqual(
    bridged.diagnostics.exclusions.map(({ reason }) => reason),
    ["context"]
  );

  const invalid = [
    ...["V1", "V3", "V4", "V6"].map(variant => [variant, false]),
    ["V2", "false"],
    ["V2", 0],
  ];
  for (const [variant, value] of invalid) {
    await Assert.rejects(
      evaluateActivityGrouping({
        ...options,
        variant,
        config: { lineageContextAncestors: value },
      }),
      /Invalid activity grouping setting: lineageContextAncestors/,
      `${variant} rejects ${JSON.stringify(value)}`
    );
  }
  await PlacesUtils.history.clear();
});

add_task(async function test_runner_config() {
  const options = { variant: "V1", cutoffMs: cutoff, endMs: end };
  const invalid = [
    ["unknown", 1],
    ["windowMs", 0],
    ["attachmentRatio", 0.5],
    ["navEdgeMaxGapMs", 100],
  ];
  for (const [key, value] of invalid) {
    await Assert.rejects(
      evaluateActivityGrouping({ ...options, config: { [key]: value } }),
      new RegExp(`Invalid activity grouping setting: ${key}`)
    );
  }

  const legacy = await evaluateActivityGrouping(options);
  const configured = await evaluateActivityGrouping({ ...options, config: {} });
  const nav = await evaluateActivityGrouping({
    ...options,
    variant: "V2",
    config: { navEdgeMaxGapMs: 100 },
  });
  Assert.deepEqual(configured.actions, legacy.actions);
  for (const key of [
    "windowMs",
    "parentLookbackMs",
    "attachmentBeforeMs",
    "attachmentAfterMs",
    "attachmentMarginMs",
    "attachmentRatio",
    "chatTextMaxLength",
  ]) {
    Assert.equal(configured.settings.config[key], nav.settings.config[key]);
  }
  Assert.equal(nav.settings.config.navEdgeMaxGapMs, 100);
  Assert.equal(nav.settings.rules.H1.maxGapMs, 900_000);
  Assert.equal(nav.settings.rules.H2.maxGapMs, null);
  Assert.equal(nav.settings.rules.H3.maxGapMs, 900_000);
  const url = "https://gap.example/";
  for (const offset of [99, 100, 101]) {
    const uses = [
      edgeVisit("parent", 0, { pageURL: url }),
      edgeVisit("child", offset, { parentVisitId: "parent" }),
      edgeVisit("repeat", offset, { pageURL: url }),
      edgeVisit("referrer-child", offset),
      edgeInteraction("referrer-interaction", offset, {
        attachedVisitId: "referrer-child",
        referrerPlaceId: "parent",
      }),
    ];
    const edges = buildExperimentEdges(uses, [], nav.settings);
    for (const reason of [
      "navigation",
      "interaction-referrer",
      "same-resource",
    ]) {
      Assert.equal(
        edges.some(edge => edge.reason === reason),
        offset <= 100
      );
    }
    const c1 = { rules: { ...nav.settings.rules, C1: { maxGapMs: null } } };
    Assert.ok(
      buildExperimentEdges(uses, [], c1).some(
        edge => edge.reason === "url-identity"
      )
    );
  }
});

add_task(async function test_h3w_settings() {
  const options = { variant: "V2", cutoffMs: cutoff, endMs: end };
  const v2Rules = ["N1", "N2", "N3", "H1", "H2", "H3"];
  const invalid = [
    ["V2", { enabledRules: ["N1", "H3w"] }, "enabledRules"],
    ["V2", { enabledRules: [...v2Rules, "H3w", "H3w"] }, "enabledRules"],
    ["V2", { h3wMaxGapMs: -1 }, "h3wMaxGapMs"],
  ];
  for (const variant of ["V1", "V3", "V4", "V6"]) {
    invalid.push(
      [variant, { enabledRules: ["H3", "H3w"] }, "enabledRules"],
      [variant, { h3wMaxGapMs: 900_000 }, "h3wMaxGapMs"]
    );
  }
  for (const [variant, config, key] of invalid) {
    await Assert.rejects(
      evaluateActivityGrouping({ ...options, variant, config }),
      new RegExp(`Invalid activity grouping setting: ${key}`),
      `${variant} rejects ${JSON.stringify(config)}`
    );
  }

  const primary = await evaluateActivityGrouping({ ...options, config: {} });
  Assert.equal(primary.settings.config.h3wMaxGapMs, 900_000);
  Assert.deepEqual(primary.settings.config.enabledRules, v2Rules);
  Assert.ok(!primary.settings.rules.H3w);
  const h3w = await evaluateActivityGrouping({
    ...options,
    config: { enabledRules: [...v2Rules, "H3w"], h3wMaxGapMs: 60_000 },
  });
  Assert.deepEqual(h3w.settings.rules.H3w, { maxGapMs: 60_000 });
  Assert.deepEqual(h3w.settings.rules.H3, primary.settings.rules.H3);
});
