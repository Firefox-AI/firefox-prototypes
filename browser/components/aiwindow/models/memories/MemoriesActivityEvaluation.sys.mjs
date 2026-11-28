/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { MESSAGE_ROLE } from "moz-src:///browser/components/aiwindow/ui/modules/AIWindowConstants.sys.mjs";
import { SEARCH_ENGINE_DOMAINS } from "./MemoriesConstants.sys.mjs";
import { buildSessions } from "./MemoriesSessions.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  isAllowedURLProtocol:
    "moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs",
  getMarkdownLinks:
    "moz-src:///browser/components/aiwindow/models/ChatUtils.sys.mjs",
});

const WINDOW_MS = 4 * 60 * 60 * 1000;
const MICROS_PER_MS = 1000;
const V1_GAP_MS = 300_000;
const NAVIGATION_LOOKBACK_US = 15 * 60 * 1000 * MICROS_PER_MS;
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
      AND alternative.visit_date >= v.visit_date - ${NAVIGATION_LOOKBACK_US}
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
 * @returns {Promise<object>} Eligible in-window visits and the unsupported count.
 */
async function readWindowVisits(db, cutoff, end) {
  const rows = await db.executeCached(
    `${SELECT_VISITS}
     WHERE v.visit_date >= :cutoff AND v.visit_date < :end
     ORDER BY v.visit_date, v.id`,
    { cutoff, end }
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
 */
async function addContextAncestors(db, visits, cutoff) {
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
      { id: parentVisitId, cutoff }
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
 * @returns {Promise<object>} Eligible visits, interactions, and diagnostics.
 */
async function readPlacesActivity(cutoffMs, endMs) {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const cutoff = cutoffMs * MICROS_PER_MS;
  const windowVisits = await readWindowVisits(
    db,
    cutoff,
    endMs * MICROS_PER_MS
  );
  const { visits } = windowVisits;
  await addContextAncestors(db, visits, cutoff);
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
 * @returns {object} Selected interactions with grouping anchors and owners,
 *   the count skipped for resuming outside the window, and diagnostics.
 */
function anchorInteractions(visits, interactions, cutoffMs, endMs) {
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
      if (offset >= -5000 && offset <= 1000) {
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
      (next.distance - nearest.distance < 1000 ||
        next.distance < 2 * nearest.distance)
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
 * @returns {object} User uses, classified chat evidence, and evidence counts.
 */
function prepareChatActivity(chat, cutoffMs) {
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
          text: body.slice(0, 1000),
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
 * Read and prepare the records from the four-hour evaluation window.
 *
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @returns {Promise<object>} Records with V1 anchors and original store keys.
 */
export async function readActivityEvaluationRecords(cutoffMs, endMs) {
  if (
    !Number.isSafeInteger(cutoffMs * MICROS_PER_MS) ||
    !Number.isSafeInteger(endMs * MICROS_PER_MS) ||
    !Number.isSafeInteger(cutoffMs) ||
    !Number.isSafeInteger(endMs) ||
    endMs - cutoffMs !== WINDOW_MS
  ) {
    throw new TypeError(
      "Expected a four-hour evaluation window in epoch milliseconds"
    );
  }
  const [places, chat] = await Promise.all([
    readPlacesActivity(cutoffMs, endMs),
    lazy.ChatStore.getActivityMessages(cutoffMs, endMs),
  ]);
  const anchored = anchorInteractions(
    places.visits,
    places.interactions,
    cutoffMs,
    endMs
  );
  const prepared = prepareChatActivity(chat, cutoffMs);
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
 * Build V1 Actions and provide the source metadata needed for the eval join.
 *
 * @param {object} options Evaluation settings.
 * @param {string} options.variant Named grouping variant.
 * @param {number} options.cutoffMs Inclusive window start.
 * @param {number} options.endMs Exclusive window end and seed anchor.
 * @returns {Promise<object>} Settings, Actions, source records, and diagnostics.
 */
export async function evaluateActivityGrouping({ variant, cutoffMs, endMs }) {
  if (variant !== "V1") {
    throw new TypeError(`Unknown activity grouping variant: ${variant}`);
  }
  const records = await readActivityEvaluationRecords(cutoffMs, endMs);
  const sourceRecords = {
    places_visit: [],
    places_interaction: [],
    chat_message: [],
  };
  const exclusions = [];
  const actions = buildSessions(records, {
    buildEdges(uses) {
      const ordered = uses
        .filter(use => !use.contextOnly)
        .sort((a, b) => a.anchorMs - b.anchorMs);
      const edges = [];
      for (let i = 1; i < ordered.length; i++) {
        const from = ordered[i - 1];
        const to = ordered[i];
        if (to.anchorMs - from.anchorMs <= V1_GAP_MS) {
          edges.push({ from, to });
        }
      }
      return edges;
    },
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
  return {
    settings: { variant, cutoffMs, endMs, gapMs: V1_GAP_MS },
    actions,
    sourceRecords,
    diagnostics: { ...records.diagnostics, exclusions },
  };
}
