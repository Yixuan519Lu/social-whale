import bili from './plugins/bili.mjs'
import tieba from './plugins/tieba.mjs'
import privateChat from './plugins/private.mjs'
import qq from './plugins/qq.mjs'
import ledger from './plugins/ledger.mjs'
import tidepool from './plugins/tidepool.mjs'
import pokedex from './plugins/pokedex.mjs'

// Modules that were already active on installations predating the catalog.
export const defaultPlugins = [bili, tieba, privateChat, qq, ledger]
export const catalog = [...defaultPlugins, tidepool, pokedex]
