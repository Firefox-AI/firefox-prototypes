/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { evaluateActivityGrouping, readActivityEvaluationRecords } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/aiwindow/models/memories/MemoriesActivityEvaluation.sys.mjs"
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
        content: { type: "text", body: "Recorded message" },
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

  const { visits, interactions, userMessages } =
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
  Assert.deepEqual(userMessages, [
    { id: "activity-message-1", convId: conversation.id, anchorMs: cutoff },
  ]);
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

add_task(async function test_v1_temporal_edges() {
  const options = { variant: "V1", cutoffMs: cutoff, endMs: end };
  const empty = await evaluateActivityGrouping(options);
  Assert.deepEqual(empty, {
    settings: { ...options, gapMs: 300_000 },
    actions: [],
    sourceRecords: {
      places_visit: [],
      places_interaction: [],
      chat_message: [],
    },
  });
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
});
