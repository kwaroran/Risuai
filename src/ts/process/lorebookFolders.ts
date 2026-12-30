import type { loreBook } from '../storage/database.svelte'

// Hidden rows keep Sortable's indices aligned with the original flat array.
// Apply the drop before regrouping, even if an older save has misplaced children.
export function moveLoreBook(
    lore: loreBook[],
    oldIndex: number,
    newIndex: number,
    sourceFolder: string,
    targetFolder: string,
): loreBook[] {
    const moved = lore.slice()
    let [item] = moved.splice(oldIndex, 1)
    if (sourceFolder !== targetFolder) {
        item = { ...item }
        if (targetFolder) item.folder = targetFolder
        else delete item.folder
        // The other container still has a hidden row for the source item.
        if (oldIndex < newIndex) newIndex--
    }
    moved.splice(newIndex, 0, item)
    if (!moved.some((entry) => entry.folder)) return moved

    // Collect siblings in display order, then emit each subtree once.
    const children = new Map<string, loreBook[]>()
    const stack: loreBook[] = []
    for (const entry of moved) {
        if (!entry.folder) {
            stack.push(entry)
            continue
        }
        const siblings = children.get(entry.folder)
        if (siblings) siblings.push(entry)
        else children.set(entry.folder, [entry])
    }

    stack.reverse()
    const ordered: loreBook[] = []
    while (stack.length) {
        const entry = stack.pop()!
        ordered.push(entry)
        if (entry.mode !== 'folder') continue
        const group = children.get(entry.key)
        if (!group) continue
        children.delete(entry.key)
        for (let i = group.length - 1; i >= 0; i--) stack.push(group[i])
    }

    // Keep unreachable entries (missing parents or cycles) in their original slots.
    if (!children.size) return ordered
    let next = 0
    return moved.map((entry) =>
        entry.folder && children.has(entry.folder) ? entry : ordered[next++],
    )
}

export function getLoreBookSubtree(
    lore: loreBook[],
    book: loreBook,
): Set<loreBook> {
    const removed = new Set([book])
    const folders = book.mode === 'folder' ? [book.key] : []
    const visited = new Set<string>()

    while (folders.length > 0) {
        const key = folders.pop()!
        if (visited.has(key)) continue
        visited.add(key)

        for (const item of lore) {
            if (item.folder !== key) continue
            removed.add(item)
            if (item.mode === 'folder') folders.push(item.key)
        }
    }

    return removed
}
