/**
 * Host half of dsh-model-favorites.
 *
 * Owns the durable favorites list shared by every Session of this profile, the
 * same-origin HTTP API the Client model selector calls, and the
 * `model_favorites` Agent tool.
 *
 * The plugin row deliberately declares no static `inject`: when one of the
 * optional Host services below is unavailable, the row must stay active so the
 * Client half (the composer model selector) keeps loading; only this feature
 * degrades. Registrations therefore happen inside `ctx.inject(...)` and every
 * registration failure is logged instead of thrown.
 *
 * Persistence is one storage domain (`model_favorites`) with one table
 * (`favorites`) holding the single `'global'` record. The record schema is a
 * hand-written object exposing only `parse` because storage-domain only ever
 * calls `valueSchema.parse(value)`: importing a validation library would add a
 * runtime dependency with no benefit, and this bundle has zero dependencies.
 */

/** Route prefix owned by this plugin; the Client posts to `<prefix>/get|save`. */
const API_PREFIX = '/model-favorites/api'

/** Storage domain, table and record identity shared with the Client contract. */
const DOMAIN_NAME = 'model_favorites'
const TABLE_NAME = 'favorites'
const RECORD_KEY = 'global'

/** Agent tool name. */
const TOOL_NAME = 'model_favorites'

/** Request-body ceiling; the Client only ever sends a small favorites array. */
const MAX_BODY_BYTES = 64 * 1024

/** Record limits (the Client mirrors them; they are part of the contract). */
const MAX_FAVORITES = 100
const MAX_ID_LENGTH = 200

/** Separator of the in-memory dedupe key. `\u0000` never appears in a JSON id. */
const KEY_SEPARATOR = '\u0000'

/** Property names allowed on one stored record. */
const RECORD_KEYS = new Set(['favorites', 'revision', 'updatedAt'])

/**
 * One API failure. `code` is the stable wire code the Client may switch on;
 * `status` is the HTTP status the route writes.
 */
class FavoritesError extends Error {
  /**
   * @param {string} code stable wire error code.
   * @param {string} message human-readable detail (diagnostic, not localized).
   * @param {number} [status] HTTP status to write, defaults to 400.
   */
  constructor(code, message, status = 400) {
    super(message)
    this.name = 'ModelFavoritesError'
    this.code = code
    this.status = status
  }
}

/**
 * Build the validation failure storage-domain expects from a `valueSchema`:
 * the domain layer only promises `invalid-record` when `parse` throws, and it
 * keeps the original error as `cause` for diagnostics.
 *
 * @param {string} message what is wrong with the record.
 * @returns {Error} error carrying the `invalid-record` code.
 */
function invalidRecord(message) {
  return Object.assign(new Error(message), {
    name: 'InvalidRecordError',
    code: 'invalid-record',
  })
}

/* -------------------------------------------------------------------------- */
/* Record schema (hand written, exposes only `parse`)                         */
/* -------------------------------------------------------------------------- */

/**
 * ISO-8601 timestamp. The server mints `new Date().toISOString()`, but stored
 * records may legitimately carry an explicit offset, so accept both forms.
 */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/

/**
 * Normalize one provider/model id: a non-empty string of at most 200 chars.
 * Surrounding whitespace is trimmed because ids are opaque tokens and a padded
 * copy would otherwise defeat dedupe.
 *
 * @param {unknown} value raw field value.
 * @param {string} field field name for the failure message.
 * @returns {string} normalized id.
 */
function normalizeId(value, field) {
  if (typeof value !== 'string') throw invalidRecord(`${field} must be a string`)
  const trimmed = value.trim()
  if (trimmed === '') throw invalidRecord(`${field} must not be empty`)
  if (trimmed.length > MAX_ID_LENGTH) {
    throw invalidRecord(`${field} must be at most ${MAX_ID_LENGTH} characters`)
  }
  return trimmed
}

/** Dedupe key of one favorite entry. */
function favoriteKey(entry) {
  return `${entry.provider}${KEY_SEPARATOR}${entry.model}`
}

/**
 * Validate, normalize and dedupe a favorites array. Dedupe keeps the first
 * occurrence, so the Client's favorite order is preserved without surprising
 * reordering.
 *
 * @param {unknown} raw candidate array.
 * @returns {Array<{ provider: string, model: string }>} normalized copy.
 */
function normalizeFavorites(raw) {
  if (!Array.isArray(raw)) throw invalidRecord('favorites must be an array')
  if (raw.length > MAX_FAVORITES) {
    throw invalidRecord(`favorites must contain at most ${MAX_FAVORITES} entries`)
  }
  const seen = new Set()
  const favorites = []
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw invalidRecord(`favorites[${index}] must be an object`)
    }
    for (const key of Object.keys(entry)) {
      if (key !== 'provider' && key !== 'model') {
        throw invalidRecord(`favorites[${index}] has an unknown key '${key}'`)
      }
    }
    const provider = normalizeId(entry.provider, `favorites[${index}].provider`)
    const model = normalizeId(entry.model, `favorites[${index}].model`)
    const key = favoriteKey({ provider, model })
    if (seen.has(key)) continue
    seen.add(key)
    favorites.push({ provider, model })
  }
  return favorites
}

/**
 * `valueSchema` consumed by storage-domain, both when loading persisted records
 * and by this plugin before every write. It only guarantees `parse`.
 */
const recordSchema = {
  /**
   * Validate one stored record and return its canonical form.
   *
   * @param {unknown} raw stored or freshly built record.
   * @returns {{ favorites: Array<{ provider: string, model: string }>, revision: number, updatedAt: string }}
   */
  parse(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw invalidRecord('record must be an object')
    }
    for (const key of Object.keys(raw)) {
      if (!RECORD_KEYS.has(key)) throw invalidRecord(`record has an unknown key '${key}'`)
    }
    const favorites = normalizeFavorites(raw.favorites)
    const revision = raw.revision
    if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1) {
      throw invalidRecord('revision must be an integer >= 1')
    }
    const updatedAt = raw.updatedAt
    if (typeof updatedAt !== 'string' || updatedAt === '') {
      throw invalidRecord('updatedAt must be a non-empty ISO time string')
    }
    if (!ISO_TIME.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt))) {
      throw invalidRecord('updatedAt must be a valid ISO time string')
    }
    return { favorites, revision, updatedAt }
  },
}

/**
 * Domain spec. A plain object on purpose: `DomainSpec` is structural, and
 * importing `defineDomain` would couple this plugin to a possibly different
 * copy of the storage-domain package in the profile.
 */
const domainSpec = {
  name: DOMAIN_NAME,
  version: 1,
  tables: {
    [TABLE_NAME]: { valueSchema: recordSchema },
  },
}

/* -------------------------------------------------------------------------- */
/* Small utilities                                                            */
/* -------------------------------------------------------------------------- */

/** Turn any thrown value into a log-friendly string. */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Small bounded wait used by the domain-open retry. */
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/* -------------------------------------------------------------------------- */
/* Storage helpers shared by the HTTP route and the tool                      */
/* -------------------------------------------------------------------------- */

/**
 * Read the single global record. An absent record is the empty state with
 * revision 0 (no write has happened yet); a record that no longer matches the
 * schema throws instead of being silently dropped.
 *
 * @param {object} domain open domain handle.
 * @returns {{ favorites: Array<{ provider: string, model: string }>, revision: number, updatedAt: string | null }}
 */
function readState(domain) {
  const raw = domain.table(TABLE_NAME).get(RECORD_KEY)
  if (raw === undefined) return { favorites: [], revision: 0, updatedAt: null }
  const record = recordSchema.parse(raw)
  return { favorites: record.favorites, revision: record.revision, updatedAt: record.updatedAt }
}

/**
 * Run one read-modify-write transaction against the single global record.
 *
 * The entire transaction — read the current state, let `updater` compute the
 * next favorites list, bump the revision and write — is queued on
 * `local.chain`. Reading inside the chain is what prevents a lost update when
 * the browser save and a tool mutation overlap: the later transaction always
 * observes the state committed by the earlier one. An updater returning `null`
 * means "nothing to change": no write happens and the revision does not move.
 *
 * @param {object} domain open domain handle.
 * @param {{ chain: Promise<unknown> }} local plugin-local mutable state.
 * @param {(current: { favorites: Array<{ provider: string, model: string }>, revision: number, updatedAt: string | null }) => Array<{ provider: string, model: string }> | null} updater
 *   computes the next list from the state committed by the previous transaction.
 * @returns {Promise<{ changed: boolean, state: { favorites: Array<{ provider: string, model: string }>, revision: number, updatedAt: string | null } }>}
 *   committed state, or the unchanged state for a no-op.
 */
function writeState(domain, local, updater) {
  const run = local.chain.then(async () => {
    const current = readState(domain)
    const next = updater(current)
    if (next === null) return { changed: false, state: current }
    const record = recordSchema.parse({
      favorites: next,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    })
    await domain.table(TABLE_NAME).put(RECORD_KEY, record)
    return {
      changed: true,
      state: {
        favorites: record.favorites,
        revision: record.revision,
        updatedAt: record.updatedAt,
      },
    }
  })
  // Keep the chain usable after a failure; the failure itself is reported to
  // the caller that awaited `run`.
  local.chain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/* -------------------------------------------------------------------------- */
/* HTTP API                                                                   */
/* -------------------------------------------------------------------------- */

/** Write one JSON response, ignoring already-closed sockets. */
function writeJson(res, status, value) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(value)
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(body),
    })
    res.end(body)
  } catch {
    // A client that vanished mid-response cannot be told anything; drop it.
    res.destroy?.()
  }
}

/** Build the wire JSON body for one failure. */
function errorPayload(error) {
  if (error instanceof FavoritesError) {
    return { ok: false, error: { code: error.code, message: error.message } }
  }
  return { ok: false, error: { code: 'internal', message: 'internal model-favorites error' } }
}

/** The single 503 failure used whenever storage is unavailable. */
function notReadyError() {
  return new FavoritesError('not-ready', 'model favorites storage is not ready', 503)
}

/** Read a bounded JSON object body. */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      throw new FavoritesError(
        'payload-too-large',
        `request body exceeds ${MAX_BODY_BYTES} bytes`,
        413,
      )
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') throw new FavoritesError('bad-request', 'request body is required', 400)
  let value
  try {
    value = JSON.parse(text)
  } catch {
    throw new FavoritesError('bad-request', 'request body must be valid JSON', 400)
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new FavoritesError('bad-request', 'request body must be a JSON object', 400)
  }
  return value
}

/** Resolve the API method from the request path, or undefined. */
function apiMethod(req) {
  let pathname
  try {
    pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
  } catch {
    return undefined
  }
  if (pathname === `${API_PREFIX}/get`) return 'get'
  if (pathname === `${API_PREFIX}/save`) return 'save'
  return undefined
}

/**
 * Validate the save body down to the normalized favorites list. Validation
 * failures become 400 `bad-request`; the record schema borrows the narrower
 * `invalid-record` code, which is a storage concept and must not leak onto the
 * wire.
 *
 * @param {object} body parsed JSON object.
 * @returns {Array<{ provider: string, model: string }>} normalized favorites.
 */
function validateSaveBody(body) {
  if (body.favorites === undefined) {
    throw new FavoritesError('bad-request', 'favorites is required', 400)
  }
  try {
    return normalizeFavorites(body.favorites)
  } catch (error) {
    if (error?.code === 'invalid-record') {
      throw new FavoritesError('bad-request', messageOf(error), 400)
    }
    throw error
  }
}

/** Handle one API request; never throws out of the route. */
async function handleRequest(req, res, env) {
  const { inc, local, ensure } = env
  // Count every POST that reaches this plugin before authorization so `status`
  // can prove the Client really called the Host.
  if (req.method === 'POST') {
    local.apiRequests += 1
    local.lastApiAt = new Date().toISOString()
  }
  try {
    if (req.method !== 'POST') {
      writeJson(res, 405, errorPayload(new FavoritesError('method-error', 'POST required', 405)))
      return
    }
    const method = apiMethod(req)
    if (method === undefined) {
      writeJson(
        res,
        404,
        errorPayload(new FavoritesError('not-found', 'unknown model-favorites method', 404)),
      )
      return
    }
    const body = await readJsonBody(req)
    // Validate before touching storage: an invalid body is a client bug and
    // must fail the same way no matter whether the domain is open.
    const favorites = method === 'save' ? validateSaveBody(body) : undefined
    const domain = await ensure()
    if (domain === null) {
      writeJson(res, 503, errorPayload(notReadyError()))
      return
    }
    if (method === 'get') {
      const state = readState(domain)
      writeJson(res, 200, {
        ok: true,
        value: { favorites: state.favorites, revision: state.revision },
      })
      return
    }
    // Full replacement: the updater ignores the current list but still runs
    // inside the write chain, so its revision bump serializes with tool writes.
    const saved = await writeState(domain, local, () => favorites)
    writeJson(res, 200, {
      ok: true,
      value: { favorites: saved.state.favorites, revision: saved.state.revision },
    })
  } catch (error) {
    if (error instanceof FavoritesError) {
      writeJson(res, error.status, errorPayload(error))
      return
    }
    // The domain may close under an in-flight request during HMR / plugin
    // reload; that is a transient "not ready", not an internal failure.
    if (error?.code === 'closed') {
      inc.logger?.warn?.('model-favorites: storage domain closed while a request was in flight')
      writeJson(res, 503, errorPayload(notReadyError()))
      return
    }
    inc.logger?.error?.(`model-favorites: API failure: ${messageOf(error)}`)
    writeJson(
      res,
      500,
      errorPayload(new FavoritesError('internal', 'internal model-favorites error', 500)),
    )
  }
}

/* -------------------------------------------------------------------------- */
/* Agent tool                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Model-facing argument schema. The registry accepts the enforced JSON Schema
 * subset only: type/oneOf/properties/required/additionalProperties/items/enum/
 * const plus description/title/default/examples annotations.
 */
const TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'add', 'remove', 'clear', 'status'],
      default: 'list',
      description: 'list/status 查看；add/remove 增删一个 provider+model；clear 清空。',
    },
    provider: {
      type: 'string',
      description: 'add/remove 必填：provider id，例如 deepseek-official',
    },
    model: {
      type: 'string',
      description: 'add/remove 必填：模型 id，例如 deepseek-v4-pro',
    },
  },
  required: ['action'],
}

/** Rendered text is one plain-text block; the value is the report itself. */
const TOOL_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

/** Normalize raw tool arguments; the registry enforces the enum already. */
function normalizeToolArgs(rawArgs) {
  const args = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  const action =
    args.action === 'add' || args.action === 'remove' || args.action === 'clear' || args.action === 'status'
      ? args.action
      : 'list'
  return { action, provider: args.provider, model: args.model }
}

/** Reject a stale call before doing storage work. */
function throwIfAborted(exec) {
  if (exec?.signal?.aborted === true) {
    throw new Error('model_favorites: operation aborted')
  }
}

/** Validate the provider/model pair of an add/remove call. */
function requireTarget(args) {
  if (typeof args.provider !== 'string' || args.provider.trim() === '') {
    throw new Error("model_favorites: 'provider' is required for add/remove")
  }
  if (typeof args.model !== 'string' || args.model.trim() === '') {
    throw new Error("model_favorites: 'model' is required for add/remove")
  }
  try {
    return {
      provider: normalizeId(args.provider, 'provider'),
      model: normalizeId(args.model, 'model'),
    }
  } catch (error) {
    throw new Error(`model_favorites: ${messageOf(error)}`)
  }
}

/** Report the stored list, its revision and the hard limit. */
function listReport(domain) {
  const state = readState(domain)
  const lines = [
    `model_favorites: ${state.favorites.length}/${MAX_FAVORITES} favorite(s), revision ${state.revision}` +
      (state.updatedAt === null ? '' : `, updatedAt ${state.updatedAt}`),
  ]
  if (state.favorites.length === 0) {
    lines.push('(empty)')
  } else {
    state.favorites.forEach((entry, index) => {
      lines.push(`  ${index + 1}. ${entry.provider} / ${entry.model}`)
    })
  }
  return lines.join('\n')
}

/** Host diagnostics; never fails, so it also works while storage is down. */
function statusReport(local) {
  const lines = [
    'model_favorites status',
    `domain: ${DOMAIN_NAME} (table ${TABLE_NAME}, record key '${RECORD_KEY}')`,
    `storage: ${local.domain === null ? 'not ready' : 'ready'}`,
    `apiRequests: ${local.apiRequests}`,
    `lastApiAt: ${local.lastApiAt ?? 'never'}`,
  ]
  if (local.domain !== null) {
    try {
      const state = readState(local.domain)
      lines.push(`revision: ${state.revision}`)
      lines.push(`favorites: ${state.favorites.length}/${MAX_FAVORITES}`)
      lines.push(`updatedAt: ${state.updatedAt ?? 'never written'}`)
    } catch (error) {
      lines.push(`record: unreadable (${messageOf(error)})`)
    }
  }
  return lines.join('\n')
}

/** Apply the add action: idempotent append with a hard cap. */
async function addReport(domain, local, args) {
  const target = requireTarget(args)
  const key = favoriteKey(target)
  // Read-modify-write inside the chain: a concurrent save or another add
  // cannot be silently overwritten by a state captured before the write.
  const result = await writeState(domain, local, (current) => {
    if (current.favorites.some((entry) => favoriteKey(entry) === key)) return null
    if (current.favorites.length >= MAX_FAVORITES) {
      throw new Error(
        `model_favorites: favorites are limited to ${MAX_FAVORITES} entries; remove one before adding another.`,
      )
    }
    return [...current.favorites, target]
  })
  if (!result.changed) {
    return (
      `model_favorites: ${target.provider} / ${target.model} is already a favorite ` +
      `(revision ${result.state.revision}).`
    )
  }
  return (
    `model_favorites: added ${target.provider} / ${target.model} ` +
    `(revision ${result.state.revision}, ${result.state.favorites.length}/${MAX_FAVORITES} favorites).`
  )
}

/** Apply the remove action: idempotent; an absent entry changes nothing. */
async function removeReport(domain, local, args) {
  const target = requireTarget(args)
  const key = favoriteKey(target)
  const result = await writeState(domain, local, (current) => {
    const next = current.favorites.filter((entry) => favoriteKey(entry) !== key)
    return next.length === current.favorites.length ? null : next
  })
  if (!result.changed) {
    return (
      `model_favorites: ${target.provider} / ${target.model} is not a favorite; ` +
      `nothing changed (revision ${result.state.revision}).`
    )
  }
  return (
    `model_favorites: removed ${target.provider} / ${target.model} ` +
    `(revision ${result.state.revision}, ${result.state.favorites.length}/${MAX_FAVORITES} favorites).`
  )
}

/** Apply the clear action: empty the list; an empty list changes nothing. */
async function clearReport(domain, local) {
  let previousCount = 0
  const result = await writeState(domain, local, (current) => {
    previousCount = current.favorites.length
    return previousCount === 0 ? null : []
  })
  if (!result.changed) {
    return `model_favorites: no favorites to clear (revision ${result.state.revision}).`
  }
  return (
    `model_favorites: cleared ${previousCount} favorite(s) ` +
    `(revision ${result.state.revision}).`
  )
}

/**
 * Execute one tool call. Every data action goes through the same storage
 * helpers as the HTTP route, so the two entrances can never disagree.
 */
async function executeTool(inc, local, rawArgs, exec) {
  throwIfAborted(exec)
  const args = normalizeToolArgs(rawArgs)
  if (args.action === 'status') return statusReport(local)
  const domain = await ensureDomain(inc, local)
  if (domain === null) {
    throw new Error(
      `model_favorites: storage is not ready (domain ${DOMAIN_NAME}); run action=status for diagnostics.`,
    )
  }
  try {
    if (args.action === 'list') return listReport(domain)
    if (args.action === 'add') return addReport(domain, local, args)
    if (args.action === 'remove') return removeReport(domain, local, args)
    return clearReport(domain, local)
  } catch (error) {
    // Same transient window as the HTTP route: the domain can close between
    // ensureDomain() and the storage call during HMR.
    if (error?.code === 'closed') {
      throw new Error(
        `model_favorites: storage is not ready (domain ${DOMAIN_NAME} closed during the operation); run action=status for diagnostics.`,
      )
    }
    throw error
  }
}

/* -------------------------------------------------------------------------- */
/* Domain lifecycle                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Open the storage domain once, retrying a concurrent HMR close. A failing
 * open must degrade this feature only: the result is `null` (routes answer
 * `503 not-ready`, the tool says storage is not ready) and the failure is
 * logged, never thrown into `apply`.
 *
 * @param {object} inc injected plugin context.
 * @param {{ domain: object | null, opening: Promise<object | null> | null, disposed: boolean }} local plugin-local state.
 * @returns {Promise<object | null>} open domain handle, or null while unavailable.
 */
function ensureDomain(inc, local) {
  if (local.disposed) return Promise.resolve(null)
  if (local.domain !== null) return Promise.resolve(local.domain)
  if (local.opening !== null) return local.opening
  local.opening = (async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const domain = await inc.storageDomain.open(domainSpec)
        if (local.disposed) {
          // The effect disposed while the open was in flight: release the
          // domain instead of leaking it.
          await domain.close()
          return null
        }
        local.domain = domain
        return domain
      } catch (error) {
        if (error?.code === 'already-open' && attempt < 4) {
          await delay(100)
          continue
        }
        inc.logger?.error?.(
          `model-favorites: cannot open storage domain ${DOMAIN_NAME}: ${messageOf(error)}`,
        )
        return null
      }
    }
    return null
  })().finally(() => {
    local.opening = null
  })
  return local.opening
}

/* -------------------------------------------------------------------------- */
/* Plugin body                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Host plugin body.
 *
 * @param {object} ctx Host plugin context.
 */
export function apply(ctx) {
  try {
    // The injected plugin owns every registration below. A throwing
    // registration must not take down the plugin row (and with it the Client
    // half), so each failure is contained and logged.
    ctx.inject(['storageDomain', 'webServer', 'tools'], (inc) => {
      const local = {
        domain: null,
        opening: null,
        chain: Promise.resolve(),
        disposed: false,
        // In-memory diagnostics served by the `status` tool action.
        apiRequests: 0,
        lastApiAt: null,
      }
      inc.effect(() => {
        const disposers = []
        try {
          const offRoute = inc.webServer.register({
            kind: 'prefix',
            path: API_PREFIX,
            auth: 'required',
            handler: (req, res) => {
              void handleRequest(req, res, { inc, local, ensure: () => ensureDomain(inc, local) })
            },
          })
          if (typeof offRoute === 'function') disposers.push(offRoute)
        } catch (error) {
          inc.logger?.error?.(
            `model-favorites: API route registration failed: ${messageOf(error)}`,
          )
        }
        try {
          const offTool = inc.tools.register({
            name: TOOL_NAME,
            description:
              'Read and edit the model-selector favorites of this DSH Web profile. ' +
              'Favorites are pinned to the top of the composer model selector. ' +
              'action="list" (default) shows the stored favorites and revision; ' +
              '"add"/"remove" change one provider+model pair; "clear" removes every favorite; ' +
              '"status" reports Host diagnostics (storage readiness and the API request counter). ' +
              'Use it when the user asks which models are favorited, or asks to favorite/unfavorite a model.',
            parameters: TOOL_PARAMETERS,
            output: TOOL_OUTPUT,
            isConcurrencySafe: () => false,
            execute: (args, exec) => executeTool(inc, local, args, exec),
          })
          if (typeof offTool === 'function') disposers.push(offTool)
        } catch (error) {
          inc.logger?.error?.(`model-favorites: tool registration failed: ${messageOf(error)}`)
        }
        // Open eagerly so `status` and the Client's first GET do not wait for
        // the first tool call, and so a record written by an earlier run is
        // available as early as possible.
        void ensureDomain(inc, local)
        return () => {
          local.disposed = true
          for (const dispose of disposers.reverse()) {
            try {
              dispose()
            } catch {
              /* ignore cleanup failure */
            }
          }
          const domain = local.domain
          local.domain = null
          if (domain !== null) {
            // Deliberately not returning a Promise from this disposer: the
            // repository's proven Host plugins keep cleanup synchronous, and
            // `local.disposed = true` above already makes every new request
            // answer 503 not-ready. The only remaining window (a request that
            // grabbed the handle just before disposal) is mapped to 503 in
            // `handleRequest` instead of surfacing as a 500.
            void domain.close().catch((error) => {
              inc.logger?.warn?.(`model-favorites: domain close failed: ${messageOf(error)}`)
            })
          }
        }
      }, 'model-favorites: host features')
    })
  } catch (error) {
    ctx.logger?.error?.(`model-favorites: apply failed: ${messageOf(error)}`)
  }
}
