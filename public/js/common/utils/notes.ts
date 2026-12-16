// SPDX-License-Identifier: AGPL-3.0-only
// The meeting notes as plain text (see notes.ts).

// Plain text of the notes editor's markup for Copy / Download: one line per block or <br>, list items with
// "- " or "1. " (indented when nested). Works on any DOM-like tree (nodeType, nodeName, nodeValue, childNodes).
// A DOM-like node, as far as notesToText reads it.
export interface NodeLike {
    nodeType: number;
    nodeName: string;
    nodeValue: string | null;
    childNodes: Iterable<NodeLike>;
}

interface ListState {
    ordered: boolean;
    count: number;
    depth: number;
}

export function notesToText(root: NodeLike): string {
    const lines: string[] = [];
    let line = '';
    let lead = '';
    let open = false;
    const push = () => {
        lines.push(lead + line);
        line = '';
        lead = '';
        open = false;
    };
    // Blocks end the current line only if something was written on it; <br> always does.
    const endBlock = () => open && push();
    const walk = (node: NodeLike, list: ListState | null) => {
        for (const child of node.childNodes) {
            if (child.nodeType === 3) {
                line += (child.nodeValue ?? '').replace(/\u00a0/g, ' ');
                open = true;
                continue;
            }
            if (child.nodeType !== 1) continue;
            const tag = child.nodeName.toUpperCase();
            if (tag === 'BR') push();
            else if (tag === 'UL' || tag === 'OL') {
                endBlock();
                walk(child, { ordered: tag === 'OL', count: 0, depth: list ? list.depth + 1 : 0 });
            } else if (tag === 'LI' && list) {
                endBlock();
                list.count += 1;
                lead = '  '.repeat(list.depth) + (list.ordered ? `${list.count}. ` : '- ');
                walk(child, list);
                endBlock();
                lead = '';
            } else if (tag === 'DIV' || tag === 'P' || tag === 'LI') {
                endBlock();
                walk(child, list);
                endBlock();
            } else walk(child, list);
        }
    };
    walk(root, null);
    endBlock();
    while (lines.length && !lines.at(-1)?.trim()) lines.pop();
    while (lines.length && !lines[0].trim()) lines.shift();
    return lines.join('\n');
}
