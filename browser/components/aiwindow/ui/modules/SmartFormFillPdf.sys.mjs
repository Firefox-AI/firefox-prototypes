/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Reads what the PDF viewer has rendered for a page, so Smart Form Fill can
 * tell the model where each form field sits and what is printed around it. A
 * PDF field carries no label: its caption is whatever text is printed nearby.
 */

const PDF_VIEWER_ORIGIN = "resource://pdf.js";

// How many of the closest pieces of printed text each field lists.
const NEARBY_TEXT_COUNT = 6;

// Bounds what one page can add to a request.
const MAX_TEXT_ITEMS = 800;
const MAX_TEXT_ITEM_LENGTH = 200;
const MAX_CAPTION_LENGTH = 120;

/**
 * @typedef {[number, number, number, number]} PdfRect Left, top, right and
 * bottom in PDF units, measured from the top-left corner of the page
 */

/**
 * @typedef {object} PdfFieldLayout
 * @property {PdfRect} rect Where the field sits on the page
 * @property {Array<[string, number, boolean]>} nearby The closest printed text
 * as text id, gap in PDF units, and whether the PDF tags the two together
 * @property {string} caption What to call the field when showing it to the
 * user: its tooltip, else the text the PDF tags with it, else the closest text
 * @property {string} [alternativeText] The field's tooltip
 */

/**
 * @typedef {object} PdfPageLayout
 * @property {string} pageText The printed text of the page with positions, as
 * JSON for the model
 * @property {Map<Element, PdfFieldLayout>} fields Layout by field element
 */

/**
 * @param {number} number
 * @returns {number} The number to one decimal place
 */
function round(number) {
  return Math.round(number * 10) / 10;
}

/**
 * @param {PdfRect} first
 * @param {PdfRect} second
 * @returns {number} The shortest distance between two rectangles
 */
function gap(first, second) {
  return Math.hypot(
    Math.max(0, first[0] - second[2], second[0] - first[2]),
    Math.max(0, first[1] - second[3], second[1] - first[3])
  );
}

/**
 * The marked-content ids the PDF tags together with a field: those owned by the
 * structure node that holds the field's form node.
 *
 * @param {Element | null} structTree The page's structure tree
 * @param {Element} field
 * @returns {Set<string>}
 */
function getTagGroup(structTree, field) {
  const ids = new Set();
  if (!structTree || !field.id) {
    return ids;
  }

  const formNode = structTree.querySelector(
    `[aria-owns~="${field.documentGlobal.CSS.escape(field.id)}"]`
  );
  const group = formNode?.parentElement;
  if (!group) {
    return ids;
  }

  for (const node of group.querySelectorAll("[aria-owns]")) {
    if (node !== formNode) {
      for (const id of node.getAttribute("aria-owns").split(/\s+/)) {
        ids.add(id);
      }
    }
  }

  return ids;
}

export const SmartFormFillPdf = {
  /**
   * @param {nsIPrincipal} principal The principal of a document
   * @returns {boolean} Whether the document is the PDF viewer
   */
  isViewer(principal) {
    return principal.originNoSuffix === PDF_VIEWER_ORIGIN;
  },

  /**
   * Reads the captions out of a page layout the content process reported,
   * keeping only well-formed ones.
   *
   * @param {{ fields?: Array<{ id: string, caption: string }> } | null} layout
   * @returns {Map<string, string>} Caption by field id
   */
  getCaptions(layout) {
    return new Map(
      (Array.isArray(layout?.fields) ? layout.fields : [])
        .filter(
          field =>
            typeof field?.id === "string" && typeof field.caption === "string"
        )
        .map(field => [field.id, field.caption.slice(0, MAX_CAPTION_LENGTH)])
    );
  },

  /**
   * @param {Element} element
   * @returns {boolean} Whether the element is a form field of the PDF, rather
   * than one of the viewer's own controls
   */
  isField(element) {
    return !!element.closest(".annotationLayer");
  },

  /**
   * @param {Element} field
   * @returns {Element | null} The page the field is on
   */
  getPage(field) {
    return field.closest(".page");
  },

  /**
   * Measures a rendered page. Reads layout, so call it when the user asks for
   * a fill rather than while the page is being tracked.
   *
   * @param {Element} page A page of the viewer
   * @param {Array<Element>} fields The fields on that page to describe
   * @returns {PdfPageLayout}
   */
  getPageLayout(page, fields) {
    const win = page.documentGlobal;
    const scale =
      parseFloat(
        win.getComputedStyle(page).getPropertyValue("--scale-factor")
      ) || 1;
    const pageBox = page.getBoundingClientRect();
    const left = pageBox.left + page.clientLeft;
    const top = pageBox.top + page.clientTop;
    const toRect = element => {
      const box = element.getBoundingClientRect();
      return [
        round((box.left - left) / scale),
        round((box.top - top) / scale),
        round((box.right - left) / scale),
        round((box.bottom - top) / scale),
      ];
    };

    const pageText = {};
    const items = [];
    const spans = page.querySelectorAll('.textLayer span[role="presentation"]');
    for (const [index, span] of Array.from(spans).entries()) {
      const text = span.textContent;
      if (!text.trim()) {
        continue;
      }

      const tags = new Set();
      for (
        let tag = span.parentElement?.closest(".markedContent");
        tag;
        tag = tag.parentElement?.closest(".markedContent")
      ) {
        tags.add(tag.id);
      }

      const id = `t${index}`;
      const rect = toRect(span);
      pageText[id] = { text: text.slice(0, MAX_TEXT_ITEM_LENGTH), rect };
      items.push({ id, rect, tags });

      if (items.length === MAX_TEXT_ITEMS) {
        break;
      }
    }

    const structTree = page.querySelector(".structTree");
    const layouts = new Map();
    for (const field of fields) {
      const rect = toRect(field);
      const group = getTagGroup(structTree, field);
      const isTagged = item => [...item.tags].some(tag => group.has(tag));
      const closest = items
        .map(item => ({ item, distance: gap(rect, item.rect) }))
        .sort((first, second) => first.distance - second.distance)
        .slice(0, NEARBY_TEXT_COUNT);
      const alternativeText = field.closest("[data-annotation-id]")?.title;
      const caption =
        alternativeText ||
        items
          .filter(isTagged)
          .map(item => pageText[item.id].text.trim())
          .join(" ") ||
        pageText[closest[0]?.item.id]?.text.trim() ||
        "";

      layouts.set(field, {
        rect,
        nearby: closest.map(({ item, distance }) => [
          item.id,
          round(distance),
          isTagged(item),
        ]),
        caption: caption.slice(0, MAX_TEXT_ITEM_LENGTH),
        ...(alternativeText && { alternativeText }),
      });
    }

    return {
      pageText: JSON.stringify({
        size: [
          round(page.clientWidth / scale),
          round(page.clientHeight / scale),
        ],
        coordinates: {
          origin: "page top-left",
          x: "right",
          y: "down",
          units: "PDF units",
          rect: ["left", "top", "right", "bottom"],
        },
        nearby_columns: ["text_id", "gap", "same_tag_group"],
        page_text: pageText,
      }),
      fields: layouts,
    };
  },
};
