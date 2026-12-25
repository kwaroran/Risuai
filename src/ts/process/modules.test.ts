import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
    alertClearMock,
    alertConfirmMock,
    alertErrorMock,
    alertNormalMock,
    alertWaitMock,
    selectFileByDomMock,
    importCharacterProcessMock,
    convertCharacterToModuleMock,
    convertExternalLorebookMock,
    encodeRPackMock,
    decodeRPackMock,
    saveAssetMock,
    dbStateMock,
} = vi.hoisted(() => ({
    alertClearMock: vi.fn(),
    alertConfirmMock: vi.fn(),
    alertErrorMock: vi.fn(),
    alertNormalMock: vi.fn(),
    alertWaitMock: vi.fn(),
    selectFileByDomMock: vi.fn(),
    importCharacterProcessMock: vi.fn(),
    convertCharacterToModuleMock: vi.fn(),
    convertExternalLorebookMock: vi.fn(),
    encodeRPackMock: vi.fn(async (data: Uint8Array) => data),
    decodeRPackMock: vi.fn(async (data: Uint8Array) => data),
    saveAssetMock: vi.fn(async () => 'assets/mock.png'),
    dbStateMock: {
        db: {
            modules: [] as any[],
        },
    },
}))

vi.mock('src/lang', () => ({
    language: {
        errors: {
            noData: 'Invalid file data',
        },
        successImport: 'Successfully imported',
        lowLevelAccessConfirm: 'Confirm low level access?',
        importModulesPartialFail: 'Imported {0} modules, but {1} failed to import:',
        importModulesFail: 'Failed to import {0} modules:',
    },
}))

vi.mock('../alert', () => ({
    alertClear: alertClearMock,
    alertConfirm: alertConfirmMock,
    alertError: alertErrorMock,
    alertModuleSelect: vi.fn(),
    alertNormal: alertNormalMock,
    alertStore: { set: vi.fn() },
    alertWait: alertWaitMock,
}))

vi.mock('../storage/database.svelte', () => ({
    getCurrentCharacter: vi.fn(),
    getCurrentChat: vi.fn(),
    getDatabase: vi.fn(() => dbStateMock.db),
    setCurrentCharacter: vi.fn(),
    setDatabase: vi.fn(),
}))

vi.mock('../globalApi.svelte', () => ({
    AppendableBuffer: class {},
    downloadFile: vi.fn(),
    forageStorage: {},
    LocalWriter: class {},
    readImage: vi.fn(),
    saveAsset: saveAssetMock,
    VirtualWriter: class {},
}))

vi.mock('../util', () => ({
    checkPersonaBinded: vi.fn(),
    selectFileByDom: selectFileByDomMock,
    sleep: vi.fn(async () => {}),
}))

vi.mock('./lorebook.svelte', () => ({
    convertExternalLorebook: convertExternalLorebookMock,
}))

vi.mock('../media', () => ({
    compressImage: vi.fn(async (data: Uint8Array) => data),
}))

vi.mock('../rpack/rpack_js', () => ({
    encodeRPack: encodeRPackMock,
    decodeRPack: decodeRPackMock,
}))

vi.mock('../stores.svelte', () => ({
    DBState: dbStateMock,
    HideIconStore: { set: vi.fn() },
    moduleBackgroundEmbedding: { set: vi.fn() },
    ReloadGUIPointer: { set: vi.fn() },
}))

vi.mock('../interchangeability', () => ({
    convertCharacterToModule: convertCharacterToModuleMock,
    convertModuleToCharacter: vi.fn(),
}))

vi.mock('../characterCards', () => ({
    exportCharacterCard: vi.fn(),
    importCharacterProcess: importCharacterProcessMock,
}))

import { importModule, readModule, type RisuModule } from './modules'

function createTextFile(name: string, content: string): File {
    return new File([content], name, { type: 'application/json' })
}

function createRisumBytes(module: Partial<RisuModule> & { name: string }, type = 'risuModule'): Uint8Array {
    const payload = new TextEncoder().encode(JSON.stringify({ type, module }))
    const buf = new Uint8Array(1 + 1 + 4 + payload.length + 1)
    buf[0] = 111
    buf[1] = 0
    new DataView(buf.buffer).setUint32(2, payload.length, true)
    buf.set(payload, 6)
    buf[6 + payload.length] = 0
    return buf
}

function createRisumFile(name: string, bytes: Uint8Array): File {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return new File([copy.buffer], name, { type: 'application/octet-stream' })
}

describe('importModule', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        dbStateMock.db.modules = []
        vi.spyOn(console, 'error').mockImplementation(() => {})
        convertExternalLorebookMock.mockReturnValue([{ key: 'ext', content: 'converted' }])
        convertCharacterToModuleMock.mockImplementation((char: { name: string }) => ({
            name: char.name,
            description: 'from charx',
            id: 'charx-module-id',
        }))
    })

    afterEach(() => {
        vi.restoreAllMocks()
    })

    it('requests multi-file selection and exits cleanly when cancelled', async () => {
        selectFileByDomMock.mockResolvedValue([])

        await importModule()

        expect(selectFileByDomMock).toHaveBeenCalledWith(['json', 'lorebook', 'risum', 'charx'], 'multiple')
        expect(dbStateMock.db.modules).toHaveLength(0)
        expect(alertNormalMock).not.toHaveBeenCalled()
        expect(alertErrorMock).not.toHaveBeenCalled()
    })

    it('imports multiple files across all supported formats in one operation', async () => {
        const jsonModule = createTextFile('mod1.json', JSON.stringify({
            type: 'risuModule',
            name: 'JSON Module',
            description: 'desc',
            id: 'old-id',
            mcp: { url: 'https://example.com' },
        }))
        const risuLorebook = createTextFile('lore.lorebook', JSON.stringify({
            type: 'risu',
            name: 'Risu Lore',
            data: [{ key: 'a', content: 'b' }],
        }))
        const externalLorebook = createTextFile('external.json', JSON.stringify({
            name: 'External Lore',
            entries: { '0': { keys: ['k'], content: 'v' } },
        }))
        const regexFile = createTextFile('regex.json', JSON.stringify({
            type: 'regex',
            name: 'Regex Pack',
            data: [{ comment: 'r', in: 'a', out: 'b', type: 'editinput' }],
        }))
        const risumFile = createRisumFile('UPPER.RISUM', createRisumBytes({
            name: 'Risum Module',
            description: 'binary',
            id: 'risum-old',
        }))
        const charxFile = createRisumFile('CARD.CHARX', new Uint8Array([1, 2, 3]))

        importCharacterProcessMock.mockResolvedValue({ name: 'CharX Module' })
        selectFileByDomMock.mockResolvedValue([
            jsonModule,
            risuLorebook,
            externalLorebook,
            regexFile,
            risumFile,
            charxFile,
        ])

        await importModule()

        expect(dbStateMock.db.modules.map((m) => m.name)).toEqual([
            'JSON Module',
            'Risu Lore',
            'External Lore',
            'Regex Pack',
            'Risum Module',
            'CharX Module',
        ])
        expect(dbStateMock.db.modules[0].id).not.toBe('old-id')
        expect(dbStateMock.db.modules[0].mcp).toBeUndefined()
        expect(importCharacterProcessMock).toHaveBeenCalledWith({
            name: 'card.charx',
            data: charxFile,
            returnCharacter: true,
            lowLevelAccessConfirmPrefix: 'CARD.CHARX',
        })
        expect(alertErrorMock).not.toHaveBeenCalled()
        expect(alertNormalMock).toHaveBeenCalledTimes(1)
        expect(alertNormalMock).toHaveBeenCalledWith('Successfully imported')
    })

    it('continues importing remaining files when some fail and reports failed filenames', async () => {
        const goodJson = createTextFile('good.json', JSON.stringify({
            type: 'risuModule',
            name: 'Good JSON',
            description: '',
            id: 'id-1',
        }))
        const brokenJson = createTextFile('broken.json', '{not valid json')
        const invalidRisum = createRisumFile('bad.risum', new Uint8Array([99, 0, 0, 0, 0, 0]))
        const brokenCharx = createRisumFile('bad.charx', new Uint8Array([0]))
        const goodRisum = createRisumFile('good.risum', createRisumBytes({
            name: 'Good Risum',
            description: '',
            id: 'id-2',
        }))

        importCharacterProcessMock.mockRejectedValue(new Error('bad zip'))
        selectFileByDomMock.mockResolvedValue([
            brokenJson,
            goodJson,
            invalidRisum,
            brokenCharx,
            goodRisum,
        ])

        await importModule()

        expect(dbStateMock.db.modules.map((m) => m.name)).toEqual(['Good JSON', 'Good Risum'])
        expect(dbStateMock.db.modules.every(Boolean)).toBe(true)
        expect(alertNormalMock).not.toHaveBeenCalled()
        expect(alertErrorMock).toHaveBeenCalledTimes(1)
        expect(alertErrorMock).toHaveBeenCalledWith(
            'Imported 2 modules, but 3 failed to import:\n- broken.json\n- bad.risum\n- bad.charx'
        )
    })

    it('reports all failed filenames when every file in a multi-file selection fails', async () => {
        const emptyObj = createTextFile('unknown.json', JSON.stringify({ foo: 'bar' }))
        const nullJson = createTextFile('null.json', 'null')

        selectFileByDomMock.mockResolvedValue([emptyObj, nullJson])

        await importModule()

        expect(dbStateMock.db.modules).toHaveLength(0)
        expect(alertNormalMock).not.toHaveBeenCalled()
        expect(alertErrorMock).toHaveBeenCalledTimes(1)
        expect(alertErrorMock).toHaveBeenCalledWith(
            'Failed to import 2 modules:\n- unknown.json\n- null.json'
        )
    })

    it('shows standard single-file error without a list when one invalid file is selected', async () => {
        const invalidRisum = createRisumFile('bad.risum', new Uint8Array([1, 2, 3]))
        selectFileByDomMock.mockResolvedValue([invalidRisum])

        await importModule()

        expect(dbStateMock.db.modules).toHaveLength(0)
        expect(alertErrorMock).toHaveBeenCalledTimes(1)
        expect(alertErrorMock).toHaveBeenCalledWith('Invalid file data')
    })

    it('handles low-level access rejections as cancellations rather than failures', async () => {
        const lowLevelJson = createTextFile('lowlevel.json', JSON.stringify({
            type: 'risuModule',
            name: 'LowLevel JSON',
            description: '',
            id: 'll-1',
            lowLevelAccess: true,
        }))
        const lowLevelRisum = createRisumFile('lowlevel.risum', createRisumBytes({
            name: 'LowLevel Risum',
            description: '',
            id: 'll-2',
            lowLevelAccess: true,
        }))
        const declinedCharx = createRisumFile('declined.charx', new Uint8Array([1, 2]))

        alertConfirmMock.mockResolvedValue(false)
        importCharacterProcessMock.mockResolvedValue(false)
        selectFileByDomMock.mockResolvedValue([lowLevelJson, lowLevelRisum, declinedCharx])

        await importModule()

        expect(alertConfirmMock).toHaveBeenNthCalledWith(1, 'lowlevel.json\n\nConfirm low level access?')
        expect(alertConfirmMock).toHaveBeenNthCalledWith(2, 'lowlevel.risum\n\nConfirm low level access?')
        expect(importCharacterProcessMock).toHaveBeenCalledWith({
            name: 'declined.charx',
            data: declinedCharx,
            returnCharacter: true,
            lowLevelAccessConfirmPrefix: 'declined.charx',
        })
        expect(dbStateMock.db.modules).toHaveLength(1)
        expect(dbStateMock.db.modules[0].name).toBe('LowLevel Risum')
        expect(dbStateMock.db.modules[0].lowLevelAccess).toBe(false)
        expect(alertErrorMock).not.toHaveBeenCalled()
        expect(alertNormalMock).toHaveBeenCalledWith('Successfully imported')
    })

    it('clears alerts without error when all selected files are cancelled', async () => {
        const lowLevelJson = createTextFile('only.json', JSON.stringify({
            type: 'risuModule',
            name: 'Only JSON',
            description: '',
            id: 'll-only',
            lowLevelAccess: true,
        }))

        alertConfirmMock.mockResolvedValue(false)
        selectFileByDomMock.mockResolvedValue([lowLevelJson])

        await importModule()

        expect(alertConfirmMock).toHaveBeenCalledWith('Confirm low level access?')
        expect(dbStateMock.db.modules).toHaveLength(0)
        expect(alertErrorMock).not.toHaveBeenCalled()
        expect(alertNormalMock).not.toHaveBeenCalled()
        expect(alertClearMock).toHaveBeenCalledTimes(1)
    })

    it('preserves readModule default alertError behavior for direct callers', async () => {
        const result = await readModule(Buffer.from([0, 0, 0, 0]))

        expect(result).toBeUndefined()
        expect(alertErrorMock).toHaveBeenCalledWith('Invalid file data')
    })
})
