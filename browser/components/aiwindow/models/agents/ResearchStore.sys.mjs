/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { SQLiteStoreBase } from "moz-src:///browser/components/aiwindow/ui/modules/SQLiteStoreBase.sys.mjs";

const RESEARCH_RUNS_TABLE = `
CREATE TABLE IF NOT EXISTS research_runs (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
`;

const UPSERT_RUN = `
INSERT INTO research_runs (id, data)
VALUES (:id, :data)
ON CONFLICT(id) DO UPDATE SET data = excluded.data;
`;

const GET_ALL_RUNS = `
SELECT data FROM research_runs;
`;

const DELETE_RUN = `
DELETE FROM research_runs WHERE id = :id;
`;

/**
 * Keeps research runs across restarts, one JSON row per run.
 *
 * @augments {SQLiteStoreBase}
 */
class ResearchStore extends SQLiteStoreBase {
  get logPrefix() {
    return "ResearchStore";
  }

  get logLevelPref() {
    return "browser.smartwindow.researchStore.logLevel";
  }

  get shutdownBlockerName() {
    return "ResearchStore: Shutdown";
  }

  get CURRENT_SCHEMA_VERSION() {
    return 1;
  }

  get databaseFileName() {
    return "smartwindow-research.sqlite";
  }

  get prefBranch() {
    return "browser.smartwindow.researchStore";
  }

  get createEntityStatements() {
    return [RESEARCH_RUNS_TABLE];
  }

  get migrations() {
    return [];
  }

  /**
   * @returns {Promise<Array<object>>} Every stored run.
   */
  async getRuns() {
    const conn = await this.ensureDatabase();
    const rows = await conn.executeCached(GET_ALL_RUNS);
    return rows.map(row => JSON.parse(row.getResultByName("data")));
  }

  /**
   * @param {object} run - A run with at least an `id`.
   */
  async saveRun(run) {
    const conn = await this.ensureDatabase();
    await conn.executeCached(UPSERT_RUN, {
      id: run.id,
      data: JSON.stringify(run),
    });
  }

  /**
   * @param {string} id
   */
  async deleteRun(id) {
    const conn = await this.ensureDatabase();
    await conn.executeCached(DELETE_RUN, { id });
  }
}

const store = new ResearchStore();
export { store as ResearchStore };
