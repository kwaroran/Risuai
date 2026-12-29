// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { removeStaleTempFiles, TEMP_FILE_PREFIX, writeSaveFile } from './saveFile.cjs'

let dir: string
let target: string

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'risu-save-'))
    target = join(dir, 'abcd')
})

afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
})

it('writes a new save without granting group or other access', async () => {
    await writeSaveFile(target, Buffer.from('new'))
    expect(await readFile(target, 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect((await stat(target)).mode & 0o077).toBe(0)
})

it.skipIf(process.platform === 'win32').each([0o600, 0o660])('preserves existing permissions (%i)', async (mode) => {
    await writeFile(target, 'old')
    await chmod(target, mode)
    await writeSaveFile(target, Buffer.from('new'))
    expect(await readFile(target, 'utf8')).toBe('new')
    expect((await stat(target)).mode & 0o777).toBe(mode)
    expect(await readdir(dir)).toEqual(['abcd'])
})

it('cleans up an unsuccessful replacement and leaves the destination intact', async () => {
    await mkdir(target)
    await expect(writeSaveFile(target, Buffer.from('new'))).rejects.toThrow()
    expect((await stat(target)).isDirectory()).toBe(true)
    expect(await readdir(dir)).toEqual(['abcd'])
})

it('only removes old temporary saves matching the generated filename', async () => {
    const recent = TEMP_FILE_PREFIX + randomUUID()
    const stale = TEMP_FILE_PREFIX + randomUUID()
    const unrelated = TEMP_FILE_PREFIX + 'notes'
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
    for (const name of [recent, stale, unrelated]) {
        const file = join(dir, name)
        await writeFile(file, 'data')
        if (name !== recent) await utimes(file, old, old)
    }
    await removeStaleTempFiles(dir)
    expect((await readdir(dir)).sort()).toEqual([recent, unrelated].sort())
})
