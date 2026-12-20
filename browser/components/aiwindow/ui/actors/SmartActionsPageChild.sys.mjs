/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";

const lazy = XPCOMUtils.declareLazy({
  extractVideoMetadata:
    "moz-src:///toolkit/components/pageextractor/YouTubeExtraction.sys.mjs",
  getYouTubeContent:
    "moz-src:///toolkit/components/pageextractor/YouTubeExtraction.sys.mjs",
  isYouTubeWatchUrl:
    "moz-src:///toolkit/components/pageextractor/YouTubeExtraction.sys.mjs",
});

// How long a jump has to start scrolling, after which it counts as not found.
const SCROLL_WAIT_MS = 1000;
// How often a playing video says where it is, for the next chapter's skip.
const VIDEO_REPORT_MS = 15000;
// A chapter line in a description, like "3:21 Setup", "(02:43) The chart" or
// "1:02:03 - Wrap-up".
const CHAPTER_LINE =
  /^\s*[([]?((?:\d{1,2}:)?\d{1,2}:\d{2})[)\]]?\s*[-–—:|]?\s*(\S.*)$/;

/**
 * @param {string} timestamp - Like "1:02:03" or "3:21".
 * @returns {number} Its seconds.
 */
function seconds(timestamp) {
  return timestamp
    .split(":")
    .reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * @typedef {object} TargetPosition
 * @property {string} target - A #id, or text on the page.
 * @property {?number} top - Where it is from the top of the viewport, in CSS
 *   pixels, or null when the page doesn't have it.
 */

/**
 * Measures where the suggestions toolbar's jumps would go and how far they
 * scroll, and scrolls back.
 */
export class SmartActionsPageChild extends JSWindowActorChild {
  /** @type {?Promise<object>} */
  #scroll = null;

  /** @type {string[]} */
  #targets = [];

  #listening = false;

  #watchingVideo = false;

  #lastVideoReport = 0;

  /** @type {?{id: string, segments: Promise<object[]>}} */
  #transcript = null;

  receiveMessage({ name, data }) {
    switch (name) {
      case "SmartActionsPage:Measure":
        this.#targets = data.targets;
        this.#listen();
        return this.#measure();
      case "SmartActionsPage:ScrollTo":
        this.#smoothly(data.smooth, () =>
          this.contentWindow.scrollTo({ top: data.top })
        );
        return null;
      case "SmartActionsPage:WatchScroll":
        this.#scroll = this.#watchScroll(data ?? {});
        return null;
      case "SmartActionsPage:Scrolled":
        return this.#scroll;
      case "SmartActionsPage:Seek":
        return this.#seek(data.seconds);
      case "SmartActionsPage:Transcript":
        return this.#readTranscript();
      case "SmartActionsPage:Video":
        this.#watchVideo();
        return this.#video();
    }
    return null;
  }

  handleEvent(event) {
    switch (event.type) {
      case "scrollend":
        if (this.#targets.length) {
          this.sendAsyncMessage("SmartActionsPage:Measured", this.#measure());
        }
        break;
      default:
        // The video playing, pausing or seeking.
        if (
          event.type != "timeupdate" ||
          Date.now() - this.#lastVideoReport > VIDEO_REPORT_MS
        ) {
          this.#lastVideoReport = Date.now();
          this.sendAsyncMessage("SmartActionsPage:VideoChanged", this.#video());
        }
    }
  }

  #listen() {
    if (!this.#listening) {
      this.#listening = true;
      this.contentWindow.addEventListener("scrollend", this, {
        mozSystemGroup: true,
      });
    }
  }

  /**
   * @returns {{positions: TargetPosition[], room: number, scrollY: number,
   *   viewport: number}} Where each target is, and how much further down the
   *   page can scroll.
   */
  #measure() {
    const win = this.contentWindow;
    return {
      positions: this.#targets.map(target => {
        const rect = this.#find(target)?.getBoundingClientRect();
        return { target, top: rect ? Math.round(rect.top) : null };
      }),
      room: Math.round(win.scrollMaxY - win.scrollY),
      scrollY: Math.round(win.scrollY),
      viewport: win.innerHeight,
    };
  }

  /**
   * @param {string} target
   * @returns {?(Element|Range)} What a jump to the target scrolls to.
   */
  #find(target) {
    const doc = this.document;
    if (target.startsWith("#")) {
      try {
        return doc.getElementById(decodeURIComponent(target.slice(1)));
      } catch {
        return null;
      }
    }
    if (!doc.body) {
      return null;
    }
    const finder = Cc["@mozilla.org/embedcomp/rangefind;1"].createInstance(
      Ci.nsIFind
    );
    finder.caseSensitive = false;
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    const start = range.cloneRange();
    start.collapse(true);
    const end = range.cloneRange();
    end.collapse(false);
    return finder.Find(target.replace(/\s+/g, " "), range, start, end);
  }

  /**
   * Scrolls smoothly unless the user prefers reduced motion, the way the page
   * would with `scroll-behavior: smooth`.
   *
   * @param {boolean} smooth
   * @param {() => void} scroll
   */
  #smoothly(smooth, scroll) {
    const win = this.contentWindow;
    const root = this.document.documentElement;
    if (
      !smooth ||
      !root ||
      win.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      scroll();
      return;
    }
    const previous = root.style.scrollBehavior;
    root.style.scrollBehavior = "smooth";
    const restore = () => {
      win.clearTimeout(timer);
      win.removeEventListener("scrollend", restore);
      root.style.scrollBehavior = previous;
    };
    const timer = win.setTimeout(restore, 3000);
    win.addEventListener("scrollend", restore);
    scroll();
  }

  /**
   * @returns {?{description: string, length: number}} The current video's
   *   details from YouTube's player, which follows navigation within YouTube,
   *   or from the page's first load when that was the same video.
   */
  #playerDetails() {
    const id =
      URL.parse(this.document.documentURI)?.searchParams.get("v") ?? "";
    try {
      const player = this.document.getElementById("movie_player");
      const current = player
        ? Cu.waiveXrays(player).getPlayerResponse?.()?.videoDetails
        : null;
      const initial = Cu.waiveXrays(this.contentWindow).ytInitialPlayerResponse
        ?.videoDetails;
      const details = [current, initial].find(
        candidate => candidate?.videoId == id
      );
      return details
        ? {
            description: String(details.shortDescription ?? ""),
            length: Number(details.lengthSeconds ?? 0),
          }
        : null;
    } catch {
      // Not the player YouTube usually has.
      return null;
    }
  }

  /**
   * @returns {?HTMLVideoElement} The page's main video.
   */
  #player() {
    return (
      this.document.querySelector("video.html5-main-video") ??
      this.document.querySelector("video")
    );
  }

  /**
   * @returns {Array<{seconds: number, title: string}>} The video's chapters,
   *   from its description's timestamps or the page's chapter list.
   */
  #chapters() {
    const doc = this.document;
    const url = URL.parse(doc.documentURI);
    const { description } = lazy.extractVideoMetadata(
      doc,
      url?.searchParams.get("v") ?? ""
    );
    const parse = text =>
      (text ?? "")
        .split("\n")
        .map(line => CHAPTER_LINE.exec(line))
        .filter(Boolean)
        .map(([, time, title]) => ({
          seconds: seconds(time),
          title: title.trim(),
        }));
    let chapters = parse(description);
    if (chapters.length < 2) {
      // The player's own data has the whole description, which the page's
      // JSON-LD can leave out.
      chapters = parse(this.#playerDetails()?.description);
    }
    if (chapters.length < 2) {
      chapters = [
        ...doc.querySelectorAll("ytd-macro-markers-list-item-renderer"),
      ].map(item => ({
        seconds: seconds(item.querySelector("#time")?.textContent.trim() ?? ""),
        title: item.querySelector("h4")?.textContent.trim() ?? "",
      }));
    }
    return chapters
      .filter(({ title, seconds: start }) => title && !isNaN(start))
      .sort((a, b) => a.seconds - b.seconds);
  }

  /**
   * @returns {?{chapters: Array<{seconds: number, title: string}>,
   *   currentTime: number, duration: number, playing: boolean}} Where the
   *   page's video is, on a YouTube watch page.
   */
  #video() {
    const player = this.#player();
    if (
      !player ||
      !lazy.isYouTubeWatchUrl(URL.parse(this.document.documentURI))
    ) {
      return null;
    }
    // While an ad plays, the player's time is the ad's.
    const ad = !!this.document.querySelector(".html5-video-player.ad-showing");
    const length = this.#playerDetails()?.length ?? 0;
    return {
      chapters: this.#chapters(),
      currentTime: ad ? 0 : Math.round(player.currentTime),
      duration: length || (ad ? 0 : Math.round(player.duration || 0)),
      playing: !ad && !player.paused,
    };
  }

  #watchVideo() {
    const player = this.#player();
    if (this.#watchingVideo || !player) {
      return;
    }
    this.#watchingVideo = true;
    for (const type of ["pause", "play", "seeked", "timeupdate"]) {
      player.addEventListener(type, this, { mozSystemGroup: true });
    }
  }

  /**
   * @param {number} to - Where to seek the video to, in seconds.
   * @returns {?{from: number, to: number}} Where it was and is now.
   */
  #seek(to) {
    const player = this.#player();
    if (!player) {
      return null;
    }
    const from = Math.round(player.currentTime);
    player.currentTime = to;
    if (player.paused) {
      player.play().catch(() => {});
    }
    return { from, to };
  }

  /**
   * Reads the video's transcript once, as the page extractor does, which
   * opens and closes YouTube's transcript panel.
   *
   * @returns {Promise<Array<{seconds: number, text: string}>>}
   */
  #readTranscript() {
    const id =
      URL.parse(this.document.documentURI)?.searchParams.get("v") ?? "";
    if (this.#transcript?.id !== id) {
      this.#transcript = {
        id,
        segments: lazy
          .getYouTubeContent(this.document, { currentVideoId: id })
          .then(({ text }) =>
            (text.split("\nTranscript:\n\n")[1] ?? "")
              .split("\n")
              .map(line => /^\[([\d:]+)\] (.*)$/.exec(line))
              .filter(Boolean)
              .map(([, time, words]) => ({
                seconds: seconds(time),
                text: words,
              }))
          )
          .catch(() => []),
      };
    }
    const { segments } = this.#transcript;
    // Read again next time when the page hadn't rendered it yet.
    segments.then(read => {
      if (!read.length && this.#transcript?.segments === segments) {
        this.#transcript = null;
      }
    });
    return segments;
  }

  /**
   * @param {object} options
   * @param {boolean} [options.smooth] - Whether to scroll smoothly.
   * @param {string} [options.target] - What the jump goes to, flashed once
   *   there when it's an element.
   * @returns {Promise<object>} How far the page scrolls next, in CSS pixels,
   *   from where to where, where it ends as a percentage of how far it can
   *   scroll, and the viewport's height.
   */
  #watchScroll({ smooth = false, target }) {
    const win = this.contentWindow;
    const from = win.scrollY;
    if (smooth && !win.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // The navigation scrolls; the page's own scroll-behavior makes it smooth.
      this.#smoothly(true, () => {});
    }
    return new Promise(resolve => {
      const done = () => {
        win.clearTimeout(timer);
        win.removeEventListener("scrollend", done);
        const element = target?.startsWith("#") && this.#find(target);
        if (
          element &&
          !win.matchMedia("(prefers-reduced-motion: reduce)").matches
        ) {
          element.animate(
            [
              { outline: "3px solid rgba(144, 89, 255, 0.9)" },
              { outline: "3px solid rgba(144, 89, 255, 0)" },
            ],
            { duration: 900, iterations: 2 }
          );
        }
        resolve({
          distance: Math.round(Math.abs(win.scrollY - from)),
          from: Math.round(from),
          percent: win.scrollMaxY
            ? Math.round((100 * win.scrollY) / win.scrollMaxY)
            : 0,
          to: Math.round(win.scrollY),
          viewport: win.innerHeight,
        });
      };
      const timer = win.setTimeout(done, SCROLL_WAIT_MS);
      win.addEventListener("scrollend", done);
    });
  }
}
