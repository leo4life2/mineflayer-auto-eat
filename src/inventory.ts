import type { Bot } from 'mineflayer'

type Hand = 'hand' | 'off-hand'
type Stack = NonNullable<Bot['heldItem']>

// Player inventory slot 45 is the off-hand. Older inventories end at slot 44.
const offhandSlot = 45

export function getAllItems(bot: Bot): Stack[] {
    const items = bot.inventory.items()
    const offhand = getHandWithItem(bot, true)
    return offhand ? [...items, offhand] : items
}

export function getHand(offhand: boolean): Hand {
    return offhand ? 'off-hand' : 'hand'
}

export function getHandWithItem(bot: Bot, offhand: boolean): Stack | null {
    return offhand ? bot.inventory.slots[offhandSlot] ?? null : bot.heldItem
}

export async function customEquip(bot: Bot, item: Stack, hand: Hand): Promise<boolean> {
    const offhand = hand === 'off-hand'
    try {
        const previous = getHandWithItem(bot, offhand)
        if (previous === item) return true

        await bot.equip(item, hand)
        const held = getHandWithItem(bot, offhand)
        if (!held || held.type !== item.type || held.metadata !== item.metadata) return false
        // A resolved no-op can leave a different stack of the same food in hand.
        return held !== previous || held.slot === item.slot
    } catch {
        return false
    }
}
