import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync, realpathSync } from 'node:fs'
import Module, { createRequire, register } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads'

const banned = ['@nxg-org', 'node-aabb']
const rootLock = resolve(process.argv[2] ?? 'package-lock.json')
for (const file of [new URL('../package.json', import.meta.url),
                    new URL('../package-lock.json', import.meta.url), rootLock]) {
    const text = readFileSync(file, 'utf8')
    for (const name of banned) assert.ok(!text.includes(name), `${file} contains ${name}`)
}

const { port1, port2 } = new MessageChannel()
// Record ESM loads across the dynamic import, including transitive modules.
// Refuse a named request before asking Node to resolve or read it.
register('data:text/javascript,' + encodeURIComponent(`
    let port, banned
    export function initialize(data) { ({ port, banned } = data) }
    function check(value) {
        if (banned.some(name => value.includes(name))) {
            port.postMessage({ blocked: value })
            throw new Error('Forbidden module: ' + value)
        }
    }
    export async function resolve(id, context, next) {
        check(id)
        const result = await next(id, context)
        check(result.url)
        return result
    }
    export async function load(url, context, next) {
        check(url)
        const result = await next(url, context)
        port.postMessage({ loaded: url })
        return result
    }
`), { data: { port: port2, banned }, transferList: [port2] })

const blocked = []
const original = Module._resolveFilename
function check(value) {
    if (banned.some(name => value.includes(name))) {
        blocked.push(value)
        throw new Error('Forbidden module: ' + value)
    }
}
Module._resolveFilename = function (id, ...args) {
    check(id)
    const filename = original.call(this, id, ...args)
    check(filename)
    return filename
}

try {
    const require = createRequire(rootLock)
    const entry = realpathSync(require.resolve('mineflayer-auto-eat'))
    assert.equal(entry, realpathSync(new URL('../dist/index.js', import.meta.url)))
    const { loader } = await import(pathToFileURL(entry))
    const bot = new EventEmitter()
    const before = Object.keys(bot)
    loader(bot)
    assert.equal(bot.autoEat.enabled, true)
    assert.deepEqual(Object.keys(bot).filter(key => !before.includes(key)), ['autoEat'])
    const loaded = []
    for (let msg; (msg = receiveMessageOnPort(port1));) {
        if (msg.message.blocked) blocked.push(msg.message.blocked)
        if (msg.message.loaded) loaded.push(msg.message.loaded)
    }
    for (const file of [...loaded, ...Object.keys(require.cache)]) check(file)
    for (const file of ['index.js', 'new.js', 'inventory.js']) {
        assert.ok(loaded.includes(new URL('../dist/' + file, import.meta.url).href), 'missing load: ' + file)
    }
    assert.deepEqual(blocked, [])
    console.log(`PASS 3 metadata files, product loader enabled autoEat, ${loaded.length} ESM loads, ${Object.keys(require.cache).length} CommonJS cache entries, 0 forbidden modules`)
} finally {
    Module._resolveFilename = original
    port1.close()
}
