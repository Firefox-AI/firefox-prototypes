/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { GuestRefusals } from "moz-src:///browser/components/aiwindow/models/MLPAErrors.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  AuthProvider:
    "moz-src:///browser/components/aiwindow/models/AuthProvider.sys.mjs",
  currentFirefoxToUVersion: { pref: "termsofuse.currentVersion" },
  Spotlight: "resource:///modules/asrouter/Spotlight.sys.mjs",
});

const ACCEPTED_TOPIC = "smartwindow-tou-accepted";

const SIGN_IN_ACTION = {
  type: "MULTI_ACTION",
  data: {
    orderedExecution: true,
    actions: [
      {
        type: "FXA_SIGNIN_FLOW",
        data: {
          entrypoint: "smartwindow",
          extraParams: {
            service: "smartwindow",
          },
        },
      },
      {
        type: "FXA_AIWINDOW_SIGNIN_FLOW",
        requiresPrevious: true,
      },
    ],
  },
  dismiss: true,
};

/**
 * @param {string} url
 * @returns {object} The action of a link that opens url.
 */
function openLink(url) {
  return {
    action: { type: "OPEN_URL", data: { where: "chromeless", args: url } },
  };
}

const SMART_WINDOW_LINKS = {
  terms_of_use: openLink(
    "https://www.mozilla.org/about/legal/terms/smart-window/"
  ),
  privacy_notice: openLink("https://www.mozilla.org/privacy/smart-window/"),
};

/**
 * Builds a Terms of Use Spotlight modal.
 *
 * @param {object} options
 * @param {string} options.id The Spotlight message ID
 * @param {object} options.title The title's text, as a string_id or raw
 * @param {object} [options.subtitle] The subtitle's text, likewise
 * @param {object[]} [options.tiles] The tiles above the text blocks
 * @param {object[]} options.texts The text blocks above the buttons
 * @param {object} options.links The link actions the texts' link_keys name
 * @param {object} options.acceptAction What Agree and continue does
 * @returns {object} The Spotlight message
 */
function termsOfUseMessage({
  id,
  title,
  subtitle,
  tiles,
  texts,
  links,
  acceptAction,
}) {
  return {
    id,
    template: "spotlight",
    content: {
      template: "multistage",
      id,
      modal: "window",
      screens: [
        {
          id,
          content: {
            screen_style: {
              width: "559px",
            },
            logo: {
              imageURL:
                "chrome://browser/content/aiwindow/assets/kit-walk-screen.svg",
              height: "167px",
              width: "280px",
            },
            title: { fontSize: "26px", ...title },
            ...(subtitle && { subtitle: { fontSize: "15px", ...subtitle } }),
            ...(tiles && {
              tiles,
              tiles_container: { style: { marginInline: "32px" } },
            }),
            above_button_content: texts,
            ...links,
            additional_button: {
              label: {
                string_id: "smartwindow-guest-tou-accept",
                paddingBlock: "4px",
              },
              style: "primary",
              flow: "row",
              action: acceptAction,
            },
            primary_button: {
              label: {
                string_id: "smartwindow-guest-tou-not-now",
                paddingBlock: "4px",
              },
              style: "secondary",
              flow: "row",
              action: {
                dismiss: true,
              },
            },
            dismiss_button: {
              action: {
                dismiss: true,
              },
            },
          },
        },
      ],
    },
  };
}

/**
 * Shows a message whose accept button records the Smart Window Terms of Use.
 *
 * @param {Browser} browser
 * @param {object} message
 * @returns {Promise<boolean>} Whether the user accepted
 */
async function showForAcceptance(browser, message) {
  let accepted = false;
  const observer = () => {
    accepted = true;
  };
  Services.obs.addObserver(observer, ACCEPTED_TOPIC);
  try {
    await lazy.Spotlight.showSpotlightDialog(browser, message);
  } finally {
    Services.obs.removeObserver(observer, ACCEPTED_TOPIC);
  }
  return accepted;
}

const TOU_GUEST_MESSAGE = termsOfUseMessage({
  id: "AI_WINDOW_TOU_GUEST_MODAL",
  title: { string_id: "smartwindow-guest-tou-title" },
  subtitle: { string_id: "smartwindow-guest-tou-intro" },
  texts: [
    {
      type: "text",
      text: {
        string_id: "smartwindow-guest-tou-body",
        fontSize: "15px",
        marginBlock: "0 24px",
        marginInline: "32px",
      },
      link_keys: Object.keys(SMART_WINDOW_LINKS),
    },
  ],
  links: SMART_WINDOW_LINKS,
  acceptAction: {
    type: "ACCEPT_SMARTWINDOW_TOU",
    navigate: true,
  },
});

/**
 * @param {string} pref - A boolean pref.
 * @param {boolean} value
 * @returns {object} The action that sets it.
 */
function setPref(pref, value) {
  return { type: "SET_PREF", data: { pref: { name: pref, value } } };
}

/**
 * @param {string} id
 * @param {string} pref - The boolean pref the choice sets when accepting.
 * @param {boolean} defaultValue
 * @returns {object} A choice of the setup tile.
 */
function setupChoice(id, pref, defaultValue) {
  return {
    id,
    defaultValue,
    action: setPref(pref, true),
    uncheckedAction: setPref(pref, false),
  };
}

/**
 * Builds the modal that asks for the terms and first run's choices together.
 *
 * @param {string} title
 * @returns {object} The Spotlight message
 */
function setupMessage(title) {
  return termsOfUseMessage({
    id: "AI_WINDOW_SETUP_MODAL",
    title: { raw: title },
    subtitle: {
      raw: "Turn on Smart features in Firefox. They send what they need to AI models through Mozilla.",
    },
    tiles: [
      {
        type: "smartwindow-setup",
        data: [
          setupChoice(
            "memories-chats",
            "browser.smartwindow.memories.generateFromConversation",
            true
          ),
          setupChoice(
            "memories-browsing",
            "browser.smartwindow.memories.generateFromHistory",
            true
          ),
          setupChoice(
            "set-default-window",
            "browser.smartwindow.isDefaultWindow",
            false
          ),
        ],
      },
    ],
    texts: [
      {
        type: "text",
        text: {
          string_id: "smartwindow-guest-tou-body",
          fontSize: "13px",
          marginBlock: "0 16px",
          marginInline: "32px",
        },
        link_keys: Object.keys(SMART_WINDOW_LINKS),
      },
    ],
    links: SMART_WINDOW_LINKS,
    acceptAction: {
      type: "MULTI_ACTION",
      collectSelect: true,
      navigate: true,
      data: {
        orderedExecution: true,
        actions: [{ type: "ACCEPT_SMARTWINDOW_TOU" }],
      },
    },
  });
}

/**
 * Builds the modal that asks for the Firefox Terms of Use, and for the Smart
 * Window Terms of Use too if the user hasn't accepted them yet. Accepting
 * records the terms the modal asks for.
 *
 * @param {boolean} includeSmartWindowTerms
 * @returns {object} The Spotlight message
 */
function firefoxTermsOfUseMessage(includeSmartWindowTerms) {
  const firefoxLinks = {
    firefox_terms_of_use: openLink(
      "https://www.mozilla.org/about/legal/terms/firefox/"
    ),
    firefox_privacy_notice: openLink(
      "https://www.mozilla.org/privacy/firefox/"
    ),
  };
  const line = (string_id, link_keys, marginBlock = "0") => ({
    type: "text",
    text: {
      string_id,
      fontSize: "15px",
      marginBlock,
      marginInline: "32px",
    },
    ...(link_keys && { link_keys }),
  });
  return termsOfUseMessage({
    id: "AI_WINDOW_FIREFOX_TOU_MODAL",
    title: { string_id: "smartwindow-firefox-tou-title" },
    texts: [
      line("smartwindow-firefox-tou-body-intro"),
      line(
        "smartwindow-firefox-tou-body-firefox-links",
        Object.keys(firefoxLinks)
      ),
      ...(includeSmartWindowTerms
        ? [
            line(
              "smartwindow-firefox-tou-body-smartwindow-links",
              Object.keys(SMART_WINDOW_LINKS)
            ),
          ]
        : []),
      line("smartwindow-firefox-tou-review", ["learn_more"], "16px 24px"),
    ],
    links: {
      ...firefoxLinks,
      ...(includeSmartWindowTerms && SMART_WINDOW_LINKS),
      learn_more: openLink(
        "https://support.mozilla.org/kb/firefox-terms-of-use-faq"
      ),
    },
    acceptAction: {
      type: "MULTI_ACTION",
      navigate: true,
      data: {
        actions: [
          {
            type: "SET_PREF",
            data: {
              pref: {
                name: "termsofuse.acceptedVersion",
                value: lazy.currentFirefoxToUVersion,
              },
            },
          },
          {
            type: "SET_PREF",
            data: {
              pref: {
                name: "termsofuse.acceptedDate",
                value: { timestamp: "true" },
              },
            },
          },
          ...(includeSmartWindowTerms
            ? [{ type: "ACCEPT_SMARTWINDOW_TOU" }]
            : []),
        ],
      },
    },
  });
}

/**
 * Builds a Spotlight modal with an illustration that offers to sign in.
 *
 * @param {string} id The Spotlight message ID
 * @param {string} imageURL The chrome:// URL of the illustration
 * @param {string} titleId Fluent ID of the title
 * @param {string} bodyId Fluent ID of the body
 * @returns {object} The Spotlight message
 */
function signInMessage(id, imageURL, titleId, bodyId) {
  return {
    id,
    template: "spotlight",
    content: {
      template: "multistage",
      id,
      modal: "window",
      screens: [
        {
          id,
          content: {
            screen_style: {
              width: "600px",
            },
            logo: {
              imageURL,
              width: "180px",
              height: "180px",
            },
            title: {
              fontSize: "26px",
              string_id: titleId,
            },
            subtitle: {
              fontSize: "15px",
              string_id: bodyId,
            },
            additional_button: {
              label: {
                string_id: "smartwindow-access-error-sign-in",
                paddingBlock: "4px",
              },
              style: "primary",
              flow: "row",
              action: SIGN_IN_ACTION,
            },
            primary_button: {
              label: {
                string_id: "smartwindow-access-error-not-now",
                paddingBlock: "4px",
              },
              style: "secondary",
              flow: "row",
              action: {
                dismiss: true,
              },
            },
            dismiss_button: {
              action: {
                dismiss: true,
              },
            },
          },
        },
      ],
    },
  };
}

const GUEST_UNAVAILABLE_MESSAGE = signInMessage(
  "AI_WINDOW_GUEST_UNAVAILABLE_MODAL",
  "chrome://browser/content/aiwindow/assets/kit-sleep-inactive.svg",
  "smartwindow-unavailable-title",
  "smartwindow-unavailable-body"
);

const GUEST_CAP_MESSAGE = signInMessage(
  "AI_WINDOW_GUEST_CAP_MODAL",
  "chrome://browser/content/aiwindow/assets/kit-keyhole.svg",
  "smartwindow-guest-cap-title",
  "smartwindow-guest-cap-body"
);

export const AccessSpotlight = {
  /**
   * Shows the Terms of Use Spotlight modal: the Smart Window one, or the
   * Firefox one when the user hasn't accepted the Firefox Terms of Use, which
   * also asks for the Smart Window Terms of Use if they are missing too.
   *
   * @param {Browser} browser
   * @returns {Promise<boolean>} Whether the user accepted
   */
  async showTermsOfUse(browser) {
    const needsSmartWindowTerms = !lazy.AuthProvider.hasToUConsent;
    const needsFirefoxTerms = !lazy.AuthProvider.hasFirefoxToUConsent;
    const message = needsFirefoxTerms
      ? firefoxTermsOfUseMessage(needsSmartWindowTerms)
      : TOU_GUEST_MESSAGE;
    const accepted = await showForAcceptance(browser, message);
    if (needsFirefoxTerms && !needsSmartWindowTerms) {
      return lazy.AuthProvider.hasFirefoxToUConsent;
    }
    return accepted;
  },

  /**
   * Shows the Smart Window Terms of Use with first run's choices, for a classic
   * window. The choices are saved only when accepting.
   *
   * @param {Browser} browser
   * @param {string} title - What accepting is for.
   * @returns {Promise<boolean>} Whether the user accepted
   */
  showSetup(browser, title) {
    return showForAcceptance(browser, setupMessage(title));
  },

  /**
   * Shows the Spotlight modal for why the guest sign-in failed: the guest cap
   * modal when MLPA has as many guests as it allows, otherwise the temporarily
   * unavailable modal.
   *
   * @param {Browser} browser
   * @param {?string} refusal A refusal from GuestRefusals, or null
   * @returns {Promise<boolean>} Resolves to true once the modal has been
   *   dismissed, or to false if it could not be shown (e.g. another dialog is
   *   already open or the window is closed).
   */
  showAccessError(browser, refusal) {
    return lazy.Spotlight.showSpotlightDialog(
      browser,
      refusal === GuestRefusals.MAX_GUESTS
        ? GUEST_CAP_MESSAGE
        : GUEST_UNAVAILABLE_MESSAGE
    );
  },
};
