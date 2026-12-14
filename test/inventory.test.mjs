import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { getAllItems, getHand, getHandWithItem, customEquip } from '../dist/inventory.js'
import { EatUtil } from '../dist/new.js'

function makeBot(slotCount = 46) {
    const bot = new EventEmitter()
    const slots = Array(slotCount).fill(null)
    bot.inventory = Object.assign(new EventEmitter(), {
        slots, selectedItem: null, items: () => slots.slice(9, 45).filter(Boolean)
    })
    bot.quickBarSlot = 3
    Object.defineProperty(bot, 'heldItem', { get: () => slots[36 + bot.quickBarSlot] })
    bot.equips = []
    bot.equip = async (item, destination) => {
        bot.equips.push([item, destination])
        const source = item.slot
        assert.equal(slots[source], item)
        if (destination === 'hand' && source >= 36 && source < 45) {
            bot.quickBarSlot = source - 36
            return
        }
        const target = destination === 'off-hand' ? 45 : 36 + bot.quickBarSlot
        if (target >= slots.length) throw new Error('No off-hand')
        const previous = slots[target]
        slots[source] = previous
        if (previous) previous.slot = source
        slots[target] = item
        item.slot = target
    }
    bot.entity = { id: 7 }
    bot._client = new EventEmitter()
    bot.deactivateItem = () => {}
    bot.activateItem = () => queueMicrotask(() => {
        bot._client.emit('entity_status', { entityId: bot.entity.id, entityStatus: 9 })
    })
    return bot
}

function put(bot, slot, name, type) {
    const item = { slot, name, type, count: 1, metadata: 0 }
    bot.inventory.slots[slot] = item
    return item
}

test('256/258/263/282/471: search storage, hotbar, then off-hand with original stack identity', () => {
    const bot = makeBot()
    const apple = put(bot, 9, 'apple', 1)
    const bread = put(bot, 44, 'bread', 2)
    const spareApple = put(bot, 45, 'apple', 1)
    for (let i = 0; i < 9; i++) put(bot, i, 'worn_or_crafting', 4)
    bot.inventory.selectedItem = { name: 'cursor_food', type: 3 }
    const all = getAllItems(bot)
    assert.deepEqual(all, [apple, bread, spareApple])
    assert.equal(all.find(i => i.name === 'apple'), apple)
    assert.equal(all.find(i => i.type === 2), bread)
    assert.equal(all.at(-1), spareApple)
})

test('365/367: read the selected hotbar stack and off-hand independently; empty hands are null', () => {
    const bot = makeBot()
    assert.equal(getHandWithItem(bot, true), null)
    assert.equal(getHandWithItem(bot, false), null)
    put(bot, 36, 'bread', 2)
    const sword = put(bot, 39, 'sword', 3)
    const apple = put(bot, 45, 'apple', 1)
    assert.equal(getHand(false), 'hand')
    assert.equal(getHand(true), 'off-hand')
    assert.equal(getHandWithItem(bot, false), sword)
    assert.equal(getHandWithItem(bot, true), apple)
})

test('282/365/371: inventories without an off-hand still feed the main hand', async () => {
    const bot = makeBot(45)
    const food = put(bot, 10, 'apple', 1)
    assert.deepEqual(getAllItems(bot), [food])
    assert.equal(getHandWithItem(bot, true), null)
    assert.equal(await customEquip(bot, food, 'off-hand'), false)
    assert.equal(await customEquip(bot, food, 'hand'), true)
})

for (const offhand of [false, true]) {
    const dest = getHand(offhand)
    test(`371: equip the requested stack to ${dest}; equipping it again makes no move`, async () => {
        const bot = makeBot()
        const food = put(bot, 12, 'apple', 1)
        assert.equal(await customEquip(bot, food, dest), true)
        assert.equal(getHandWithItem(bot, offhand), food)
        assert.equal(getHandWithItem(bot, !offhand), null)
        assert.equal(await customEquip(bot, food, dest), true)
        assert.deepEqual(bot.equips, [[food, dest]])
    })

    test(`411: finish waits for the saved item to return to ${dest}`, async () => {
        const bot = makeBot()
        const original = put(bot, offhand ? 45 : 39, 'sword', 3)
        const food = put(bot, 12, 'apple', 1)
        const { promise: restoring, resolve: startedRestore } = Promise.withResolvers()
        const { promise: allowed, resolve: allowRestore } = Promise.withResolvers()
        const equip = bot.equip
        bot.equip = async (item, hand) => {
            if (item === original) { startedRestore(); await allowed }
            await equip(item, hand)
        }
        const atFinish = []
        bot.on('autoeat_finished', () => atFinish.push(getHandWithItem(bot, offhand)))
        const eating = new EatUtil(bot, { eatingTimeout: 100 }).eat({ food, offhand })
        await restoring
        assert.equal(getHandWithItem(bot, offhand), food)
        assert.deepEqual(atFinish, [])
        allowRestore()
        await eating
        assert.deepEqual(bot.equips, [[food, dest], [original, dest]])
        assert.equal(atFinish.length, 1)
        assert.equal(atFinish[0], original)
    })
}

test('371: synchronous throw, rejection and a resolved move into the wrong hand all fail', async () => {
    const bot = makeBot()
    const food = put(bot, 10, 'apple', 1)
    bot.equip = () => { throw new Error('busy') }
    assert.equal(await customEquip(bot, food, 'hand'), false)
    bot.equip = async () => { throw new Error('busy') }
    const eater = new EatUtil(bot)
    await assert.rejects(eater.eat({ food }), /Failed to equip: apple/)
    assert.equal(eater.isEating, false)
    bot.equip = async () => { bot.inventory.slots[45] = food }
    assert.equal(await customEquip(bot, food, 'hand'), false)
})

test('371/411: recognize a refreshed matching stack; an initially empty hand needs no restore', async () => {
    const bot = makeBot()
    const food = put(bot, 11, 'apple', 1)
    const equip = bot.equip
    bot.equip = async (item, hand) => {
        await equip(item, hand)
        bot.inventory.slots[item.slot] = { ...item }
    }
    await new EatUtil(bot, { eatingTimeout: 100 }).eat({ food })
    assert.deepEqual(bot.equips, [[food, 'hand']])
    assert.equal(bot.heldItem.type, food.type)
    assert.notEqual(bot.heldItem, food)
})

test('411: a restore rejection still settles the bite and releases the eating latch', async () => {
    const bot = makeBot()
    const original = put(bot, 39, 'sword', 3)
    const food = put(bot, 13, 'bread', 2)
    const equip = bot.equip
    bot.equip = async (item, hand) => {
        if (item === original) throw new Error('restore failed')
        await equip(item, hand)
    }
    const eater = new EatUtil(bot, { eatingTimeout: 100 })
    await eater.eat({ food })
    assert.equal(eater.isEating, false)
    assert.equal(bot.heldItem, food)
})

test('371: a resolved no-op with a different stack of the same food is a failed equip', async () => {
    const bot = makeBot()
    const previous = put(bot, 39, 'apple', 1)
    const requested = put(bot, 12, 'apple', 1)
    bot.equip = async () => {}
    assert.equal(await customEquip(bot, requested, 'hand'), false)
    assert.equal(bot.heldItem, previous)
})

test('471: at full hunger the health reflex finds the only always-edible stack in the off-hand', { timeout: 1000 }, async () => {
    const bot = makeBot()
    bot.registry = { foodsByName: { bread: {}, golden_apple: { alwaysEdible: true } } }
    bot.food = 20
    bot.health = 4
    put(bot, 10, 'bread', 2)
    const apple = put(bot, 45, 'golden_apple', 1)
    const eater = new EatUtil(bot, { offhand: true, eatingTimeout: 100 })
    eater.enableAuto()
    const finished = once(bot, 'autoeat_finished')
    bot.emit('physicsTick')
    const [food, offhand] = await finished
    assert.equal(food, apple)
    assert.equal(offhand, true)
    assert.deepEqual(bot.equips, [])
})
