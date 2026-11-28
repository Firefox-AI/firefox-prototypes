/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { buildSessions } from "./MemoriesSessions.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  PlacesUtils: "resource://gre/modules/PlacesUtils.sys.mjs",
  ChatStore:
    "moz-src:///browser/components/aiwindow/ui/modules/ChatStore.sys.mjs",
  isAllowedURLProtocol:
    "moz-src:///browser/components/aiwindow/models/SecurityProperties.sys.mjs",
});

const WINDOW_MS = 4 * 60 * 60 * 1000;
const MICROS_PER_MS = 1000;
const V1_GAP_MS = 300_000;

/**
 * Read Places records for the window and recognize exact twins of pre-cutoff visits.
 *
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @returns {Promise<object>} Eligible visits and interactions.
 */
async function readPlacesActivity(cutoffMs, endMs) {
  const db = await lazy.PlacesUtils.promiseDBConnection();
  const visitRows = await db.executeCached(
    `SELECT CAST(v.id AS TEXT) AS id, CAST(v.place_id AS TEXT) AS place_id,
            p.url, v.visit_date
     FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
     WHERE v.visit_date >= :cutoff AND v.visit_date < :end
     ORDER BY v.visit_date, v.id`,
    { cutoff: cutoffMs * MICROS_PER_MS, end: endMs * MICROS_PER_MS }
  );
  const interactionRows = await db.executeCached(
    `SELECT CAST(m.id AS TEXT) AS id, CAST(m.place_id AS TEXT) AS place_id,
            p.url, m.created_at, m.updated_at, m.total_view_time,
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
  const visits = visitRows
    .map(row => ({
      id: row.getResultByName("id"),
      placeId: row.getResultByName("place_id"),
      url: row.getResultByName("url"),
      anchorMs: Math.floor(row.getResultByName("visit_date") / MICROS_PER_MS),
    }))
    .filter(({ url }) => lazy.isAllowedURLProtocol(url));
  const interactions = interactionRows
    .filter(row => !row.getResultByName("context_twin"))
    .map(row => ({
      id: row.getResultByName("id"),
      placeId: row.getResultByName("place_id"),
      url: row.getResultByName("url"),
      createdAt: row.getResultByName("created_at"),
      updatedAt: row.getResultByName("updated_at"),
      activeMs: row.getResultByName("total_view_time"),
    }))
    .filter(({ url }) => lazy.isAllowedURLProtocol(url));
  return { visits, interactions };
}

/**
 * Resolve at most one interaction per visit. Unattached interactions retain
 * their resume anchors and every interaction retains its original creation time.
 *
 * @param {object[]} visits In-window visits.
 * @param {object[]} interactions Interactions overlapping the window.
 * @param {number} cutoffMs Inclusive start in epoch milliseconds.
 * @param {number} endMs Exclusive end in epoch milliseconds.
 * @returns {object[]} Selected interactions with grouping anchors.
 */
function anchorInteractions(visits, interactions, cutoffMs, endMs) {
  const visitsByPlace = new Map();
  for (const visit of visits) {
    if (!visitsByPlace.has(visit.placeId)) {
      visitsByPlace.set(visit.placeId, []);
    }
    visitsByPlace.get(visit.placeId).push(visit);
  }

  const bestByVisit = new Map();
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
    if (
      !nearest ||
      (next &&
        (next.distance - nearest.distance < 1000 ||
          next.distance < 2 * nearest.distance))
    ) {
      continue;
    }
    const { visit, distance } = nearest;
    const previous = bestByVisit.get(visit.id);
    if (
      !previous ||
      distance < previous.distance ||
      (distance === previous.distance && interaction.id < previous.id)
    ) {
      bestByVisit.set(visit.id, {
        id: interaction.id,
        distance,
        anchorMs: visit.anchorMs,
      });
    }
  }

  const attachedAnchors = new Map(
    Array.from(bestByVisit.values(), ({ id, anchorMs }) => [id, anchorMs])
  );
  return interactions
    .map(interaction => {
      const { id, createdAt, updatedAt } = interaction;
      const resumeAnchor = createdAt >= cutoffMs ? createdAt : updatedAt;
      return {
        ...interaction,
        anchorMs: attachedAnchors.get(id) ?? resumeAnchor,
      };
    })
    .filter(({ anchorMs }) => anchorMs < endMs);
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
  const [{ visits, interactions }, userMessages] = await Promise.all([
    readPlacesActivity(cutoffMs, endMs),
    lazy.ChatStore.getActivityMessages(cutoffMs, endMs),
  ]);
  return {
    visits,
    interactions: anchorInteractions(visits, interactions, cutoffMs, endMs),
    userMessages,
  };
}

/**
 * Build V1 Actions and provide the source metadata needed for the eval join.
 *
 * @param {object} options Evaluation settings.
 * @param {string} options.variant Named grouping variant.
 * @param {number} options.cutoffMs Inclusive window start.
 * @param {number} options.endMs Exclusive window end and seed anchor.
 * @returns {Promise<object>} Settings, Actions, and source records.
 */
export async function evaluateActivityGrouping({ variant, cutoffMs, endMs }) {
  if (variant !== "V1") {
    throw new TypeError(`Unknown activity grouping variant: ${variant}`);
  }
  const records = await readActivityEvaluationRecords(cutoffMs, endMs);
  const actions = buildSessions(records, {
    buildEdges(uses) {
      const ordered = uses.toSorted((a, b) => a.anchorMs - b.anchorMs);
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
      return members.map(ref => ({ ref, activeTimeMs: ref.activeMs ?? 0 }));
    },
  });
  return {
    settings: { variant, cutoffMs, endMs, gapMs: V1_GAP_MS },
    actions,
    sourceRecords: {
      places_visit: records.visits.map(({ id, url, anchorMs }) => ({
        id,
        url,
        timestampMs: anchorMs,
      })),
      places_interaction: records.interactions.map(
        ({ id, url, createdAt }) => ({
          id,
          url,
          timestampMs: createdAt,
        })
      ),
      chat_message: records.userMessages.map(({ id, convId, anchorMs }) => ({
        id,
        convId,
        timestampMs: anchorMs,
      })),
    },
  };
}
