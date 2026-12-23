import { Link, useParams, useLocation, useNavigate } from "react-router-dom";
import { useState, useEffect, useLayoutEffect, useRef, useMemo, React, Fragment } from "react";
import axios from "axios";
import { siteConfig, getBible, getBibleUrlForLanguage } from "../config/siteConfig";
import { getTranslation } from '../config/SiteTranslations';
import { getCacheData, addDataIntoCache, getLanguage, getLanguage2, isSplitViewEnabled, areReferencesEnabled, formatVerseRange } from '../config/Utils';
import {
  getHighlightForVerse,
  getNoteForVerse,
  getNotesForVerse,
  isBookmarked,
  getBookmarkForVerse,
  getBookmarksForVerse,
  removeBookmark,
  addToHistory,
  addNote,
  removeNote,
  parseVerseId,
  getBookmarksForChapter,
  getNotesForChapter,
  getHighlightsForChapter,
  onVerseStorageChange,
} from '../config/VerseStorage';
import { getCrossReferencesForBook } from '../config/CrossReferenceLoader';
import CrossReferenceVerse from "./CrossReferenceVerse";
import VerseActionToolbar from "./VerseActionToolbar";
import GlobalNoteTooltip from "./GlobalNoteTooltip";
import NoteEditor from "./NoteEditor";
import AiSummaryCard from "./AiSummaryCard";
import './Content.css';

// Helper function to parse verse parameter like "4" or "4-7" (handles whitespace and reversed ranges)
function parseVerseRange(verseParam) {
  if (!verseParam) return [];
  const cleaned = String(verseParam).trim();
  const parts = cleaned.split('-').map(p => Number(p.trim()));
  if (parts.length === 1 && Number.isInteger(parts[0]) && parts[0] > 0) {
    return [parts[0], parts[0]]; // It's a single verse
  }
  if (
    parts.length === 2 &&
    Number.isInteger(parts[0]) &&
    Number.isInteger(parts[1]) &&
    parts[0] > 0 &&
    parts[1] > 0
  ) {
    return parts[0] <= parts[1] ? [parts[0], parts[1]] : [parts[1], parts[0]];
  }
  return []; // Invalid format
}

// Find the DOM card element covering a specific verse number inside a container
function findVerseElement(container, verseNum) {
  if (!container || !verseNum) return null;
  const direct = container.querySelector(`[data-verse-start="${verseNum}"]`);
  if (direct) return direct;

  const cards = container.querySelectorAll('[data-verse-start][data-verse-end]');
  for (const card of cards) {
    const start = Number(card.getAttribute('data-verse-start'));
    const end = Number(card.getAttribute('data-verse-end'));
    if (verseNum >= start && verseNum <= end) {
      return card;
    }
  }
  return null;
}

function getStickyHeaderHeight() {
  const header = document.querySelector('nav.sticky-top');
  return header ? header.getBoundingClientRect().height : 0;
}

function getWindowTargetY(el) {
  if (!el) return 0;
  const headerHeight = getStickyHeaderHeight();
  const rect = el.getBoundingClientRect();
  const usableHeight = Math.max(window.innerHeight - headerHeight, 100);
  const rawY = rect.height >= usableHeight - 32
    ? window.scrollY + rect.top - headerHeight - 16
    : window.scrollY + rect.top - headerHeight - (usableHeight - rect.height) / 2;
  return Math.max(0, rawY);
}

function scrollWindowToElement(el, behavior = 'auto') {
  if (!el) return null;
  const targetY = getWindowTargetY(el);
  window.scrollTo({ top: targetY, behavior });
  return targetY;
}

function getContainerTargetTop(container, el) {
  if (!container || !el) return 0;
  const containerRect = container.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const relativeTop = elRect.top - containerRect.top + container.scrollTop;
  const rawTop = elRect.height >= container.clientHeight - 16
    ? relativeTop - 8
    : relativeTop - (container.clientHeight / 2) + (elRect.height / 2);
  return Math.max(0, rawTop);
}

function scrollContainerToElement(container, el, behavior = 'auto') {
  if (!container || !el) return null;
  const targetTop = getContainerTargetTop(container, el);
  container.scrollTo({ top: targetTop, behavior });
  return targetTop;
}

function isBodyScrollLockedByModal() {
  return (
    document.body.classList.contains('modal-open') ||
    document.body.style.overflow === 'hidden' ||
    Boolean(document.querySelector('.modal.show'))
  );
}

function Content({ book, chapter, verse, onLoadingChange }) {
  let params = { book, chapter, verse };
  const location = useLocation();
  const navigate = useNavigate();

  // --- STATE ---
  const [chaptername, setChaptername] = useState("");
  const [activeCrossReference, setActiveCrossReference] = useState({});
  const [expandedReferences, setExpandedReferences] = useState({});
  const [verseReferencesToggledOn, setVerseReferencesToggledOn] = useState(new Set()); // Verses with references explicitly toggled ON (only used when global is OFF)
  const [bibleData, setBibleData] = useState(null);
  const [bibleData2, setBibleData2] = useState(null);
  const [isSplitView, setIsSplitView] = useState(isSplitViewEnabled());
  const [titlesData, setTitlesData] = useState(null);
  const [headingsData, setHeadingsData] = useState(null);
  const [crossRefData, setCrossRefData] = useState(null);
  const [introData, setIntroData] = useState(null);
  const [currentTheme, setCurrentTheme] = useState(localStorage.getItem('theme') || 'light');

  // Selection state for multi-verse actions
  const [selectedVerses, setSelectedVerses] = useState([]);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  // Note popover state (for editing)
  const [activeNotePopover, setActiveNotePopover] = useState(null); // { verseNum, note }
  const [editingNoteContent, setEditingNoteContent] = useState('');
  const [isEditingNote, setIsEditingNote] = useState(false);

  // Note tooltip state (for quick preview - rendered at top level)
  const [hoverNoteTooltip, setHoverNoteTooltip] = useState(null); // { note, x, y }
  const [aiSummaries, setAiSummaries] = useState([]); // last 3 generated summary snapshots
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

  const [chapterUserData, setChapterUserData] = useState({ bookmarks: [], notes: [], highlights: [] });
  const [loadedUserDataKey, setLoadedUserDataKey] = useState(null);
  const [loadedHeadingsBook, setLoadedHeadingsBook] = useState(null);
  const [loadedCrossRefsBook, setLoadedCrossRefsBook] = useState(null);
  const [settingsTick, setSettingsTick] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [loadError2, setLoadError2] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const currentChapterKey = `${params.book}/${params.chapter}`;
  const currentBookKey = String(params.book);
  const isUserDataLoaded = loadedUserDataKey === currentChapterKey;
  const isPane1Loading = !((!bibleData || !titlesData) && loadError) && (!bibleData || !titlesData || !isUserDataLoaded);
  const isPane2Loading = isSplitView && !((!bibleData2 || !titlesData) && loadError2) && (!bibleData2 || !titlesData || !isUserDataLoaded);
  const isContentLoading = isPane1Loading || isPane2Loading;

  useLayoutEffect(() => {
    if (!onLoadingChange) return;
    onLoadingChange(isContentLoading);
    return () => {
      onLoadingChange(false);
    };
  }, [isContentLoading, onLoadingChange]);

  // Optimized O(1) Lookup Maps from chapterUserData
  const userBookmarksMap = useMemo(() => {
    const map = new Map();
    chapterUserData.bookmarks.forEach(b => {
      b.v?.forEach(v => {
        if (!map.has(v)) map.set(v, []);
        map.get(v).push(b);
      });
    });
    return map;
  }, [chapterUserData.bookmarks]);

  const userNotesMap = useMemo(() => {
    const map = new Map();
    chapterUserData.notes.forEach(n => {
      n.v?.forEach(v => {
        if (!map.has(v)) map.set(v, []);
        map.get(v).push(n);
      });
    });
    return map;
  }, [chapterUserData.notes]);

  const userHighlightsMap = useMemo(() => {
    const map = new Map();
    chapterUserData.highlights.forEach(h => {
      h.v?.forEach(v => {
        map.set(v, h);
      });
    });
    return map;
  }, [chapterUserData.highlights]);

  const singlePaneRef = useRef(null);
  const splitContainerRef = useRef(null);
  const pane1Ref = useRef(null);
  const pane2Ref = useRef(null);
  const tooltipTimeoutRef = useRef(null);
  const lastScrolledKeyRef = useRef(null);
  const prevChapterKeyRef = useRef(null);
  const programmaticScrollUntilRef = useRef(0);
  const resetActivePaneRef = useRef(() => {});
  const loadedBibleUrlRef = useRef(null);
  const loadedBibleUrl2Ref = useRef(null);
  const loadedBookRef = useRef(null);
  const loadedChapterRef = useRef(null);

  const MAX_AI_SUMMARIES = 3;

  const minimizeAllAiSummaries = () => {
    setAiSummaries((prev) =>
      prev.some((s) => !s.isMinimized)
        ? prev.map((s) => (s.isMinimized ? s : { ...s, isMinimized: true }))
        : prev
    );
  };

  const toggleAiSummaryMinimize = (id) => {
    setAiSummaries((prev) =>
      prev.map((s) => {
        if (s.id === id) return { ...s, isMinimized: !s.isMinimized };
        return s.isMinimized ? s : { ...s, isMinimized: true };
      })
    );
  };

  const removeAiSummary = (id) => {
    setAiSummaries((prev) => prev.filter((s) => s.id !== id));
  };

  // Fetch user data (bookmarks, notes, highlights)
  useEffect(() => {
    let cancelled = false;
    const chapterKey = `${params.book}/${params.chapter}`;

    const fetchUserData = async () => {
      if (!params.book || !params.chapter) return;
      try {
        const [bookmarks, notes, highlights] = await Promise.all([
          getBookmarksForChapter(params.book, params.chapter),
          getNotesForChapter(params.book, params.chapter),
          getHighlightsForChapter(params.book, params.chapter)
        ]);
        if (!cancelled) {
          setChapterUserData({ bookmarks, notes, highlights });
        }
      } catch (e) {
        console.error("Error fetching user data", e);
      } finally {
        if (!cancelled) {
          setLoadedUserDataKey(chapterKey);
        }
      }
    };

    // Initial fetch
    fetchUserData();

    // Subscribe to global storage updates (added/removed bookmarks etc from other components)
    const unsubscribe = onVerseStorageChange(() => {
      fetchUserData();
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [params.book, params.chapter, refreshKey]);

  // Listen for theme changes (optional but good for consistency without reload)
  useEffect(() => {
    const handleThemeChange = () => {
      const theme = localStorage.getItem('theme') || 'light';
      setCurrentTheme(theme);
    };

    // Listen for storage events (cross-tab)
    window.addEventListener('storage', handleThemeChange);

    // Also check on interval or custom event if needed, but for now assuming reload or storage event
    // Ideally, we'd use a Context for theme, but for this quick fix:
    // We can also poll or hook into the Settings change if possible.
    // For now, let's just expose a global event or something? 
    // Actually, local storage updates in the same tab DON'T fire 'storage' event.
    // So we'll add a custom event listener 'themeChange'.
    window.addEventListener('themeChange', handleThemeChange);

    const handleSettingsChange = () => {
      setSettingsTick(t => t + 1);
      setIsSplitView(isSplitViewEnabled());
    };
    window.addEventListener('settingsChange', handleSettingsChange);

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => {
      setIsOnline(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('storage', handleThemeChange);
      window.removeEventListener('themeChange', handleThemeChange);
      window.removeEventListener('settingsChange', handleSettingsChange);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);


  const handleCrossReferenceClick = (crossRefData, verseIndex) => {
    setActiveCrossReference(prev => {
      const isAlreadyActive = prev.verseIndex === verseIndex && prev.refData === crossRefData;
      return isAlreadyActive ? {} : { verseIndex, refData: crossRefData };
    });
  };

  // Toggle verse selection
  const handleVerseSelect = (verseNum) => {
    minimizeAllAiSummaries();
    setSelectedVerses(prev => {
      if (prev.includes(verseNum)) {
        const newSelection = prev.filter(v => v !== verseNum);
        if (newSelection.length === 0) {
          setIsSelectionMode(false);
        }
        return newSelection;
      } else {
        setIsSelectionMode(true);
        return [...prev, verseNum].sort((a, b) => a - b);
      }
    });
  };

  // Toggle selection for a range of verses (for grouped cards)
  const handleVerseSelectRange = (start, end) => {
    minimizeAllAiSummaries();
    const range = [];
    for (let i = Number(start); i <= Number(end); i++) range.push(i);

    setSelectedVerses(prev => {
      const allSelected = range.every(v => prev.includes(v));
      let newSelection;
      if (allSelected) {
        // Deselect all
        newSelection = prev.filter(v => !range.includes(v));
      } else {
        // Select all (merge)
        newSelection = [...new Set([...prev, ...range])].sort((a, b) => a - b);
      }

      setIsSelectionMode(newSelection.length > 0);
      return newSelection;
    });
  };

  // Clear selection
  const handleClearSelection = () => {
    setSelectedVerses([]);
    setIsSelectionMode(false);
    minimizeAllAiSummaries();
  };

  // Handle action complete - refresh highlights, etc.
  const handleActionComplete = () => {
    setRefreshKey(prev => prev + 1);
    handleClearSelection();
  };

  // Handle toggling references for selected verses
  // This only works when global refs is OFF - toggling shows refs for specific verses
  const handleToggleReferences = (verses) => {
    setVerseReferencesToggledOn(prev => {
      const updated = new Set(prev);

      // Check if any selected verses currently have refs shown
      const anyShowing = verses.some(v => updated.has(v));

      verses.forEach(v => {
        if (anyShowing) {
          // Hide - remove from toggled on set
          updated.delete(v);
        } else {
          // Show - add to toggled on set
          updated.add(v);
        }
      });

      return updated;
    });
  };

  // Check if references should be shown for a specific verse
  const shouldShowReferencesForVerse = (verseNum) => {
    const globalEnabled = areReferencesEnabled();
    // If global is ON, always show
    if (globalEnabled) return true;
    // If global is OFF, check if verse is explicitly toggled on
    return verseReferencesToggledOn.has(verseNum);
  };

  // Check if any of the selected verses currently have references shown
  const areReferencesShownForSelectedVerses = () => {
    if (selectedVerses.length === 0) return false;
    // When global is OFF, check if any selected verse has been toggled on
    return selectedVerses.some(v => verseReferencesToggledOn.has(v));
  };

  // Reset per-verse reference toggles when chapter/book changes
  useEffect(() => {
    setVerseReferencesToggledOn(new Set());
  }, [params.book, params.chapter]);

  // Handle opening note popover from toolbar
  const handleOpenNote = (noteData) => {
    setActiveNotePopover(noteData);
    setEditingNoteContent(noteData.note?.n || '');
    setIsEditingNote(true);
  };

  // Check if a verse is selected
  const isVerseSelected = (verseNum) => selectedVerses.includes(verseNum);


  // --- ASYNC HELPERS (Corrected) ---
  const getHeadings = async () => {
    if (siteConfig().headings.hasOwnProperty(params.book)) {
      const cached = await getCacheData('cache', siteConfig().headingurl);
      if (cached) return cached[params.book];
      try {
        const response = await axios.get(siteConfig().headingurl);
        addDataIntoCache('cache', siteConfig().headingurl, response.data);
        return response.data[params.book];
      } catch (error) { console.error("Failed to fetch headings:", error); return null; }
    }
    return null;
  };

  const getCrossRefs = async () => {
    // Always load cross-reference data so per-verse toggle can work
    // The display is controlled by shouldShowReferencesForVerse()
    return await getCrossReferencesForBook(params.book);
  };

  const getIntroInfos = async () => {
    const url = siteConfig().intro_url;
    const cached = await getCacheData('cache', url);
    if (cached) return cached;
    try {
      const response = await axios.get(url);
      addDataIntoCache('cache', url, response.data);
      return response.data;
    } catch (error) { console.error("Intro Infos fetch failed:", error); return null; }
  };

  const getAllTitles = async () => {
    const url = siteConfig().titleurl;
    const cached = await getCacheData('cache', url);
    if (cached) return cached;
    try {
      const response = await axios.get(url);
      addDataIntoCache('cache', url, response.data);
      return response.data;
    } catch (error) { console.error("Titles fetch failed:", error); return null; }
  };

  // --- DATA FETCHING EFFECT (Bible Text, Titles, etc) ---
  useEffect(() => {
    let cancelled = false;
    window.speechSynthesis.cancel();

    // Reset temporary selection only when non-empty to avoid redundant re-renders
    setActiveCrossReference(prev => (Object.keys(prev).length > 0 ? {} : prev));
    setSelectedVerses(prev => (prev.length > 0 ? [] : prev));
    setIsSelectionMode(prev => (prev ? false : prev));
    setAiSummaries((prev) => {
      if (prev.length === 0) return prev;
      let expandIdx = -1;
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].sourcePath === location.pathname) {
          expandIdx = i;
          break;
        }
      }
      let changed = false;
      const next = prev.map((s, idx) => {
        const shouldMinimize = idx !== expandIdx;
        if (s.isMinimized !== shouldMinimize) {
          changed = true;
          return { ...s, isMinimized: shouldMinimize };
        }
        return s;
      });
      return changed ? next : prev;
    });

    const currentBibleUrl = getBible();
    const splitEnabled = isSplitViewEnabled();
    const currentBibleUrl2 = splitEnabled ? getBibleUrlForLanguage(getLanguage2()) : null;
    const bibleUrlChanged = loadedBibleUrlRef.current !== currentBibleUrl;
    const bibleUrl2Changed = loadedBibleUrl2Ref.current !== currentBibleUrl2;
    const bookKey = String(params.book);
    const bookChanged = loadedBookRef.current !== bookKey;
    const chapterChanged = loadedChapterRef.current !== String(params.chapter);

    // Reset data states only when strictly necessary to avoid flickering
    setLoadError(false);
    setLoadError2(false);
    if (bibleUrlChanged) {
      setBibleData(null);
    }
    if (bibleUrl2Changed) {
      setBibleData2(null);
    }
    if (bookChanged) {
      setHeadingsData(null);
      setLoadedHeadingsBook(null);
      setCrossRefData(null);
      setLoadedCrossRefsBook(null);
    }

    const fetchData = async () => {
      try {
        const tasks = [];

        if (!titlesData) {
          tasks.push(
            getAllTitles().then(titles => {
              if (!cancelled && titles) {
                setTitlesData(titles);
              } else if (!cancelled) {
                setLoadError(true);
              }
            })
          );
        }

        if (!introData) {
          tasks.push(
            getIntroInfos().then(intros => {
              if (!cancelled && intros) setIntroData(intros);
            })
          );
        }

        if (bibleUrlChanged || !bibleData) {
          tasks.push(
            getCacheData('cache', currentBibleUrl)
              .then(cached => cached || axios.get(currentBibleUrl).then(res => res.data))
              .then(bible => {
                if (!cancelled && bible) {
                  addDataIntoCache('cache', currentBibleUrl, bible);
                  loadedBibleUrlRef.current = currentBibleUrl;
                  setBibleData(bible);
                } else if (!cancelled) {
                  setLoadError(true);
                }
              })
              .catch(() => {
                if (!cancelled) {
                  setLoadError(true);
                }
              })
          );
        }

        if (splitEnabled) {
          if (bibleUrl2Changed || !bibleData2) {
            tasks.push(
              getCacheData('cache', currentBibleUrl2)
                .then(cached => cached || axios.get(currentBibleUrl2).then(res => res.data))
                .then(bible2 => {
                  if (!cancelled && bible2) {
                    addDataIntoCache('cache', currentBibleUrl2, bible2);
                    loadedBibleUrl2Ref.current = currentBibleUrl2;
                    setBibleData2(bible2);
                  } else if (!cancelled) {
                    setLoadError2(true);
                  }
                })
                .catch(() => {
                  if (!cancelled) {
                    setLoadError2(true);
                  }
                })
            );
          }
        } else {
          setBibleData2(null);
          loadedBibleUrl2Ref.current = null;
        }

        if (bookChanged || loadedHeadingsBook !== bookKey) {
          tasks.push(
            getHeadings()
              .then(headings => {
                if (!cancelled) {
                  setHeadingsData(headings);
                  setLoadedHeadingsBook(bookKey);
                }
              })
              .catch(() => {
                if (!cancelled) {
                  setHeadingsData(null);
                  setLoadedHeadingsBook(bookKey);
                }
              })
          );
        }

        if (bookChanged || loadedCrossRefsBook !== bookKey) {
          tasks.push(
            getCrossRefs()
              .then(crossRefs => {
                if (!cancelled) {
                  setCrossRefData(crossRefs);
                  setLoadedCrossRefsBook(bookKey);
                }
              })
              .catch(() => {
                if (!cancelled) {
                  setCrossRefData([]);
                  setLoadedCrossRefsBook(bookKey);
                }
              })
          );
        }

        await Promise.all(tasks);

        if (!cancelled) {
          if (bookChanged) {
            loadedBookRef.current = bookKey;
          }
          if (chapterChanged) {
            loadedChapterRef.current = String(params.chapter);
          }
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Error fetching page data:", error);
        }
      }
    };

    fetchData();

    return () => {
      cancelled = true;
    };
  }, [location, settingsTick, retryTick]);

  // Effect to manage document title and active chapter name side effects
  useEffect(() => {
    if (!titlesData) return;
    const r = titlesData.filter(obj => obj.n == params.book);
    if (!r.length) return;

    const h_lang = !getLanguage() || getLanguage() === "Malayalam" ? r[0].bm : r[0].be;
    document.title = params.verse 
      ? `${h_lang} (${params.chapter}:${params.verse}) | ${getTranslation().siteTitle}` 
      : `${h_lang} (${params.chapter}) | ${getTranslation().siteTitle}`;
    setChaptername(h_lang);
  }, [titlesData, params.book, params.chapter, params.verse, settingsTick]);

  // --- UI RENDERING HELPERS ---
  const renderCrossReferences = (references, verseIndex, verseNums = []) => {
    if (!references || references.length === 0) return null;

    // Check if any verse in this group should show references
    const shouldShow = verseNums.length > 0
      ? verseNums.some(v => shouldShowReferencesForVerse(v))
      : areReferencesEnabled();

    if (!shouldShow) return null;

    const sortedReferences = [...references].sort((a, b) => b.lyk - a.lyk);
    const isExpanded = expandedReferences[verseIndex];
    const referencesToShow = isExpanded ? sortedReferences : sortedReferences.slice(0, 5);

    return (
      <div className="mt-2" onClick={(e) => e.stopPropagation()}>
        <div>
          {referencesToShow.map((cr, idx) => (
            <button
              key={idx}
              onClick={(e) => {
                e.stopPropagation();
                handleCrossReferenceClick(cr, verseIndex);
              }}
              className={`btn btn-sm ${activeCrossReference.verseIndex === verseIndex && activeCrossReference.refData === cr ? 'btn-primary' : 'btn-light'} rounded-pill me-2 mb-1`}
              style={{ padding: '0.1rem 0.4rem', fontSize: '0.75rem', lineHeight: '1.2' }}
            >
              {cr.to.length > 1 ? `${cr.to[0]}-${cr.to[1].split('/')[2]}` : cr.to[0]}
            </button>
          ))}
          {sortedReferences.length > 5 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                setExpandedReferences(prev => ({ ...prev, [verseIndex]: !isExpanded }));
              }}
              className="btn btn-sm btn-secondary rounded-pill me-2 mb-1"
              style={{ padding: '0.1rem 0.4rem', fontSize: '0.75rem', lineHeight: '1.2' }}
            >
              {isExpanded ? '-' : '+'}
            </button>
          )}
        </div>
        {activeCrossReference.verseIndex === verseIndex && (
          <CrossReferenceVerse
            to={activeCrossReference.refData.to}
            fullBibleData={bibleData}
            titles={titlesData}
          />
        )}
      </div>
    );
  };

  const renderVerseIndicators = (verseNum, groupInfo = null) => {
    const indicators = [];

    // Get ALL bookmarks that contain this verse (from pre-computed map)
    const bookmarks = userBookmarksMap.get(verseNum) || [];

    bookmarks.forEach((bookmark, idx) => {
      // Within a group, only show bookmark icon on the first verse of this bookmark that's visible in the group
      let shouldShowBookmark = true;
      if (groupInfo && groupInfo.groupVerses) {
        const bookmarkVerses = bookmark.v || [];
        // Find the first verse of this bookmark that's in the visible group
        const firstVisibleBookmarkVerse = groupInfo.groupVerses
          .filter(v => bookmarkVerses.includes(v))
          .sort((a, b) => a - b)[0];
        shouldShowBookmark = verseNum === firstVisibleBookmarkVerse;
      }

      if (shouldShowBookmark) {
        indicators.push(
          <span
            key={`bookmark-${bookmark.id}`}
            title="Remove Bookmark"
            className="note-indicator-icon"
            onClick={async (e) => {
              e.stopPropagation();
              await removeBookmark(bookmark.id);
              setRefreshKey(prev => prev + 1);
            }}
          >
            🔖
          </span>
        );
      }
    });

    // Get ALL notes that contain this verse (from pre-computed map)
    const notes = userNotesMap.get(verseNum) || [];

    notes.forEach((note, idx) => {
      // Within a group, only show note icon on the first verse of this note that's visible in the group
      let shouldShowNote = true;
      if (groupInfo && groupInfo.groupVerses) {
        const noteVerses = note.v || [];
        // Find the first verse of this note that's in the visible group
        const firstVisibleNoteVerse = groupInfo.groupVerses
          .filter(v => noteVerses.includes(v))
          .sort((a, b) => a - b)[0];
        shouldShowNote = verseNum === firstVisibleNoteVerse;
      }

      if (shouldShowNote) {
        indicators.push(
          <span
            key={`note-${note.id}`}
            className="note-indicator-icon"
            onClick={(e) => {
              e.stopPropagation();

              // Check if tooltip is already visible for this note
              if (hoverNoteTooltip && hoverNoteTooltip.note.id === note.id) {
                // Second click (or desktop click after hover) -> Open Editor
                setHoverNoteTooltip(null);
                const rect = e.currentTarget.getBoundingClientRect();

                setActiveNotePopover({
                  verseNum,
                  note,
                  isNew: false,
                  selectedVerses: note.v || [verseNum],
                  x: rect.left + rect.width / 2,
                  y: rect.bottom + 10,
                });

                setEditingNoteContent(note.n || '');
                setIsEditingNote(true);
              } else {
                // First click (Mobile) -> Show Tooltip
                const rect = e.currentTarget.getBoundingClientRect();
                setHoverNoteTooltip({
                  note,
                  x: rect.left + rect.width / 2,
                  y: rect.top,
                  rect: rect
                });
              }
            }}
            onMouseEnter={(e) => {
              // Clear any pending timeout to hide
              if (tooltipTimeoutRef.current) {
                clearTimeout(tooltipTimeoutRef.current);
                tooltipTimeoutRef.current = null;
              }
              // Show global tooltip
              const rect = e.currentTarget.getBoundingClientRect();
              setHoverNoteTooltip({
                note,
                x: rect.left + rect.width / 2,
                y: rect.top,
                rect: rect
              });
            }}
            onMouseLeave={() => {
              // Delay hiding to allow moving to the tooltip
              tooltipTimeoutRef.current = setTimeout(() => {
                setHoverNoteTooltip(null);
              }, 300);
            }}
            title="" // Remove default browser tooltip
          >
            📝
          </span>
        );
      }
    });

    if (indicators.length === 0) return null;

    return (
      <span className="verse-indicators-container">
        {indicators}
      </span>
    );
  };

  const getVerseHighlightColor = (verseNum) => {
    const highlight = userHighlightsMap.get(verseNum);
    return highlight?.h || null;
  };

  const renderAiSummaryButton = (cardEndVerse, isSecondPane) => {
    if (isSecondPane || !isOnline || selectedVerses.length === 0) return null;
    const lastSelected = selectedVerses[selectedVerses.length - 1];
    if (Number(cardEndVerse) !== Number(lastSelected)) return null;
    return (
      <button
        type="button"
        className="ai-summary-trigger"
        title="Summarize with AI"
        aria-label="Summarize with AI"
        onClick={(e) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          const lang = getLanguage() || 'Malayalam';
          const id = `${params.book}-${params.chapter}-${selectedVerses.join(',')}-${lang}`;
          setAiSummaries((prev) => {
            const existing = prev.find((s) => s.id === id);
            if (existing) {
              if (!existing.isMinimized) {
                return prev.filter((s) => s.id !== id);
              }
              return prev.map((s) =>
                s.id === id ? { ...s, isMinimized: false } : { ...s, isMinimized: true }
              );
            }
            return [
              ...prev.map((s) => (s.isMinimized ? s : { ...s, isMinimized: true })),
              {
                id,
                rect,
                sourcePath: location.pathname,
                book: params.book,
                chapter: params.chapter,
                chapterName: chaptername,
                selectedVerses: [...selectedVerses],
                bibleData,
                crossRefData,
                titlesData,
                language: lang,
                isMinimized: false,
              },
            ].slice(-MAX_AI_SUMMARIES);
          });
        }}
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 16 16">
          <path d="M7.657 6.247c.11-.33.576-.33.686 0l.645 1.937a2.89 2.89 0 0 0 1.829 1.828l1.936.645c.33.11.33.576 0 .686l-1.937.645a2.89 2.89 0 0 0-1.828 1.829l-.645 1.936a.361.361 0 0 1-.686 0l-.645-1.937a2.89 2.89 0 0 0-1.828-1.828l-1.937-.645a.361.361 0 0 1 0-.686l1.937-.645a2.89 2.89 0 0 0 1.828-1.828l.645-1.937zM3.794 1.148a.217.217 0 0 1 .412 0l.387 1.162c.173.518.579.924 1.097 1.097l1.162.387a.217.217 0 0 1 0 .412l-1.162.387A1.734 1.734 0 0 0 4.593 5.69l-.387 1.162a.217.217 0 0 1-.412 0L3.407 5.69A1.734 1.734 0 0 0 2.31 4.593l-1.162-.387a.217.217 0 0 1 0-.412l1.162-.387A1.734 1.734 0 0 0 3.407 2.31l.387-1.162zM10.863.099a.145.145 0 0 1 .274 0l.258.774c.115.346.386.617.732.732l.774.258a.145.145 0 0 1 0 .274l-.774.258a1.156 1.156 0 0 0-.732.732l-.258.774a.145.145 0 0 1-.274 0l-.258-.774a1.156 1.156 0 0 0-.732-.732L9.1 2.137a.145.145 0 0 1 0-.274l.774-.258c.346-.115.617-.386.732-.732L10.863.1z" />
        </svg>
      </button>
    );
  };

  // --- UI RENDERING useMemo (cardsContent)  // --- UI RENDERING HELPER (Bilingual support) ---
  const renderCards = (currentBibleData, paneLang, isSecondPane) => {
    const hasPaneError = isSecondPane ? loadError2 : loadError;
    if ((!currentBibleData || !titlesData) && hasPaneError) {
      return [
        <div key="offline-error" className="text-center w-100 my-5 px-3">
          <p className="text-secondary mb-3">
            {paneLang === 'Malayalam'
              ? 'ഈ ഉള്ളടക്കം ഇപ്പോൾ ലോഡ് ചെയ്യാനായില്ല. ഇന്റർനെറ്റ് കണക്ഷൻ പരിശോധിച്ച് വീണ്ടും ശ്രമിക്കുക.'
              : `${paneLang} Bible isn't cached offline yet. Please connect to the internet and try again.`}
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm rounded-pill px-4"
            onClick={() => setRetryTick(t => t + 1)}
          >
            {paneLang === 'Malayalam' ? 'വീണ്ടും ശ്രമിക്കുക' : 'Retry'}
          </button>
        </div>
      ];
    }

    // Return early if essential data isn't loaded yet
    if (!currentBibleData || !titlesData || !isUserDataLoaded) {
      return [
        <div key="loading" className="d-flex justify-content-center w-100 my-4">
          <div className="spinner-grow" role="status"><span className="visually-hidden">Loading...</span></div>
        </div>
      ];
    }

    // Get user preferences from localStorage
    const currentFontSize = localStorage.getItem('fontSize');
    const currentCompact = localStorage.getItem('compact') === 'true';
    const theme = currentTheme;
    const colorText = theme === 'dark' ? 'text-warning' : 'text-danger';

    // --- RENDER BOOK INFO PAGE ---
    if (params.chapter === 'info') {
      let infoContent = [];
      const currentBookInfo = titlesData.find(t => t.n == params.book);
      const currentBookIntro = introData?.find(i => i.n == params.book);

      if (currentBookInfo) {
        infoContent.push(
          <div key='titlesinfo'>
            <div className="col mb-2 pushdata">
              <div className={`text-center mt-3 mb-1 ${colorText} fs-${currentFontSize - 1}`}><strong>{getTranslation().description}</strong></div>
              <div className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'}`}>
                <div className=" g-2 text-center text-break">
                  <p className={`small fw-bold col mt-3 words-text fs-${currentFontSize}`}><img src="/assets/images/writer.png" height="28px" alt="writer" /> {currentBookInfo.w}</p>
                  <p className={`small fst-italic col words-text fs-${currentFontSize}`}><img src="/assets/images/date.png" height="28px" alt="date" /> {currentBookInfo.d}</p>
                </div>
              </div>
            </div>
          </div>
        );
      }

      if (currentBookIntro) {
        infoContent.push(
          <div key='introinfos'>
            <div className="col mb-2 pushdata">
              <div className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'}`}>
                <div className="d-flex flex-row row-col-3 g-2 text-break">
                  <div className={`col text-left m-3 words-text fs-${currentFontSize}`}>{currentBookIntro.t}</div>
                </div>
              </div>
            </div>
          </div>
        );
      }
      return infoContent;

      // --- RENDER CHAPTER CONTENT (VERSES) ---
    } else if (params.chapter !== 'info') {
      const finalContent = [];
      const currentChapterVerses = currentBibleData.filter(obj => Number(obj.b) == params.book && Number(obj.c) == params.chapter);
      const [startVerse, endVerse] = parseVerseRange(params.verse);

      // Helper to identify grouping for a verse based on saved items
      const getVerseGroupingKey = (vNum) => {
        if (vNum === startVerse) return null;

        const bookmark = chapterUserData.bookmarks.find(b => b.v && b.v.includes(vNum));
        if (bookmark) return { type: 'bookmark', id: bookmark.id, data: bookmark };

        const note = chapterUserData.notes.find(n => n.v && n.v.includes(vNum));
        if (note) return { type: 'note', id: note.id, data: note };

        const highlight = chapterUserData.highlights.find(h => h.v && h.v.includes(vNum));
        if (highlight) return { type: 'highlight', id: highlight.id, data: highlight };

        return null;
      };

      // Use a 'for' loop to allow skipping ahead after grouping verses
      for (let i = 0; i < currentChapterVerses.length; i++) {
        const verseData = currentChapterVerses[i];
        const verseNum = Number(verseData.v);
        const isSelected = isVerseSelected(verseNum);

        // --- RENDER A GROUPED CARD FOR A VERSE RANGE (from URL) ---
        if (verseNum === startVerse && startVerse !== endVerse) {
          const versesInRange = currentChapterVerses.slice(i, i + (endVerse - startVerse + 1));

          // Collect all cross-references for the verses in this group
          const groupCrossReferences = Array.isArray(crossRefData)
            ? versesInRange.flatMap(verse =>
              crossRefData.filter(cr => cr.c == params.chapter && cr.v == verse.v)
            )
            : [];

          // Check if ALL verses in range have the SAME highlight color
          const highlightColors = versesInRange.map(v => getVerseHighlightColor(Number(v.v)));
          const allHaveSameHighlight = highlightColors.every(c => c === highlightColors[0] && c !== null && c !== undefined);
          const rangeHighlightColor = allHaveSameHighlight ? highlightColors[0] : null;

          // Temporary highlight (url selected verse range) when no permanent highlight color is present
          const isTempHighlighted = !rangeHighlightColor;
          const cardStyle = rangeHighlightColor
            ? { backgroundColor: rangeHighlightColor, color: '#333' }
            : isTempHighlighted
              ? { backgroundColor: '#faebd7', color: '#000' }
              : {};

          // Visual Merging Logic (Selection-based) for URL Group
          const isGroupSelected = isVerseSelected(startVerse);
          const headingInfo = headingsData?.find(h => h.c == params.chapter && h.v == startVerse);
          const nextHeadingInfo = headingsData?.find(h => h.c == params.chapter && h.v == (endVerse + 1));

          const isPrevSelected = !headingInfo && isVerseSelected(startVerse - 1) && (i > 0 && Number(currentChapterVerses[i - 1].v) === startVerse - 1);
          const isNextSelected = !nextHeadingInfo && isVerseSelected(endVerse + 1) && (i + versesInRange.length < currentChapterVerses.length && Number(currentChapterVerses[i + versesInRange.length].v) === endVerse + 1);

          let selectionClass = isGroupSelected ? 'verse-selected' : '';
          if (isGroupSelected) {
            if (isPrevSelected) selectionClass += ' connected-top';
            if (isNextSelected) selectionClass += ' connected-bottom';
          }

          // Check if any verse in the group has indicators to determine margin needs
          const hasGroupIndicators = versesInRange.some(v => {
            const vNum = Number(v.v);
            return chapterUserData.bookmarks.some(b => b.v.includes(vNum)) ||
              chapterUserData.notes.some(n => n.v.includes(vNum));
          });

          const compactMargin = hasGroupIndicators ? 'mb-1' : 'mb-0';
          const wrapperMarginClass = (isGroupSelected && isNextSelected) ? 'col mb-0 pushdata' : `col ${currentCompact ? compactMargin : 'mb-2'} pushdata`;

          const aiSummaryBtn = isGroupSelected ? renderAiSummaryButton(endVerse, isSecondPane) : null;

          finalContent.push(
            <div
              key={`url-group-${startVerse}-${endVerse}`}
              className={wrapperMarginClass}
              id={isSecondPane ? undefined : `v-${startVerse}`}
              data-verse-start={startVerse}
              data-verse-end={endVerse}
            >
              <div
                className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'} ${selectionClass} ${aiSummaryBtn ? 'has-ai-btn' : ''}`}
                data-theme={currentTheme}
                onClick={() => handleVerseSelectRange(startVerse, endVerse)}
                style={{ cursor: 'pointer', transition: 'all 0.2s ease' }}
              >
                <div
                  className="card-body rounded col-12"
                  style={cardStyle}
                >
                  <div className="d-flex flex-row row-col-3 g-2 text-break">
                    <div className={`col text-left words-text fs-${currentFontSize}`}>
                      {/* Map over the verses in the range to display them individually */}
                      {versesInRange.map((verse, idx) => {
                        const vHighlight = !rangeHighlightColor ? getVerseHighlightColor(Number(verse.v)) : null;
                        const indicators = renderVerseIndicators(Number(verse.v), { type: 'url', isFirst: idx === 0, groupVerses: versesInRange.map(v => Number(v.v)) });
                        return (
                          <Fragment key={verse.v}>
                            <span className={`verse-num-wrapper ${indicators ? 'has-indicators' : ''}`}>
                              {indicators}
                              <Link
                                className={`text-decoration-none fw-bold words-text fs-${currentFontSize}`}
                                to={`/${params.book}/${params.chapter}/${verse.v}`}
                                style={rangeHighlightColor || vHighlight || isTempHighlighted ? { color: '#333' } : {}}
                              >
                                {verse.v}.
                              </Link>
                            </span>
                            {' '}
                            {vHighlight ? (
                              <span style={{ backgroundColor: vHighlight, color: '#333' }}>{verse.t}</span>
                            ) : verse.t}
                            {' '}
                          </Fragment>
                        );
                      })}
                    </div>
                  </div>
                  {/* Render cross-references for the entire group, using the index of the first verse */}
                  {renderCrossReferences(groupCrossReferences, i, versesInRange.map(v => Number(v.v)))}
                </div>
                {aiSummaryBtn}
              </div>
            </div>
          );

          // Skip the loop ahead past the verses we just grouped
          i += versesInRange.length - 1;

        } else {
          // --- RENDER A STORED-ITEM GROUPED CARD OR SINGLE VERSE ---
          // 1. First, check and render heading if any
          const headingInfo = headingsData?.find(h => h.c == params.chapter && h.v == verseNum);
          if (headingInfo && (!paneLang || paneLang == 'Malayalam')) {
            finalContent.push(
              <div key={`h-${verseData.v}`} className="col mb-2 pushdata" id={isSecondPane ? undefined : `h-${verseData.v}`}>
                <div className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'}`}>
                  <div className="card-body rounded col-12">
                    <div className={`col ${colorText} fw-bolder fst-italic heading-color words-text fs-${currentFontSize + 1}`}>{headingInfo.t}</div>
                    <div className="d-flex flex-row row-col-3 g-2 text-break">
                      <div className={`col ${colorText} fw-bolder heading-color words-text fs-${currentFontSize}`}>{headingInfo.h}</div>
                    </div>
                    <div className={`col ${colorText} fst-italic heading-color words-text fs-${currentFontSize + 1}`}>{headingInfo.sh}</div>
                  </div>
                </div>
              </div>
            );
          }

          // 2. Determine if this verse starts a saved-item group
          const groupKey = getVerseGroupingKey(verseNum);
          let groupVerses = [verseData];
          let nextIdx = i + 1;

          if (groupKey) {
            while (nextIdx < currentChapterVerses.length) {
              const nextVerseData = currentChapterVerses[nextIdx];
              const nextVerseNum = Number(nextVerseData.v);

              // Breaks: Heading, URL range start, or different grouping ID
              if (headingsData?.find(h => h.c == params.chapter && h.v == nextVerseNum)) break;
              if (nextVerseNum === startVerse) break;

              const nextGroupKey = getVerseGroupingKey(nextVerseNum);
              if (nextGroupKey && nextGroupKey.type === groupKey.type && nextGroupKey.id === groupKey.id) {
                groupVerses.push(nextVerseData);
                nextIdx++;
              } else {
                break;
              }
            }
          }

          // 3. Render Group OR Single Verse
          if (groupVerses.length > 1) {
            const groupStartV = Number(groupVerses[0].v);
            const groupEndV = Number(groupVerses[groupVerses.length - 1].v);
            const groupCrossReferences = Array.isArray(crossRefData)
              ? groupVerses.flatMap(v => crossRefData.filter(cr => cr.c == params.chapter && cr.v == v.v))
              : [];

            const rangeHighlightColor = groupKey.type === 'highlight' ? groupKey.data.h :
              groupVerses.map(v => getVerseHighlightColor(Number(v.v))).find(c => c);

            const hasOverlapWithUrl = startVerse && endVerse && groupVerses.some(gv => {
              const vNum = Number(gv.v);
              return vNum >= startVerse && vNum <= endVerse;
            });
            const isTempHighlighted = !rangeHighlightColor && hasOverlapWithUrl;
            const cardStyle = rangeHighlightColor
              ? { backgroundColor: rangeHighlightColor, color: '#333' }
              : isTempHighlighted
                ? { backgroundColor: '#faebd7', color: '#000' }
                : {};

            const isGroupSelected = isVerseSelected(groupStartV);
            const nextHeadingInfo = headingsData?.find(h => h.c == params.chapter && h.v == (groupEndV + 1));

            const isPrevSelected = !headingInfo && isVerseSelected(groupStartV - 1) && (i > 0 && Number(currentChapterVerses[i - 1].v) === groupStartV - 1);
            const isNextSelected = !nextHeadingInfo && isVerseSelected(groupEndV + 1) && (nextIdx < currentChapterVerses.length && Number(currentChapterVerses[nextIdx].v) === groupEndV + 1);

            let selectionClass = isGroupSelected ? 'verse-selected' : '';
            if (isGroupSelected) {
              if (isPrevSelected) selectionClass += ' connected-top';
              if (isNextSelected) selectionClass += ' connected-bottom';
            }

            const hasMainIndicators = groupKey.type === 'bookmark' || groupKey.type === 'note';
            const hasInnerIndicators = !hasMainIndicators && groupVerses.some(v => {
              const vNum = Number(v.v);
              return chapterUserData.bookmarks.some(b => b.v.includes(vNum)) ||
                chapterUserData.notes.some(n => n.v.includes(vNum));
            });

            const compactMargin = (hasMainIndicators || hasInnerIndicators) ? 'mb-1' : 'mb-0';
            const wrapperMarginClass = (isGroupSelected && isNextSelected) ? 'col mb-0 pushdata' : `col ${currentCompact ? compactMargin : 'mb-2'} pushdata`;

            const aiSummaryBtn = isGroupSelected ? renderAiSummaryButton(groupEndV, isSecondPane) : null;

            finalContent.push(
              <div
                key={`group-${groupKey.type}-${groupKey.id}`}
                className={wrapperMarginClass}
                id={isSecondPane ? undefined : `v-${groupStartV}`}
                data-verse-start={groupStartV}
                data-verse-end={groupEndV}
              >
                <div
                  className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'} ${selectionClass} ${aiSummaryBtn ? 'has-ai-btn' : ''}`}
                  onClick={() => handleVerseSelectRange(groupStartV, groupEndV)}
                  style={{ cursor: 'pointer', transition: 'all 0.2s ease' }}
                >
                  <div
                    className="card-body rounded col-12"
                    style={cardStyle}
                  >
                    <div className="d-flex flex-row row-col-3 g-2 text-break">
                      <div className={`col text-left words-text fs-${currentFontSize}`}>
                        {groupVerses.map((v, idx) => {
                          const indicators = renderVerseIndicators(Number(v.v), { ...groupKey, isFirst: idx === 0, groupVerses: groupVerses.map(gv => Number(gv.v)) });
                          return (
                            <Fragment key={v.v}>
                              <span className={`verse-num-wrapper ${indicators ? 'has-indicators' : ''}`}>
                                {indicators}
                                <Link
                                  className={`text-decoration-none fw-bold words-text fs-${currentFontSize}`}
                                  to={`/${params.book}/${params.chapter}/${v.v}`}
                                  style={rangeHighlightColor || isTempHighlighted ? { color: '#333' } : {}}
                                >
                                  {v.v}.
                                </Link>
                              </span>
                              {' '}{v.t}{' '}
                            </Fragment>
                          );
                        })}
                      </div>
                    </div>
                    {renderCrossReferences(groupCrossReferences, i, groupVerses.map(v => Number(v.v)))}
                  </div>
                  {aiSummaryBtn}
                </div>
              </div>
            );
            i = nextIdx - 1;

          } else {
            // SINGLE VERSE CARD
            const highlightColor = getVerseHighlightColor(verseNum);
            const verseCrossReferences = Array.isArray(crossRefData) ? crossRefData.filter(cr => cr.c == params.chapter && cr.v == verseData.v) : [];

            const isTempHighlighted = !highlightColor && verseNum >= startVerse && verseNum <= endVerse;
            const cardStyle = highlightColor
              ? { backgroundColor: highlightColor, color: '#333' }
              : isTempHighlighted
                ? { backgroundColor: '#faebd7', color: '#000' }
                : {};

            const nextHeadingInfo = headingsData?.find(h => h.c == params.chapter && h.v == (verseNum + 1));
            const isPrevSelected = !headingInfo && isVerseSelected(verseNum - 1) && (i > 0 && Number(currentChapterVerses[i - 1].v) === verseNum - 1);
            const isNextSelected = !nextHeadingInfo && isVerseSelected(verseNum + 1) && (i < currentChapterVerses.length - 1 && Number(currentChapterVerses[i + 1].v) === verseNum + 1);

            let selectionClass = isSelected ? 'verse-selected' : '';
            if (isSelected) {
              if (isPrevSelected) selectionClass += ' connected-top';
              if (isNextSelected) selectionClass += ' connected-bottom';
            }

            const indicators = renderVerseIndicators(verseNum);
            const compactMargin = indicators ? 'mb-1' : 'mb-0';
            const wrapperMarginClass = (isSelected && isNextSelected) ? 'col mb-0 pushdata' : `col ${currentCompact ? compactMargin : 'mb-2'} pushdata`;

            const aiSummaryBtn = isSelected ? renderAiSummaryButton(verseNum, isSecondPane) : null;

            finalContent.push(
              <div
                key={`v-${verseData.v}`}
                className={wrapperMarginClass}
                id={isSecondPane ? undefined : `v-${verseData.v}`}
                data-verse-start={verseNum}
                data-verse-end={verseNum}
              >
                <div
                  className={`words-text-card ${currentCompact ? '' : 'shadow-sm card'} ${selectionClass} ${aiSummaryBtn ? 'has-ai-btn' : ''}`}
                  data-theme={currentTheme}
                  onClick={() => handleVerseSelect(verseNum)}
                  style={{
                    cursor: 'pointer',
                    transition: 'all 0.2s ease',
                  }}
                >
                  <div
                    className="card-body rounded col-12"
                    style={cardStyle}
                  >
                    <div className="d-flex flex-row row-col-3 g-2 text-break">
                      <div className={`col text-left words-text fs-${currentFontSize}`}>
                        <span className={`verse-num-wrapper ${indicators ? 'has-indicators' : ''}`}>
                          {indicators}
                          <Link
                            className={`text-decoration-none fw-bold words-text fs-${currentFontSize}`}
                            to={`/${params.book}/${params.chapter}/${verseData.v}`}
                            onClick={(e) => e.stopPropagation()}
                            style={highlightColor || isTempHighlighted ? { color: '#333' } : {}}
                          >
                            {verseData.v}.
                          </Link>
                        </span> {verseData.t}
                      </div>
                    </div>
                    {renderCrossReferences(verseCrossReferences, i, [verseNum])}
                  </div>
                  {aiSummaryBtn}
                </div>
              </div>
            );
          }
        }
      }
      return finalContent;
    }
  };

  const cardsContent = useMemo(() => {
    return renderCards(bibleData, getLanguage() || 'Malayalam', false);
  }, [bibleData, titlesData, headingsData, crossRefData, introData, activeCrossReference, location, expandedReferences, selectedVerses, chapterUserData, isUserDataLoaded, currentTheme, settingsTick, verseReferencesToggledOn, userBookmarksMap, userNotesMap, userHighlightsMap, loadError, isOnline]);

  const cardsContent2 = useMemo(() => {
    if (!isSplitView) return null;
    return renderCards(bibleData2, getLanguage2(), true);
  }, [isSplitView, bibleData2, titlesData, headingsData, crossRefData, introData, activeCrossReference, location, expandedReferences, selectedVerses, chapterUserData, isUserDataLoaded, currentTheme, settingsTick, verseReferencesToggledOn, userBookmarksMap, userNotesMap, userHighlightsMap, loadError2]);

  // Separate effect for History logging to avoid re-logging on local state updates
  useEffect(() => {
    if (params.chapter !== 'info' && bibleData && bibleData.length > 0) {
      // Only log if we have data for this chapter
      const currentVerses = bibleData.filter(obj => Number(obj.b) == params.book && Number(obj.c) == params.chapter);
      if (currentVerses.length === 0) return;

      addToHistory(params.book, params.chapter);

      if (params.verse) {
        const [startV, endV] = parseVerseRange(params.verse);
        const verseObj = currentVerses.find(v => Number(v.v) === startV);
        if (verseObj) {
          addToHistory(
            params.book,
            params.chapter,
            startV,
            endV !== startV ? endV : null
          );
        }
      }
    }
  }, [params.book, params.chapter, params.verse, bibleData]);


  // Prevent browser auto scroll restoration from overriding verse positioning on hard refresh
  useEffect(() => {
    if (!('scrollRestoration' in window.history)) return;
    const prevRestoration = window.history.scrollRestoration;
    window.history.scrollRestoration = 'manual';
    return () => {
      window.history.scrollRestoration = prevRestoration;
    };
  }, []);

  useEffect(() => {
    const scrollKey = `${location.key}:${location.pathname}`;
    if (lastScrolledKeyRef.current === scrollKey) return;

    const currentBibleUrl = getBible();
    const currentBibleUrl2 = isSplitView ? getBibleUrlForLanguage(getLanguage2()) : null;
    const isInfoPage = params.chapter === 'info';

    const isBibleReady = bibleData && loadedBibleUrlRef.current === currentBibleUrl;
    const isBible2Ready = !isSplitView || (bibleData2 && loadedBibleUrl2Ref.current === currentBibleUrl2);
    const isHeadingsReady = isInfoPage || loadedHeadingsBook === currentBookKey;
    // Only wait for cross references (8.1MB) when they are globally enabled and affect layout
    const isCrossRefsReady = isInfoPage || !areReferencesEnabled() || loadedCrossRefsBook === currentBookKey;

    const isLayoutReady = isInfoPage
      ? Boolean(titlesData)
      : Boolean(
          titlesData &&
          isBibleReady &&
          isBible2Ready &&
          isUserDataLoaded &&
          isHeadingsReady &&
          isCrossRefsReady
        );

    if (!isLayoutReady) return;

    let cancelled = false;
    let userInteracted = false;
    let modalCheckTimer = null;
    let settleTimer = null;
    let rafId = null;
    let rafId2 = null;

    const markUserInteracted = () => {
      userInteracted = true;
    };

    const userEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    userEvents.forEach(evt => window.addEventListener(evt, markUserInteracted, { passive: true, once: true }));

    const isSameChapter = prevChapterKeyRef.current === currentChapterKey;
    const scrollBehavior = isSameChapter ? 'smooth' : 'instant';

    const executeScroll = (behaviorOverride) => {
      if (cancelled || userInteracted) return false;
      const behavior = behaviorOverride || scrollBehavior;
      const isMobileSplit = isSplitView && window.innerWidth < 768;
      const container1 = isSplitView ? pane1Ref.current : singlePaneRef.current;
      const container2 = isSplitView ? pane2Ref.current : null;

      if (params.verse && !isInfoPage) {
        const [startVerse, endVerse] = parseVerseRange(params.verse);
        const targetVerseNum = startVerse || endVerse;

        if (!targetVerseNum) {
          window.scrollTo({ top: 0, behavior });
          return true;
        }

        const el1 = findVerseElement(container1, targetVerseNum);
        const el2 = isSplitView ? findVerseElement(container2, targetVerseNum) : null;

        if (!el1 && !el2) {
          // Out-of-range or nonexistent verse: scroll to top rather than staying stranded
          window.scrollTo({ top: 0, behavior });
          return true;
        }

        if (isMobileSplit) {
          programmaticScrollUntilRef.current = Date.now() + 700;
          resetActivePaneRef.current();

          // Ensure split-view container sits cleanly below sticky header (e.g. Psalms 150 chapters)
          if (splitContainerRef.current) {
            const headerHeight = getStickyHeaderHeight();
            const splitTop = window.scrollY + splitContainerRef.current.getBoundingClientRect().top - headerHeight - 8;
            window.scrollTo({ top: Math.max(0, splitTop), behavior });
          }

          if (el1 && container1) {
            scrollContainerToElement(container1, el1, behavior);
          }
          if (el2 && container2) {
            scrollContainerToElement(container2, el2, behavior);
          }
        } else {
          scrollWindowToElement(el1 || el2, behavior);
        }

        return true;
      }

      // No specific verse in URL
      if (!isInfoPage && String(params.book) === '19') {
        const firstVerseEl = findVerseElement(container1, 1) || container1?.querySelector('[data-verse-start]');
        if (firstVerseEl) {
          if (isMobileSplit) {
            programmaticScrollUntilRef.current = Date.now() + 700;
            resetActivePaneRef.current();
            if (splitContainerRef.current) {
              const headerHeight = getStickyHeaderHeight();
              const splitTop = window.scrollY + splitContainerRef.current.getBoundingClientRect().top - headerHeight - 8;
              window.scrollTo({ top: Math.max(0, splitTop), behavior });
            }
            if (container1) container1.scrollTo({ top: 0, behavior });
            if (container2) container2.scrollTo({ top: 0, behavior });
          } else {
            scrollWindowToElement(firstVerseEl, behavior);
          }
          return true;
        }
      }

      if (isMobileSplit) {
        programmaticScrollUntilRef.current = Date.now() + 700;
        resetActivePaneRef.current();
        if (container1) container1.scrollTo({ top: 0, behavior });
        if (container2) container2.scrollTo({ top: 0, behavior });
      }
      window.scrollTo({ top: 0, behavior });
      return true;
    };

    const verifyAlignmentAfterShift = () => {
      if (cancelled || userInteracted || !params.verse || isInfoPage) return;
      const [startVerse, endVerse] = parseVerseRange(params.verse);
      const targetVerseNum = startVerse || endVerse;
      if (!targetVerseNum) return;

      const isMobileSplit = isSplitView && window.innerWidth < 768;
      const container1 = isSplitView ? pane1Ref.current : singlePaneRef.current;
      const container2 = isSplitView ? pane2Ref.current : null;
      const el1 = findVerseElement(container1, targetVerseNum);
      const el2 = isSplitView ? findVerseElement(container2, targetVerseNum) : null;

      if (isMobileSplit) {
        if (el1 && container1) {
          const target1 = getContainerTargetTop(container1, el1);
          if (Math.abs(container1.scrollTop - target1) > 8) {
            programmaticScrollUntilRef.current = Date.now() + 300;
            resetActivePaneRef.current();
            container1.scrollTo({ top: target1, behavior: 'instant' });
          }
        }
        if (el2 && container2) {
          const target2 = getContainerTargetTop(container2, el2);
          if (Math.abs(container2.scrollTop - target2) > 8) {
            programmaticScrollUntilRef.current = Date.now() + 300;
            resetActivePaneRef.current();
            container2.scrollTo({ top: target2, behavior: 'instant' });
          }
        }
      } else {
        const targetEl = el1 || el2;
        if (!targetEl) return;
        const targetY = getWindowTargetY(targetEl);
        if (Math.abs(window.scrollY - targetY) > 8) {
          window.scrollTo({ top: targetY, behavior: 'instant' });
        }
      }
    };

    const startScrollSequence = (attemptsLeft = 20) => {
      if (cancelled) return;

      // If navigating from inside a closing Bootstrap modal (e.g. Settings -> Bookmarks/History),
      // wait until the modal releases body scroll locking so the scroll isn't dropped.
      if (isBodyScrollLockedByModal() && attemptsLeft > 0) {
        modalCheckTimer = setTimeout(() => startScrollSequence(attemptsLeft - 1), 30);
        return;
      }

      rafId = requestAnimationFrame(() => {
        if (cancelled) return;
        rafId2 = requestAnimationFrame(() => {
          if (cancelled) return;
          const didScroll = executeScroll();
          if (didScroll) {
            lastScrolledKeyRef.current = scrollKey;
            prevChapterKeyRef.current = currentChapterKey;

            // Compensate for late layout shifts (web fonts, heading icons, split pane reflow)
            if (params.verse && !isInfoPage && !isSameChapter) {
              if (document.fonts && document.fonts.ready) {
                document.fonts.ready.then(() => {
                  if (!cancelled && !userInteracted) {
                    requestAnimationFrame(verifyAlignmentAfterShift);
                  }
                });
              }
              settleTimer = setTimeout(verifyAlignmentAfterShift, 250);
            }
          }
        });
      });
    };

    startScrollSequence();

    return () => {
      cancelled = true;
      if (modalCheckTimer) clearTimeout(modalCheckTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (rafId) cancelAnimationFrame(rafId);
      if (rafId2) cancelAnimationFrame(rafId2);
      userEvents.forEach(evt => window.removeEventListener(evt, markUserInteracted));
    };
  }, [
    bibleData,
    bibleData2,
    titlesData,
    isUserDataLoaded,
    loadedHeadingsBook,
    loadedCrossRefsBook,
    currentBookKey,
    currentChapterKey,
    location.key,
    location.pathname,
    params.verse,
    params.book,
    params.chapter,
    isSplitView
  ]);

  // Bidirectional Scroll Sync for split screen view on mobile
  useEffect(() => {
    if (!isSplitView) return;

    const pane1 = pane1Ref.current;
    const pane2 = pane2Ref.current;
    if (!pane1 || !pane2) return;

    let activePane = null; // Tracks which pane the user is interacting with
    let isSyncing = false; // Tracks if a scroll is programmatically triggered

    resetActivePaneRef.current = () => {
      activePane = null;
    };

    const setPane1Active = () => {
      if (!isSyncing && Date.now() > programmaticScrollUntilRef.current) activePane = 1;
    };
    const setPane2Active = () => {
      if (!isSyncing && Date.now() > programmaticScrollUntilRef.current) activePane = 2;
    };

    const handleScroll1 = () => {
      if (activePane !== 1 || window.innerWidth >= 768 || Date.now() <= programmaticScrollUntilRef.current) return;
      const maxScroll1 = pane1.scrollHeight - pane1.clientHeight;
      const maxScroll2 = pane2.scrollHeight - pane2.clientHeight;
      if (maxScroll1 <= 0 || maxScroll2 <= 0) return;
      isSyncing = true;
      const pct = pane1.scrollTop / maxScroll1;
      pane2.scrollTop = pct * maxScroll2;
      requestAnimationFrame(() => {
        isSyncing = false;
      });
    };

    const handleScroll2 = () => {
      if (activePane !== 2 || window.innerWidth >= 768 || Date.now() <= programmaticScrollUntilRef.current) return;
      const maxScroll1 = pane1.scrollHeight - pane1.clientHeight;
      const maxScroll2 = pane2.scrollHeight - pane2.clientHeight;
      if (maxScroll1 <= 0 || maxScroll2 <= 0) return;
      isSyncing = true;
      const pct = pane2.scrollTop / maxScroll2;
      pane1.scrollTop = pct * maxScroll1;
      requestAnimationFrame(() => {
        isSyncing = false;
      });
    };

    // Interaction events to set the active scroll pane source
    pane1.addEventListener('touchstart', setPane1Active, { passive: true });
    pane2.addEventListener('touchstart', setPane2Active, { passive: true });
    pane1.addEventListener('mouseenter', setPane1Active, { passive: true });
    pane2.addEventListener('mouseenter', setPane2Active, { passive: true });
    pane1.addEventListener('wheel', setPane1Active, { passive: true });
    pane2.addEventListener('wheel', setPane2Active, { passive: true });

    // Scroll sync events
    pane1.addEventListener('scroll', handleScroll1, { passive: true });
    pane2.addEventListener('scroll', handleScroll2, { passive: true });

    return () => {
      resetActivePaneRef.current = () => {};
      pane1.removeEventListener('touchstart', setPane1Active);
      pane2.removeEventListener('touchstart', setPane2Active);
      pane1.removeEventListener('mouseenter', setPane1Active);
      pane2.removeEventListener('mouseenter', setPane2Active);
      pane1.removeEventListener('wheel', setPane1Active);
      pane2.removeEventListener('wheel', setPane2Active);
      pane1.removeEventListener('scroll', handleScroll1);
      pane2.removeEventListener('scroll', handleScroll2);
    };
  }, [isSplitView, bibleData, bibleData2, isUserDataLoaded]);

  const titleContent = useMemo(() => {
    if (!titlesData) return null;
    const r = titlesData.filter(obj => obj.n == params.book);
    if (!r.length) return null;

    const h_lang = !getLanguage() || getLanguage() === "Malayalam" ? r[0].bm : r[0].be;

    return (
      <div className="text-center mb-2">
        <div className="d-flex justify-content-center align-items-center">
          {params.book > 1 && <div key="t-prev-bk"><Link title={getTranslation().preBook} to={`/${parseInt(params.book) - 1}/1`}><div className="arrowbutton card rounded-circle btn btn-sm"><img src="/assets/images/arrow-left.svg" alt="prev" /></div></Link></div>}
          <h3 className="mx-3"><span className="text-primary fw-bold"><Link className="text-decoration-none" to={`/${r[0].n}/1`}>{h_lang}</Link></span> {params.chapter && !isNaN(params.chapter) ? ` - ${getTranslation().chapter} ${params.chapter}` : ''}</h3>
          {params.book < 66 && <div key="t-next-bk"><Link title={getTranslation().nextBook} to={`/${parseInt(params.book) + 1}/1`}><div className="arrowbutton card rounded-circle btn btn-sm"><img src="/assets/images/arrow-right.svg" alt="next" /></div></Link></div>}
        </div>
        <div className="row row-cols-auto mt-3 justify-content-center">
          {(() => {
            let td = [];
            if (!getLanguage() || getLanguage() == "Malayalam") {
              td.push(<div key='info-link' className={`numberbox`}><Link className="link-dark small text-decoration-none" to={`/${params.book}/info`}><div className={`col numberbox ${params.chapter === 'info' ? 'bg-info' : ''}`}>✞</div></Link></div>);
            }
            for (let i = 1; i <= r[0].c; i++) {
              td.push(
                <div key={i} className="numberbox">
                  <Link className="link-dark small text-decoration-none" to={`/${params.book}/${i}`}>
                    <div className="col numberbox" style={i == params.chapter ? { backgroundColor: "#8D9EFF" } : {}}>{i}</div>
                  </Link>
                </div>
              );
            }
            return td;
          })()}
        </div>
      </div>
    );
  }, [titlesData, params.book, params.chapter]);

  const navigationContent = useMemo(() => {
    if (!titlesData) return null;
    const r = titlesData.filter(obj => obj.n == params.book);
    if (!r.length) return null;

    let tp = [];
    if (params.chapter > 1) {
      tp.push(<div key="prev-ch" className="col-auto mr-auto"><Link title={getTranslation().preChapter} to={`/${params.book}/${parseInt(params.chapter) - 1}`}><div className="arrowbutton card rounded-circle btn"><img src="/assets/images/arrow-left.svg" alt="prev" /></div></Link></div>);
    }
    if (params.book > 1 && params.chapter == 1) {
      tp.push(<div key="prev-bk" className="col-auto mr-auto"><Link title={getTranslation().preBook} to={`/${parseInt(params.book) - 1}/1`}><div className="arrowbutton card rounded-circle btn"><img src="/assets/images/arrow-left.svg" alt="prev" /></div></Link></div>);
    }
    if (params.chapter < r[0].c) {
      tp.push(<div key="next-ch" className="col-auto"><Link title={getTranslation().nextChapter} to={`/${params.book}/${parseInt(params.chapter) + 1}`}><div className="arrowbutton card rounded-circle btn"><img src="/assets/images/arrow-right.svg" alt="next" /></div></Link></div>);
    }
    if (params.book < 66 && params.chapter >= r[0].c) {
      tp.push(<div key="next-bk" className="col-auto"><Link title={getTranslation().nextBook} to={`/${parseInt(params.book) + 1}/1`}><div className="arrowbutton card rounded-circle btn"><img src="/assets/images/arrow-right.svg" alt="next" /></div></Link></div>);
    }

    return (
      <div className="row row-2 justify-content-center mt-4">
        {tp}
      </div>
    );
  }, [titlesData, params.book, params.chapter]);

  const getNoteReference = (note) => {
    if (!titlesData || !note) return "...";

    // Parse book and chapter from the compact ID
    let bookNum, chapterNum, versesArray;
    if (note.id) {
      const parsed = parseVerseId(note.id);
      bookNum = parsed.book;
      chapterNum = parsed.chapter;
      versesArray = note.v || parsed.verses || [];
    } else {
      // Fallback for new notes without ID yet
      bookNum = params.book;
      chapterNum = params.chapter;
      versesArray = note.v || [];
    }

    const titleObj = titlesData.find(t => String(t.n) == String(bookNum));
    const bookName = titleObj
      ? (!getLanguage() || getLanguage() === "Malayalam" ? titleObj.bm : titleObj.be)
      : `Book ${bookNum}`;

    const rangeStr = formatVerseRange(versesArray);
    return `${bookName} ${chapterNum}:${rangeStr}`;
  };

  const lang1 = getLanguage() || 'Malayalam';
  const lang2 = getLanguage2();

  return (
    <>
      <section className="py-2 mb-5">
        <div className="container-fluid">
          <div className="row">
            <div className="col-lg-12">
              <section id="scroll-target">
                <div className="container my-2">
                  <div className="row row-cols-1 justify-content-center">
                    {titleContent}
                    {isSplitView ? (
                      <div className="split-view-container" ref={splitContainerRef}>
                        {/* Desktop Header Row (Hidden on Mobile) */}
                        <div className="split-view-headers-row d-none d-md-flex">
                          <div className="split-view-header-col split-view-header-col-1">
                            {lang1}
                          </div>
                          <div className="split-view-header-col split-view-header-col-2">
                            {lang2}
                          </div>
                        </div>
                        
                        {/* Panes Container */}
                        <div className="split-view-panes-row">
                          <div className="split-pane split-pane-1">
                            {/* Mobile Header (Hidden on Desktop) */}
                            <div className="pane-header d-md-none">
                              <span>{lang1}</span>
                            </div>
                            <div className="pane-content" ref={pane1Ref}>
                              {cardsContent}
                            </div>
                          </div>
                          <div className="split-pane split-pane-2">
                            {/* Mobile Header (Hidden on Desktop) */}
                            <div className="pane-header d-md-none">
                              <span>{lang2}</span>
                            </div>
                            <div className="pane-content" ref={pane2Ref}>
                              {cardsContent2}
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div ref={singlePaneRef} className="w-100">
                        {cardsContent}
                      </div>
                    )}
                    {!isContentLoading && navigationContent}
                  </div>
                </div>
              </section>
            </div>
          </div>
        </div>
      </section>

      {/* Note Popover Modal / Interactive Tooltip */}
      {activeNotePopover && (
        <NoteEditor
          popover={activeNotePopover}
          content={editingNoteContent}
          reference={getNoteReference(activeNotePopover.note)}
          onContentChange={setEditingNoteContent}
          onClose={() => {
            setActiveNotePopover(null);
            setIsEditingNote(false);
          }}
          onDelete={async () => {
            await removeNote(activeNotePopover.note.id);
            setActiveNotePopover(null);
            setIsEditingNote(false);
            setRefreshKey(prev => prev + 1);
          }}
          onSave={async () => {
            const note = activeNotePopover.note;
            const trimmedContent = editingNoteContent.trim();

            if (trimmedContent) {
              // Parse book/chapter from ID for existing notes, or use params for new
              let bookNum, chapterNum, versesArray;
              if (note.id) {
                const parsed = parseVerseId(note.id);
                bookNum = parsed.book;
                chapterNum = parsed.chapter;
              } else {
                bookNum = params.book;
                chapterNum = params.chapter;
              }
              versesArray = activeNotePopover.selectedVerses || note.v || [];

              const startVerse = versesArray[0] || 1;
              const endVerse = versesArray[versesArray.length - 1] || startVerse;

              await addNote(
                bookNum,
                chapterNum,
                startVerse,
                endVerse,
                trimmedContent,
                versesArray
              );
            } else if (!activeNotePopover.isNew) {
              // Delete note if empty (only for existing notes)
              await removeNote(note.id);
            }
            setActiveNotePopover(null);
            setIsEditingNote(false);
            setRefreshKey(prev => prev + 1);
            handleClearSelection();
          }}
        />
      )}

      {/* Verse Action Toolbar */}
      {selectedVerses.length > 0 && (
        <VerseActionToolbar
          selectedVerses={selectedVerses}
          book={params.book}
          chapter={params.chapter}
          chapterName={chaptername}
          bibleData={bibleData}
          onClose={handleClearSelection}
          onActionComplete={handleActionComplete}
          onOpenNote={handleOpenNote}
          onToggleReferences={handleToggleReferences}
          hasReferencesShown={areReferencesShownForSelectedVerses()}
          globalRefsEnabled={areReferencesEnabled()}
          isSplitView={isSplitView}
          bibleData2={bibleData2}
          language={lang1}
          language2={lang2}
          titlesData={titlesData}
        />
      )}

      {/* Global Hover Tooltip */}
      {/* Global Hover Tooltip */}
      {/* Global Hover Tooltip */}
      {/* Global Hover Tooltip */}
      {hoverNoteTooltip && (
        <GlobalNoteTooltip
          tooltip={hoverNoteTooltip}
          reference={getNoteReference(hoverNoteTooltip.note)}
          onClose={() => setHoverNoteTooltip(null)}
          onMouseEnter={() => {
            if (tooltipTimeoutRef.current) {
              clearTimeout(tooltipTimeoutRef.current);
              tooltipTimeoutRef.current = null;
            }
          }}
          onMouseLeave={() => {
            tooltipTimeoutRef.current = setTimeout(() => {
              setHoverNoteTooltip(null);
            }, 300);
          }}
          onDelete={async () => {
            await removeNote(hoverNoteTooltip.note.id);
            setHoverNoteTooltip(null);
            setRefreshKey(p => p + 1);
          }}
          onEdit={() => {
            setHoverNoteTooltip(null);
            setActiveNotePopover({
              verseNum: hoverNoteTooltip.note.v ? hoverNoteTooltip.note.v[0] : 1,
              note: hoverNoteTooltip.note,
              isNew: false,
              selectedVerses: hoverNoteTooltip.note.v || [],
              x: hoverNoteTooltip.x,
              y: hoverNoteTooltip.y + 20,
            });
            setEditingNoteContent(hoverNoteTooltip.note.n || '');
            setIsEditingNote(true);
          }}
          theme={currentTheme}
        />
      )}


      {aiSummaries.length > 0 && (() => {
        const minimizedIds = aiSummaries.filter((s) => s.isMinimized).map((s) => s.id);
        return aiSummaries.map((s) => {
          const minIdx = minimizedIds.indexOf(s.id);
          const minimizedOffset =
            minIdx >= 0 ? (minIdx - (minimizedIds.length - 1) / 2) * 54 : 0;
          return (
            <AiSummaryCard
              key={s.id}
              anchorRect={s.rect}
              book={s.book}
              chapter={s.chapter}
              chapterName={s.chapterName}
              selectedVerses={s.selectedVerses}
              bibleData={s.bibleData}
              crossRefData={s.crossRefData}
              titlesData={s.titlesData}
              language={s.language}
              theme={currentTheme}
              isMinimized={s.isMinimized}
              minimizedOffset={minimizedOffset}
              onToggleMinimize={() => toggleAiSummaryMinimize(s.id)}
              onBeforeNavigate={minimizeAllAiSummaries}
              onClose={() => removeAiSummary(s.id)}
            />
          );
        });
      })()}

    </>
  );
}

export default Content;