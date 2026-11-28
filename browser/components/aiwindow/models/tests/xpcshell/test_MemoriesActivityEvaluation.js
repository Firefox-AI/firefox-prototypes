/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {
  evaluateActivityGrouping,
  finalizeExperimentGroup,
  readActivityEvaluationRecords,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesActivityEvaluation.sys.mjs"
);
const { buildSessions } = ChromeUtils.importESModule(
  "moz-src:///browser/components/aiwindow/models/memories/MemoriesSessions.sys.mjs"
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

add_task(async function test_v1_redirect_exclusion_and_join() {
  const base = "https://redirect.example/";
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
