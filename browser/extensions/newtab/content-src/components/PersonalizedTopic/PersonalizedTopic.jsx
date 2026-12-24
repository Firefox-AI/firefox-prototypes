/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import React, { useEffect, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { actionCreators as ac, actionTypes as at } from "common/Actions.mjs";
import { ExternalComponentWrapper } from "content-src/components/ExternalComponentWrapper/ExternalComponentWrapper";
import { usePageVisible } from "content-src/components/Widgets/usePageVisible";

const TYPE = "PERSONALIZED_TOPIC";

/**
 * Ideas for what someone was just doing, drawn by Smart Window's component. Its
 * feed records what they select without New Tab's story telemetry, so a story's
 * topic isn't recorded and doesn't feed the interest profile.
 */
export function PersonalizedTopic() {
  const dispatch = useDispatch();
  const isRegistered = useSelector(state =>
    state.ExternalComponents.components.some(({ type }) => type === TYPE)
  );
  const topic = useSelector(state => state.PersonalizedTopic.topic);
  const isVisible = usePageVisible();
  const ref = useRef(null);
  const id = topic?.id;

  // Preloaded tabs wait until they're shown, so unseen ones don't ask a model.
  useEffect(() => {
    if (isRegistered && isVisible) {
      dispatch(ac.OnlyToMain({ type: at.PERSONALIZED_TOPIC_REQUEST }));
    }
  }, [dispatch, isRegistered, isVisible]);

  useEffect(() => {
    const { current } = ref;
    const onAction = ({ detail }) =>
      dispatch(
        ac.OnlyToMain({
          type: at.PERSONALIZED_TOPIC_ACTION,
          data: { ...detail, id },
        })
      );
    current?.addEventListener(
      "smartwindow-personalized-topic:action",
      onAction
    );
    return () =>
      current?.removeEventListener(
        "smartwindow-personalized-topic:action",
        onAction
      );
  }, [dispatch, id]);

  if (!isRegistered || !topic) {
    return null;
  }
  return (
    <div className="personalized-topic" ref={ref}>
      <ExternalComponentWrapper
        type={TYPE}
        topic={topic}
        className="personalized-topic-wrapper"
      />
    </div>
  );
}
