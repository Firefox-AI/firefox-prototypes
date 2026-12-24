/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at http://mozilla.org/MPL/2.0/. */

import React, { useEffect, useRef } from "react";

/**
 * Embeds Smart Window's setup choices. Its data is the same as a multiselect's,
 * so collectSelect applies the choices only when the person accepts.
 *
 * @param {object} props
 * @param {string[]} [props.activeMultiSelect] - Ids of the choices that are on.
 * @param {string} props.multiSelectId
 * @param {function} props.setActiveMultiSelect
 */
export const EmbeddedSmartWindowSetup = ({
  activeMultiSelect,
  multiSelectId,
  setActiveMultiSelect,
}) => {
  const ref = useRef();
  useEffect(() => {
    const { current } = ref;
    const onChange = ({ detail }) =>
      setActiveMultiSelect(detail.selected, multiSelectId);
    current.addEventListener("smartwindow-setup-choices:change", onChange);
    return () =>
      current.removeEventListener("smartwindow-setup-choices:change", onChange);
  }, [multiSelectId, setActiveMultiSelect]);
  return (
    <smartwindow-setup-choices
      ref={ref}
      selected={(activeMultiSelect ?? []).join(",")}
    ></smartwindow-setup-choices>
  );
};
