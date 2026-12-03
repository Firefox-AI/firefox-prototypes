/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import {
  MODEL_FEATURES,
  makeJSONSchemaBlob,
  parseAndExtractJSON,
  parseVersion,
} from "moz-src:///browser/components/aiwindow/models/Utils.sys.mjs";
import { MESSAGE_ROLE } from "moz-src:///browser/components/aiwindow/ui/modules/AIWindowConstants.sys.mjs";
import { SEARCH_ENGINE_DOMAINS } from "./MemoriesConstants.sys.mjs";
import {
  buildSessions,
  groupUses,
  prepareUses,
  useKey,
} from "./MemoriesSessions.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  isAllowedURLProtocol:
    "moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs",
  getMarkdownLinks:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
  sanitizeUntrustedContent:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
  JsonSchema: "resource://gre/modules/JsonSchema.sys.mjs",
  embeddingsGeneratorFactory:
    "chrome://global/content/ml/EmbeddingsGenerator.sys.mjs",
  cosSim: "chrome://global/content/ml/NLPUtils.sys.mjs",
  AuthProvider:
    "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs",
  buildConversation:
    "moz-src:///browser/components/aiwindow/models/PromptLoader.sys.mjs",
  loadPrompt:
    "moz-src:///browser/components/aiwindow/models/PromptLoader.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const MICROS_PER_MS = 1000;
const NAV_EDGE_MAX_GAP_MS = 900_000;
const DEFAULT_PREPARATION = {
  windowMs: 4 * 60 * 60 * 1000,
  parentLookbackMs: 900_000,
  attachmentBeforeMs: 5_000,
  attachmentAfterMs: 1_000,
  attachmentMarginMs: 1_000,
  attachmentRatio: 2,
  chatTextMaxLength: 1_000,
};
const DEFAULT_EMBEDDING_MIN_COSINE = 0.65;
const EMBEDDING_BATCH_SIZE = 32;
const DEFAULT_INFERENCE_TIMEOUT_MS = 60_000;
const SEMANTIC_EDGE_RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["edges"],
  properties: {
    edges: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["from", "to"],
        properties: { from: { type: "string" }, to: { type: "string" } },
      },
    },
  },
};
const V2_RULES = {
  N1: { maxGapMs: NAV_EDGE_MAX_GAP_MS },
  N2: { maxGapMs: NAV_EDGE_MAX_GAP_MS },
  N3: { maxGapMs: NAV_EDGE_MAX_GAP_MS },
  H1: { maxGapMs: 900_000 },
  H2: { maxGapMs: null },
  H3: { maxGapMs: 900_000 },
};
const C1 = { maxGapMs: null };
const H3W_MAX_GAP_MS = 900_000;
// Optional rules that a run can enable, keyed to the preset rule each requires.
const OPTIONAL_RULES = { H3w: "H3" };
const EXPERIMENT_PRESETS = new Map([
  ["V1", { gapMs: 300_000 }],
  ["V2", { rules: V2_RULES }],
  ["V3", { rules: { C1, C3b: {} } }],
  ["V4", { rules: { O1: {} } }],
  ["V5", { rules: { ...V2_RULES, C1, C3b: {} } }],
  ["V6", { rules: { C1, C3a: {} } }],
  ["V7", { rules: { ...V2_RULES, C1, C3a: {} } }],
]);
const SEMANTIC_RULES = ["C3a", "C3b", "O1"];
const H3_SOURCES = new Set([
  "context-mention",
  "user-link",
  "citation",
  "response-link",
]);
const SEARCH_QUERY_PARAMETERS = new Map([
  ["search.yahoo.com", "p"],
  ["startpage.com", "query"],
  ["www.startpage.com", "query"],
]);

const SELECT_VISITS = `
  SELECT CAST(v.id AS TEXT) AS id, CAST(v.place_id AS TEXT) AS place_id,
  CAST(NULLIF(v.from_visit, 0) AS TEXT) AS parent_visit_id,
  p.url, p.title, p.description, v.visit_date, v.visit_type,
  EXISTS (
    SELECT 1 FROM moz_historyvisits alternative
    WHERE alternative.place_id = parent.place_id AND alternative.id != parent.id
      AND alternative.id != v.id
      AND alternative.visit_date >= v.visit_date - :lookbackUs
      AND alternative.visit_date < v.visit_date
  ) AS parent_ambiguous
  FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
  LEFT JOIN moz_historyvisits parent ON parent.id = v.from_visit
`;

/**
 * @param {object} row A Places visit result.
 * @param {boolean} contextOnly Whether the visit predates the window.
 * @returns {object} The visit with its recorded lineage.
 */
function readVisit(row, contextOnly) {
  const visitType = row.getResultByName("visit_type");
  return {
    id: row.getResultByName("id"),
    placeId: row.getResultByName("place_id"),
    parentVisitId: row.getResultByName("parent_visit_id"),
    url: row.getResultByName("url"),
    title: row.getResultByName("title"),
    description: row.getResultByName("description"),
    anchorMs: Math.floor(row.getResultByName("visit_date") / MICROS_PER_MS),
    visitType,
    download: visitType === Ci.nsINavHistoryService.TRANSITION_DOWNLOAD,
    contextOnly,
    parentAmbiguous: Boolean(row.getResultByName("parent_ambiguous")),
    redirectSource: false,
  };
}

/**
 * @param {object} record A browsing record with an eligible URL.
 * @returns {object} The record with fields for URL and content comparisons.
 */
function prepareBrowsingEvidence(record) {
  const pageURL = normalizeURL(record.url);
  const { hostname, pathname, searchParams } = new URL(pageURL);
  let searchQuery = "";
  if (SEARCH_ENGINE_DOMAINS.has(hostname)) {
    const param = SEARCH_QUERY_PARAMETERS.get(hostname) ?? "q";
    searchQuery = searchParams.get(param)?.trim() ?? "";
  }
  return {
    ...record,
    pageURL,
    searchQuery,
    displayTitle: record.title?.trim() || searchQuery || hostname + pathname,
  };
}

/**
 * @param {object} db The Places connection.
 * @param {number} cutoff Inclusive start in epoch microseconds.
 * @param {number} end Exclusive end in epoch microseconds.
 * @param {number} lookbackUs Parent ambiguity horizon in microseconds.
 * @returns {Promise<object>} Eligible in-window visits and the unsupported count.
 */
async function readWindowVisits(db, cutoff, end, lookbackUs) {
  const rows = await db.executeCached(
    `${SELECT_VISITS}
     WHERE v.visit_date >= :cutoff AND v.visit_date < :end
     ORDER BY v.visit_date, v.id`,
    { cutoff, end, lookbackUs }
  );
  const visits = rows
    .map(row => readVisit(row, false))
    .filter(({ url }) => lazy.isAllowedURLProtocol(url))
    .map(prepareBrowsingEvidence);
  return { visits, unsupportedURL: rows.length - visits.length };
}

/**
 * Follow recorded parents back from the window and append eligible pre-cutoff
 * ancestors to `visits` as context-only visits.
 *
 * @param {object} db The Places connection.
 * @param {object[]} visits In-window visits, extended in place.
 * @param {number} cutoff Inclusive window start in epoch microseconds.
 * @param {number} lookbackUs Parent ambiguity horizon in microseconds.
 */
async function addContextAncestors(db, visits, cutoff, lookbackUs) {
  const seen = new Set(visits.map(visit => visit.id));
  const pending = [...visits];
  while (pending.length) {
    const { parentVisitId } = pending.shift();
    if (!parentVisitId || seen.has(parentVisitId)) {
      continue;
    }
    seen.add(parentVisitId);
    const [row] = await db.executeCached(
      `${SELECT_VISITS} WHERE v.id = :id AND v.visit_date < :cutoff`,
      { id: parentVisitId, cutoff, lookbackUs }
    );
    if (row && lazy.isAllowedURLProtocol(row.getResultByName("url"))) {
      const ancestor = prepareBrowsingEvidence(readVisit(row, true));
      visits.push(ancestor);
      pending.push(ancestor);
    }
  }
}

/**
 * Mark the recorded parents of redirect visits as redirect sources.
 *
 * @param {object[]} visits In-window visits and their context ancestors.
 * @returns {number} Visits whose recorded parent is not among `visits`.
 */
function markRedirectSources(visits) {
  const visitsById = new Map(visits.map(visit => [visit.id, visit]));
  let missingNavigationParents = 0;
  for (const { parentVisitId, visitType } of visits) {
    if (!parentVisitId) {
      continue;
    }
    const parent = visitsById.get(parentVisitId);
    if (!parent) {
      missingNavigationParents++;
    } else if (
      visitType === Ci.nsINavHistoryService.TRANSITION_REDIRECT_PERMANENT ||
      visitType === Ci.nsINavHistoryService.TRANSITION_REDIRECT_TEMPORARY
    ) {
      parent.redirectSource = true;
    }
  }
  return missingNavigationParents;
}

/**
 * Read interactions overlapping the window and drop exact twins of pre-cutoff
 * visits.
 *
 * @param {object} db The Places connection.
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @returns {Promise<object>} Eligible interactions and skip counts.
 */
async function readInteractions(db, cutoffMs, endMs) {
  const rows = await db.executeCached(
    `SELECT CAST(m.id AS TEXT) AS id, CAST(m.place_id AS TEXT) AS place_id,
            CAST(m.referrer_place_id AS TEXT) AS referrer_place_id,
            p.url, p.title, p.description, m.created_at, m.updated_at,
            m.total_view_time,
            EXISTS (
              SELECT 1 FROM moz_historyvisits v
              WHERE m.created_at < :cutoffMs AND v.place_id = m.place_id
                AND v.visit_date >= m.created_at * 1000
                AND v.visit_date < (m.created_at + 1) * 1000
            ) AS context_twin
     FROM moz_places_metadata m JOIN moz_places p ON p.id = m.place_id
     WHERE m.created_at < :endMs AND m.updated_at >= :cutoffMs
     ORDER BY m.created_at, m.id`,
    { cutoffMs, endMs }
  );
  const withoutContextTwins = rows.filter(
    row => !row.getResultByName("context_twin")
  );
  const interactions = withoutContextTwins
    .map(row => ({
      id: row.getResultByName("id"),
      placeId: row.getResultByName("place_id"),
      referrerPlaceId: row.getResultByName("referrer_place_id"),
      url: row.getResultByName("url"),
      title: row.getResultByName("title"),
      description: row.getResultByName("description"),
      createdAt: row.getResultByName("created_at"),
      updatedAt: row.getResultByName("updated_at"),
      activeMs: row.getResultByName("total_view_time"),
    }))
    .filter(({ url }) => lazy.isAllowedURLProtocol(url))
    .map(prepareBrowsingEvidence);
  return {
    interactions,
    contextTwin: rows.length - withoutContextTwins.length,
    unsupportedURL: withoutContextTwins.length - interactions.length,
  };
}

/**
 * Read Places records for the window with their pre-cutoff navigation context.
 *
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @param {number} parentLookbackMs Parent ambiguity horizon in milliseconds.
 * @returns {Promise<object>} Eligible visits, interactions, and diagnostics.
 */
async function readPlacesActivity(cutoffMs, endMs, parentLookbackMs) {
  const lookbackUs = parentLookbackMs * MICROS_PER_MS;
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const cutoff = cutoffMs * MICROS_PER_MS;
  const windowVisits = await readWindowVisits(
    db,
    cutoff,
    endMs * MICROS_PER_MS,
    lookbackUs
  );
  const { visits } = windowVisits;
  await addContextAncestors(db, visits, cutoff, lookbackUs);
  const missingNavigationParents = markRedirectSources(visits);
  const { interactions, contextTwin, unsupportedURL } = await readInteractions(
    db,
    cutoffMs,
    endMs
  );
  return {
    visits,
    interactions,
    skippedByReason: {
      unsupportedURL: windowVisits.unsupportedURL + unsupportedURL,
      contextTwin,
    },
    diagnostics: {
      missingNavigationParents,
      parentAmbiguous: visits.filter(visit => visit.parentAmbiguous).length,
      redirectVisits: visits.filter(visit => visit.redirectSource).length,
    },
  };
}

/**
 * Resolve at most one interaction per visit. Unattached interactions retain
 * their resume anchors and every interaction retains its original creation time.
 *
 * @param {object[]} visits In-window visits.
 * @param {object[]} interactions Interactions overlapping the window.
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @param {object} preparation Interaction attachment settings.
 * @param {number} preparation.attachmentBeforeMs Maximum early visit offset.
 * @param {number} preparation.attachmentAfterMs Maximum late visit offset.
 * @param {number} preparation.attachmentMarginMs Minimum distance difference.
 * @param {number} preparation.attachmentRatio Minimum distance ratio.
 * @returns {object} Selected interactions with grouping anchors and owners,
 *   the count skipped for resuming outside the window, and diagnostics.
 */
function anchorInteractions(
  visits,
  interactions,
  cutoffMs,
  endMs,
  { attachmentBeforeMs, attachmentAfterMs, attachmentMarginMs, attachmentRatio }
) {
  const visitsByPlace = new Map();
  for (const visit of visits) {
    if (visit.contextOnly) {
      continue;
    }
    if (!visitsByPlace.has(visit.placeId)) {
      visitsByPlace.set(visit.placeId, []);
    }
    visitsByPlace.get(visit.placeId).push(visit);
  }

  const bestByVisit = new Map();
  let ambiguousInteractions = 0;
  let secondAggregateOnVisit = 0;
  for (const interaction of interactions) {
    const candidates = [];
    for (const visit of visitsByPlace.get(interaction.placeId) ?? []) {
      const offset = visit.anchorMs - interaction.createdAt;
      if (offset >= -attachmentBeforeMs && offset <= attachmentAfterMs) {
        candidates.push({ visit, distance: Math.abs(offset) });
      }
    }
    candidates.sort((a, b) => a.distance - b.distance);
    const [nearest, next] = candidates;
    if (!nearest) {
      continue;
    }
    if (
      next &&
      (next.distance - nearest.distance < attachmentMarginMs ||
        next.distance < attachmentRatio * nearest.distance)
    ) {
      ambiguousInteractions++;
      continue;
    }
    const { visit, distance } = nearest;
    const previous = bestByVisit.get(visit.id);
    if (previous) {
      secondAggregateOnVisit++;
    }
    if (
      !previous ||
      distance < previous.distance ||
      (distance === previous.distance && interaction.id < previous.id)
    ) {
      bestByVisit.set(visit.id, {
        id: interaction.id,
        distance,
        visit,
      });
    }
  }

  const attachedVisits = new Map(
    Array.from(bestByVisit.values(), ({ id, visit }) => [id, visit])
  );
  const selected = [];
  let createdBeforeWindowCount = 0;
  let unmatchedInteractions = 0;
  let resumeOutsideWindow = 0;
  for (const interaction of interactions) {
    const { id, createdAt, updatedAt } = interaction;
    const visit = attachedVisits.get(id);
    const createdBeforeWindow = createdAt < cutoffMs;
    if (createdBeforeWindow) {
      createdBeforeWindowCount++;
    }
    const anchorMs =
      visit?.anchorMs ?? (createdBeforeWindow ? updatedAt : createdAt);
    if (anchorMs >= endMs) {
      resumeOutsideWindow++;
      continue;
    }
    if (!visit) {
      unmatchedInteractions++;
    }
    selected.push({
      ...interaction,
      anchorMs,
      attachedVisitId: visit?.id ?? null,
      createdBeforeWindow,
    });
  }
  return {
    selected,
    resumeOutsideWindow,
    diagnostics: {
      ambiguousInteractions,
      secondAggregateOnVisit,
      createdBeforeWindow: createdBeforeWindowCount,
      matchedInteractions: attachedVisits.size,
      unmatchedInteractions,
    },
  };
}

/**
 * @param {?string} url A stored URL or a link from message text.
 * @returns {?string} The HTTP(S) URL without its fragment.
 */
function normalizeURL(url) {
  if (!url || !lazy.isAllowedURLProtocol(url)) {
    return null;
  }
  const page = new URL(url);
  page.hash = "";
  return page.href;
}

/**
 * @param {object} message The assistant message supplying evidence.
 * @param {Map<string, object>} byId Active evidence records by message ID.
 * @param {Map<number, object[]>} usersByTurn User messages by stored turn.
 * @returns {?object} The owning user, if the stored evidence identifies one.
 */
function findAssistantOwner(message, byId, usersByTurn) {
  let child = message;
  let parent = byId.get(child.parentMessageId);
  while (parent && parent.ordinal < child.ordinal) {
    if (message.turnIndex != null && parent.turnIndex !== message.turnIndex) {
      return null;
    }
    if (parent.role === MESSAGE_ROLE.USER) {
      return parent;
    }
    child = parent;
    parent = byId.get(child.parentMessageId);
  }
  const candidates =
    message.turnIndex == null
      ? []
      : (usersByTurn
          .get(message.turnIndex)
          ?.filter(user => user.ordinal < message.ordinal) ?? []);
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * @param {object} chat Stored messages and ledgers for eligible conversations.
 * @param {number} cutoffMs First eligible user anchor.
 * @param {number} chatTextMaxLength Maximum length of retained user text.
 * @returns {object} User uses, classified chat evidence, and evidence counts.
 */
function prepareChatActivity(chat, cutoffMs, chatTextMaxLength) {
  const { messages, ledgers } = chat;
  const userMessages = [];
  const chatEvidence = [];
  const messagesByConversation = Map.groupBy(
    messages,
    message => message.convId
  );
  for (const [convId, conversation] of messagesByConversation) {
    const byId = new Map(conversation.map(message => [message.id, message]));
    const usersByTurn = Map.groupBy(
      conversation.filter(message => message.role === MESSAGE_ROLE.USER),
      message => message.turnIndex
    );
    const urlsInMessages = new Set();
    for (const message of conversation) {
      const { id, anchorMs, role, content, citations, historyResults } =
        message;
      const isUser = role === MESSAGE_ROLE.USER;
      const pageURL = normalizeURL(message.pageURL);
      const body = typeof content?.body === "string" ? content.body : "";
      const owner = isUser
        ? message
        : findAssistantOwner(message, byId, usersByTurn);
      const ownerMessageId = owner?.anchorMs >= cutoffMs ? owner.id : null;
      const links = lazy.getMarkdownLinks(body);
      const mentions =
        isUser && Array.isArray(content?.contextMentions)
          ? content.contextMentions
              .filter(mention => !mention.historyDeleted)
              .map(mention => mention.url)
          : [];

      if (isUser && ownerMessageId) {
        userMessages.push({
          id,
          convId,
          anchorMs,
          pageURL,
          text: body.slice(0, chatTextMaxLength),
        });
      }

      const sources = isUser
        ? [
            { source: "context-mention", urls: mentions, direction: "either" },
            { source: "user-link", urls: [...links], direction: "either" },
            { source: "chat-page", urls: [pageURL], direction: "backward" },
          ]
        : [{ source: "response-link", urls: [...links], direction: "forward" }];
      sources.push(
        {
          source: "citation",
          urls: citations.map(record => record.url),
          direction: "forward",
        },
        {
          source: "history-result",
          urls: historyResults.map(record => record.url),
          direction: null,
        }
      );
      for (const { source, urls, direction } of sources) {
        for (const url of new Set(urls.map(normalizeURL).filter(Boolean))) {
          urlsInMessages.add(url);
          if (anchorMs < cutoffMs) {
            continue;
          }
          let evidenceClass;
          if (source === "history-result") {
            evidenceClass = "ineligible";
          } else if (ownerMessageId) {
            evidenceClass = "strong";
          } else {
            evidenceClass = "unresolved_owner";
          }
          chatEvidence.push({
            url,
            source,
            scope: "message",
            timestampMs: anchorMs,
            convId,
            sourceMessageId: id,
            ownerMessageId,
            direction,
            evidenceClass,
          });
        }
      }
    }

    const { seenUrls = [], serpUrls = [] } = ledgers.get(convId) ?? {};
    for (const [source, urls] of [
      ["seen-url", seenUrls],
      ["search-result-url", serpUrls],
    ]) {
      for (const url of new Set(urls.map(normalizeURL).filter(Boolean))) {
        chatEvidence.push({
          url,
          source,
          scope: "conversation",
          timestampMs: null,
          convId,
          sourceMessageId: null,
          ownerMessageId: null,
          direction: "either",
          evidenceClass: urlsInMessages.has(url) ? "weak" : "ledger_only",
        });
      }
    }
  }
  const bySource = {};
  const byClass = {};
  for (const { source, evidenceClass } of chatEvidence) {
    bySource[source] = (bySource[source] ?? 0) + 1;
    byClass[evidenceClass] = (byClass[evidenceClass] ?? 0) + 1;
  }
  userMessages.sort(
    (a, b) => a.anchorMs - b.anchorMs || (a.id < b.id ? -1 : 1)
  );
  return { userMessages, chatEvidence, counts: { bySource, byClass } };
}

/**
 * Read and prepare records from the evaluation window.
 *
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @param {object} [preparation] Resolved activity preparation settings.
 * @returns {Promise<object>} Records with V1 anchors and original store keys.
 */
export async function readActivityEvaluationRecords(
  cutoffMs,
  endMs,
  preparation = DEFAULT_PREPARATION
) {
  if (
    !Number.isSafeInteger(cutoffMs * MICROS_PER_MS) ||
    !Number.isSafeInteger(endMs * MICROS_PER_MS) ||
    !Number.isSafeInteger(cutoffMs) ||
    !Number.isSafeInteger(endMs) ||
    endMs - cutoffMs !== preparation.windowMs
  ) {
    throw new TypeError(
      "Expected an evaluation window matching windowMs in epoch milliseconds"
    );
  }
  const [places, chat] = await Promise.all([
    readPlacesActivity(cutoffMs, endMs, preparation.parentLookbackMs),
    lazy.ChatStore.getActivityMessages(cutoffMs, endMs),
  ]);
  const anchored = anchorInteractions(
    places.visits,
    places.interactions,
    cutoffMs,
    endMs,
    preparation
  );
  const prepared = prepareChatActivity(
    chat,
    cutoffMs,
    preparation.chatTextMaxLength
  );
  const skippedByReason = {
    ...places.skippedByReason,
    resumeOutsideWindow: anchored.resumeOutsideWindow,
  };
  return {
    visits: places.visits,
    interactions: anchored.selected,
    userMessages: prepared.userMessages,
    chatEvidence: prepared.chatEvidence,
    diagnostics: {
      ...places.diagnostics,
      ...anchored.diagnostics,
      chatEvidence: prepared.counts,
      skippedByReason,
      skippedRecords: Object.values(skippedByReason).reduce(
        (sum, count) => sum + count,
        0
      ),
    },
  };
}

/**
 * @param {import("./MemoriesSessions.sys.mjs").Use[]} members A grouped set of uses.
 * @returns {object} Retained uses with attributed time and annotated removals.
 */
export function finalizeExperimentGroup(members) {
  const redirectSources = new Set(
    members.filter(use => use.redirectSource).map(use => use.id)
  );
  const retained = [];
  const removed = [];
  for (const ref of members) {
    if (ref.contextOnly) {
      removed.push({ ref, reason: "context" });
    } else if (ref.redirectSource) {
      removed.push({ ref, reason: "redirect-source" });
    } else if (redirectSources.has(ref.attachedVisitId)) {
      removed.push({ ref, reason: "redirect-interaction" });
    } else {
      retained.push({ ref, activeTimeMs: ref.activeMs ?? 0 });
    }
  }
  return { retained, removed };
}

/**
 * @param {object} ref A prepared use.
 * @returns {object} The original metadata used by the D2 join.
 */
function joinRecord(ref) {
  const { id, url, anchorMs, createdAt, convId, source_type } = ref;
  if (source_type === "chat_message") {
    return { id, convId, timestampMs: anchorMs };
  }
  return { id, url, timestampMs: createdAt ?? anchorMs };
}

/**
 * @param {string} a First string.
 * @param {string} b Second string.
 * @returns {number} Locale-independent UTF-16 code unit order.
 */
function compareCodeUnits(a, b) {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

/**
 * @param {object} a Prepared use.
 * @param {object} b Prepared use.
 * @returns {number} Chronological order with a stable typed-key tie break.
 */
function compareUses(a, b) {
  return (
    a.anchorMs - b.anchorMs ||
    compareCodeUnits(a.source_type, b.source_type) ||
    compareCodeUnits(a.id, b.id)
  );
}

/**
 * @param {object} use Prepared browsing use.
 * @param {object[]} pageEvidence Eligible evidence for the use's page.
 * @param {number} gapMs Maximum distance between the use and the evidence.
 * @returns {object[]} Evidence within the gap whose direction allows the offset.
 */
function qualifyingEvidence(use, pageEvidence, gapMs) {
  return pageEvidence.filter(evidence => {
    const offset = use.anchorMs - evidence.timestampMs;
    return (
      Math.abs(offset) <= gapMs &&
      (evidence.direction === "either" ||
        (evidence.direction === "forward" && offset >= 0))
    );
  });
}

/**
 * Pick the chat message evidence that links a browsing use to a conversation.
 * A link is made only when all qualifying evidence comes from one
 * conversation; then the nearest evidence wins, with ties broken by earlier
 * timestamp, source, source message, and owner message.
 *
 * @param {object} use Prepared browsing use.
 * @param {object[]} pageEvidence Eligible evidence for the use's page.
 * @param {number} gapMs Maximum distance between the use and the evidence.
 * @returns {?object} The chosen evidence, or null if there is no unique link.
 */
function nearestEvidence(use, pageEvidence, gapMs) {
  const candidates = qualifyingEvidence(use, pageEvidence, gapMs);
  if (new Set(candidates.map(evidence => evidence.convId)).size !== 1) {
    return null;
  }
  const distance = evidence => Math.abs(use.anchorMs - evidence.timestampMs);
  return candidates.reduce((best, evidence) =>
    (distance(evidence) - distance(best) ||
      evidence.timestampMs - best.timestampMs ||
      compareCodeUnits(evidence.source, best.source) ||
      compareCodeUnits(evidence.sourceMessageId, best.sourceMessageId) ||
      compareCodeUnits(evidence.ownerMessageId, best.ownerMessageId)) < 0
      ? evidence
      : best
  );
}

/**
 * @param {object[]} uses Prepared activity.
 * @param {object[]} chatEvidence Prepared message and ledger evidence.
 * @param {object} preset Effective structural settings.
 * @returns {object[]} Undirected edges with typed endpoints and reasons.
 */
export function buildExperimentEdges(uses, chatEvidence, preset) {
  return preset.rules
    ? buildRuleEdges(uses, chatEvidence, preset.rules)
    : buildTemporalEdges(uses, preset.gapMs);
}

/**
 * Link chronologically adjacent in-window uses that are within the gap.
 *
 * @param {object[]} uses Prepared activity.
 * @param {number} gapMs Maximum gap between adjacent uses.
 * @returns {object[]} Undirected edges with typed endpoints and reasons.
 */
function buildTemporalEdges(uses, gapMs) {
  const ordered = uses
    .filter(use => !use.contextOnly)
    .sort((a, b) => a.anchorMs - b.anchorMs);
  const edges = [];
  for (let i = 1; i < ordered.length; i++) {
    const from = ordered[i - 1];
    const to = ordered[i];
    if (to.anchorMs - from.anchorMs <= gapMs) {
      edges.push({
        from: { source_type: from.source_type, id: from.id },
        to: { source_type: to.source_type, id: to.id },
        reason: "temporal-adjacency",
      });
    }
  }
  return edges;
}

/**
 * @param {object[]} uses Prepared activity.
 * @param {object[]} chatEvidence Prepared message and ledger evidence.
 * @param {object} rules Enabled rules by ID. Each rule has `maxGapMs`, the
 *   maximum time between linked uses, or null for no limit.
 * @returns {object[]} Undirected edges with typed endpoints and reasons.
 */
function buildRuleEdges(uses, chatEvidence, rules) {
  const edges = [];
  const seen = new Set();
  function addEdge(from, to, reason) {
    const endpoints = [from, to].map(({ source_type, id }) => ({
      source_type,
      id,
    }));
    const [fromKey, toKey] = endpoints.map(ref => JSON.stringify(ref));
    const key = JSON.stringify([reason, ...[fromKey, toKey].sort()]);
    if (fromKey !== toKey && !seen.has(key)) {
      seen.add(key);
      edges.push({ from: endpoints[0], to: endpoints[1], reason });
    }
  }

  const inWindow = uses.filter(use => !use.contextOnly);
  const visits = uses.filter(use => use.source_type === "places_visit");
  const visitsById = new Map(visits.map(visit => [visit.id, visit]));
  const browse = inWindow
    .filter(use => use.source_type !== "chat_message" && !use.attachedVisitId)
    .sort(compareUses);
  const byPlace = Map.groupBy(browse, use => use.placeId);
  const byPage = Map.groupBy(browse, use => use.pageURL);

  if (rules.N1) {
    for (const visit of visits) {
      const parent = visitsById.get(visit.parentVisitId);
      if (
        parent &&
        (rules.N1.contextAncestors !== false || !parent.contextOnly) &&
        parent.anchorMs <= visit.anchorMs &&
        visit.anchorMs - parent.anchorMs <= rules.N1.maxGapMs
      ) {
        addEdge(parent, visit, "navigation");
      }
    }
  }

  for (const interaction of inWindow) {
    if (!interaction.attachedVisitId) {
      continue;
    }
    const visit = visitsById.get(interaction.attachedVisitId);
    addEdge(visit, interaction, "interaction-attachment");
    if (rules.N2 && !visit.parentVisitId && interaction.referrerPlaceId) {
      const candidates = (
        byPlace.get(interaction.referrerPlaceId) ?? []
      ).filter(
        use =>
          use.anchorMs < visit.anchorMs &&
          visit.anchorMs - use.anchorMs <= rules.N2.maxGapMs
      );
      if (candidates.length === 1) {
        addEdge(candidates[0], visit, "interaction-referrer");
      }
    }
  }

  if (rules.C1) {
    for (const pageUses of byPage.values()) {
      for (let i = 1; i < pageUses.length; i++) {
        addEdge(pageUses[i - 1], pageUses[i], "url-identity");
      }
    }
  }

  if (rules.N3) {
    // Link each use to the most recent use of the page with a strictly earlier
    // anchor. Uses that share an anchor link to the same earlier use, not to
    // each other.
    for (const pageUses of byPage.values()) {
      let mostRecentUse;
      let previousUse;
      for (const currentUse of pageUses) {
        if (previousUse && previousUse.anchorMs < currentUse.anchorMs) {
          mostRecentUse = previousUse;
        }
        if (
          mostRecentUse &&
          currentUse.anchorMs - mostRecentUse.anchorMs <= rules.N3.maxGapMs
        ) {
          addEdge(mostRecentUse, currentUse, "same-resource");
        }
        previousUse = currentUse;
      }
    }
  }

  const chats = inWindow
    .filter(use => use.source_type === "chat_message")
    .sort(compareUses);
  if (rules.H1) {
    for (const messages of Map.groupBy(chats, use => use.convId).values()) {
      for (let i = 1; i < messages.length; i++) {
        if (
          messages[i].anchorMs - messages[i - 1].anchorMs <=
          rules.H1.maxGapMs
        ) {
          addEdge(messages[i - 1], messages[i], "conversation");
        }
      }
    }
  }
  if (rules.H2) {
    for (const chat of chats) {
      const previous = byPage
        .get(chat.pageURL)
        ?.findLast(use => use.anchorMs < chat.anchorMs);
      if (
        previous &&
        (rules.H2.maxGapMs === null ||
          chat.anchorMs - previous.anchorMs <= rules.H2.maxGapMs)
      ) {
        addEdge(previous, chat, "chat-page");
      }
    }
  }
  if (rules.H3 && chats.length) {
    const chatById = new Map(chats.map(chat => [chat.id, chat]));
    const evidenceByPage = Map.groupBy(
      chatEvidence.filter(
        evidence =>
          evidence.scope === "message" &&
          evidence.evidenceClass === "strong" &&
          H3_SOURCES.has(evidence.source) &&
          chatById.get(evidence.ownerMessageId)?.convId === evidence.convId
      ),
      evidence => evidence.url
    );
    // H3w stamps each ledger-only URL at every in-window user message of its
    // conversation, because the ledger has no timestamps.
    const ledgerByPage = Map.groupBy(
      rules.H3w
        ? chatEvidence
            .filter(
              evidence =>
                evidence.scope === "conversation" &&
                evidence.evidenceClass === "ledger_only"
            )
            .flatMap(evidence =>
              chats
                .filter(chat => chat.convId === evidence.convId)
                .map(chat => ({
                  ...evidence,
                  timestampMs: chat.anchorMs,
                  sourceMessageId: chat.id,
                  ownerMessageId: chat.id,
                }))
            )
        : [],
      evidence => evidence.url
    );
    for (const use of browse) {
      const pageEvidence = evidenceByPage.get(use.pageURL) ?? [];
      let evidence = nearestEvidence(use, pageEvidence, rules.H3.maxGapMs);
      if (
        rules.H3w &&
        !qualifyingEvidence(use, pageEvidence, rules.H3.maxGapMs).length
      ) {
        evidence = nearestEvidence(
          use,
          ledgerByPage.get(use.pageURL) ?? [],
          rules.H3w.maxGapMs
        );
      }
      if (evidence) {
        addEdge(
          use,
          chatById.get(evidence.ownerMessageId),
          `chat-${evidence.source}`
        );
      }
    }
  }
  return edges;
}

/**
 * @param {object} use Prepared activity to present to the model.
 * @returns {object} Content fields only.
 */
function semanticEvidence(use) {
  const sanitize = lazy.sanitizeUntrustedContent;
  if (use.source_type === "chat_message") {
    return { text: sanitize(use.text, true) };
  }
  const { host, pathname } = new URL(use.pageURL);
  return {
    title: sanitize(use.displayTitle),
    searchQuery: sanitize(use.searchQuery),
    description: sanitize(use.description),
    hostAndPath: sanitize(host + pathname),
  };
}

/**
 * @param {object[]} uses Prepared activity, including linking context.
 * @param {object[][]} groups Structural groups.
 * @param {boolean} perUse Whether each use supplies its own model input.
 * @returns {object[]} Model input and its exact structural membership.
 */
function prepareSemanticGroups(uses, groups, perUse) {
  const byKey = new Map(uses.map(use => [useKey(use), use]));
  const entries = groups.flatMap(members => {
    const evidence = finalizeExperimentGroup(
      members.map(ref => byKey.get(useKey(ref)))
    ).retained.map(({ ref }) => ref);
    if (perUse) {
      return evidence.map(ref => ({
        members: [{ source_type: ref.source_type, id: ref.id }],
        evidence: [ref],
      }));
    }
    return [{ members, evidence }];
  });
  return entries.map((entry, index) => ({ ...entry, id: `g${index + 1}` }));
}

/**
 * Match C3a groups by contextual embedding cosine with an every-pair guard.
 *
 * @param {object[]} groups Structural groups and their retained evidence.
 * @param {number} minCosine Minimum cosine similarity.
 * @returns {Promise<object>} Accepted pairs and matching diagnostics.
 */
export async function matchContentGroups(groups, minCosine) {
  const result = {
    method: "contextual-embedding",
    embeddingMinCosine: minCosine,
    candidatePairCount: 0,
    edges: [],
  };
  const clean = text => lazy.sanitizeUntrustedContent(text, true).trim();
  const documents = groups
    .map(({ id, evidence }) => ({
      id,
      texts: evidence
        .map(use => {
          if (use.source_type === "chat_message") {
            return clean(use.text);
          }
          const query = clean(use.searchQuery);
          const title = clean(use.displayTitle);
          return query === title
            ? title
            : [query, title].filter(Boolean).join(". ");
        })
        .filter(Boolean),
    }))
    .filter(({ texts }) => texts.length);
  if (documents.length < 2) {
    return result;
  }

  const embedder = lazy.embeddingsGeneratorFactory.forGeneral();
  const textByIndex = [...new Set(documents.flatMap(({ texts }) => texts))];
  const vectors = new Map();
  for (let i = 0; i < textByIndex.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = textByIndex.slice(i, i + EMBEDDING_BATCH_SIZE);
    const response = await embedder.embedMany(batch);
    const output = response?.output ?? response;
    if (
      !Array.isArray(output) ||
      output.length !== batch.length ||
      output.some(
        vector =>
          (!Array.isArray(vector) && !ArrayBuffer.isView(vector)) ||
          vector.length !== embedder.embeddingSize ||
          !vector.every(Number.isFinite) ||
          !vector.some(value => value !== 0)
      )
    ) {
      throw new TypeError("Invalid activity embedding batch");
    }
    batch.forEach((text, index) => vectors.set(text, output[index]));
  }
  const { featureId, modelId, modelRevision, backend } = (
    await embedder.ensureEngine()
  ).pipelineOptions;
  result.embeddingModel = {
    featureId,
    ...(modelId && { modelId }),
    ...(modelRevision && { modelRevision }),
    backend,
    dimensions: embedder.embeddingSize,
  };

  // Pool each use separately so the embedder's token limit does not drop
  // later uses from long groups. Cosine is invariant to the mean's divisor.
  const centroids = documents.map(({ texts }) => {
    const sum = new Float64Array(embedder.embeddingSize);
    for (const text of texts) {
      const vector = vectors.get(text);
      for (let i = 0; i < sum.length; i++) {
        sum[i] += vector[i];
      }
    }
    return sum;
  });

  const matches = documents.map(() => new Set());
  const candidates = [];
  for (let left = 0; left < documents.length; left++) {
    for (let right = left + 1; right < documents.length; right++) {
      const score = lazy.cosSim(centroids[left], centroids[right]);
      if (score >= minCosine) {
        matches[left].add(right);
        matches[right].add(left);
        candidates.push({ left, right, score });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const constituents = documents.map((_, index) => [index]);
  result.candidatePairCount = candidates.length;
  for (const { left, right } of candidates) {
    const first = constituents[left];
    const second = constituents[right];
    if (
      first !== second &&
      first.every(i => second.every(j => matches[i].has(j)))
    ) {
      const combined = [...first, ...second];
      for (const member of combined) {
        constituents[member] = combined;
      }
      result.edges.push([documents[left].id, documents[right].id]);
    }
  }
  return result;
}

/**
 * @param {object[]} groups Prepared structural groups with prompt evidence.
 * @param {number} timeoutMs Inference timeout in milliseconds.
 * @param {number} [temperature] Model temperature override.
 * @returns {Promise<object>} Model edges and inference provenance.
 */
async function inferSemanticEdges(groups, timeoutMs, temperature) {
  const feature = MODEL_FEATURES.MEMORIES_ACTIVITY_GROUPING;
  const conversation = await lazy.buildConversation(feature);
  const { prompt, version } = await lazy.loadPrompt(feature, {
    module: "system-instructions",
    model: conversation.engine.model,
  });
  // Older Remote Settings records request a bare array.
  const structured = parseVersion(version)?.minor >= 1;
  const inferenceParams = {
    ...(structured && {
      response_format: makeJSONSchemaBlob(
        "ActivityGroupingEdges",
        SEMANTIC_EDGE_RESPONSE_SCHEMA,
        true
      ),
    }),
    ...(temperature === undefined ? {} : { temperature }),
  };
  conversation.setSystemMessage(prompt);
  conversation.addUserMessage(
    JSON.stringify(
      groups.map(({ id, evidence }) => ({
        id,
        evidence: evidence.map(semanticEvidence),
      }))
    )
  );
  conversation.securityProperties.setPrivateData();
  conversation.securityProperties.setUntrustedInput();
  const token = await lazy.AuthProvider.getToken();
  const controller = new AbortController();
  const timeout = lazy.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await conversation.run({
      token,
      signal: controller.signal,
      inferenceParams,
    });
    const output = parseAndExtractJSON(response, undefined);
    if (output === undefined) {
      const length = response?.finalOutput?.length ?? 0;
      throw new TypeError(
        `Invalid semantic edge array (unparseable JSON, ${length} characters)`
      );
    }
    if (
      structured &&
      !lazy.JsonSchema.validate(output, SEMANTIC_EDGE_RESPONSE_SCHEMA).valid
    ) {
      throw new TypeError(
        "Invalid semantic edge array (response schema mismatch)"
      );
    }
    return {
      edges: structured
        ? output.edges.map(({ from, to }) => [from, to])
        : output,
      model: conversation.engine.model,
      promptVersion: version,
      inferenceParameters: {
        ...conversation.parameters,
        ...inferenceParams,
      },
    };
  } finally {
    lazy.clearTimeout(timeout);
  }
}

/**
 * @param {object[]} groups Groups in the model input, in structural order.
 * @param {string[][]} pairs Model output, expressed as pairs of group IDs.
 * @returns {object[]} Validated edges between typed activity references.
 */
function resolveSemanticEdges(groups, pairs) {
  const { valid } = lazy.JsonSchema.validate(pairs, {
    type: "array",
    items: {
      type: "array",
      items: { type: "string" },
      minItems: 2,
      maxItems: 2,
    },
  });
  if (!valid) {
    throw new TypeError("Invalid semantic edge array");
  }
  const byId = new Map(groups.map(group => [group.id, group.members[0]]));
  return pairs.map(([from, to]) => {
    if (from === to || !byId.has(from) || !byId.has(to)) {
      throw new TypeError("Invalid semantic edge endpoint");
    }
    return { from: byId.get(from), to: byId.get(to) };
  });
}

function resolveExperimentConfig(config, preset) {
  const isDuration = value =>
    Number.isSafeInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value * MICROS_PER_MS);
  const navigationRules = ["N1", "N2", "N3"];
  const defaults = { ...DEFAULT_PREPARATION };
  const checks = {
    windowMs: value => isDuration(value) && value > 0,
    parentLookbackMs: isDuration,
    attachmentBeforeMs: isDuration,
    attachmentAfterMs: isDuration,
    attachmentMarginMs: isDuration,
    attachmentRatio: value => Number.isFinite(value) && value >= 1,
    chatTextMaxLength: isDuration,
  };

  if (preset.rules) {
    const presetRules = Object.keys(preset.rules);
    defaults.enabledRules = presetRules;
    checks.enabledRules = value =>
      Array.isArray(value) &&
      new Set(value).size === value.length &&
      value.every(
        rule =>
          presetRules.includes(rule) ||
          (Object.hasOwn(OPTIONAL_RULES, rule) &&
            presetRules.includes(OPTIONAL_RULES[rule]) &&
            value.includes(OPTIONAL_RULES[rule]))
      );
    if (navigationRules.some(rule => preset.rules[rule])) {
      defaults.navEdgeMaxGapMs = NAV_EDGE_MAX_GAP_MS;
      checks.navEdgeMaxGapMs = isDuration;
    }
    if (preset.rules.N1) {
      defaults.lineageContextAncestors = true;
      checks.lineageContextAncestors = value => typeof value === "boolean";
    }
    for (const rule of ["H1", "H2", "H3"]) {
      if (preset.rules[rule]) {
        const key = `${rule.toLowerCase()}MaxGapMs`;
        defaults[key] = preset.rules[rule].maxGapMs;
        checks[key] = value =>
          isDuration(value) || (rule === "H2" && value === null);
      }
    }
    if (preset.rules.H3) {
      defaults.h3wMaxGapMs = H3W_MAX_GAP_MS;
      checks.h3wMaxGapMs = isDuration;
    }
    if (preset.rules.C3a) {
      defaults.embeddingMinCosine = DEFAULT_EMBEDDING_MIN_COSINE;
      checks.embeddingMinCosine = value =>
        Number.isFinite(value) && value > 0 && value <= 1;
    }
    if (preset.rules.C3b || preset.rules.O1) {
      defaults.inferenceTimeoutMs = DEFAULT_INFERENCE_TIMEOUT_MS;
      checks.inferenceTimeoutMs = value =>
        isDuration(value) && value > 0 && value <= 2_147_483_647;
      checks.temperature = value =>
        Number.isFinite(value) && value >= 0 && value <= 2;
    }
  } else {
    defaults.gapMs = preset.gapMs;
    checks.gapMs = isDuration;
  }

  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new TypeError("Invalid activity grouping config");
  }
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(checks, key) || !checks[key](value)) {
      throw new TypeError(`Invalid activity grouping setting: ${key}`);
    }
  }

  const effective = { ...defaults, ...config };
  if (!preset.rules) {
    return { effective, grouping: { gapMs: effective.gapMs } };
  }

  const rules = {};
  for (const rule of effective.enabledRules) {
    if (navigationRules.includes(rule)) {
      rules[rule] = { maxGapMs: effective.navEdgeMaxGapMs };
      if (rule === "N1" && !effective.lineageContextAncestors) {
        rules.N1.contextAncestors = false;
      }
    } else if (["H1", "H2", "H3", "H3w"].includes(rule)) {
      rules[rule] = { maxGapMs: effective[`${rule.toLowerCase()}MaxGapMs`] };
    } else {
      rules[rule] = preset.rules[rule];
    }
  }
  return { effective, grouping: { rules } };
}

/**
 * Build experiment Actions and provide the source metadata needed for the eval join.
 *
 * @param {object} options Evaluation settings.
 * @param {string} options.variant Named grouping variant.
 * @param {number} options.cutoffMs Inclusive window start.
 * @param {number} options.endMs Exclusive window end and seed anchor.
 * @param {object} [options.config] Runner settings that override the preset.
 * @returns {Promise<object>} Finalized Actions and evaluation evidence.
 */
export async function evaluateActivityGrouping({
  variant,
  cutoffMs,
  endMs,
  config,
}) {
  const preset = EXPERIMENT_PRESETS.get(variant);
  if (!preset) {
    throw new TypeError(`Unknown activity grouping variant: ${variant}`);
  }
  const { effective, grouping } = resolveExperimentConfig(
    config === undefined ? {} : config,
    preset
  );
  const records = await readActivityEvaluationRecords(
    cutoffMs,
    endMs,
    effective
  );
  const settings = { variant, cutoffMs, endMs, ...grouping };
  if (config !== undefined) {
    settings.config = effective;
  }
  const uses = prepareUses(records);
  const edges = buildExperimentEdges(uses, records.chatEvidence, grouping);
  let semanticEdges = [];
  let semanticResult;
  const semanticRule = SEMANTIC_RULES.find(rule => grouping.rules?.[rule]);
  if (semanticRule) {
    const groups = prepareSemanticGroups(
      uses,
      groupUses(uses, edges),
      semanticRule === "O1"
    );
    const inference =
      semanticRule === "C3a"
        ? await matchContentGroups(groups, effective.embeddingMinCosine)
        : await inferSemanticEdges(
            groups,
            effective.inferenceTimeoutMs,
            effective.temperature
          );
    semanticEdges = resolveSemanticEdges(groups, inference.edges);
    semanticResult = {
      ...inference,
      groups: groups.map(({ id, members }) => ({ id, members })),
    };
  }
  const sourceRecords = {
    places_visit: [],
    places_interaction: [],
    chat_message: [],
  };
  const exclusions = [];
  const actions = buildSessions(records, {
    buildEdges: () => [...edges, ...semanticEdges],
    finalizePolicy(members) {
      const { retained, removed } = finalizeExperimentGroup(members);
      for (const { ref } of retained) {
        sourceRecords[ref.source_type].push(joinRecord(ref));
      }
      for (const { ref, reason } of removed) {
        const { id, ...metadata } = joinRecord(ref);
        exclusions.push({
          source_type: ref.source_type,
          source_id: id,
          reason,
          ...(ref.contextOnly ? {} : metadata),
        });
      }
      return retained;
    },
  });
  const diagnostics = { ...records.diagnostics, exclusions };
  if (grouping.rules || config !== undefined) {
    diagnostics.edges = edges;
    diagnostics.edgesByReason = {};
    for (const { reason } of edges) {
      diagnostics.edgesByReason[reason] =
        (diagnostics.edgesByReason[reason] ?? 0) + 1;
    }
  }
  const result = { settings, actions, sourceRecords, diagnostics };
  if (semanticRule) {
    result[semanticRule] = semanticResult;
  }
  return result;
}
