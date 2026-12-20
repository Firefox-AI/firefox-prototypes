/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Skips a YouTube video ahead, to its next chapter or where a model's jump
 * says, and counts the minutes it saved.
 */

/** @import { ToolbarAction } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsCatalog.sys.mjs" */

import { actorFor } from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsJumps.sys.mjs";
import {
  addStats,
  CONFIRM_MS,
  countFrames,
  milestoneBetween,
} from "moz-src:///browser/components/aiwindow/ui/modules/SmartActionsSaved.sys.mjs";
import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

// How old what's known of a playing video can get before reading it again.
const VIDEO_STALE_MS = 15000;
// A transcript or chapter time a model's jump can go to, like "[12:34]".
const TIMESTAMP = /^\[?((?:\d{1,2}:)?\d{1,2}:\d{2})\]?$/;

/**
 * @typedef {object} PageVideo
 * @property {number} innerWindowId - The document it's for.
 * @property {(browser: MozBrowser) => void} onChange - Redraws the toolbar.
 * @property {?{at: number, from: number, milestone: ?number, seconds:
 *   number, to: number}} lastSeek - The skip just taken.
 * @property {?object} video - The video's chapters and where it is.
 * @property {?string} videoUrl - The watch page the video is for.
 * @property {boolean} [readingVideo] - Whether a read is on its way.
 * @property {number} [videoTries] - How often the video was read again while
 *   YouTube was still drawing it.
 */

/** @type {WeakMap<MozBrowser, PageVideo>} */
const pages = new WeakMap();

/**
 * @param {MozBrowser} browser
 * @param {(browser: MozBrowser) => void} [onChange]
 * @returns {PageVideo}
 */
function pageVideo(browser, onChange) {
  let state = pages.get(browser);
  if (state?.innerWindowId !== browser.innerWindowID) {
    state = {
      innerWindowId: browser.innerWindowID,
      lastSeek: null,
      onChange: onChange ?? state?.onChange ?? (() => {}),
      video: null,
      videoUrl: null,
    };
    pages.set(browser, state);
  } else if (onChange) {
    state.onChange = onChange;
  }
  return state;
}

/**
 * @param {MozBrowser} browser
 * @returns {boolean} Whether it shows a YouTube video's watch page.
 */
function isWatchPage(browser) {
  const uri = browser.currentURI;
  return (
    ["www.youtube.com", "youtube.com"].includes(uri.host) &&
    uri.filePath == "/watch"
  );
}

/**
 * @param {string} text
 * @returns {?number} The seconds of a timestamp, or null when it isn't one.
 */
function timestampSeconds(text) {
  const match = TIMESTAMP.exec(text.trim());
  return match
    ? match[1].split(":").reduce((total, part) => total * 60 + Number(part), 0)
    : null;
}

/**
 * @param {number} seconds
 * @returns {string} Like "3:21" or "1:02:03".
 */
function formatTime(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const parts = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60];
  const [hours, minutes, secs] = parts.map(part =>
    String(part).padStart(2, "0")
  );
  return hours != "00"
    ? `${parts[0]}:${minutes}:${secs}`
    : `${parts[1]}:${secs}`;
}

/**
 * @param {{currentTime: number, playing: boolean, at: number}} video
 * @returns {number} Where the video is now, in seconds.
 */
function videoNow(video) {
  return (
    video.currentTime + (video.playing ? (Date.now() - video.at) / 1000 : 0)
  );
}

/**
 * @param {number} seconds - How much of a video a skip goes past.
 * @returns {{args: object, id: string}} Its length, like "3 min" or "18 sec".
 */
function videoDistance(seconds) {
  return seconds >= 60
    ? {
        args: { minutes: Math.round(seconds / 60) },
        id: "smart-actions-video-minutes",
      }
    : {
        args: { seconds: Math.round(seconds) },
        id: "smart-actions-video-seconds",
      };
}

export const SmartActionsVideo = {
  /**
   * @param {MozBrowser} browser
   * @param {(browser: MozBrowser) => void} onChange - Redraws the toolbar.
   * @returns {?ToolbarAction} Skips a YouTube video ahead to its next
   *   chapter, or says how far the last skip went and offers the way back.
   */
  chapterAction(browser, onChange) {
    if (!isWatchPage(browser)) {
      return null;
    }
    const state = pageVideo(browser, onChange);
    this.readVideo(browser, state);
    if (state.lastSeek) {
      return this.lastSeekAction(browser, state);
    }
    const { video } = state;
    if (!video?.chapters.length) {
      return null;
    }
    const now = videoNow(video);
    const next = video.chapters.find(({ seconds }) => seconds > now + 15);
    if (!next) {
      return null;
    }
    return {
      distance: { ...videoDistance(next.seconds - now), up: false },
      iconSrc: "chrome://browser/skin/forward.svg",
      l10nArgs: { title: next.title },
      l10nId: "smart-actions-video-chapter",
      run: () => this.seekTo(browser, next.seconds),
      type: "jump",
    };
  },

  /**
   * @param {MozBrowser} browser
   * @param {PageVideo} state
   */
  readVideo(browser, state) {
    const url = browser.currentURI.specIgnoringRef;
    if (state.videoUrl === url) {
      // Read again now and then, as the page doesn't always say.
      if (state.video && Date.now() - state.video.at > VIDEO_STALE_MS) {
        this.fetchVideo(browser, state);
      }
      return;
    }
    // YouTube moves between videos without loading a new document.
    state.videoUrl = url;
    state.video = null;
    state.lastSeek = null;
    state.videoTries = 0;
    this.fetchVideo(browser, state);
  },

  /**
   * Reads where the page's video is, again a few times while YouTube is
   * still drawing its player or the video's chapters.
   *
   * @param {MozBrowser} browser
   * @param {PageVideo} state
   */
  fetchVideo(browser, state) {
    const actor = actorFor(browser);
    if (!actor || state.readingVideo) {
      return;
    }
    const url = state.videoUrl;
    state.readingVideo = true;
    actor
      .video()
      .then(video => {
        if (state.videoUrl !== url) {
          return;
        }
        if (video) {
          this.onVideo(browser, video);
        }
        if ((!video || !video.chapters.length) && state.videoTries++ < 5) {
          lazy.setTimeout(() => this.fetchVideo(browser, state), 3000);
        }
      })
      .catch(() => {})
      .finally(() => (state.readingVideo = false));
  },

  /**
   * @param {MozBrowser} browser
   * @param {object} video - Where the page's video is now.
   */
  onVideo(browser, video) {
    const state = pages.get(browser);
    if (
      !state ||
      !video ||
      state.videoUrl !== browser.currentURI.specIgnoringRef
    ) {
      return;
    }
    state.video = { ...video, at: Date.now() };
    // Watching on from where the skip landed ends the offer to go back.
    const seek = state.lastSeek;
    if (
      seek &&
      Date.now() - seek.at >= CONFIRM_MS &&
      Math.abs(video.currentTime - seek.to) > 120
    ) {
      state.lastSeek = null;
    }
    state.onChange(browser);
  },

  /**
   * Turns a model's jumps to a time in the video into skips, on a YouTube
   * watch page.
   *
   * @param {MozBrowser} browser
   * @param {ToolbarAction[]} actions
   * @param {(browser: MozBrowser) => void} onChange - Redraws the toolbar.
   * @returns {ToolbarAction[]}
   */
  placeSeeks(browser, actions, onChange) {
    if (!isWatchPage(browser)) {
      return actions;
    }
    const state = pageVideo(browser, onChange);
    return actions.flatMap(action => {
      const seconds = action.jumpTarget && timestampSeconds(action.jumpTarget);
      if (typeof seconds != "number") {
        // A model's jump within the page, like to its comments, isn't what
        // someone watching wants.
        return action.jumpTarget && action.source == "model" ? [] : [action];
      }
      const seek = this.seekAction(browser, state, action, seconds);
      return seek ? [seek] : [];
    });
  },

  /**
   * @param {MozBrowser} browser
   * @param {PageVideo} state
   * @param {ToolbarAction} action - A model's jump to a time in the video.
   * @param {number} at - Where it goes, in seconds.
   * @returns {?ToolbarAction} The jump seeking the video, unless it's about
   *   where the video already is.
   */
  seekAction(browser, state, action, at) {
    this.readVideo(browser, state);
    const seconds = at;
    // Not measured as a jump in the page.
    const seek = {
      ...action,
      jumpTarget: undefined,
      run: () => this.seekTo(browser, seconds),
    };
    const { video } = state;
    if (!video) {
      return seek;
    }
    const ahead = seconds - videoNow(video);
    if (Math.abs(ahead) < 45 || (video.duration && seconds > video.duration)) {
      return null;
    }
    return {
      ...seek,
      distance: { ...videoDistance(Math.abs(ahead)), up: ahead < 0 },
      iconSrc:
        ahead < 0
          ? "chrome://browser/skin/back.svg"
          : "chrome://browser/skin/forward.svg",
    };
  },

  /**
   * @param {MozBrowser} browser
   * @param {number} seconds - Where to seek the video to.
   */
  async seekTo(browser, seconds) {
    const state = pageVideo(browser);
    const sought = await actorFor(browser)
      ?.seek(seconds)
      .catch(() => null);
    if (!sought) {
      return null;
    }
    if (state.video) {
      state.video = { ...state.video, at: Date.now(), currentTime: sought.to };
    }
    const skipped = sought.to - sought.from;
    if (skipped >= 10) {
      const stats = addStats({ seeks: 1, videoSeconds: skipped });
      state.lastSeek = {
        at: Date.now(),
        from: sought.from,
        milestone: milestoneBetween(
          Math.round((stats.videoSeconds - skipped) / 60),
          Math.round(stats.videoSeconds / 60)
        ),
        seconds: skipped,
        to: sought.to,
      };
      state.onChange(browser);
      lazy.setTimeout(() => state.onChange(browser), CONFIRM_MS);
    }
    return null;
  },

  /**
   * @param {MozBrowser} browser
   * @param {PageVideo} state
   * @returns {ToolbarAction} How far the last skip went, then the way back.
   */
  lastSeekAction(browser, state) {
    const seek = state.lastSeek;
    if (Date.now() - seek.at < CONFIRM_MS) {
      const minutes = Math.round(seek.seconds / 60);
      const message = value =>
        minutes >= 1
          ? {
              args: { minutes: value, total: seek.milestone },
              id: seek.milestone
                ? "smart-actions-video-skipped-milestone"
                : "smart-actions-video-skipped",
            }
          : {
              args: { seconds: value },
              id: "smart-actions-video-skipped-seconds",
            };
      const { args, id } = message(minutes >= 1 ? minutes : seek.seconds);
      return {
        countUp: {
          frames: doc =>
            countFrames(doc, minutes >= 1 ? minutes : seek.seconds, message),
          key: `seek-${seek.at}`,
        },
        iconSrc: "chrome://global/skin/icons/check.svg",
        l10nArgs: args,
        l10nId: id,
        run: () => {},
        type: "jump_skipped",
      };
    }
    return {
      iconSrc: "chrome://browser/skin/back.svg",
      l10nArgs: { time: formatTime(seek.from) },
      l10nId: "smart-actions-video-return",
      run: async () => {
        state.lastSeek = null;
        await actorFor(browser)
          ?.seek(seek.from)
          .catch(() => {});
        if (state.video) {
          state.video = {
            ...state.video,
            at: Date.now(),
            currentTime: seek.from,
          };
        }
        state.onChange(browser);
      },
      type: "jump_return",
    };
  },

  // For trying it out.
  _pageState: browser => pages.get(browser),
};
