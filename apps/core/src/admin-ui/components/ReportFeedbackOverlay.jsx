'use client'

import { useCallback, useEffect, useState } from 'react'
import { MessageSquarePlus, Send, ThumbsDown, ThumbsUp, X } from 'lucide-react'
import { getAdminAuthHeaders } from '@/lib/clientAdminAuth'
import { REPORT_PAGE_HEIGHT_PX } from '@/lib/reportPageMetrics'
import {
    MAX_REPORT_FEEDBACK_BODY_LENGTH,
    REPORT_FEEDBACK_ACTIONS,
    buildReportFeedbackSubmission,
    buildSelectionAnchor,
    hashReportSource,
    locateAnchorInText,
} from '@/lib/reportFeedback'

const PAGE_CONTENT_SELECTOR = '[data-report-page-content="true"]'
const OVERLAY_SELECTOR = `[data-report-feedback-overlay="true"]`

const HIGHLIGHT_NAMES = {
    up: 'report-feedback-up',
    down: 'report-feedback-down',
    comment: 'report-feedback-comment',
}

const HIGHLIGHT_STYLES = `
::highlight(report-feedback-up) { background-color: rgba(16, 185, 129, 0.26); }
::highlight(report-feedback-down) { background-color: rgba(244, 63, 94, 0.2); }
::highlight(report-feedback-comment) { background-color: rgba(245, 158, 11, 0.32); }
`

function toElement(node) {
    if (!node) return null
    return node.nodeType === 1 ? node : node.parentElement
}

function isOverlayNode(node) {
    const element = toElement(node)
    return Boolean(element?.closest?.(OVERLAY_SELECTOR))
}

function isVisibleElement(element) {
    if (!element || typeof element.getClientRects !== 'function') return false
    return element.getClientRects().length > 0
}

function collectTextEntries(roots) {
    const entries = []
    let offset = 0

    for (const root of roots) {
        if (!root) continue
        const documentRef = root.ownerDocument || document
        const walker = documentRef.createTreeWalker(root, 4)
        let node = walker.nextNode()
        while (node) {
            const value = node.nodeValue || ''
            if (value) {
                entries.push({ node, start: offset, end: offset + value.length })
                offset += value.length
            }
            node = walker.nextNode()
        }
    }

    return { entries, text: entries.map((entry) => entry.node.nodeValue || '').join('') }
}

/** Character offset in the concatenated roots for a DOM boundary point. */
function offsetAtBoundary(roots, container, offset) {
    let before = 0

    for (const root of roots) {
        if (!root) continue
        if (root === container || root.contains(container)) {
            const documentRef = root.ownerDocument || document
            const range = documentRef.createRange()
            try {
                range.setStart(root, 0)
                range.setEnd(container, offset)
            } catch {
                return null
            }
            return before + range.toString().length
        }
        before += String(root.textContent || '').length
    }

    return null
}

function collectHeadings(roots) {
    const headings = []

    for (const root of roots) {
        if (!root) continue
        for (const heading of Array.from(root.querySelectorAll('h1, h2, h3, h4, h5, h6'))) {
            const text = String(heading.textContent || '').trim()
            if (!text) continue
            const start = offsetAtBoundary(roots, heading, 0)
            if (start === null) continue
            headings.push({
                level: Number.parseInt(heading.tagName.slice(1), 10) || 1,
                text,
                start,
            })
        }
    }

    return headings.sort((left, right) => left.start - right.start)
}

function addLineTop(tops, top) {
    if (!Number.isFinite(top)) return
    if (tops.some((existing) => Math.abs(existing - top) <= 3)) return
    tops.push(top)
}

function getSelectionStartRect(range) {
    if (!range) return null
    const collapsed = range.cloneRange()
    collapsed.collapse(true)
    const caretRect = collapsed.getBoundingClientRect()
    if (caretRect && (caretRect.width > 0 || caretRect.height > 0)) return caretRect
    const rects = range.getClientRects()
    if (rects && rects.length > 0) return rects[0]
    return range.getBoundingClientRect()
}

/**
 * Page and visual line for the selection start.
 *
 * The formatted viewer has one root per A4 page, so the page is the root's index.
 * The editor paints the same page-height surface as one continuous box, so its page
 * comes from the start caret's offset down that surface. The line counts distinct
 * rendered line boxes within the page above the selection start, which needs the
 * measured DOM rather than a newline count over the concatenated text.
 */
function resolveSelectionLocation({ mode, roots, range, start, entries }) {
    const startRoot = mode === 'view'
        ? roots.find((root) => root?.contains?.(range.startContainer))
        : roots[0]
    if (!startRoot) return { page: null, line: null }

    const startRect = getSelectionStartRect(range)
    const rootRect = startRoot.getBoundingClientRect()
    if (!startRect || !rootRect) return { page: null, line: null }

    let page
    let pageTop
    let pageBottom

    if (mode === 'view') {
        const index = roots.indexOf(startRoot)
        page = index >= 0 ? index + 1 : null
        pageTop = rootRect.top
        pageBottom = rootRect.bottom
    } else {
        const pageHeight = REPORT_PAGE_HEIGHT_PX
        page = Math.max(1, Math.floor(Math.max(0, startRect.top - rootRect.top) / pageHeight) + 1)
        pageTop = rootRect.top + (page - 1) * pageHeight
        pageBottom = pageTop + pageHeight
    }

    const lineTops = []
    addLineTop(lineTops, startRect.top)

    const documentRef = startRoot.ownerDocument || document
    for (const entry of entries) {
        if (entry.start >= start) break
        if (!startRoot.contains(entry.node)) continue
        const endOffset = Math.min(entry.end, start) - entry.start
        if (endOffset <= 0) continue

        const partRange = documentRef.createRange()
        try {
            partRange.setStart(entry.node, 0)
            partRange.setEnd(entry.node, endOffset)
        } catch {
            continue
        }
        for (const rect of Array.from(partRange.getClientRects())) {
            if (!rect || rect.height <= 0) continue
            if (rect.top < pageTop - 4 || rect.top > pageBottom + 4) continue
            if (rect.top > startRect.top + 4) continue
            addLineTop(lineTops, rect.top)
        }
    }

    return {
        page,
        line: lineTops.length > 0 ? lineTops.length : null,
    }
}

function locateTextOffset(entries, offset) {
    if (entries.length === 0) return null

    for (const entry of entries) {
        if (offset >= entry.start && offset < entry.end) {
            return { node: entry.node, offset: offset - entry.start }
        }
    }

    const last = entries[entries.length - 1]
    if (offset === last.end) {
        return { node: last.node, offset: String(last.node.nodeValue || '').length }
    }
    return null
}

function floatingPosition(rect, width, height) {
    const margin = 12
    const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
    const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - width / 2), viewportWidth - width - margin)
    const above = rect.top - height - 10
    const below = rect.bottom + 10
    const top = above >= margin ? above : Math.min(below, viewportHeight - height - margin)
    return { top: Math.max(margin, top), left: Math.max(margin, left) }
}

function Spinner() {
    return (
        <span
            aria-hidden="true"
            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
    )
}

/**
 * Floating passage-feedback tools for the report viewer/editor.
 *
 * Watches selections inside the paginated report and the visual editor. Selecting text
 * raises a floating thumb-up / thumb-down / comment bar; submitting posts a normal
 * `/api/admin/feedback` submission with the selected passage as a selection and paints
 * the passage with the CSS Custom Highlight API so the admin can see what they sent.
 */
export default function ReportFeedbackOverlay({
    surfaceRef,
    editorRef,
    pagedPreview = true,
    domain = '',
    report = null,
    patientId = null,
    reportTitle = '',
    sourceHtml = '',
}) {
    const [toolbar, setToolbar] = useState(null)
    const [composer, setComposer] = useState(null)
    const [commentDraft, setCommentDraft] = useState('')
    const [submittingKind, setSubmittingKind] = useState('')
    const [composerError, setComposerError] = useState('')
    const [notice, setNotice] = useState(null)
    const [highlights, setHighlights] = useState([])

    useEffect(() => {
        if (!notice) return undefined
        const timeoutId = window.setTimeout(() => setNotice(null), notice.tone === 'error' ? 5000 : 2800)
        return () => window.clearTimeout(timeoutId)
    }, [notice])

    const readSelectionSnapshot = useCallback(() => {
        if (typeof window === 'undefined') return null

        const surface = surfaceRef?.current
        const editor = editorRef?.current
        if (!surface) return null

        const selection = window.getSelection()
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null

        const range = selection.getRangeAt(0)
        if (range.collapsed) return null
        if (isOverlayNode(range.startContainer) || isOverlayNode(range.endContainer)) return null

        const startElement = toElement(range.startContainer)
        const endElement = toElement(range.endContainer)
        if (!startElement || !endElement) return null

        let mode = null
        let roots = []

        if (
            editor
            && editor.contains(range.startContainer)
            && editor.contains(range.endContainer)
            && isVisibleElement(editor)
        ) {
            mode = 'edit'
            roots = [editor]
        } else {
            const startPage = startElement.closest(PAGE_CONTENT_SELECTOR)
            const endPage = endElement.closest(PAGE_CONTENT_SELECTOR)
            if (startPage && endPage && surface.contains(startPage) && surface.contains(endPage)) {
                mode = 'view'
                roots = Array.from(surface.querySelectorAll(PAGE_CONTENT_SELECTOR))
            }
        }

        if (!mode || roots.length === 0) return null

        const { text, entries } = collectTextEntries(roots)
        if (!text) return null

        const start = offsetAtBoundary(roots, range.startContainer, range.startOffset)
        const end = offsetAtBoundary(roots, range.endContainer, range.endOffset)
        if (start === null || end === null || end <= start) return null

        const location = resolveSelectionLocation({ mode, roots, range, start, entries })
        const anchor = buildSelectionAnchor({
            text,
            start,
            end,
            headings: collectHeadings(roots),
            sourceHash: hashReportSource(sourceHtml || text),
            page: location.page,
            line: location.line,
        })
        if (!anchor) return null

        const rect = range.getBoundingClientRect()
        if (!rect || (rect.width === 0 && rect.height === 0)) return null

        return {
            quote: anchor.quote,
            anchor,
            mode,
            rect: {
                top: rect.top,
                left: rect.left,
                right: rect.right,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
            },
        }
    }, [editorRef, sourceHtml, surfaceRef])

    useEffect(() => {
        const surface = surfaceRef?.current
        if (!surface) return undefined

        let frame = 0
        const measure = () => {
            frame = 0
            if (composer) return

            const snapshot = readSelectionSnapshot()
            if (!snapshot) {
                setToolbar(null)
                return
            }

            setToolbar((previous) => {
                if (
                    previous
                    && previous.quote === snapshot.quote
                    && previous.mode === snapshot.mode
                    && previous.anchor.start === snapshot.anchor.start
                    && previous.anchor.end === snapshot.anchor.end
                    && previous.rect.top === snapshot.rect.top
                    && previous.rect.left === snapshot.rect.left
                ) {
                    return previous
                }
                return snapshot
            })
        }

        const schedule = () => {
            if (frame) return
            frame = window.requestAnimationFrame(measure)
        }
        const handlePointerUp = (event) => {
            if (isOverlayNode(event.target)) return
            schedule()
        }
        const handleKeyUp = (event) => {
            if (isOverlayNode(event.target)) return
            schedule()
        }
        const handleScroll = () => {
            if (composer) return
            setToolbar(null)
        }

        document.addEventListener('selectionchange', schedule)
        surface.addEventListener('mouseup', handlePointerUp)
        surface.addEventListener('keyup', handleKeyUp)
        window.addEventListener('scroll', handleScroll, true)
        window.addEventListener('resize', handleScroll)

        return () => {
            if (frame) window.cancelAnimationFrame(frame)
            document.removeEventListener('selectionchange', schedule)
            surface.removeEventListener('mouseup', handlePointerUp)
            surface.removeEventListener('keyup', handleKeyUp)
            window.removeEventListener('scroll', handleScroll, true)
            window.removeEventListener('resize', handleScroll)
        }
    }, [composer, readSelectionSnapshot, surfaceRef])

    const applyHighlights = useCallback(() => {
        if (typeof window === 'undefined') return
        const cssHighlights = window.CSS?.highlights
        if (!cssHighlights || typeof window.Highlight === 'undefined') return

        const surface = surfaceRef?.current
        const editor = editorRef?.current
        const roots = []

        if (pagedPreview) {
            if (surface) roots.push(...Array.from(surface.querySelectorAll(PAGE_CONTENT_SELECTOR)))
        } else if (editor) {
            roots.push(editor)
        }

        const { entries, text } = roots.length > 0 ? collectTextEntries(roots) : { entries: [], text: '' }
        const grouped = new Map()

        if (text) {
            for (const highlight of highlights) {
                const match = locateAnchorInText(text, highlight.anchor)
                if (!match) continue
                const start = locateTextOffset(entries, match.start)
                const end = locateTextOffset(entries, match.end)
                if (!start || !end) continue

                const range = document.createRange()
                try {
                    range.setStart(start.node, start.offset)
                    range.setEnd(end.node, end.offset)
                } catch {
                    continue
                }

                const name = HIGHLIGHT_NAMES[highlight.kind] || HIGHLIGHT_NAMES.comment
                const ranges = grouped.get(name) || []
                ranges.push(range)
                grouped.set(name, ranges)
            }
        }

        for (const name of Object.values(HIGHLIGHT_NAMES)) {
            const ranges = grouped.get(name)
            if (ranges && ranges.length > 0) {
                cssHighlights.set(name, new window.Highlight(...ranges))
            } else {
                cssHighlights.delete(name)
            }
        }
    }, [editorRef, highlights, pagedPreview, surfaceRef])

    useEffect(() => {
        const frame = window.requestAnimationFrame(applyHighlights)
        return () => window.cancelAnimationFrame(frame)
    }, [applyHighlights, pagedPreview, sourceHtml])

    useEffect(() => {
        const surface = surfaceRef?.current
        if (!surface || typeof MutationObserver === 'undefined') return undefined

        let frame = 0
        const schedule = () => {
            if (frame) return
            frame = window.requestAnimationFrame(() => {
                frame = 0
                applyHighlights()
            })
        }
        const observer = new MutationObserver(schedule)
        observer.observe(surface, { childList: true, subtree: true, characterData: true })

        return () => {
            if (frame) window.cancelAnimationFrame(frame)
            observer.disconnect()
        }
    }, [applyHighlights, surfaceRef])

    useEffect(() => () => {
        if (typeof window === 'undefined') return
        const cssHighlights = window.CSS?.highlights
        if (!cssHighlights) return
        for (const name of Object.values(HIGHLIGHT_NAMES)) {
            cssHighlights.delete(name)
        }
    }, [])

    const closeComposer = useCallback(() => {
        setComposer(null)
        setToolbar(null)
        setCommentDraft('')
        setComposerError('')
    }, [])

    const openComposer = useCallback(() => {
        if (!toolbar || submittingKind) return
        setComposer(toolbar)
        setToolbar(null)
        setCommentDraft('')
        setComposerError('')
    }, [submittingKind, toolbar])

    const submitAction = useCallback(async (kind, snapshot, comment = '') => {
        if (!snapshot || submittingKind) return

        const submission = buildReportFeedbackSubmission({
            kind,
            comment,
            selection: { quote: snapshot.quote, anchor: snapshot.anchor },
            report: {
                id: report?.id ?? null,
                patientId: report?.patientId ?? patientId ?? null,
                title: reportTitle || '',
            },
            reportTitle: reportTitle || '',
            mode: snapshot.mode,
            pagePath: typeof window !== 'undefined' ? window.location.pathname : '',
        })

        if (submission.error) {
            if (kind === 'comment') setComposerError(submission.error)
            else setNotice({ tone: 'error', message: submission.error })
            return
        }

        setSubmittingKind(kind)
        setComposerError('')

        try {
            const authHeaders = await getAdminAuthHeaders()
            const scopedDomain = String(domain || '').trim()
            const url = scopedDomain
                ? `/api/admin/feedback?domain=${encodeURIComponent(scopedDomain)}`
                : '/api/admin/feedback'
            const response = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...authHeaders },
                body: JSON.stringify(submission.payload),
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok || data?.success !== true) {
                throw new Error(String(data?.error || 'Could not send feedback'))
            }

            const highlightId = data?.feedback?.id || `${kind}-${Date.now()}-${Math.random()}`
            setHighlights((previous) => [
                ...previous,
                {
                    id: highlightId,
                    kind,
                    anchor: snapshot.anchor,
                    quote: snapshot.quote,
                },
            ])

            if (kind === 'comment') {
                closeComposer()
            } else {
                setToolbar(null)
            }
            if (typeof window !== 'undefined') {
                window.getSelection()?.removeAllRanges()
            }
            setNotice({
                tone: 'success',
                message: kind === 'comment' ? 'Comment sent' : 'Feedback sent',
            })
        } catch (error) {
            const message = error?.message || 'Could not send feedback'
            if (kind === 'comment') setComposerError(message)
            else setNotice({ tone: 'error', message })
        } finally {
            setSubmittingKind('')
        }
    }, [closeComposer, domain, patientId, report, reportTitle, submittingKind])

    useEffect(() => {
        const handleKeyDown = (event) => {
            if (event.key !== 'Escape') return
            if (composer) {
                event.stopPropagation()
                closeComposer()
            } else if (toolbar) {
                event.stopPropagation()
                setToolbar(null)
            }
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [closeComposer, composer, toolbar])

    const toolbarStyle = toolbar ? floatingPosition(toolbar.rect, 172, 46) : null
    const composerStyle = composer ? floatingPosition(composer.rect, 352, 224) : null
    const busy = Boolean(submittingKind)

    return (
        <>
            <style dangerouslySetInnerHTML={{ __html: HIGHLIGHT_STYLES }} />

            {toolbar && !composer ? (
                <div
                    data-report-feedback-overlay="true"
                    style={toolbarStyle}
                    className="fixed z-[130] flex items-center gap-1 rounded-full border border-stone-200 bg-white p-1 shadow-xl"
                    role="toolbar"
                    aria-label="Feedback on selected passage"
                    onMouseDown={(event) => event.preventDefault()}
                >
                    <button
                        type="button"
                        onClick={() => submitAction('up', toolbar)}
                        disabled={busy}
                        title={REPORT_FEEDBACK_ACTIONS.up.description}
                        aria-label={REPORT_FEEDBACK_ACTIONS.up.description}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-emerald-700 transition-colors hover:bg-emerald-50 disabled:opacity-50"
                    >
                        {submittingKind === 'up' ? <Spinner /> : <ThumbsUp className="h-4 w-4" aria-hidden="true" />}
                    </button>
                    <button
                        type="button"
                        onClick={() => submitAction('down', toolbar)}
                        disabled={busy}
                        title={REPORT_FEEDBACK_ACTIONS.down.description}
                        aria-label={REPORT_FEEDBACK_ACTIONS.down.description}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
                    >
                        {submittingKind === 'down' ? <Spinner /> : <ThumbsDown className="h-4 w-4" aria-hidden="true" />}
                    </button>
                    <span className="mx-0.5 h-5 w-px bg-stone-200" aria-hidden="true" />
                    <button
                        type="button"
                        onClick={openComposer}
                        disabled={busy}
                        title={REPORT_FEEDBACK_ACTIONS.comment.description}
                        aria-label={REPORT_FEEDBACK_ACTIONS.comment.description}
                        className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-amber-700 transition-colors hover:bg-amber-50 disabled:opacity-50"
                    >
                        <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
                        <span className="text-xs font-semibold">Comment</span>
                    </button>
                </div>
            ) : null}

            {composer ? (
                <div
                    data-report-feedback-overlay="true"
                    style={composerStyle}
                    className="fixed z-[130] w-[min(22rem,calc(100vw-1.5rem))] rounded-xl border border-stone-200 bg-white p-3 shadow-2xl"
                    role="dialog"
                    aria-label="Comment on selected passage"
                >
                    <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                            <p className="text-xs font-semibold text-stone-900">Comment on selected passage</p>
                            <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-stone-500">
                                “{composer.quote}”
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={closeComposer}
                            disabled={busy}
                            aria-label="Cancel comment"
                            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-stone-500 hover:bg-stone-100 hover:text-stone-800 disabled:opacity-50"
                        >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                    </div>

                    <textarea
                        autoFocus
                        value={commentDraft}
                        onChange={(event) => setCommentDraft(event.target.value)}
                        rows={3}
                        maxLength={MAX_REPORT_FEEDBACK_BODY_LENGTH}
                        placeholder="What should change, or what works here?"
                        className="mt-2 w-full resize-y rounded-md border border-stone-300 px-2.5 py-2 text-sm text-stone-800 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100"
                    />

                    {composerError ? (
                        <p role="alert" className="mt-1.5 text-xs text-rose-700">{composerError}</p>
                    ) : null}

                    <div className="mt-2 flex items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={closeComposer}
                            disabled={busy}
                            className="rounded-md border border-stone-300 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={() => submitAction('comment', composer, commentDraft)}
                            disabled={busy || !commentDraft.trim()}
                            className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                        >
                            {submittingKind === 'comment' ? <Spinner /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                            {submittingKind === 'comment' ? 'Sending…' : 'Send comment'}
                        </button>
                    </div>
                </div>
            ) : null}

            {notice ? (
                <div
                    data-report-feedback-overlay="true"
                    role={notice.tone === 'error' ? 'alert' : 'status'}
                    className={`fixed bottom-6 left-1/2 z-[140] -translate-x-1/2 rounded-full border px-4 py-2 text-xs font-medium shadow-lg ${
                        notice.tone === 'error'
                            ? 'border-rose-200 bg-rose-50 text-rose-700'
                            : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    }`}
                >
                    {notice.message}
                </div>
            ) : null}
        </>
    )
}
