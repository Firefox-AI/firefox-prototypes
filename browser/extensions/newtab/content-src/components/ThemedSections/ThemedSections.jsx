/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// eslint-disable-next-line no-unused-vars
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useSelector } from "react-redux";
import { actionCreators as ac, actionTypes as at } from "common/Actions.mjs";
import {
  WIDGET_REGISTRY,
  resolveWidgetFrame,
} from "common/WidgetsRegistry.mjs";
import { Travel } from "content-src/components/Widgets/Travel/Travel";
import {
  WIDGET_LOCATIONS,
  WidgetLocationContext,
} from "content-src/components/Widgets/WidgetPlacement";
import { ErrorBoundary } from "content-src/components/ErrorBoundary/ErrorBoundary";

const TRAVEL_ENTRY = WIDGET_REGISTRY.find(w => w.id === "travel");
const KAYAK_URL = "https://www.kayak.com/";
const SEARCH_ICON = "chrome://global/skin/icons/search-glass.svg";
const ARROW_PREVIOUS = "chrome://global/skin/icons/arrow-left.svg";
const ARROW_NEXT = "chrome://global/skin/icons/arrow-right.svg";
const DEFAULT_FAVICON = "chrome://global/skin/icons/defaultFavicon.svg";
const WIDGET_READY_TIMEOUT_MS = 4000;
const NO_WIDGETS = {};
const noop = () => {};
const COVER_PREF = "themedSections.coverRecentActivity";
const KIT_VIDEO =
  "chrome://newtab/content/data/content/assets/firefox-motion-curtain.webm";
const KIT_RATE = 0.8;
const LIFT_DELAY_MS = 1450;
const LIFT_MS = 1700;
const DROP_MS = 900;
const COVER_DELAY_MS = 350;
const HEM_LAG = 0.45;
const HEM_OVERSHOOT = 40;
const HEM_STEP = 10;
const NOSE_AT = 0.716;
const DECK_KIT_VIDEO =
  "chrome://newtab/content/data/content/assets/firefox-motion-logo-outro_lottie.webm";
const DECK_KIT_START_S = 0.55;
const DECK_KIT_OVERSHOOT = 0.12;
const DECK_KIT_RESET_MS = 450;
const DECK_HOLD_MS = 300;
const DECK_DEAL_SPAN_S = 0.6;
const DECK_FAN = 6;
const DECK_TINTS = 6;

let playingKit = null;

const easeInOut = t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

// How far the hem has risen at x for progress 0 to 1. The hem leaves first at
// cloth.lead and the rest follows.
function liftAt(cloth, x, progress) {
  const local =
    progress * (1 + HEM_LAG) -
    (HEM_LAG * Math.abs(x - cloth.lead)) / cloth.width;
  return (
    (cloth.height + HEM_OVERSHOOT) * easeInOut(Math.min(1, Math.max(0, local)))
  );
}

function hemPath(cloth, progress) {
  const { width, height } = cloth;
  let d = `M0 0H${width}`;
  for (let x = width; x > 0; x -= HEM_STEP) {
    d += `L${x} ${(height - liftAt(cloth, x, progress)).toFixed(1)}`;
  }
  return `path("${d}L0 ${(height - liftAt(cloth, 0, progress)).toFixed(1)}Z")`;
}

// One curtain per section, shared by its covered parts. setOpen(true) is
// called once the curtain has cleared and setOpen(false) as it starts to drop.
function createCurtain(setOpen) {
  const els = {};
  const bind = slot => node => {
    els[slot] = node;
  };
  let cloths = [];
  let progress = 0;
  let target = 0;
  let fromProgress = 0;
  let fromTime = 0;
  let frame = 0;
  let active = false;
  let lifted = false;
  let revealedAt = 0;
  let openTimer = 0;
  let closeTimer = 0;

  const reduced = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const zones = () => [els.listZone, els.tilesZone].filter(Boolean);
  const holds = node => !!node && zones().some(zone => zone.contains(node));
  const hovered = () => zones().some(zone => zone.matches(":hover"));

  const resetKit = () => {
    if (els.kit) {
      els.kit.pause();
      els.kit.currentTime = 0;
    }
  };

  const playKit = () => {
    const { kit } = els;
    if (!kit) {
      return;
    }
    if (playingKit !== kit) {
      playingKit?.pause();
      playingKit = kit;
    }
    kit.currentTime = 0;
    kit.playbackRate = KIT_RATE;
    kit.play().catch(noop);
  };

  const measure = () => {
    cloths = [
      [els.listCloth, NOSE_AT, els.kit],
      [els.tilesCloth, 0, null],
    ]
      .filter(([node]) => node)
      .map(([node, lead, kit]) => ({
        node,
        kit,
        width: node.clientWidth,
        height: node.clientHeight,
        lead: lead * node.clientWidth,
      }));
  };

  const draw = () => {
    for (const cloth of cloths) {
      cloth.node.style.clipPath = progress ? hemPath(cloth, progress) : "";
      if (cloth.kit) {
        cloth.kit.style.transform = progress
          ? `translateY(${-liftAt(cloth, cloth.lead, progress).toFixed(1)}px)`
          : "";
      }
    }
  };

  const step = () => {
    const duration =
      (target > fromProgress ? LIFT_MS : DROP_MS) *
      Math.abs(target - fromProgress);
    const k = Math.min(1, (performance.now() - fromTime) / (duration || 1));
    progress = k === 1 ? target : fromProgress + (target - fromProgress) * k;
    draw();
    if (k < 1) {
      frame = requestAnimationFrame(step);
      return;
    }
    frame = 0;
    if (progress === 1) {
      setOpen(true);
    }
    if (progress === 1 || !active) {
      resetKit();
    }
  };

  const animateTo = next => {
    if (next === 0) {
      setOpen(false);
    }
    if (next === target && (frame || progress === next)) {
      return;
    }
    target = next;
    fromProgress = progress;
    fromTime = performance.now();
    measure();
    if (!frame) {
      frame = requestAnimationFrame(step);
    }
  };

  // Reduced motion: the cloth stays whole and CSS fades it.
  const settle = isOpen => {
    cancelAnimationFrame(frame);
    frame = 0;
    measure();
    progress = 0;
    target = 0;
    draw();
    setOpen(isOpen);
  };

  const openNow = () => {
    openTimer = 0;
    lifted = true;
    els.kit?.pause();
    if (reduced()) {
      settle(true);
    } else {
      animateTo(1);
    }
  };

  const closeNow = () => {
    active = false;
    lifted = false;
    if (reduced()) {
      settle(false);
      resetKit();
      return;
    }
    els.kit?.pause();
    if (progress === 0 && target === 0) {
      resetKit();
    }
    animateTo(0);
  };

  const reveal = () => {
    clearTimeout(closeTimer);
    if (active && (openTimer || lifted)) {
      return;
    }
    const still = reduced();
    if (!active) {
      active = true;
      revealedAt = performance.now();
      if (!still) {
        playKit();
      }
    }
    const waited = performance.now() - revealedAt;
    openTimer = setTimeout(
      openNow,
      still ? 0 : Math.max(0, LIFT_DELAY_MS - waited)
    );
  };

  const cover = () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    openTimer = 0;
    closeTimer = setTimeout(closeNow, COVER_DELAY_MS);
  };

  const zone = {
    onPointerEnter: reveal,
    onPointerLeave: () => {
      if (!holds(document.activeElement)) {
        cover();
      }
    },
    onFocus: reveal,
    onBlur: event => {
      if (!holds(event.relatedTarget) && !hovered()) {
        cover();
      }
    },
    onKeyDown: event => {
      if (event.key === "Escape" && active) {
        event.target.blur();
        cover();
      }
    },
  };

  return {
    refs: {
      listCloth: bind("listCloth"),
      tilesCloth: bind("tilesCloth"),
      kit: bind("kit"),
      button: bind("button"),
    },
    listZone: { ref: bind("listZone"), ...zone },
    tilesZone: { ref: bind("tilesZone"), ...zone },
    pin: () => {
      els.button?.focus();
      reveal();
    },
    destroy: () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      cancelAnimationFrame(frame);
      if (playingKit === els.kit) {
        playingKit = null;
      }
    },
  };
}

// The fabric over one covered part. The first covered part of a section is
// the button; Kit stands on the list's curtain only.
function Curtain({ curtain, part, isOpen, isButton }) {
  const className = `themed-curtain${isOpen ? " is-open" : ""}`;
  const cloth = (
    <span className="themed-curtain-cloth" ref={curtain.refs[`${part}Cloth`]}>
      {isButton && <span className="themed-curtain-hint">Hover to show</span>}
    </span>
  );
  if (!isButton) {
    return (
      <div className={className} aria-hidden="true" onClick={curtain.pin}>
        {cloth}
      </div>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-label="Show recent activity"
      aria-expanded={isOpen}
      ref={curtain.refs.button}
      onClick={curtain.pin}
    >
      {cloth}
      {part === "list" && (
        <video
          className="themed-curtain-kit"
          src={KIT_VIDEO}
          muted={true}
          playsInline={true}
          preload="metadata"
          tabIndex={-1}
          aria-hidden="true"
          ref={curtain.refs.kit}
        />
      )}
    </button>
  );
}

function useOpenLink(dispatch) {
  return useCallback(
    (url, event) => {
      event.preventDefault();
      const { altKey, button, ctrlKey, metaKey, shiftKey } = event;
      dispatch(
        ac.OnlyToMain({
          type: at.OPEN_LINK,
          data: { url, event: { altKey, button, ctrlKey, metaKey, shiftKey } },
        })
      );
    },
    [dispatch]
  );
}

function Icon({ src, className }) {
  const [failed, setFailed] = useState(false);
  return (
    <img
      className={`${className}${failed ? " is-default" : ""}`}
      src={failed ? DEFAULT_FAVICON : src}
      alt=""
      onError={() => setFailed(true)}
    />
  );
}

function siteIcon(url) {
  try {
    return `${new URL(url).origin}/favicon.ico`;
  } catch {
    return DEFAULT_FAVICON;
  }
}

function ListRow({ entry, openLink }) {
  return (
    <a
      className="themed-row"
      href={entry.url}
      onClick={event => openLink(entry.url, event)}
    >
      {entry.query ? (
        <img className="themed-row-icon is-search" src={SEARCH_ICON} alt="" />
      ) : (
        <Icon className="themed-row-icon" src={`page-icon:${entry.url}`} />
      )}
      <span className="themed-row-text">
        <span className="themed-row-title">{entry.query || entry.title}</span>
        {!entry.query && (
          <span className="themed-row-site">{entry.siteName}</span>
        )}
      </span>
    </a>
  );
}

// One scrolling column. has-more-below drives the fade at the bottom edge.
function HistoryList({ entries, label, openLink, curtain, isOpen }) {
  const listRef = useRef(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const update = useCallback(() => {
    const list = listRef.current;
    if (list) {
      setMoreBelow(list.scrollHeight - list.scrollTop - list.clientHeight > 1);
    }
  }, []);
  useEffect(() => {
    update();
    const observer = new ResizeObserver(update);
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [update, entries.length]);

  return (
    <div className="themed-part themed-part-list" data-part="history-list">
      <p className="themed-part-label">{label}</p>
      <div className="themed-coverable" {...curtain?.listZone}>
        {curtain && (
          <Curtain
            curtain={curtain}
            part="list"
            isOpen={isOpen}
            isButton={true}
          />
        )}
        <div
          className={`themed-list${moreBelow ? " has-more-below" : ""}`}
          ref={listRef}
          onScroll={update}
          inert={!!curtain && !isOpen}
        >
          {entries.map(entry => (
            <ListRow key={entry.url} entry={entry} openLink={openLink} />
          ))}
        </div>
      </div>
    </div>
  );
}

// Same structure as DSCard's medium card: image, title, source row.
function ImageUnit({
  url,
  image,
  title,
  source,
  iconSrc,
  openLink,
  onImageError,
}) {
  return (
    <a
      className="themed-unit"
      href={url}
      title={title}
      onClick={event => openLink(url, event)}
    >
      <div className="themed-unit-image">
        <img src={image} alt="" onError={onImageError} />
      </div>
      <div className="themed-unit-meta">
        <h3 className="themed-unit-title">{title}</h3>
        <div className="themed-unit-footer">
          <Icon className="themed-unit-icon" src={iconSrc} />
          <p className="themed-unit-source">{source}</p>
        </div>
      </div>
    </a>
  );
}

// Same structure as DSCard's small card: image beside title and source row.
function SmallUnit({ url, image, title, source, iconSrc, openLink }) {
  return (
    <a
      className="themed-small"
      href={url}
      title={title}
      onClick={event => openLink(url, event)}
    >
      <div className="themed-small-image">
        <img src={image} alt="" />
      </div>
      <div className="themed-small-meta">
        <h3 className="themed-unit-title">{title}</h3>
        <div className="themed-unit-footer">
          <Icon className="themed-unit-icon" src={iconSrc} />
          <p className="themed-unit-source">{source}</p>
        </div>
      </div>
    </a>
  );
}

// Large, stack, then the widget when there is one. After the widget the
// order flips to stack, large so the row does not repeat itself.
function buildColumns(stories, hasWidget) {
  const columns = [];
  let widgetPlaced = !hasWidget;
  let next = "large";
  let index = 0;
  while (index < stories.length) {
    if (next === "stack" && stories.length - index >= 2) {
      columns.push({ type: "stack", stories: stories.slice(index, index + 2) });
      index += 2;
      next = "large";
    } else {
      columns.push({ type: "large", story: stories[index] });
      index += 1;
      next = "stack";
    }
    if (!widgetPlaced && columns.length === 2) {
      columns.push({ type: "widget" });
      widgetPlaced = true;
      next = "stack";
    }
  }
  if (!widgetPlaced) {
    columns.push({ type: "widget" });
  }
  return columns;
}

// One row of fixed-width columns that scrolls sideways. has-more-start and
// has-more-end drive the edge fades and which arrow shows.
function Track({
  label,
  count,
  children,
  covered = false,
  wrapClass = "",
  wrapProps,
  overlay = null,
}) {
  const trackRef = useRef(null);
  const [more, setMore] = useState({ start: false, end: false });

  const update = useCallback(() => {
    const track = trackRef.current;
    if (!track) {
      return;
    }
    // Measured from layout: a stacked deck's transforms shrink scrollWidth.
    const { firstElementChild: first, lastElementChild: last } = track;
    const width = last
      ? last.offsetLeft + last.offsetWidth + first.offsetLeft
      : 0;
    const start = track.scrollLeft > 1;
    const end = width - track.clientWidth - track.scrollLeft > 1;
    setMore(prev =>
      prev.start === start && prev.end === end ? prev : { start, end }
    );
  }, []);

  useEffect(() => {
    update();
    const observer = new ResizeObserver(update);
    observer.observe(trackRef.current);
    return () => observer.disconnect();
  }, [update, count, covered]);

  const columnOffsets = () => {
    const track = trackRef.current;
    const columns = [...track.children];
    const inset = columns[0].offsetLeft;
    return {
      track,
      view: track.clientWidth - 2 * inset,
      columns: columns.map(column => ({
        start: column.offsetLeft - inset,
        end: column.offsetLeft - inset + column.offsetWidth,
      })),
    };
  };

  const step = direction => {
    const { track, view, columns } = columnOffsets();
    const target =
      direction > 0
        ? columns.find(column => column.end > track.scrollLeft + view + 1)
        : columns.find(column => column.start >= track.scrollLeft - view - 1);
    if (target) {
      track.scrollTo({ left: target.start });
    }
  };

  const revealFocused = event => {
    if (!event.target.matches(":focus-visible")) {
      return;
    }
    const { track, view, columns } = columnOffsets();
    const index = [...track.children].findIndex(column =>
      column.contains(event.target)
    );
    const column = columns[index];
    if (
      column &&
      (column.start < track.scrollLeft - 1 ||
        column.end > track.scrollLeft + view + 1)
    ) {
      track.scrollTo({ left: column.start });
    }
  };

  return (
    <div className="themed-part themed-part-track">
      {label && <p className="themed-part-label">{label}</p>}
      <div className={`themed-track-wrap ${wrapClass}`} {...wrapProps}>
        {overlay}
        {more.start && !covered && (
          <moz-button
            type="primary"
            className="themed-track-arrow is-previous"
            iconSrc={ARROW_PREVIOUS}
            data-l10n-id="newtab-carousel-previous"
            onClick={() => step(-1)}
          ></moz-button>
        )}
        <div
          className={`themed-track${
            more.start && !covered ? " has-more-start" : ""
          }${more.end && !covered ? " has-more-end" : ""}`}
          ref={trackRef}
          onScroll={update}
          onFocus={revealFocused}
          inert={covered}
        >
          {children}
        </div>
        {more.end && !covered && (
          <moz-button
            type="primary"
            className="themed-track-arrow is-next"
            iconSrc={ARROW_NEXT}
            data-l10n-id="newtab-carousel-next"
            onClick={() => step(1)}
          ></moz-button>
        )}
      </div>
    </div>
  );
}

// The stack of a history-only section. The cards rest under the cover; deal()
// lays them out along the track while Kit crosses the visible row, and
// stack() gathers them again once the pointer and focus have been away for
// DECK_HOLD_MS.
function createDeck(setDealt, setVisible) {
  const els = {};
  let dealt = false;
  let holdTimer = 0;
  let resetTimer = 0;
  let observer = null;

  const reduced = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const holds = node => !!node && !!els.wrap?.contains(node);
  const clear = () => {
    clearTimeout(holdTimer);
    clearTimeout(resetTimer);
  };

  const fit = () => {
    const { wrap, kit } = els;
    const card = wrap?.querySelector(".themed-deck-card");
    if (!card) {
      return;
    }
    const width = wrap.clientWidth;
    const gap = parseFloat(getComputedStyle(card.parentNode).columnGap) || 0;
    setVisible(Math.max(1, Math.ceil(width / (card.offsetWidth + gap))));
    if (kit) {
      const travel =
        width - kit.offsetLeft - (1 - DECK_KIT_OVERSHOOT) * kit.offsetWidth;
      wrap.style.setProperty("--deck-kit-travel", `${travel.toFixed(1)}px`);
    }
  };

  const deal = () => {
    clear();
    if (dealt) {
      return;
    }
    dealt = true;
    setDealt(true);
    const { kit } = els;
    if (kit) {
      kit.style.opacity = "";
      if (!reduced()) {
        kit.currentTime = DECK_KIT_START_S;
        kit.play().catch(noop);
      }
    }
  };

  const stack = () => {
    clear();
    if (!dealt) {
      return;
    }
    holdTimer = setTimeout(() => {
      dealt = false;
      // The track keeps its scroll position while stacked unless it is reset.
      els.wrap
        ?.querySelector(".themed-track")
        ?.scrollTo({ left: 0, behavior: "instant" });
      setDealt(false);
      const { kit } = els;
      if (!kit) {
        return;
      }
      kit.pause();
      kit.style.opacity = "0";
      resetTimer = setTimeout(() => {
        kit.currentTime = 0;
        kit.style.opacity = "";
      }, DECK_KIT_RESET_MS);
    }, DECK_HOLD_MS);
  };

  return {
    kit: node => {
      els.kit = node;
    },
    cover: {
      ref: node => {
        els.cover = node;
      },
      onPointerEnter: deal,
      onClick: () => {
        els.cover?.focus();
        deal();
      },
    },
    wrap: {
      ref: node => {
        els.wrap = node;
        observer?.disconnect();
        observer = null;
        if (node) {
          observer = new ResizeObserver(fit);
          observer.observe(node);
        }
      },
      onPointerEnter: () => {
        if (dealt) {
          clear();
        }
      },
      onPointerLeave: () => {
        if (!holds(document.activeElement)) {
          stack();
        }
      },
      onFocus: deal,
      onBlur: event => {
        if (!holds(event.relatedTarget) && !els.wrap?.matches(":hover")) {
          stack();
        }
      },
      onKeyDown: event => {
        if (event.key === "Escape" && dealt) {
          document.activeElement?.blur();
          stack();
        }
      },
    },
    destroy: () => {
      clear();
      observer?.disconnect();
    },
  };
}

function DeckCard({ entry, index, delayIndex, openLink }) {
  const [failed, setFailed] = useState(false);
  const site = entry.query ? "Search" : entry.siteName;
  const initial = entry.query ? "?" : site.charAt(0).toUpperCase();
  const title = entry.query || entry.title;
  return (
    <a
      className="themed-deck-card"
      href={entry.url}
      title={title}
      data-part="history-deck"
      data-tint={index % DECK_TINTS}
      style={{
        "--deck-x": index,
        "--deck-i": Math.min(index, DECK_FAN - 1),
        "--deck-n": delayIndex,
      }}
      onClick={event => openLink(entry.url, event)}
    >
      <span className="themed-deck-media">
        {entry.image && !failed ? (
          <img src={entry.image} alt="" onError={() => setFailed(true)} />
        ) : (
          <span className="themed-deck-glyph">{initial}</span>
        )}
      </span>
      <span className="themed-deck-title">{title}</span>
      <span className="themed-deck-site">
        <span className="themed-deck-fav">{initial}</span>
        <span className="themed-deck-site-name">{site}</span>
      </span>
    </a>
  );
}

// A history-only section: every entry is a card. With the cover on, the cards
// are one stack until hover or focus deals them.
function HistoryDeck({ section, coverOn, openLink, dispatch }) {
  const { entries, historyCount, historyKeyword } = section;
  const [dealt, setDealt] = useState(false);
  const [visible, setVisible] = useState(DECK_FAN);
  const deck = useMemo(() => createDeck(setDealt, setVisible), []);
  useEffect(() => deck.destroy, [deck]);

  const count = entries.length;
  const shown = Math.min(visible, count);
  const step = shown > 1 ? DECK_DEAL_SPAN_S / (shown - 1) : 0;
  const openHistory = event => {
    event.preventDefault();
    dispatch(
      ac.OnlyToMain({
        type: at.THEMED_SECTIONS_OPEN_HISTORY,
        data: { keyword: historyKeyword },
      })
    );
  };

  return (
    <Track
      label="Recent activity"
      count={count}
      covered={coverOn && !dealt}
      wrapClass={`themed-deck${coverOn ? " has-cover" : ""}${
        dealt ? " is-dealt" : ""
      }`}
      wrapProps={
        coverOn ? { ...deck.wrap, style: { "--deck-step": `${step}s` } } : null
      }
      overlay={
        coverOn && (
          <>
            <button
              type="button"
              className="themed-deck-cover"
              aria-label={`Show ${count} pages you visited`}
              aria-expanded={dealt}
              {...deck.cover}
            >
              <span className="themed-deck-count">
                {count} pages you visited
              </span>
              <span className="themed-deck-hint">Hover to show</span>
            </button>
            <video
              className="themed-deck-kit"
              src={DECK_KIT_VIDEO}
              muted={true}
              playsInline={true}
              preload="auto"
              tabIndex={-1}
              aria-hidden="true"
              ref={deck.kit}
            />
          </>
        )
      }
    >
      {entries.map((entry, index) => (
        <DeckCard
          key={entry.url}
          entry={entry}
          index={index}
          delayIndex={Math.min(index, shown - 1)}
          openLink={openLink}
        />
      ))}
      {historyCount > count && (
        <div className="themed-deck-more">
          <a
            className="themed-deck-more-link"
            href="about:firefoxview#history"
            onClick={openHistory}
            onAuxClick={openHistory}
          >
            See history
          </a>
        </div>
      )}
    </Track>
  );
}

function KayakCard({ dispatch }) {
  const openLink = useOpenLink(dispatch);
  return (
    <div className="kayak-card">
      <p className="kayak-card-name">Kayak</p>
      <p className="kayak-card-line">Search flights</p>
      <div className="kayak-card-fields" aria-hidden="true">
        <div className="kayak-card-field">From</div>
        <div className="kayak-card-field">To</div>
        <div className="kayak-card-field is-wide">Dates</div>
      </div>
      <moz-button
        className="kayak-card-button"
        type="primary"
        onClick={event => openLink(KAYAK_URL, event)}
      >
        Search flights
      </moz-button>
    </div>
  );
}

// Shows the placeholder, then the Travel widget if its frame is ready in
// time, otherwise the mock card, which then stays for this page.
function WidgetSlot({ dispatch }) {
  const prefs = useSelector(state => state.Prefs.values);
  const framedWidgets = useSelector(state => state.FramedWidgets);
  const frameState = resolveWidgetFrame(
    TRAVEL_ENTRY,
    prefs,
    framedWidgets
  ).state;
  const slotRef = useRef(null);
  const [shown, setShown] = useState(
    frameState === "ok" ? "loading" : "kayak-card"
  );

  useEffect(() => {
    if (frameState !== "ok") {
      setShown("kayak-card");
    }
  }, [frameState]);

  useEffect(() => {
    if (shown !== "loading") {
      return undefined;
    }
    const slot = slotRef.current;
    const check = () => {
      if (slot.querySelector(".travel[data-ready]")) {
        setShown("travel");
      }
    };
    const observer = new MutationObserver(check);
    observer.observe(slot, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-ready"],
    });
    check();
    const timer = setTimeout(
      () => setShown("kayak-card"),
      WIDGET_READY_TIMEOUT_MS
    );
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [shown]);

  return (
    <div
      className="themed-widget-slot"
      data-part="widget"
      data-col="widget"
      data-widget={shown}
      ref={slotRef}
    >
      {shown === "kayak-card" ? (
        <KayakCard dispatch={dispatch} />
      ) : (
        <WidgetLocationContext.Provider value={WIDGET_LOCATIONS.STORY_CARD}>
          <ErrorBoundary className="widget-error-fallback">
            <Travel
              dispatch={dispatch}
              handleUserInteraction={noop}
              widgetEnabledMap={NO_WIDGETS}
              widgetsMayBeMaximized={false}
            />
          </ErrorBoundary>
        </WidgetLocationContext.Provider>
      )}
    </div>
  );
}

function SuggestedSearches({ searches, dispatch }) {
  const runSearch = useCallback(
    (search, event) => {
      const { button, shiftKey, ctrlKey, metaKey, altKey } = event;
      dispatch(
        ac.OnlyToMain({
          type: at.THEMED_SECTIONS_OPEN_SEARCH,
          data: {
            search,
            eventInfo: { button, shiftKey, ctrlKey, metaKey, altKey },
          },
        })
      );
    },
    [dispatch]
  );
  return (
    <div className="themed-searches" data-part="searches">
      <span className="themed-searches-label">Search for</span>
      {searches.map(search => (
        <moz-button
          key={search}
          className="themed-search-button"
          type="default"
          iconSrc={SEARCH_ICON}
          title={`Search for ${search}`}
          onClick={event => runSearch(search, event)}
        >
          <span className="themed-search-text">{search}</span>
        </moz-button>
      ))}
    </div>
  );
}

function ThemedSection({ section, dispatch }) {
  const openLink = useOpenLink(dispatch);
  const { entries, stories, widget, searches, historyOnly } = section;
  const coverOn = useSelector(state => state.Prefs.values[COVER_PREF]);
  const [isOpen, setOpen] = useState(false);
  const curtain = useMemo(() => createCurtain(setOpen), []);
  useEffect(() => curtain.destroy, [curtain]);
  const cover = coverOn ? curtain : null;

  const list = historyOnly ? [] : entries;
  const hasWidget = widget?.id === TRAVEL_ENTRY?.id;
  const columns = historyOnly ? [] : buildColumns(stories, hasWidget);
  const storyProps = story => ({
    url: story.url,
    image: story.image,
    title: story.title,
    source: story.publisher,
    iconSrc: story.icon || siteIcon(story.url),
    openLink,
  });

  return (
    <section
      className={`themed-section${historyOnly ? " is-history-only" : ""}`}
      data-broad={section.broad}
      data-specific={section.specific}
    >
      <header className="themed-section-header">
        <p className="themed-section-caption">{section.caption}</p>
        <h2 className="themed-section-heading">{section.heading}</h2>
      </header>
      <div className={`themed-section-row${list.length ? "" : " no-list"}`}>
        {!!list.length && (
          <HistoryList
            entries={list}
            label="Recent activity"
            openLink={openLink}
            curtain={cover}
            isOpen={isOpen}
          />
        )}
        {historyOnly && (
          <HistoryDeck
            section={section}
            coverOn={!!coverOn}
            openLink={openLink}
            dispatch={dispatch}
          />
        )}
        {!!columns.length && (
          <Track label="" count={columns.length}>
            {columns.map((column, index) => {
              switch (column.type) {
                case "widget":
                  return <WidgetSlot key="widget" dispatch={dispatch} />;
                case "stack":
                  return (
                    <div
                      className="themed-col"
                      key={index}
                      data-col="stack"
                      data-part="stories"
                    >
                      {column.stories.map(story => (
                        <SmallUnit key={story.url} {...storyProps(story)} />
                      ))}
                    </div>
                  );
                default:
                  return (
                    <div
                      className="themed-col"
                      key={index}
                      data-col="large"
                      data-part="stories"
                    >
                      <ImageUnit {...storyProps(column.story)} />
                    </div>
                  );
              }
            })}
          </Track>
        )}
      </div>
      {!!searches.length && (
        <SuggestedSearches searches={searches} dispatch={dispatch} />
      )}
    </section>
  );
}

// The active dot is the section with the most height on screen. A tie goes
// to the first section, or to the last once the page is scrolled past the
// first.
function SectionDots({ sections, containerRef }) {
  const [active, setActive] = useState(0);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const nodes = [...(containerRef.current?.children ?? [])];
      if (!nodes.length) {
        return;
      }
      const visible = nodes.map(node => {
        const rect = node.getBoundingClientRect();
        return Math.max(
          0,
          Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0)
        );
      });
      const most = Math.max(...visible);
      const tied = visible.flatMap((height, index) =>
        most - height < 1 ? [index] : []
      );
      const last = nodes.length - 1;
      setActive(tied.includes(last) && !tied.includes(0) ? last : tied[0]);
    };
    const schedule = () => {
      if (!frame) {
        frame = requestAnimationFrame(measure);
      }
    };
    const options = { capture: true, passive: true };
    schedule();
    window.addEventListener("scroll", schedule, options);
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule, options);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
    };
  }, [containerRef, sections.length]);

  const goTo = index => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    containerRef.current?.children[index]?.scrollIntoView({
      behavior: reduce.matches ? "auto" : "smooth",
      block: "start",
    });
  };

  // .container is a containing block for fixed boxes, so the dots mount on
  // the body.
  return createPortal(
    <nav className="themed-dots" aria-label="Sections">
      {sections.map((section, index) => (
        <button
          key={section.specific}
          type="button"
          className={`themed-dot${index === active ? " is-active" : ""}`}
          aria-label={section.navTitle}
          aria-current={index === active ? "true" : undefined}
          onClick={() => goTo(index)}
        >
          <span className="themed-dot-label" aria-hidden="true">
            {section.navTitle}
          </span>
        </button>
      ))}
    </nav>,
    document.body
  );
}

function ThemedSections({ dispatch }) {
  const { sections, labelSource } = useSelector(state => state.ThemedSections);
  const containerRef = useRef(null);
  useEffect(() => {
    dispatch(ac.OnlyToMain({ type: at.THEMED_SECTIONS_REQUEST }));
  }, [dispatch]);

  if (!sections.length) {
    return null;
  }
  return (
    <div className="content-full-width">
      <div
        className="themed-sections"
        data-label-source={labelSource}
        ref={containerRef}
      >
        {sections.map(section => (
          <ThemedSection
            key={section.specific}
            section={section}
            dispatch={dispatch}
          />
        ))}
      </div>
      {sections.length > 1 && (
        <SectionDots sections={sections} containerRef={containerRef} />
      )}
    </div>
  );
}

export { ThemedSections };
