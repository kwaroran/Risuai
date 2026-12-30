import { describe, expect, it } from 'vitest'
import type { loreBook } from '../storage/database.svelte'
import { getLoreBookSubtree, moveLoreBook } from './lorebookFolders'

function book(key: string, mode: loreBook['mode'], folder?: string): loreBook {
    return {
        key,
        mode,
        folder,
        comment: key,
        content: '',
        insertorder: 100,
        alwaysActive: false,
        secondkey: '',
        selective: false,
    }
}

describe('lorebook drops', () => {
    const root = book('root', 'folder')
    const nested = book('nested', 'folder', 'root')
    const leaf = book('leaf', 'normal', 'nested')
    const sibling = book('sibling', 'normal', 'root')
    const other = book('other', 'normal')

    it('moves a folder down and back up with all descendants', () => {
        const original = [root, nested, leaf, sibling, other]
        const down = moveLoreBook(original, 0, 4, '', '')
        expect(down).toEqual([other, root, nested, leaf, sibling])
        expect(moveLoreBook(down, 1, 0, '', '')).toEqual(original)
    })

    it('uses pre-repair indices and repairs unrelated interleaved folders', () => {
        const last = book('last', 'normal')
        const broken = [leaf, other, sibling, root, last, nested]
        expect(moveLoreBook(broken, 4, 1, '', '')).toEqual([
            last, other, root, sibling, nested, leaf,
        ])
    })

    it('reorders siblings inside a previously misplaced subtree', () => {
        const broken = [nested, leaf, other, sibling, root]
        expect(moveLoreBook(broken, 3, 0, 'root', 'root')).toEqual([
            other, root, sibling, nested, leaf,
        ])
    })

    it('accounts for hidden rows when entering and leaving a folder', () => {
        const before = [other, root, sibling]
        const inside = moveLoreBook(before, 0, 2, '', 'root')
        expect(inside).toEqual([root, { ...other, folder: 'root' }, sibling])
        expect(other.folder).toBeUndefined()
        expect(moveLoreBook(inside, 1, 0, 'root', '')).toEqual(before)
    })

    it('keeps orphaned and cyclic rows while repairing valid subtrees', () => {
        const orphan = book('orphan', 'normal', 'missing')
        const a = book('a', 'folder', 'b')
        const b = book('b', 'folder', 'a')
        const broken = [sibling, orphan, a, b, other, root]
        expect(moveLoreBook(broken, 5, 4, '', '')).toEqual([
            root, orphan, a, b, sibling, other,
        ])
    })
})

describe('lorebook folder subtrees', () => {
    it('finds descendants regardless of array order and preserves unrelated folders', () => {
        const root = book('root', 'folder')
        const nested = book('nested', 'folder', 'root')
        const leaf = book('leaf', 'normal', 'nested')
        const other = book('other', 'folder')
        expect(getLoreBookSubtree([leaf, other, nested, root], root)).toEqual(
            new Set([root, nested, leaf]),
        )
    })

    it('terminates for cyclic folder references', () => {
        const a = book('a', 'folder', 'b')
        const b = book('b', 'folder', 'a')
        const leaf = book('leaf', 'normal', 'b')
        expect(getLoreBookSubtree([a, b, leaf], a)).toEqual(
            new Set([a, b, leaf]),
        )
    })

    it('does not treat a normal entry activation key as a folder id', () => {
        const normal = book('same key', 'normal')
        const unrelated = book('unrelated', 'normal', 'same key')
        expect(getLoreBookSubtree([normal, unrelated], normal)).toEqual(
            new Set([normal]),
        )
    })
})
