// SPDX-License-Identifier: AGPL-3.0-only
// The editor formats with document.execCommand: deprecated, but nothing replaces it yet that keeps the browser's undo
// history (and caretRangeFromPoint is the fallback where caretPositionFromPoint is missing).
/* oxlint-disable typescript/no-deprecated */
import { els, setPressed } from '../../common/dom.ts';
import { t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { getNotes, setNotes } from '../../infrastructure/storage.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { returnFocusFrom } from '../../common/ui/focus.ts';
import { closeOtherPanels, registerPanel } from '../../common/ui/panels.ts';
import { toast } from '../../common/ui/toast.ts';
import { fireAndForget, notesToText } from '../../common/utils.ts';

// Private notes: a small rich-text editor (contenteditable + execCommand), saved per room in this browser's
// localStorage only. Nothing is sent to the server or to other participants.

// The only markup kept when notes are saved or loaded; anything else is unwrapped to its text, attributes are
// never copied, and these are dropped with their content.
const ALLOWED_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ul', 'ol', 'li', 'br', 'div', 'p']);
const DROPPED_TAGS = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math']);
const SAVE_DELAY = 500;

let open = false;
// The room whose notes are in the editor.
let room: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
// The last selection in the editor, restored when a toolbar button took it away.
let savedRange: Range | null = null;
let draggingInside = false;

const isElement = (node: Node): node is Element => node.nodeType === Node.ELEMENT_NODE;

function cleanInto<T extends ParentNode>(target: T, source: Node): T {
    for (const node of source.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) target.append(node.nodeValue ?? '');
        if (!isElement(node)) continue;
        const tag = node.localName;
        if (DROPPED_TAGS.has(tag)) continue;
        if (ALLOWED_TAGS.has(tag)) {
            const el = document.createElement(tag);
            cleanInto(el, node);
            target.append(el);
        } else cleanInto(target, node);
    }
    return target;
}

// Stored notes are rebuilt from an inert document, so they can't carry scripts, handlers or styles.
const parseNotes = (html: string): DocumentFragment =>
    cleanInto(document.createDocumentFragment(), new DOMParser().parseFromString(html, 'text/html').body);

const hasContent = (): boolean => Boolean(els.notesEditor.textContent?.trim() || els.notesEditor.querySelector('li'));

function serialize(): string {
    if (!hasContent()) return '';
    return cleanInto(document.createElement('div'), els.notesEditor).innerHTML;
}

// The placeholder shows while there's nothing but the browser's markup for one empty line.
function updatePlaceholder(): void {
    const editor = els.notesEditor;
    const empty = !editor.textContent && editor.childElementCount <= 1 && !editor.querySelector('li');
    editor.classList.toggle('is-empty', empty);
}

function saveNow(): void {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (room) setNotes(room, serialize());
}

function onInput(): void {
    updatePlaceholder();
    updateToolbar();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, SAVE_DELAY);
}

function load(name: string): void {
    room = name;
    savedRange = null;
    els.notesEditor.replaceChildren(parseNotes(getNotes(name)));
    updatePlaceholder();
}

const selectionInEditor = (sel: Selection | null = getSelection()): boolean =>
    Boolean(sel && sel.rangeCount > 0 && els.notesEditor.contains(sel.anchorNode));

// Focus with the caret where it was, or at the end of the notes.
function focusEditor(): void {
    const editor = els.notesEditor;
    editor.focus({ preventScroll: true });
    const sel = getSelection();
    if (!sel || selectionInEditor(sel)) return;
    let range = savedRange;
    if (!range || !editor.contains(range.startContainer)) {
        range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
}

// ---------- Toolbar ----------

const toolbarButtons = (): HTMLButtonElement[] => [...els.notesToolbar.querySelectorAll('button')];

function updateToolbar(): void {
    for (const btn of els.notesToolbar.querySelectorAll<HTMLElement>('[aria-pressed]')) {
        let on = false;
        try {
            on = selectionInEditor() && document.queryCommandState(btn.dataset.command ?? '');
        } catch {
            /* unsupported command */
        }
        btn.setAttribute('aria-pressed', String(on));
    }
}

function runCommand(command: string): void {
    focusEditor();
    document.execCommand(command);
    onInput();
}

// One Tab stop for the toolbar; arrow keys (mirrored in right-to-left), Home and End move between its buttons.
function onToolbarKeydown(e: KeyboardEvent): void {
    const buttons = toolbarButtons();
    const i = buttons.findIndex((btn) => btn === document.activeElement);
    if (i < 0) return;
    const rtl = getComputedStyle(els.notesToolbar).direction === 'rtl';
    let next: number;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') next = i + ((e.key === 'ArrowRight') !== rtl ? 1 : -1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = buttons.length - 1;
    else return;
    e.preventDefault();
    const target = buttons[(next + buttons.length) % buttons.length];
    buttons.forEach((btn) => (btn.tabIndex = btn === target ? 0 : -1));
    target?.focus();
}

// ---------- Paste & drop: plain text only ----------

function insertPlainText(text: string | undefined): void {
    if (text) document.execCommand('insertText', false, text);
}

function onPaste(e: ClipboardEvent): void {
    e.preventDefault();
    insertPlainText(e.clipboardData?.getData('text/plain'));
}

function caretAt(x: number, y: number): Range | null {
    if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
    const pos = document.caretPositionFromPoint?.(x, y);
    if (!pos) return null;
    const range = document.createRange();
    range.setStart(pos.offsetNode, pos.offset);
    return range;
}

function onDrop(e: DragEvent): void {
    // Moving text around inside the notes is the browser's job (it's already our own markup).
    if (draggingInside) return;
    e.preventDefault();
    const range = caretAt(e.clientX, e.clientY);
    if (range && els.notesEditor.contains(range.startContainer)) {
        els.notesEditor.focus({ preventScroll: true });
        const sel = getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
    } else focusEditor();
    insertPlainText(e.dataTransfer?.getData('text/plain'));
}

// ---------- Copy, download, clear ----------

async function copyNotes(): Promise<void> {
    const text = notesToText(els.notesEditor);
    if (!text) return toast(t('room:notes.empty'));
    try {
        await navigator.clipboard.writeText(text);
        toast(t('room:notes.copied'));
    } catch {
        toast(t('room:notes.copyFailed'), 'error');
    }
}

function downloadNotes(): void {
    const text = notesToText(els.notesEditor);
    if (!text) return toast(t('room:notes.empty'));
    const now = new Date();
    const pad = (n: number): string => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    const blob = new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `notes-${room}-${stamp}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
}

async function clearNotes(): Promise<void> {
    if (!hasContent()) return toast(t('room:notes.empty'));
    const ok = await confirmDialog({
        title: t('room:notes.clearTitle'),
        message: t('room:notes.clearText'),
        confirmText: t('room:notes.clear'),
        danger: true,
    });
    if (!ok || !open) return;
    // Selecting everything and deleting it keeps the browser's undo (Ctrl+Z brings the notes back).
    focusEditor();
    document.execCommand('selectAll');
    document.execCommand('delete');
    if (hasContent()) els.notesEditor.replaceChildren();
    onInput();
    saveNow();
}

// ---------- Panel ----------

export function setNotesOpen(value: boolean): void {
    if (value === open) return;
    open = value;
    if (!open) {
        saveNow();
        returnFocusFrom(els.notesPanel, els.btnNotes, els.btnMore);
    }
    els.notesPanel.hidden = !open;
    setPressed(els.btnNotes, open, 'active');
    if (open) {
        closeOtherPanels('notes');
        const name = state.room?.name || els.roomName.textContent || '';
        if (name !== room) load(name);
        focusEditor();
        updateToolbar();
    }
    requestLayout();
}

// Leaving the meeting: the notes are saved and the editor is emptied for the next room.
export function resetNotes(): void {
    saveNow();
    setNotesOpen(false);
    els.notesEditor.replaceChildren();
    room = null;
    savedRange = null;
    updatePlaceholder();
}

export function initNotes(): void {
    const editor = els.notesEditor;
    els.btnNotes.addEventListener('click', () => setNotesOpen(!open));
    els.notesClose.addEventListener('click', () => setNotesOpen(false));
    els.notesCopy.addEventListener('click', fireAndForget(copyNotes));
    els.notesDownload.addEventListener('click', downloadNotes);
    els.notesClear.addEventListener('click', fireAndForget(clearNotes));

    toolbarButtons().forEach((btn, i) => {
        btn.tabIndex = i ? -1 : 0;
        // Keep the selection in the editor when a button is clicked.
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', () => runCommand(btn.dataset.command ?? ''));
    });
    els.notesToolbar.addEventListener('keydown', onToolbarKeydown);

    try {
        // Formatting as <b>, <i>... rather than styled spans (which wouldn't survive saving).
        document.execCommand('styleWithCSS', false, 'false');
    } catch {
        /* not supported */
    }
    editor.addEventListener('input', onInput);
    editor.addEventListener('keyup', updateToolbar);
    editor.addEventListener('paste', onPaste);
    editor.addEventListener('dragstart', () => (draggingInside = true));
    editor.addEventListener('dragend', () => (draggingInside = false));
    editor.addEventListener('drop', onDrop);
    document.addEventListener('selectionchange', () => {
        if (!open) return;
        const sel = getSelection();
        if (!sel || !selectionInEditor(sel)) return;
        savedRange = sel.getRangeAt(0).cloneRange();
        updateToolbar();
    });
    // Unsaved typing isn't lost when the tab is closed, reloaded or put in the background.
    window.addEventListener('pagehide', saveNow);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') saveNow();
    });

    updatePlaceholder();
    registerPanel('notes', { isOpen: () => open, close: () => setNotesOpen(false) });
}
