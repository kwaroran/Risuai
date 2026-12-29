import { describe, expect, it } from 'vitest'
import { getSupporterTier, parseSupporters, shuffleSupporters, toSearchKey } from './supporters'

const entries = [
    { amount: 50, name: 'Aster' },
    { amount: 20, name: ' Bell ' },
    { amount: 5, name: 'Clover' },
    { amount: 10, name: 'Clover' },
    { amount: 4.99, name: '' },
    { amount: 5, name: '  ' },
]

describe('supporters', () => {
    it('sorts amounts into tiers', () => {
        expect([0, 4.99, 5, 9.99, 10, 19.99, 20, 49.99, 50, 500].map(getSupporterTier)).toEqual(
            ['I', 'I', 'II', 'II', 'III', 'III', 'IV', 'IV', 'V', 'V'],
        )
    })

    it('counts supporters without a name but does not list them', () => {
        const list = parseSupporters(entries)
        expect(list.total).toBe(6)
        expect(list.counts).toEqual({ V: 1, IV: 1, III: 1, II: 2, I: 1 })
        expect(list.people.map((person) => person.name)).toEqual(['Aster', 'Bell', 'Clover', 'Clover'])
        expect(list.people.map((person) => person.id)).toEqual([0, 1, 2, 3])
    })

    it('lists everyone by tier and puts no name on the wall twice', () => {
        const list = parseSupporters(entries)
        const order = shuffleSupporters(list, 10)
        expect(order.all.map((person) => person.tier)).toEqual(['V', 'IV', 'III', 'II'])
        expect(order.wall.map((person) => person.name).sort()).toEqual(['Aster', 'Bell', 'Clover'])
        expect(shuffleSupporters(list, 2).wall).toHaveLength(2)
    })

    it('searches without regard to case, spaces and full-width forms', () => {
        expect(toSearchKey(' Moon  Rabbit ')).toBe('moonrabbit')
        expect(toSearchKey('ＡＢＣ')).toBe('abc')
    })
})
