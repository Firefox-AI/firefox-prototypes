/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import React, { useCallback, useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { actionCreators as ac, actionTypes as at } from "common/Actions.mjs";
import { ExternalComponentWrapper } from "content-src/components/ExternalComponentWrapper/ExternalComponentWrapper";
import { PersonalizedTopic } from "content-src/components/PersonalizedTopic/PersonalizedTopic";
import { usePageVisible } from "content-src/components/Widgets/usePageVisible";

const JOURNEYS = "SMART_WINDOW_JOURNEYS";
const PROMPTS = "SMART_WINDOW_PROMPTS";

/**
 * What each event of Smart Window's components asks SmartWindowNewTab.act for.
 */
const EVENT_ACTIONS = {
  "SmartWindowPrompt:prompt-selected": ({ id, text, type }) =>
    type === "digest" ? { action: "open_digest", id } : { action: "ask", text },
  "digest-delete:confirm": ({ id }) => ({ action: "delete_digest", id }),
  "digest-form:manage-memories": () => ({ action: "manage_memories" }),
  "digest-form:save": ({ digest, fields }) => ({
    action: "edit_digest",
    fields,
    id: digest.id,
  }),
  "smartwindow-digest-create-menu:manage-memories": () => ({
    action: "manage_memories",
  }),
  "smartwindow-digest-create-menu:select": ({ id }) => ({
    action: "create_digest",
    id,
  }),
  "smartwindow-resume-card:dismiss": ({ journeyId }) => ({
    action: "dismiss",
    id: journeyId,
  }),
  "smartwindow-resume-card:menu-item-selected": ({ itemId, journeyId }) => ({
    action: itemId,
    id: journeyId,
  }),
  "smartwindow-resume-card:resume": ({ journeyId }) => ({
    action: "resume",
    id: journeyId,
  }),
};

/**
 * Smart Window's components, in the order its own new tab has them: prompts,
 * ideas for a recent page, then journeys to jump back into.
 */
export function SmartWindowSections() {
  const dispatch = useDispatch();
  const isRegistered = useSelector(state =>
    state.ExternalComponents.components.some(({ type }) => type === PROMPTS)
  );
  const { journeys, prompts } = useSelector(state => state.SmartWindow);
  const isVisible = usePageVisible();
  const recordEvent = useCallback(
    (metric, extra) =>
      dispatch(
        ac.OnlyToMain({
          type: at.SMART_WINDOW_JOURNEY_EVENT,
          data: { extra, metric },
        })
      ),
    [dispatch]
  );

  useEffect(() => {
    if (isRegistered && isVisible) {
      dispatch(ac.OnlyToMain({ type: at.SMART_WINDOW_REQUEST }));
    }
  }, [dispatch, isRegistered, isVisible]);

  // On the document, since the digests' dialogs are added to its body.
  useEffect(() => {
    if (!isRegistered) {
      return undefined;
    }
    const onEvent = event => {
      event.preventDefault();
      dispatch(
        ac.OnlyToMain({
          type: at.SMART_WINDOW_ACTION,
          data: EVENT_ACTIONS[event.type](event.detail),
        })
      );
    };
    for (const type of Object.keys(EVENT_ACTIONS)) {
      document.addEventListener(type, onEvent);
    }
    return () => {
      for (const type of Object.keys(EVENT_ACTIONS)) {
        document.removeEventListener(type, onEvent);
      }
    };
  }, [dispatch, isRegistered]);

  if (!isRegistered) {
    return null;
  }
  return (
    <div className="smart-window-sections">
      {!!prompts.length && (
        <ExternalComponentWrapper
          type={PROMPTS}
          prompts={prompts}
          className="smart-window-prompts"
        />
      )}
      <PersonalizedTopic />
      {!!journeys.length && (
        <ExternalComponentWrapper
          type={JOURNEYS}
          cards={journeys}
          recordEvent={recordEvent}
          className="smart-window-journeys"
        />
      )}
    </div>
  );
}
