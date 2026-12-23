import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getCrossReferencesForBook } from '../config/CrossReferenceLoader';
import { formatVerseRange } from '../config/Utils';

const AI_WORKER_URL = 'https://yehoshua.in/api/chat/model/gemini-3.5-flash-lite';
const MAX_PROMPT_CHARS = 30000;

const BLOCKED_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'form',
]);

function stripCodeFences(text) {
  let out = text.trimStart();
  if (/^```(?:html)?\s*/i.test(out)) {
    out = out.replace(/^```(?:html)?\s*/i, '');
  }
  out = out.replace(/\s*```\s*$/, '');
  return out;
}

const BLOCKED_STYLE_PROPS = new Set([
  'color',
  'background',
  'background-color',
  'font-family',
  'font-size',
  'border-color',
]);

function stripInlineThemeStyles(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'svg' || el.closest('svg')) return;
  el.removeAttribute('color');
  el.removeAttribute('bgcolor');
  const styleAttr = el.getAttribute('style');
  if (!styleAttr) return;
  const kept = styleAttr
    .split(';')
    .map((rule) => rule.trim())
    .filter((rule) => {
      if (!rule) return false;
      const prop = rule.split(':')[0]?.trim().toLowerCase();
      return prop && !BLOCKED_STYLE_PROPS.has(prop);
    });
  if (kept.length > 0) {
    el.setAttribute('style', kept.join('; '));
  } else {
    el.removeAttribute('style');
  }
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRefMatcher(titlesData) {
  if (!Array.isArray(titlesData) || titlesData.length === 0) return null;
  const bookMap = new Map();
  const names = [];
  for (const t of titlesData) {
    const id = Number(t.n);
    if (!id) continue;
    for (const raw of [t.bm, t.be]) {
      const name = typeof raw === 'string' ? raw.trim() : '';
      if (!name) continue;
      const key = name.toLowerCase();
      if (!bookMap.has(key)) {
        bookMap.set(key, id);
        names.push(name);
      }
    }
  }
  if (names.length === 0) return null;
  names.sort((a, b) => b.length - a.length);
  const regex = new RegExp(`(${names.map(escapeRegex).join('|')})\\s+(\\d+)\\s*:\\s*(\\d+)(?:\\s*[-–—]\\s*(\\d+))?`, 'giu');
  return { regex, bookMap };
}

function autoLinkReferences(doc, refMatcher) {
  if (!refMatcher) return;
  const { regex, bookMap } = refMatcher;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || parent.closest('a, svg, code, pre')) continue;
    if (node.nodeValue && node.nodeValue.includes(':')) {
      textNodes.push(node);
    }
  }

  for (const textNode of textNodes) {
    const text = textNode.nodeValue;
    regex.lastIndex = 0;
    let match;
    let lastIndex = 0;
    let frag = null;

    while ((match = regex.exec(text)) !== null) {
      const start = match.index;
      if (start > 0 && /[\p{L}\p{N}]/u.test(text[start - 1])) continue;
      const end = start + match[0].length;
      const bookId = bookMap.get(match[1].toLowerCase());
      if (!bookId) continue;

      const ch = match[2];
      const v1 = match[3];
      const v2 = match[4];
      const href = v2 && v2 !== v1 ? `/${bookId}/${ch}/${v1}-${v2}` : `/${bookId}/${ch}/${v1}`;

      if (!frag) frag = doc.createDocumentFragment();
      if (start > lastIndex) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex, start)));
      }
      const a = doc.createElement('a');
      a.setAttribute('href', href);
      a.setAttribute('class', 'ai-ref-link');
      a.textContent = match[0];
      frag.appendChild(a);
      lastIndex = end;
    }

    if (frag) {
      if (lastIndex < text.length) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex)));
      }
      textNode.replaceWith(frag);
    }
  }
}

function normalizeInternalHref(href) {
  const match = href.trim().match(/^(?:https?:\/\/(?:www\.)?yehoshua\.in)?(\/\d+\/\d+(?:\/\d+(?:-\d+)?)?)$/i);
  return match ? match[1] : null;
}

function sanitizeHtml(raw, isPartial = false, refMatcher = null) {
  let html = stripCodeFences(raw);
  if (isPartial) {
    html = html.replace(/<[^>]*$/, '');
  }
  if (!html.trim()) return '';

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node) => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toLowerCase();
      if (BLOCKED_TAGS.has(tag)) {
        child.remove();
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (
          name.startsWith('on') ||
          ((name === 'href' || name === 'src' || name === 'xlink:href' || name === 'formaction') &&
            (val.startsWith('javascript:') || val.startsWith('vbscript:') || val.startsWith('data:text/html')))
        ) {
          child.removeAttribute(attr.name);
        }
      }
      if (tag === 'a' && child.hasAttribute('href')) {
        const internal = normalizeInternalHref(child.getAttribute('href') || '');
        if (internal) {
          child.setAttribute('href', internal);
          child.classList.add('ai-ref-link');
          child.removeAttribute('target');
          child.removeAttribute('rel');
        } else {
          child.setAttribute('target', '_blank');
          child.setAttribute('rel', 'noopener noreferrer');
        }
      }
      stripInlineThemeStyles(child);
      walk(child);
    }
  };
  walk(doc.body);
  if (!isPartial) {
    autoLinkReferences(doc, refMatcher);
  }
  return doc.body.innerHTML;
}

function resolveRefText(to, bibleData, titlesData, isMalayalam) {
  const startRef = to[0];
  const endRef = to.length > 1 ? to[1] : startRef;
  const [startBook, startChapter, startVerse] = startRef.split('/').map(Number);
  const [, endChapter, endVerse] = endRef.split('/').map(Number);

  const refVerses = bibleData.filter((verse) => {
    const vb = Number(verse.b);
    const vc = Number(verse.c);
    const vv = Number(verse.v);
    if (vb !== startBook) return false;
    if (startChapter === endChapter) {
      return vc === startChapter && vv >= startVerse && vv <= endVerse;
    }
    return (
      (vc === startChapter && vv >= startVerse) ||
      (vc === endChapter && vv <= endVerse) ||
      (vc > startChapter && vc < endChapter)
    );
  });

  if (refVerses.length === 0) return null;

  const bookInfo = titlesData.find((t) => Number(t.n) === startBook);
  const localBookName = bookInfo ? (isMalayalam ? bookInfo.bm : bookInfo.be) : `Book ${startBook}`;
  const engBookName = bookInfo?.be;
  const formatRef = (name) =>
    startRef === endRef
      ? `${name} ${startChapter}:${startVerse}`
      : startChapter === endChapter
        ? `${name} ${startChapter}:${startVerse}-${endVerse}`
        : `${name} ${startChapter}:${startVerse} - ${endChapter}:${endVerse}`;
  const reference =
    engBookName && engBookName !== localBookName
      ? `${formatRef(engBookName)} (${formatRef(localBookName)})`
      : formatRef(localBookName);

  const path =
    startRef === endRef
      ? `/${startBook}/${startChapter}/${startVerse}`
      : startChapter === endChapter
        ? `/${startBook}/${startChapter}/${startVerse}-${endVerse}`
        : `/${startBook}/${startChapter}/${startVerse}`;

  return {
    reference,
    path,
    text: refVerses.map((v) => `${v.v}. ${v.t}`).join(' '),
  };
}

function buildMessages({ book, chapter, chapterName, selectedVerses, bibleData, crossRefData, titlesData, language }) {
  const isMalayalam = !language || language === 'Malayalam';
  const sortedVerses = [...selectedVerses].sort((a, b) => a - b);

  const selectedVerseObjects = bibleData
    .filter((v) => Number(v.b) === Number(book) && Number(v.c) === Number(chapter) && sortedVerses.includes(Number(v.v)))
    .sort((a, b) => Number(a.v) - Number(b.v));

  const verseRangeStr = formatVerseRange(sortedVerses);
  const currentBookInfo = titlesData.find((t) => Number(t.n) === Number(book));
  const engMainBook = currentBookInfo?.be;
  const mainRef =
    engMainBook && engMainBook !== chapterName
      ? `${engMainBook} ${chapter}:${verseRangeStr} (${chapterName} ${chapter}:${verseRangeStr})`
      : `${chapterName} ${chapter}:${verseRangeStr}`;
  const selectedBlock = selectedVerseObjects.map((v) => `${v.v}. ${v.t}`).join('\n');

  const seenRefs = new Set();
  const topRefs = [];
  if (Array.isArray(crossRefData)) {
    for (const vNum of sortedVerses) {
      const verseRefs = crossRefData
        .filter((cr) => Number(cr.c) === Number(chapter) && Number(cr.v) === Number(vNum))
        .sort((a, b) => b.lyk - a.lyk);

      let taken = 0;
      for (const cr of verseRefs) {
        if (taken >= 3) break;
        const key = cr.to.join('-');
        if (seenRefs.has(key)) continue;

        const resolved = resolveRefText(cr.to, bibleData, titlesData, isMalayalam);
        if (!resolved) continue;

        seenRefs.add(key);
        taken += 1;
        topRefs.push(`- ${resolved.reference} [href="${resolved.path}"] (for verse ${vNum}): ${resolved.text}`);
      }
    }
  }

  const systemPrompt =
    `You are a concise Bible study assistant. Write a BRIEF, natural one-shot insight for the selected passage in ${language || 'Malayalam'} (aim for ~80-150 words).\n` +
    `Adapt your structure dynamically to fit this specific passage—do NOT follow a fixed numbered template or force every category on every verse.\n` +
    `Draw naturally from whichever details matter most here: when it happened or was written, the situation/context, who spoke/wrote and to whom, a striking word/image/meaning, or a standout connection among the provided cross-references (skip any cross-reference that adds little).\n` +
    `Rules:\n` +
    `- Keep it crisp, scannable, and easy to read in seconds (no long essays, no repeating the full verse text, no follow-up questions or chat phrasing).\n` +
    `- Output ONLY clean HTML fragment content (no <html>, <head>, <body>, no markdown code fences).\n` +
    `- When mentioning any Bible reference, link it with an internal relative <a> tag using the provided href for cross-references, or /{bookNumber}/{chapter}/{verse} (or /{bookNumber}/{chapter}/{start}-{end}, or /{bookNumber}/{chapter}) if sure of the book number.\n` +
    `- Do NOT use inline color, background, border-color, font-family, or font-size styles (the UI handles dark and light themes automatically).\n` +
    `- Use minimal semantic tags such as <p>, <h4>, <ul>, <li>, <blockquote>, <strong>, <em>, or a tiny currentColor <svg> only if genuinely helpful.\n` +
    `- Never include <script>, <iframe>, or inline event handlers.`;

  let userPrompt = `Selected passage (${mainRef}):\n${selectedBlock}`;
  if (topRefs.length > 0) {
    userPrompt += `\n\nTop cross-references:\n${topRefs.join('\n')}`;
  }

  const maxUserChars = Math.max(500, MAX_PROMPT_CHARS - systemPrompt.length);
  if (userPrompt.length > maxUserChars) {
    userPrompt = userPrompt.slice(0, maxUserChars);
  }

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

function computeInitialPosition(anchorRect, cardWidth, maxCardHeight) {
  const sideMargin = 16;
  const topMargin = 76; // Clear sticky header
  const bottomMargin = 112; // Clear floating VerseActionToolbar

  const maxLeft = Math.max(sideMargin, window.innerWidth - cardWidth - sideMargin);
  let left = anchorRect ? anchorRect.right - cardWidth : window.innerWidth / 2 - cardWidth / 2;
  left = Math.max(sideMargin, Math.min(left, maxLeft));

  const usableMaxHeight = Math.min(maxCardHeight, Math.max(180, window.innerHeight - topMargin - bottomMargin));
  const maxTop = Math.max(topMargin, window.innerHeight - bottomMargin - usableMaxHeight);

  let top = topMargin;
  if (anchorRect) {
    const aboveTop = anchorRect.top - usableMaxHeight - 8;
    const belowTop = anchorRect.bottom + 8;
    if (anchorRect.bottom > topMargin && anchorRect.top < window.innerHeight - bottomMargin) {
      top = belowTop <= maxTop ? belowTop : aboveTop >= topMargin ? aboveTop : maxTop;
    } else {
      top = Math.round((topMargin + maxTop) / 2);
    }
  }
  top = Math.max(topMargin, Math.min(top, maxTop));

  return { left, top, maxHeight: usableMaxHeight };
}

function AiSummaryCard({
  anchorRect,
  book,
  chapter,
  chapterName,
  selectedVerses,
  bibleData,
  crossRefData,
  titlesData,
  language,
  theme,
  isMinimized,
  minimizedOffset = 0,
  onToggleMinimize,
  onBeforeNavigate,
  onClose,
}) {
  const navigate = useNavigate();
  const refMatcher = useMemo(() => buildRefMatcher(titlesData), [titlesData]);
  const [status, setStatus] = useState('pending'); // 'pending' | 'streaming' | 'done' | 'error'
  const [errorMsg, setErrorMsg] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const contentRef = useRef(null);
  const cardRef = useRef(null);
  const dragOffsetRef = useRef(null);

  const handleContentClick = (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    const link = e.target.closest?.('a.ai-ref-link');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href || !normalizeInternalHref(href)) return;
    e.preventDefault();
    if (window.location.pathname === href) return;
    onBeforeNavigate?.(href);
    navigate(href);
  };

  const cardWidth = Math.min(500, window.innerWidth - 32);
  const [cardPos, setCardPos] = useState(() =>
    computeInitialPosition(anchorRect, cardWidth, Math.min(440, Math.round(window.innerHeight * 0.62)))
  );

  const handleHeaderPointerDown = (e) => {
    if (isMinimized) return;
    if (e.button !== 0 || e.target.closest('button')) return;
    if (!cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    dragOffsetRef.current = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    setIsDragging(true);
    e.preventDefault();
  };

  useEffect(() => {
    if (!isDragging) return;
    const onPointerMove = (e) => {
      if (!dragOffsetRef.current || !cardRef.current) return;
      const rect = cardRef.current.getBoundingClientRect();
      const nextLeft = Math.max(8, Math.min(e.clientX - dragOffsetRef.current.x, window.innerWidth - rect.width - 8));
      const nextTop = Math.max(8, Math.min(e.clientY - dragOffsetRef.current.y, window.innerHeight - rect.height - 8));
      setCardPos((prev) => ({ ...prev, left: nextLeft, top: nextTop }));
    };
    const onPointerUp = () => {
      dragOffsetRef.current = null;
      setIsDragging(false);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [isDragging]);

  useEffect(() => {
    if (isMinimized) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMinimized, onClose]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let accumulated = '';

    const run = async () => {
      setStatus('pending');
      setErrorMsg('');
      if (contentRef.current) {
        contentRef.current.innerHTML = '';
      }

      try {
        const refs = Array.isArray(crossRefData)
          ? crossRefData
          : await getCrossReferencesForBook(book).catch(() => []);

        if (!active) return;

        const messages = buildMessages({
          book,
          chapter,
          chapterName,
          selectedVerses,
          bibleData,
          crossRefData: refs,
          titlesData,
          language,
        });

        const response = await fetch(AI_WORKER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages, stream: false }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let detail = `Request failed (${response.status})`;
          try {
            const errJson = await response.json();
            const isMal = !language || language === 'Malayalam';
            const detailStr = typeof errJson?.detail === 'string' ? errJson.detail.toLowerCase() : '';
            const isRateLimited =
              response.status === 429 ||
              errJson?.status === 429 ||
              detailStr.includes('rate limit') ||
              detailStr.includes('"code":2003') ||
              detailStr.includes('"code": 2003');
            if (isRateLimited) {
              detail = isMal
                ? 'Error: പരമാവധി പരിധി കഴിഞ്ഞിരിക്കുന്നു. കുറച്ച് സമയത്തിന് ശേഷം വീണ്ടും ശ്രമിക്കുക.'
                : 'Error: Maximum limit reached. Please try again later.';
            } else if (errJson?.error === 'unavailable_in_region') {
              detail = 'AI summary is currently available only in India.';
            } else if (errJson?.error) {
              detail = errJson.error;
            }
          } catch {
            // Keep default status message
          }
          if (!active) return;
          setErrorMsg(detail);
          setStatus('error');
          return;
        }

        const contentType = response.headers.get('content-type') || '';
        const writeHtml = (html, isPartial) => {
          if (!contentRef.current) return;
          const sanitized = sanitizeHtml(html, isPartial, refMatcher);
          if (sanitized) {
            contentRef.current.innerHTML = sanitized;
          }
        };

        if (!response.body || contentType.includes('application/json')) {
          const data = await response.json();
          accumulated = data?.choices?.[0]?.message?.content || '';
          if (!active) return;
          if (!accumulated.trim()) {
            setErrorMsg('No summary returned.');
            setStatus('error');
            return;
          }
          setStatus('done');
          writeHtml(accumulated, false);
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let started = false;
        let finishReason = null;

        const processSseLine = (rawLine) => {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) return;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') return;

          try {
            const json = JSON.parse(payload);
            const choice = json?.choices?.[0];
            if (choice?.finish_reason) {
              finishReason = choice.finish_reason;
            }
            const chunk = choice?.delta?.content;
            if (typeof chunk === 'string' && chunk.length > 0) {
              accumulated += chunk;
              if (!started && accumulated.trim().length > 0) {
                started = true;
                setStatus('streaming');
              }
              if (started) {
                writeHtml(accumulated, true);
              }
            }
          } catch {
            // Skip malformed SSE line
          }
        };

        while (active) {
          const { value, done } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const rawLine of lines) {
            processSseLine(rawLine);
          }
        }
        if (active && buffer.trim()) {
          processSseLine(buffer);
        }

        if (!active) return;
        if (accumulated.trim().length > 0) {
          writeHtml(accumulated, false);
          setStatus('done');
        } else {
          setErrorMsg(
            finishReason === 'length'
              ? 'Response hit max_tokens before finishing.'
              : 'No summary returned.'
          );
          setStatus('error');
        }
      } catch (err) {
        if (!active || err?.name === 'AbortError') return;
        setErrorMsg('Unable to load summary.');
        setStatus('error');
      }
    };

    run();

    return () => {
      active = false;
      controller.abort();
    };
    // Run once when opened for this anchor/selection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book, chapter, selectedVerses.join(','), language]);

  const isMalayalam = !language || language === 'Malayalam';
  const currentBookInfo = Array.isArray(titlesData)
    ? titlesData.find((t) => Number(t.n) === Number(book))
    : null;
  const displayBookName = currentBookInfo
    ? (isMalayalam ? currentBookInfo.bm : currentBookInfo.be)
    : chapterName;

  return (
    <div
      ref={cardRef}
      className={`ai-summary-card${isDragging ? ' is-dragging' : ''}${isMinimized ? ' is-minimized' : ''}`}
      data-theme={theme}
      style={
        isMinimized
          ? { top: `calc(50% + ${minimizedOffset}px)` }
          : {
              left: `${cardPos.left}px`,
              top: `${cardPos.top}px`,
              width: `${cardWidth}px`,
              maxHeight: `${cardPos.maxHeight}px`,
            }
      }
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="ai-summary-header"
        onPointerDown={handleHeaderPointerDown}
        onClick={isMinimized ? onToggleMinimize : undefined}
        title={isMinimized ? 'Open summary' : 'Drag to move'}
      >
        <span className="ai-summary-header-icon" aria-hidden="true">
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 16 16">
            <path d="M7.657 6.247c.11-.33.576-.33.686 0l.645 1.937a2.89 2.89 0 0 0 1.829 1.828l1.936.645c.33.11.33.576 0 .686l-1.937.645a2.89 2.89 0 0 0-1.828 1.829l-.645 1.936a.361.361 0 0 1-.686 0l-.645-1.937a2.89 2.89 0 0 0-1.828-1.828l-1.937-.645a.361.361 0 0 1 0-.686l1.937-.645a2.89 2.89 0 0 0 1.828-1.828l.645-1.937zM3.794 1.148a.217.217 0 0 1 .412 0l.387 1.162c.173.518.579.924 1.097 1.097l1.162.387a.217.217 0 0 1 0 .412l-1.162.387A1.734 1.734 0 0 0 4.593 5.69l-.387 1.162a.217.217 0 0 1-.412 0L3.407 5.69A1.734 1.734 0 0 0 2.31 4.593l-1.162-.387a.217.217 0 0 1 0-.412l1.162-.387A1.734 1.734 0 0 0 3.407 2.31l.387-1.162zM10.863.099a.145.145 0 0 1 .274 0l.258.774c.115.346.386.617.732.732l.774.258a.145.145 0 0 1 0 .274l-.774.258a1.156 1.156 0 0 0-.732.732l-.258.774a.145.145 0 0 1-.274 0l-.258-.774a1.156 1.156 0 0 0-.732-.732L9.1 2.137a.145.145 0 0 1 0-.274l.774-.258c.346-.115.617-.386.732-.732L10.863.1z" />
          </svg>
        </span>
        <span className="ai-summary-ref">{displayBookName} {chapter}:{formatVerseRange(selectedVerses)}</span>
        {!isMinimized && (
          <button
            type="button"
            className="ai-summary-close"
            onClick={onToggleMinimize}
            aria-label="Minimize summary"
            title="Minimize"
          >
            −
          </button>
        )}
        <button
          type="button"
          className="ai-summary-close"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          aria-label="Close summary"
          title="Close"
        >
          ×
        </button>
      </div>

      <div className="ai-summary-body">
        {status === 'pending' && (
          <div className="ai-typing-dots" aria-label="Loading">
            <span />
            <span />
            <span />
          </div>
        )}
        {status === 'error' && (
          <div className="ai-summary-error">{errorMsg}</div>
        )}
        <div
          ref={contentRef}
          className="ai-summary-html"
          onClick={handleContentClick}
          style={{ display: status === 'streaming' || status === 'done' ? 'block' : 'none' }}
        />
      </div>

      {status === 'done' && (
        <div
          className="ai-summary-footer"
          style={{
            padding: '10px 18px',
            fontSize: '0.8rem',
            fontStyle: 'italic',
            lineHeight: 1.45,
            textAlign: 'center',
            color: theme === 'light' ? '#64748b' : '#9aa5b8',
            borderTop: theme === 'light' ? '1px solid rgba(15, 23, 42, 0.1)' : '1px solid rgba(255, 255, 255, 0.1)',
            background: theme === 'light' ? '#f1f3f9' : 'rgba(15, 23, 42, 0.45)',
            flexShrink: 0,
          }}
        >
          <span>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="13"
              height="13"
              fill="currentColor"
              viewBox="0 0 16 16"
              aria-hidden="true"
              style={{
                display: 'inline-block',
                verticalAlign: '-2px',
                marginRight: '5px',
                opacity: 0.85,
              }}
            >
              <path d="M8 15A7 7 0 1 1 8 1a7 7 0 0 1 0 14zm0 1A8 8 0 1 0 8 0a8 8 0 0 0 0 16z" />
              <path d="m8.93 6.588-2.29.287-.082.38.45.083c.294.07.352.176.288.469l-.738 3.468c-.194.897.105 1.319.808 1.319.545 0 1.178-.252 1.465-.598l.088-.416c-.2.176-.492.246-.686.246-.275 0-.375-.193-.304-.533L8.93 6.588zM9 4.5a1 1 0 1 1-2 0 1 1 0 0 1 2 0z" />
            </svg>
            {isMalayalam
              ? 'AI തയ്യാറാക്കിയ സംഗ്രഹം — വേദപുസ്തകവുമായി ഒത്തുനോക്കി ഉറപ്പാക്കുക.'
              : 'AI-generated summary — please verify with Scripture.'}
          </span>
        </div>
      )}
    </div>
  );
}

export default AiSummaryCard;
