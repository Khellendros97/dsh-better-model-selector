/**
 * dsh-model-favorites — Client half (browser bundle).
 *
 * Replaces the composer's model seat (`conversation.input.model`) at priority -2
 * so it shadows both the shipped model-selection selector (0) and the optional
 * `reasoning-slider` plugin (-1):
 *
 *   - the model catalog is read from the shared `ctx.modelDirectories` snapshot
 *     store for the owning session (no private data source, no DOM scraping);
 *   - favorites are pinned to the top of the menu, toggled per row, persisted
 *     through the plugin's same-origin HTTP API (`model-favorites/api/*`),
 *     optimistically updated and rolled back on failure;
 *   - the reasoning-effort capsule slider is re-implemented in place, since the
 *     plugin it used to come from is shadowed by this registration.
 *
 * Module shape follows the harness client-bundle convention: a classic script
 * calling `window.__ModuleLoader__.load`, with only `react` and `react-dom`
 * required, no top-level DOM access, and every listener / stylesheet / locale
 * dictionary owned by an effect that cleans it up.
 */
window.__ModuleLoader__.load({
  id: 'dsh-model-favorites',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });
    const React = require('react');
    const ReactDOM = require('react-dom');
    const h = React.createElement;

    /* ------------------------------------------------------------------ */
    /* Constants                                                          */
    /* ------------------------------------------------------------------ */

    /** Dictionary namespace owned by this plugin. */
    const NS = 'dsh-model-favorites';
    /** Composer seat this bundle replaces. */
    const SLOT_NAME = 'conversation.input.model';
    /** Lower numbers win: -2 shadows reasoning-slider (-1) and the shipped selector (0). */
    const SLOT_PRIORITY = -2;
    /** Same-origin favorites API routes published by the Host half. */
    const FAVORITES_GET_PATH = 'model-favorites/api/get';
    const FAVORITES_SAVE_PATH = 'model-favorites/api/save';
    /** Cross-provider favorite identity: `provider + '\u0000' + model`. */
    const FAVORITE_KEY_SEPARATOR = '\u0000';
    /** The Host refuses more than 100 favorites; mirror that bound client-side. */
    const FAVORITES_LIMIT = 100;
    /** Menu geometry (matches the spec's fixed panel measurements). */
    const MENU_WIDTH = 300;
    const MENU_HEIGHT = 440;
    const MENU_GAP = 8;
    const VIEWPORT_MARGIN = 12;
    /** Stable empty collections so memo dependencies do not churn. */
    const NO_EFFORTS = Object.freeze([]);
    const NO_MODELS = Object.freeze([]);
    const NO_GROUPS = Object.freeze([]);
    const NO_FAVORITES = Object.freeze([]);
    /** Rising "cocktail" bubbles painted inside the filled part of the effort slider. */
    const SLIDER_BUBBLES = Object.freeze([
      { left: '8%', size: 4, delay: '0s', duration: '2.6s' },
      { left: '22%', size: 3, delay: '.5s', duration: '2.2s' },
      { left: '38%', size: 5, delay: '.9s', duration: '2.9s' },
      { left: '54%', size: 3, delay: '.2s', duration: '2.3s' },
      { left: '68%', size: 4, delay: '1.2s', duration: '2.7s' },
      { left: '82%', size: 3, delay: '.7s', duration: '2.1s' },
      { left: '93%', size: 4, delay: '1.5s', duration: '2.5s' },
    ]);
    /** The favorites store shape starts in the loading state. */
    function createInitialFavoritesState() {
      return { status: 'loading', list: NO_FAVORITES, revision: 0, error: null, reason: null };
    }
    /**
     * Tiny shared UI channel: the plan-detail panel can mount the same selector
     * without importing another plugin. Both plugins only agree on this window
     * global (lazily created, never touched at module evaluation time).
     */
    const SHARED_UI_CHANNEL_KEY = '__DSH_MODEL_FAVORITES_UI_CHANNEL__';
    const SHARED_UI_VERSION = 1;

    function sharedUiChannel() {
      if (typeof window === 'undefined' || window === null) return null;
      const existing = window[SHARED_UI_CHANNEL_KEY];
      if (
        existing !== undefined &&
        existing !== null &&
        typeof existing === 'object' &&
        typeof existing.subscribe === 'function' &&
        typeof existing.getSnapshot === 'function' &&
        typeof existing.register === 'function'
      ) {
        return existing;
      }
      let host = null;
      const listeners = new Set();
      const emit = () => {
        for (const listener of Array.from(listeners)) {
          try {
            listener();
          } catch (_error) {
            /* One consumer must not break the others. */
          }
        }
      };
      const channel = {
        subscribe(listener) {
          if (typeof listener !== 'function') return () => {};
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        getSnapshot() {
          return host;
        },
        register(next) {
          host = next !== undefined ? next : null;
          emit();
          return () => {
            if (host !== next) return;
            host = null;
            emit();
          };
        },
      };
      try {
        Object.defineProperty(window, SHARED_UI_CHANNEL_KEY, {
          value: channel,
          configurable: true,
          writable: true,
        });
      } catch (_error) {
        window[SHARED_UI_CHANNEL_KEY] = channel;
      }
      return channel;
    }

    /* ------------------------------------------------------------------ */
    /* Dictionaries                                                       */
    /* ------------------------------------------------------------------ */

    const EN = Object.freeze({
      favoritesSection: 'Favorites',
      favoriteAdd: 'Add to favorites',
      favoriteRemove: 'Remove from favorites',
      selectModel: 'Select model',
      loading: 'Loading models…',
      emptyModels: 'No models available.',
      effort: 'Reasoning effort',
      noEffort: 'This model provides no reasoning effort.',
      singleEffort: 'Supported effort: {name}',
      error: 'Operation failed',
      retry: 'Retry',
      saveFailed: 'Failed to save favorites',
      loadFailed: 'Failed to load favorites',
      menuAria: 'Model and reasoning effort',
      teamSwitch: 'Enable agent teamwork',
      teamDescription: 'Coordinate work and progress across agents with a shared task board for better results on complex tasks, with correspondingly higher token costs.',
      teamFailed: 'Could not confirm the agent teamwork setting was saved. Try again: {message}',
      confirmTitle: 'Disable agent teamwork?',
      confirmDescription: 'Disabling agent teamwork during a conversation stops the use of shared task tools and team coordination instructions.',
      confirmWarning: 'Disabling it may affect cache reuse, increase subsequent token usage and costs, and affect collaboration on the current task.',
      confirmCancel: 'Cancel',
      confirmConfirm: 'Disable',
      teamSaving: 'Saving…',
    });

    const ZH = Object.freeze({
      favoritesSection: '收藏',
      favoriteAdd: '收藏',
      favoriteRemove: '取消收藏',
      selectModel: '选择模型',
      loading: '正在加载模型…',
      emptyModels: '没有可用的模型。',
      effort: '推理等级',
      noEffort: '当前模型未提供推理等级',
      singleEffort: '支持档位：{name}',
      error: '操作失败',
      retry: '重试',
      saveFailed: '收藏保存失败',
      loadFailed: '收藏加载失败',
      menuAria: '模型与推理等级',
      teamSwitch: '开启智能体团队协作',
      teamDescription: '通过共享任务板协调多个智能体的分工与进度，复杂任务表现更佳，token 开销也相应更高。',
      teamFailed: '无法确认智能体团队协作设置已保存，请重试：{message}',
      confirmTitle: '确认关闭智能体团队协作？',
      confirmDescription: '对话过程中关闭智能体团队协作，将停止共享任务工具和团队协调指令。',
      confirmWarning: '关闭后可能影响缓存复用、增加后续 token 用量与开销，并影响当前任务的协作效果。',
      confirmCancel: '取消',
      confirmConfirm: '确认关闭',
      teamSaving: '正在保存…',
    });

    /* ------------------------------------------------------------------ */
    /* Icons (all colors inherit `currentColor` from CSS tokens)          */
    /* ------------------------------------------------------------------ */

    const chevronDownIcon = h(
      'svg',
      {
        className: 'dmf-chevron',
        viewBox: '0 0 24 24',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M6 9l6 6 6-6' }),
    );

    const modelIcon = h(
      'svg',
      {
        className: 'dmf-triggerIcon',
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M12 3.5 20 8v8l-8 4.5L4 16V8l8-4.5Z' }),
      h('path', { d: 'M4 8l8 4.5L20 8M12 12.5v8' }),
    );

    const checkIcon = h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 2.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', { d: 'M20 6L9 17l-5-5' }),
    );

    const starFilledIcon = h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'currentColor',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', {
        d: 'M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.05 1.1-6.5-4.7-4.6 6.5-.95L12 2.6Z',
      }),
    );

    const starOutlineIcon = h(
      'svg',
      {
        viewBox: '0 0 24 24',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      h('path', {
        d: 'M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.05 1.1-6.5-4.7-4.6 6.5-.95L12 2.6Z',
      }),
    );

    /* ------------------------------------------------------------------ */
    /* Stylesheet                                                         */
    /* ------------------------------------------------------------------ */

    /**
     * Package stylesheet. Every color is a `--dsw-alias-*` theme token (or a
     * `--dsw-*` elevation/radius token); the only literal paints are
     * `currentColor`-following SVG icon paths and layout values. The style tag
     * is created inside `apply` through `ctx.effect`, never at module load.
     */
    const CSS = `
      .dmf-root { min-width: 0; position: relative; }
      .dmf-trigger { box-sizing: border-box; display: flex; align-items: center; gap: 4px; min-width: 0; max-width: 320px; height: 28px; padding: 0 4px 0 8px; font-size: 13px; font-weight: 400; line-height: 20px; color: var(--dsw-alias-label-secondary); background: 0 0; border: none; border-radius: var(--dsw-radius-sm, 6px); outline: none; cursor: pointer; }
      .dmf-trigger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
      .dmf-trigger:focus-visible:not(:disabled) { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); }
      .dmf-trigger:disabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
      .dmf-triggerIcon { flex: none; display: var(--dsh-composer-model-icon-display, none); }
      .dmf-triggerLabel { display: var(--dsh-composer-model-text-display, block); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
      .dmf-triggerEffort { display: var(--dsh-composer-model-text-display, block); flex: none; color: var(--dsw-alias-label-caption); }
      .dmf-chevron { flex: none; color: var(--dsw-alias-label-caption); transition: transform .12s ease; }
      .dmf-trigger[aria-expanded="true"] .dmf-chevron { transform: rotate(180deg); }
      .dmf-spinner { box-sizing: border-box; flex: none; width: 12px; height: 12px; border: 2px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-label-secondary); border-radius: 50%; animation: dmf-spin .8s linear infinite; }
      @keyframes dmf-spin { to { transform: rotate(360deg); } }
      .dmf-menu { box-sizing: border-box; display: flex; flex-direction: column; width: min(300px, 100vw - 32px); max-height: min(440px, 100vh - 96px); overflow: hidden; position: fixed; z-index: 1100; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; box-shadow: var(--dsw-elevation-prominent, var(--dsw-shadow-lv3)); }
      .dmf-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 4px; }
      .dmf-sectionTitle { padding: 6px 8px 3px; font-size: 12px; font-weight: 500; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .dmf-group { display: block; }
      .dmf-group + .dmf-group { margin-top: 4px; }
      .dmf-row { box-sizing: border-box; display: flex; align-items: center; gap: 6px; width: 100%; min-height: 38px; padding: 6px 8px; color: inherit; text-align: left; background: 0 0; border: none; border-radius: var(--dsw-radius-md, 8px); outline: none; cursor: pointer; }
      .dmf-row:hover:not(.dmf-rowDisabled), .dmf-row:focus-visible:not(.dmf-rowDisabled) { background: var(--dsw-alias-interactive-bg-hover); }
      .dmf-rowDisabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
      .dmf-rowCopy { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }
      .dmf-rowName { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-primary); }
      .dmf-rowMeta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 16px; color: var(--dsw-alias-label-tertiary); }
      .dmf-star { display: grid; place-items: center; flex: none; width: 22px; height: 22px; padding: 0; color: var(--dsw-alias-label-tertiary); background: 0 0; border: none; border-radius: 50%; outline: none; cursor: pointer; }
      .dmf-star:hover:not(:disabled) { color: var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-interactive-bg-hover); }
      .dmf-star:focus-visible:not(:disabled) { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); }
      .dmf-star:disabled { color: var(--dsw-alias-label-dimmed); cursor: default; }
      .dmf-starOn, .dmf-starOn:hover:not(:disabled) { color: var(--dsw-alias-state-warn-primary); }
      .dmf-check { display: grid; place-items: center; flex: 0 0 18px; color: var(--dsw-alias-label-primary); }
      .dmf-divider { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l1); flex: none; }
      .dmf-status, .dmf-empty { padding: 8px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .dmf-error { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; margin-bottom: 3px; padding: 6px 7px; font-size: 11px; line-height: 16px; color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover-danger); border-radius: var(--dsw-radius-md, 8px); }
      .dmf-errorText { min-width: 0; overflow-wrap: anywhere; }
      .dmf-retry { flex: none; padding: 0; font: inherit; font-weight: 600; color: inherit; background: 0 0; border: none; cursor: pointer; }
      .dmf-effort { flex: none; padding: 8px 8px 10px; }
      .dmf-effortHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0 4px 8px; }
      .dmf-effortTitle { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .dmf-effortValue { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .dmf-effortHint { padding: 2px 4px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .dmf-track { position: relative; height: 32px; margin: 0 12px; touch-action: none; cursor: grab; outline: none; }
      .dmf-track:active { cursor: grabbing; }
      .dmf-track:focus-visible .dmf-thumb { box-shadow: 0 0 0 3px var(--dsw-focus-ring-color, var(--dsw-alias-border-l3)); }
      .dmf-rail { position: absolute; left: 0; right: 0; top: 4px; height: 24px; border-radius: 999px; background: linear-gradient(90deg, rgba(99, 210, 255, .18), rgba(60, 120, 246, .18)); box-shadow: inset 0 1px 2px rgba(8, 30, 80, .18); }
      .dmf-fill { position: absolute; left: 0; top: 4px; height: 24px; overflow: hidden; border-radius: 999px; background: linear-gradient(90deg, #63d2ff 0%, #3a8bff 45%, #2350e0 100%); box-shadow: 0 2px 10px rgba(47, 125, 246, .35); transition: width .18s cubic-bezier(.2, .9, .25, 1); }
      .dmf-fillDragging { transition: none; }
      .dmf-bubbles { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; pointer-events: none; }
      .dmf-bubble { position: absolute; bottom: -6px; border-radius: 50%; background: radial-gradient(circle at 30% 30%, rgba(255, 255, 255, .95), rgba(255, 255, 255, .35) 55%, rgba(255, 255, 255, .08) 75%); opacity: 0; animation: dmf-bubble-rise 2.4s ease-in infinite; }
      @keyframes dmf-bubble-rise { 0% { transform: translate3d(0, 0, 0) scale(.6); opacity: 0; } 12% { opacity: .85; } 55% { opacity: .6; } 100% { transform: translate3d(2px, -32px, 0) scale(1.15); opacity: 0; } }
      .dmf-thumb { position: absolute; top: 7px; box-sizing: border-box; width: 18px; height: 18px; margin-left: -9px; border-radius: 50%; background: var(--dsw-alias-bg-layer-1); border: 2px solid #3a8bff; box-shadow: 0 2px 10px rgba(47, 125, 246, .45); transition: left .18s cubic-bezier(.2, .9, .25, 1); }
      .dmf-thumbDragging { transition: none; }
      .dmf-teamRow { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 32px; padding: 8px 12px 10px; }
      .dmf-teamLabel { font-size: 13px; line-height: 18px; color: var(--dsw-alias-label-primary); }
      .dmf-teamConfirm { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px 10px; }
      .dmf-teamDesc { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
      .dmf-teamWarning { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary); }
      .dmf-teamConfirmTitle { font-size: 13px; font-weight: 600; line-height: 20px; color: var(--dsw-alias-label-primary); }
      .dmf-teamActions { display: flex; justify-content: flex-end; gap: 8px; padding: 4px 0 0; }
      .dmf-btn { padding: 5px 10px; font: inherit; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); border: none; border-radius: 6px; outline: none; cursor: pointer; }
      .dmf-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
      .dmf-btn:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); }
      .dmf-btn:disabled { opacity: .5; cursor: default; }
      .dmf-btnDanger { color: #fff; background: var(--dsw-alias-state-error-primary); }
      .dmf-switch { position: relative; flex: none; box-sizing: border-box; width: 36px; height: 20px; padding: 0; background: var(--dsw-alias-state-idle-primary); border: none; border-radius: 999px; outline: none; cursor: pointer; transition: background .15s ease; }
      .dmf-switch:disabled { opacity: .5; cursor: default; }
      .dmf-switch:focus-visible { box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-brand-primary)); }
      .dmf-switchOn { background: var(--dsw-alias-brand-primary); }
      .dmf-switchThumb { position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0, 0, 0, .25); transition: transform .15s ease; }
      .dmf-switchOn .dmf-switchThumb { transform: translateX(16px); }
      .dmf-toast { flex: none; margin: 6px 8px 2px; padding: 6px 8px; font-size: 12px; line-height: 16px; color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover-danger); border-radius: 8px; overflow-wrap: anywhere; }
      @media (prefers-reduced-motion: reduce) {
        .dmf-fill, .dmf-thumb, .dmf-chevron { transition: none; }
        .dmf-bubble { animation: none; opacity: .4; bottom: 6px; }
        .dmf-switch, .dmf-switchThumb { transition: none; }
        .dmf-spinner { animation: none; }
      }
    `;

    const STYLE_SELECTOR = 'style[data-plugin-css="dsh-model-favorites/client.css"]';

    /* ------------------------------------------------------------------ */
    /* Small helpers                                                      */
    /* ------------------------------------------------------------------ */

    function isRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function textOf(value) {
      return typeof value === 'string' ? value : '';
    }

    function errorMessageOf(error) {
      if (error !== null && typeof error === 'object') {
        const message = textOf(error.message).trim();
        if (message !== '') return message;
        const code = textOf(error.code).trim();
        if (code !== '') return code;
      }
      try {
        return String(error);
      } catch (_error) {
        return 'unknown error';
      }
    }

    function favoriteKey(provider, model) {
      return provider + FAVORITE_KEY_SEPARATOR + model;
    }

    function normalizeFavorites(value) {
      if (!Array.isArray(value)) return NO_FAVORITES.slice();
      const list = [];
      const seen = Object.create(null);
      for (const entry of value) {
        if (!isRecord(entry)) continue;
        const provider = textOf(entry.provider).trim();
        const model = textOf(entry.model).trim();
        if (provider === '' || model === '') continue;
        const key = favoriteKey(provider, model);
        if (seen[key] === true) continue;
        seen[key] = true;
        list.push({ provider, model });
        if (list.length >= FAVORITES_LIMIT) break;
      }
      return list;
    }

    /** Read the wire value `{ favorites, revision }` into local normalized parts. */
    function readFavoritesValue(value) {
      const favorites = normalizeFavorites(value !== null && typeof value === 'object' ? value.favorites : undefined);
      const revision =
        value !== null && typeof value === 'object' && typeof value.revision === 'number' && isFinite(value.revision)
          ? value.revision
          : 0;
      return { favorites, revision };
    }

    /** Same-origin URL for one API method (`get` / `save`). */
    function favoritesApiUrl(kind) {
      const relativePath = kind === 'save' ? FAVORITES_SAVE_PATH : FAVORITES_GET_PATH;
      let base = '';
      try {
        base = typeof document !== 'undefined' && document !== null ? String(document.baseURI ?? '') : '';
      } catch (_error) {
        base = '';
      }
      if (base === '') base = '/';
      if (!base.endsWith('/')) base += '/';
      try {
        return new URL(relativePath, base).toString();
      } catch (_error) {
        return '/' + relativePath;
      }
    }

    /**
     * POST one favorites request and unwrap `{ ok, value }`.
     * Failures throw an Error carrying the Host `code` so callers can report it.
     */
    async function favoritesApiRequest(kind, body) {
      let response;
      try {
        response = await fetch(favoritesApiUrl(kind), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          body: JSON.stringify(body === undefined || body === null ? {} : body),
        });
      } catch (_error) {
        throw Object.assign(new Error('network request failed'), { code: 'network' });
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch (_error) {
        payload = null;
      }
      if (isRecord(payload) && payload.ok === false) {
        const detail = isRecord(payload.error) ? payload.error : {};
        const code = textOf(detail.code).trim() !== '' ? textOf(detail.code).trim() : 'internal';
        const message = textOf(detail.message).trim() !== '' ? textOf(detail.message).trim() : code;
        throw Object.assign(new Error(message), { code });
      }
      if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.value)) {
        throw Object.assign(new Error('unexpected response (HTTP ' + String(response.status) + ')'), {
          code: 'invalid-response',
        });
      }
      return payload.value;
    }

    /** Official provider order: `deepseek-account`, then `deepseek-official`, then catalog order. */
    function orderModelProviders(groups) {
      const rank = (group) => {
        if (group !== null && typeof group === 'object') {
          if (group.id === 'deepseek-account') return 0;
          if (group.id === 'deepseek-official') return 1;
        }
        return 2;
      };
      return groups.slice().sort((left, right) => rank(left) - rank(right));
    }

    function findModelEntry(groups, providerId, modelId) {
      for (const group of groups) {
        if (!isRecord(group) || group.id !== providerId) continue;
        const models = Array.isArray(group.models) ? group.models : NO_MODELS;
        for (const model of models) {
          if (isRecord(model) && model.id === modelId) return { group, model };
        }
      }
      return null;
    }

    /** `reasoning.efforts` of the currently selected model, or the stable empty list. */
    function reasoningOf(groups, selection) {
      if (selection === null || selection === undefined) return null;
      const entry = findModelEntry(groups, selection.provider, selection.model);
      if (entry === null) return null;
      return isRecord(entry.model.reasoning) ? entry.model.reasoning : null;
    }

    function effortsOf(reasoning) {
      if (reasoning !== null && Array.isArray(reasoning.efforts)) return reasoning.efforts;
      return NO_EFFORTS;
    }

    /**
     * Effort inheritance when switching models (ported from reasoning-slider):
     * keep the current effort when the target model offers it, else the target's
     * default effort, else the middle level, else none.
     */
    function inheritedEffort(groups, current, selection) {
      const reasoning = reasoningOf(groups, selection);
      const targetEfforts = effortsOf(reasoning);
      const currentEffort =
        current !== null && current !== undefined && typeof current.reasoningEffort === 'string'
          ? current.reasoningEffort
          : undefined;
      if (currentEffort !== undefined && targetEfforts.some((effort) => isRecord(effort) && effort.id === currentEffort)) {
        return currentEffort;
      }
      if (reasoning !== null && typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort !== '') {
        return reasoning.defaultEffort;
      }
      if (targetEfforts.length > 0) {
        const middle = targetEfforts[Math.floor(targetEfforts.length / 2)];
        if (isRecord(middle) && typeof middle.id === 'string') return middle.id;
      }
      return undefined;
    }

    /** True when the session may use model-selection RPCs (not an addressed subagent). */
    function isSelectableSession(sessions, sessionId) {
      if (sessions === undefined || sessions === null) return true;
      if (typeof sessions.subagentAddress !== 'function') return true;
      try {
        return sessions.subagentAddress(sessionId) === undefined;
      } catch (_error) {
        return false;
      }
    }

    /** Resolve the shared per-session directory; `null` keeps the seat inert. */
    function resolveDirectory(modelDirectories, sessionId) {
      if (modelDirectories === undefined || modelDirectories === null) return null;
      if (typeof modelDirectories.directoryFor !== 'function') return null;
      try {
        const directory = modelDirectories.directoryFor(sessionId);
        if (directory === null || typeof directory !== 'object') return null;
        const store = directory.store;
        if (store === null || typeof store !== 'object') return null;
        if (typeof store.subscribe !== 'function' || typeof store.getSnapshot !== 'function') return null;
        return directory;
      } catch (_error) {
        return null;
      }
    }

    /** Restore focus after a menu close; a microtask keeps the closing click intact. */
    function deferFocus(ref) {
      const focus = () => {
        const element = ref.current;
        if (element === null || element === undefined || typeof element.focus !== 'function') return;
        try {
          element.focus();
        } catch (_error) {
          /* A detached trigger cannot take focus back. */
        }
      };
      if (typeof queueMicrotask === 'function') {
        queueMicrotask(focus);
        return;
      }
      Promise.resolve()
        .then(focus)
        .catch(() => {});
    }

    /* ------------------------------------------------------------------ */
    /* Error boundary                                                     */
    /* ------------------------------------------------------------------ */

    /**
     * The seat must never take the composer down with it: a render failure in
     * this plugin renders nothing and lets the remaining composer UI stand.
     * A Session change starts a clean slate.
     */
    class ModelSeatErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false };
      }

      static getDerivedStateFromError() {
        return { failed: true };
      }

      componentDidCatch(error) {
        try {
          console.error('[dsh-model-favorites] model seat render failed:', error);
        } catch (_error) {
          /* console may be unavailable in restricted pages. */
        }
      }

      componentDidUpdate(previousProps) {
        if (previousProps.sessionId !== this.props.sessionId && this.state.failed === true) {
          this.setState({ failed: false });
        }
      }

      render() {
        return this.state.failed === true ? null : this.props.children;
      }
    }

    /* ------------------------------------------------------------------ */
    /* Locale subscription                                                */
    /* ------------------------------------------------------------------ */

    /**
     * Bridge the locale service to `useSyncExternalStore`: `subscribe` forwards
     * to the runtime's listener set (dictionary registrations bump the revision,
     * so already-rendered outlets refresh) and `getSnapshot` returns the stable
     * active-locale primitive.
     */
    function createLocaleStore(locale) {
      const fallbackStore = {
        subscribe: () => () => {},
        getSnapshot: () => '',
      };
      if (locale === undefined || locale === null) return fallbackStore;
      if (typeof locale.subscribe !== 'function' || typeof locale.getSnapshot !== 'function') return fallbackStore;
      return {
        subscribe: (callback) => {
          try {
            const dispose = locale.subscribe(callback);
            return typeof dispose === 'function' ? dispose : () => {};
          } catch (_error) {
            return () => {};
          }
        },
        getSnapshot: () => {
          try {
            const snapshot = locale.getSnapshot();
            if (snapshot !== null && typeof snapshot === 'object' && typeof snapshot.active === 'string') {
              return snapshot.active;
            }
          } catch (_error) {
            /* Fall through to the neutral tag. */
          }
          return '';
        },
      };
    }

    /* ------------------------------------------------------------------ */
    /* Effort slider                                                      */
    /* ------------------------------------------------------------------ */

    /**
     * Reasoning-effort capsule slider. Dragging previews the position live and
     * commits on release; arrow keys and the mouse wheel step one level and
     * submit immediately. The wheel listener is attached natively so
     * `preventDefault()` is allowed (React's root wheel listener is passive).
     */
    function EffortSlider(props) {
      const efforts = props.efforts;
      const index = props.index;
      const disabled = props.disabled === true;
      const label = props.label;
      const onChange = props.onChange;
      const onSubmit = props.onSubmit;
      const count = efforts.length;
      const trackRef = React.useRef(null);
      const rectRef = React.useRef(null);
      const draggingRef = React.useRef(false);
      const dragStartRef = React.useRef(0);
      const indexRef = React.useRef(index);
      const onChangeRef = React.useRef(onChange);
      const onSubmitRef = React.useRef(onSubmit);
      const onDraggingChangeRef = React.useRef(props.onDraggingChange);
      const [dragging, setDragging] = React.useState(false);
      indexRef.current = index;
      onChangeRef.current = onChange;
      onSubmitRef.current = onSubmit;
      onDraggingChangeRef.current = props.onDraggingChange;

      /** Map a pointer x-coordinate onto the fractional effort axis. */
      const positionOf = React.useCallback(
        (clientX) => {
          const track = trackRef.current;
          if (track === null || count <= 1) return 0;
          // While dragging, reuse the rect measured once on pointer down: a
          // getBoundingClientRect() per pointermove would force a layout read
          // on every frame.
          const rect = rectRef.current !== null ? rectRef.current : track.getBoundingClientRect();
          if (!(rect.width > 0)) return 0;
          const ratio = (clientX - rect.left) / rect.width;
          return Math.max(0, Math.min(count - 1, ratio * (count - 1)));
        },
        [count],
      );

      const handlePointerDown = (event) => {
        if (disabled) return;
        event.preventDefault();
        draggingRef.current = true;
        dragStartRef.current = Math.round(indexRef.current);
        try {
          rectRef.current = trackRef.current !== null ? trackRef.current.getBoundingClientRect() : null;
        } catch (_error) {
          rectRef.current = null;
        }
        setDragging(true);
        if (typeof onDraggingChangeRef.current === 'function') onDraggingChangeRef.current(true);
        try {
          if (typeof event.currentTarget.setPointerCapture === 'function') {
            event.currentTarget.setPointerCapture(event.pointerId);
          }
        } catch (_error) {
          /* Pointer capture is optional. */
        }
        onChange(positionOf(event.clientX));
      };

      const handlePointerMove = (event) => {
        if (!draggingRef.current) return;
        onChange(positionOf(event.clientX));
      };

      const handlePointerUp = (event) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        rectRef.current = null;
        setDragging(false);
        const next = Math.max(0, Math.min(count - 1, Math.round(positionOf(event.clientX))));
        onChange(next);
        if (typeof onDraggingChangeRef.current === 'function') onDraggingChangeRef.current(false);
        onSubmit(next);
      };

      // A cancelled pointer drops the preview without committing a level.
      const handlePointerCancel = () => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        rectRef.current = null;
        setDragging(false);
        if (typeof onDraggingChangeRef.current === 'function') onDraggingChangeRef.current(false);
        onChange(dragStartRef.current);
      };

      const handleKeyDown = (event) => {
        if (disabled) return;
        const direction =
          event.key === 'ArrowRight' || event.key === 'ArrowUp'
            ? 1
            : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
              ? -1
              : 0;
        if (direction === 0) return;
        event.preventDefault();
        const next = Math.max(0, Math.min(count - 1, Math.round(indexRef.current) + direction));
        onChange(next);
        onSubmit(next);
      };

      React.useEffect(() => {
        const track = trackRef.current;
        if (track === null || disabled || count <= 1) return undefined;
        const onWheel = (event) => {
          if (event.deltaY === 0) return;
          event.preventDefault();
          const next = Math.max(0, Math.min(count - 1, Math.round(indexRef.current) + (event.deltaY < 0 ? 1 : -1)));
          onChangeRef.current(next);
          onSubmitRef.current(next);
        };
        track.addEventListener('wheel', onWheel, { passive: false });
        return () => {
          track.removeEventListener('wheel', onWheel);
        };
      }, [disabled, count]);

      const shownIndex = Math.max(0, Math.min(count - 1, Math.round(index)));
      const fraction = count <= 1 ? 0 : Math.max(0, Math.min(1, index / (count - 1)));
      const leftPercent = fraction * 100;
      const valueText = isRecord(efforts[shownIndex]) ? textOf(efforts[shownIndex].name) : '';

      return h(
        'div',
        {
          ref: trackRef,
          className: 'dmf-track',
          role: 'slider',
          'aria-label': label,
          'aria-orientation': 'horizontal',
          'aria-valuemin': 0,
          'aria-valuemax': count - 1,
          'aria-valuenow': shownIndex,
          'aria-valuetext': valueText,
          tabIndex: disabled ? -1 : 0,
          onPointerDown: handlePointerDown,
          onPointerMove: handlePointerMove,
          onPointerUp: handlePointerUp,
          onPointerCancel: handlePointerCancel,
          onKeyDown: handleKeyDown,
        },
        h('div', { className: 'dmf-rail', 'aria-hidden': 'true' }),
        h(
          'div',
          {
            className: 'dmf-fill' + (dragging ? ' dmf-fillDragging' : ''),
            style: { width: leftPercent + '%' },
            'aria-hidden': 'true',
          },
          h(
            'div',
            { className: 'dmf-bubbles' },
            SLIDER_BUBBLES.map((bubble, bubbleIndex) =>
              h('span', {
                key: 'bubble:' + bubbleIndex,
                className: 'dmf-bubble',
                style: {
                  left: bubble.left,
                  width: bubble.size + 'px',
                  height: bubble.size + 'px',
                  animationDelay: bubble.delay,
                  animationDuration: bubble.duration,
                },
              }),
            ),
          ),
        ),
        h('div', {
          className: 'dmf-thumb' + (dragging ? ' dmf-thumbDragging' : ''),
          style: { left: leftPercent + '%' },
          'aria-hidden': 'true',
        }),
      );
    }

    /**
     * The effort footer owns the live drag preview. Keeping the preview state
     * here means pointer moves re-render only the small footer subtree (head
     * label + slider) instead of the whole selector menu and all model rows.
     * The committed level still comes from the parent.
     */
    function EffortControl(props) {
      const efforts = Array.isArray(props.efforts) ? props.efforts : [];
      const committedIndex = typeof props.committedIndex === 'number' ? props.committedIndex : 0;
      const effectiveEffort = props.effectiveEffort;
      const disabled = props.disabled === true;
      const pending = props.pending === true;
      const t = props.t;
      const label = props.label !== undefined ? props.label : t('effort');
      const onCommit = props.onCommit;
      const draggingRef = React.useRef(false);
      const [position, setPosition] = React.useState(committedIndex);
      const onDraggingChange = React.useCallback((value) => {
        draggingRef.current = value === true;
      }, []);
      React.useEffect(() => {
        if (draggingRef.current) return;
        if (disabled) return;
        if (pending) return;
        setPosition(committedIndex);
      }, [committedIndex, efforts, disabled, pending]);

      const clampedShown =
        efforts.length === 0 ? 0 : Math.max(0, Math.min(efforts.length - 1, Math.round(position)));
      const shownEffort =
        efforts.length > 0 && isRecord(efforts[clampedShown]) ? textOf(efforts[clampedShown].name) : '';
      const headValue = shownEffort !== '' ? shownEffort : effectiveEffort !== undefined ? String(effectiveEffort) : '';
      let sliderContent;
      if (efforts.length === 0) {
        sliderContent = h('div', { className: 'dmf-effortHint' }, t('noEffort'));
      } else if (efforts.length === 1) {
        const only = isRecord(efforts[0]) ? textOf(efforts[0].name) : '';
        sliderContent = h('div', { className: 'dmf-effortHint' }, t('singleEffort', { name: only }));
      } else {
        sliderContent = h(EffortSlider, {
          efforts,
          index: position,
          disabled,
          label,
          onChange: (next) => setPosition(next),
          onSubmit: (next) => {
            const effort = efforts[Math.round(next)];
            if (isRecord(effort) && typeof effort.id === 'string' && typeof onCommit === 'function') {
              onCommit(effort.id);
            }
          },
          onDraggingChange,
        });
      }
      return h(
        'div',
        { className: 'dmf-effort' },
        h(
          'div',
          { className: 'dmf-effortHead' },
          h('span', { className: 'dmf-effortTitle' }, label),
          h('span', { className: 'dmf-effortValue' }, headValue),
        ),
        sliderContent,
      );
    }

    /* ------------------------------------------------------------------ */
    /* Seat wrapper                                                       */
    /* ------------------------------------------------------------------ */

    /**
     * Resolve the seat's data face and keep addressed subagents / unavailable
     * directories silent (no menu, no API traffic, no broken composer).
     */
    function ModelSeat(props) {
      const services = props.services;
      const sessionId = props.sessionId;
      const locale = services.locale;
      const localeStore = React.useMemo(() => createLocaleStore(locale), [locale]);
      const localeTag = React.useSyncExternalStore(
        localeStore.subscribe,
        localeStore.getSnapshot,
        localeStore.getSnapshot,
      );
      const available = React.useMemo(
        () => isSelectableSession(services.sessions, sessionId),
        [services.sessions, sessionId],
      );
      const directory = React.useMemo(
        () => resolveDirectory(services.modelDirectories, sessionId),
        [services.modelDirectories, sessionId],
      );
      if (!available || directory === null) return null;
      return h(ModelSelector, {
        services,
        sessionId,
        locked: props.locked === true,
        directory,
        localeTag,
        controlled: typeof props.onSelect === 'function',
        selection: props.selection,
        onSelect: typeof props.onSelect === 'function' ? props.onSelect : undefined,
      });
    }

    /* ------------------------------------------------------------------ */
    /* Selector                                                           */
    /* ------------------------------------------------------------------ */

    /**
     * The composer model seat: trigger pill, portalled menu with pinned
     * favorites, provider-grouped models and the effort slider.
     */
    function ModelSelector(props) {
      const services = props.services;
      const sessionId = props.sessionId;
      const ctx = services.ctx;
      const t = services.t;
      const locked = props.locked === true;
      const controlled = props.controlled === true || typeof props.onSelect === 'function';
      const directory = props.directory;
      const localeTag = props.localeTag;

      /* --- shared directory subscription ---------------------------- */
      const subscribeStore = React.useCallback(
        (callback) => directory.store.subscribe(callback),
        [directory],
      );
      const readStore = React.useCallback(() => directory.store.getSnapshot(), [directory]);
      const state = React.useSyncExternalStore(subscribeStore, readStore, readStore);

      /* --- local UI state ------------------------------------------- */
      const [open, setOpen] = React.useState(false);
      const [position, setPosition] = React.useState(null);
      const [favorites, setFavorites] = React.useState(createInitialFavoritesState);
      const [favoritesToken, setFavoritesToken] = React.useState(0);
      const [teamPending, setTeamPending] = React.useState(false);
      const [teamConfirm, setTeamConfirm] = React.useState(false);
      const [toast, setToast] = React.useState(null);
      const [teamRemote, setTeamRemote] = React.useState(() => {
        const holder = services.teamRemote;
        return holder !== undefined && holder !== null && holder.current !== undefined ? holder.current : null;
      });
      const menuId = React.useId();

      /* --- shared sessions-list subscription ------------------------ */
      const sessionsService = services.sessions;
      const sessionsList =
        sessionsService !== undefined &&
        sessionsService !== null &&
        sessionsService.list !== undefined &&
        sessionsService.list !== null &&
        typeof sessionsService.list.subscribe === 'function' &&
        typeof sessionsService.list.getSnapshot === 'function'
          ? sessionsService.list
          : null;
      const subscribeSessionsList = React.useCallback(
        (callback) => {
          if (sessionsList === null) return () => {};
          try {
            const dispose = sessionsList.subscribe(callback);
            return typeof dispose === 'function' ? dispose : () => {};
          } catch (_error) {
            return () => {};
          }
        },
        [sessionsList],
      );
      const readSessionsList = React.useCallback(() => {
        if (sessionsList === null) return null;
        try {
          return sessionsList.getSnapshot();
        } catch (_error) {
          return null;
        }
      }, [sessionsList]);
      const sessionsListState = React.useSyncExternalStore(
        subscribeSessionsList,
        readSessionsList,
        readSessionsList,
      );

      /* --- agent-team availability from Session projections --------- */
      const sessionProjection =
        sessionsListState !== null &&
        sessionsListState !== undefined &&
        sessionsListState.projectionsBySession !== undefined &&
        sessionsListState.projectionsBySession !== null
          ? sessionsListState.projectionsBySession[sessionId]
          : undefined;
      const projectionValues =
        sessionProjection !== undefined &&
        sessionProjection !== null &&
        isRecord(sessionProjection.values)
          ? sessionProjection.values
          : null;
      const teamProjection = projectionValues !== null ? projectionValues.agentTeam : undefined;
      const teamProjectionPresent =
        teamProjection !== undefined && teamProjection !== null && typeof teamProjection === 'object';
      const teamEnabled = isRecord(teamProjection) && teamProjection.enabled === true;
      const modelSelectionProjection = projectionValues !== null ? projectionValues.modelSelection : undefined;
      const modelSelectionReady =
        modelSelectionProjection !== undefined && modelSelectionProjection !== null;
      const hasLastUsed =
        isRecord(modelSelectionProjection) &&
        modelSelectionProjection.lastUsed !== undefined &&
        modelSelectionProjection.lastUsed !== null;
      const listedSubagent =
        sessionsListState !== null &&
        sessionsListState !== undefined &&
        sessionsListState.byId !== undefined &&
        sessionsListState.byId !== null &&
        sessionsListState.byId[sessionId] !== undefined &&
        sessionsListState.byId[sessionId] !== null &&
        sessionsListState.byId[sessionId].origin === 'subagent';
      const agentTeamsRemote = teamRemote;
      const teamAvailable = teamProjectionPresent && !listedSubagent && agentTeamsRemote !== null;

      React.useEffect(() => {
        const holder = services.teamRemote;
        if (holder === undefined || holder === null || typeof holder.listeners?.add !== 'function') return;
        const update = () => {
          const next = holder.current !== undefined ? holder.current : null;
          setTeamRemote((previous) => (previous === next ? previous : next));
        };
        update();
        holder.listeners.add(update);
        return () => {
          holder.listeners.delete(update);
        };
      }, [services.teamRemote]);

      /* --- refs ------------------------------------------------------ */
      const rootRef = React.useRef(null);
      const triggerRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const mountedRef = React.useRef(true);
      const favoritesRef = React.useRef(favorites);
      const lastSavedRef = React.useRef(NO_FAVORITES);
      const revisionRef = React.useRef(0);
      const saveChainRef = React.useRef(Promise.resolve());
      const saveFailureTokenRef = React.useRef(0);

      /* --- directory verbs ------------------------------------------ */
      const loadModels = React.useCallback(() => {
        if (typeof directory.load !== 'function') return;
        try {
          directory.load().catch(() => {});
        } catch (_error) {
          /* A disposed directory must not break the trigger. */
        }
      }, [directory]);

      const selectModel = React.useCallback(
        (selection) => {
          if (typeof directory.select !== 'function') return;
          try {
            directory.select(selection).catch(() => {});
          } catch (_error) {
            /* Selection failures surface through the directory store. */
          }
        },
        [directory],
      );

      const reloadFavorites = React.useCallback(() => {
        setFavoritesToken((token) => token + 1);
      }, []);

      /* --- lifecycle ------------------------------------------------- */
      React.useEffect(() => {
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
        };
      }, []);

      // GET the persisted favorites once per mount and on every explicit retry.
      React.useEffect(() => {
        let alive = true;
        const pending = Object.assign({}, favoritesRef.current, { status: 'loading', error: null, reason: null });
        favoritesRef.current = pending;
        setFavorites(pending);
        favoritesApiRequest('get', {})
          .then((value) => {
            if (!alive || mountedRef.current !== true) return;
            const read = readFavoritesValue(value);
            lastSavedRef.current = read.favorites;
            revisionRef.current = read.revision;
            const next = {
              status: 'ready',
              list: read.favorites,
              revision: read.revision,
              error: null,
              reason: null,
            };
            favoritesRef.current = next;
            setFavorites(next);
          })
          .catch((error) => {
            if (!alive || mountedRef.current !== true) return;
            const next = Object.assign({}, favoritesRef.current, {
              status: 'error',
              error: errorMessageOf(error),
              reason: 'load',
            });
            favoritesRef.current = next;
            setFavorites(next);
          });
        return () => {
          alive = false;
        };
      }, [favoritesToken]);

      // Mount: ensure the catalog is loaded (the menu also refreshes lazily).
      React.useEffect(() => {
        loadModels();
      }, [loadModels]);

      // Connection reset: drop stale selection results, reload catalog + favorites.
      React.useEffect(() => {
        if (ctx === undefined || ctx === null || typeof ctx.on !== 'function') return undefined;
        let dispose;
        try {
          dispose = ctx.on('connection/reset', () => {
            try {
              if (typeof directory.resetConnected === 'function') directory.resetConnected();
            } catch (_error) {
              /* Ignore a disposed directory. */
            }
            loadModels();
            reloadFavorites();
          });
        } catch (_error) {
          dispose = undefined;
        }
        return () => {
          if (typeof dispose !== 'function') return;
          try {
            dispose();
          } catch (_error) {
            /* Ignore a disposed listener. */
          }
        };
      }, [ctx, directory, loadModels, reloadFavorites]);

      // A locked composer must not keep a menu floating over the page.
      React.useEffect(() => {
        if (locked) setOpen(false);
      }, [locked]);

      /* --- derived directory data ----------------------------------- */
      const groups = Array.isArray(state.groups) ? state.groups : NO_GROUPS;
      const status = typeof state.status === 'string' ? state.status : 'idle';
      const stateError = typeof state.error === 'string' && state.error !== '' ? state.error : null;
      const storedCurrent = state.current !== null && state.current !== undefined ? state.current : null;
      // Controlled mode (plan-detail's draft): a non-null selection overrides
      // the committed directory value for display. Null means "follow current"
      // so an explicit draft stays optional until the user picks something.
      const controlledSelection =
        controlled &&
        isRecord(props.selection) &&
        typeof props.selection.provider === 'string' &&
        typeof props.selection.model === 'string'
          ? props.selection
          : null;
      const current = controlled && controlledSelection !== null ? controlledSelection : storedCurrent;
      const pendingSelection = isRecord(state.pending) ? state.pending : null;
      // An effort-only selection (same provider/model as the committed one)
      // must not dim every row or spin the trigger: the menu stays live and
      // rapid effort changes simply supersede each other (latest-wins in the
      // shared directory). Only a pending model switch counts as full busy.
      const effortSelecting =
        !controlled &&
        status === 'selecting' &&
        current !== null &&
        pendingSelection !== null &&
        pendingSelection.provider === current.provider &&
        pendingSelection.model === current.model;
      const busy = !controlled && status === 'selecting' && !effortSelecting;

      const orderedGroups = React.useMemo(() => orderModelProviders(groups), [groups]);
      const currentEntry = React.useMemo(
        () => (current === null ? null : findModelEntry(groups, current.provider, current.model)),
        [groups, current],
      );
      const reasoning = currentEntry !== null && isRecord(currentEntry.model.reasoning) ? currentEntry.model.reasoning : null;
      const efforts = effortsOf(reasoning);
      const effectiveEffort =
        current !== null && typeof current.reasoningEffort === 'string'
          ? current.reasoningEffort
          : reasoning !== null && typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort !== ''
            ? reasoning.defaultEffort
            : undefined;
      const resolvedEffortIndex = React.useMemo(() => {
        if (efforts.length === 0) return 0;
        if (effectiveEffort !== undefined) {
          const found = efforts.findIndex((effort) => isRecord(effort) && effort.id === effectiveEffort);
          if (found >= 0) return found;
        }
        return Math.floor(efforts.length / 2);
      }, [efforts, effectiveEffort]);

      /* --- clone-safe trigger label --------------------------------- */
      const modelLabel = currentEntry !== null ? textOf(currentEntry.model.name) || textOf(currentEntry.model.id) : t('selectModel');
      let effortLabel;
      if (reasoning !== null) {
        if (effectiveEffort !== undefined) {
          const level = efforts.find((effort) => isRecord(effort) && effort.id === effectiveEffort);
          effortLabel = level !== undefined ? textOf(level.name) || String(effectiveEffort) : String(effectiveEffort);
        } else if (efforts.length > 0) {
          const middle = efforts[Math.floor(efforts.length / 2)];
          effortLabel = isRecord(middle) ? textOf(middle.name) || String(middle.id) : undefined;
        }
      }
      const triggerLabel = effortLabel === undefined ? modelLabel : modelLabel + ' · ' + effortLabel;

      /* --- favorites projections ------------------------------------ */
      const favoriteList = Array.isArray(favorites.list) ? favorites.list : NO_FAVORITES;
      const favoritesReady = favorites.status === 'ready';
      const favoriteKeys = React.useMemo(() => {
        const keys = new Set();
        for (const item of favoriteList) {
          if (!isRecord(item)) continue;
          keys.add(favoriteKey(textOf(item.provider), textOf(item.model)));
        }
        return keys;
      }, [favoriteList]);
      const favoriteRows = React.useMemo(() => {
        const rows = [];
        const seen = new Set();
        for (const item of favoriteList) {
          if (!isRecord(item)) continue;
          const provider = textOf(item.provider);
          const modelId = textOf(item.model);
          const key = favoriteKey(provider, modelId);
          if (seen.has(key)) continue;
          seen.add(key);
          const entry = findModelEntry(groups, provider, modelId);
          if (entry === null) continue;
          rows.push({ key, group: entry.group, model: entry.model });
        }
        return rows;
      }, [favoriteList, groups]);

      /* --- menu geometry -------------------------------------------- */
      const updateMenuPosition = React.useCallback(() => {
        if (typeof window === 'undefined' || window === null) return;
        const trigger = triggerRef.current;
        if (trigger === null || typeof trigger.getBoundingClientRect !== 'function') return;
        const viewportWidth = window.innerWidth || 0;
        const viewportHeight = window.innerHeight || 0;
        if (!(viewportWidth > 0) || !(viewportHeight > 0)) return;
        const rect = trigger.getBoundingClientRect();
        const panel = panelRef.current;
        let panelWidth = panel !== null ? panel.offsetWidth : 0;
        let panelHeight = panel !== null ? panel.offsetHeight : 0;
        if (!(panelWidth > 0)) panelWidth = Math.min(MENU_WIDTH, Math.max(0, viewportWidth - 32));
        if (!(panelHeight > 0)) panelHeight = Math.min(MENU_HEIGHT, Math.max(0, viewportHeight - 96));
        // Align the panel's right edge with the trigger's, then clamp into view.
        let right = viewportWidth - rect.right;
        right = Math.max(VIEWPORT_MARGIN, Math.min(right, viewportWidth - VIEWPORT_MARGIN - panelWidth));
        // Prefer opening above the trigger, clamped so both edges stay visible.
        let bottom = viewportHeight - rect.top + MENU_GAP;
        bottom = Math.max(VIEWPORT_MARGIN, Math.min(bottom, viewportHeight - VIEWPORT_MARGIN - panelHeight));
        setPosition({ right, bottom });
      }, []);

      const close = React.useCallback((restoreFocus) => {
        setOpen(false);
        setPosition(null);
        setTeamConfirm(false);
        setToast(null);
        if (restoreFocus === true) deferFocus(triggerRef);
      }, []);

      // A confirmation that is no longer applicable (subagent, unloaded projection) is dropped.
      React.useEffect(() => {
        if (!teamAvailable && teamConfirm) setTeamConfirm(false);
      }, [teamAvailable, teamConfirm]);

      // Document-level close paths while the menu is open.
      React.useEffect(() => {
        if (!open) return undefined;
        if (typeof document === 'undefined' || document === null) return undefined;
        const onMouseDown = (event) => {
          const target = event.target;
          const root = rootRef.current;
          const panel = panelRef.current;
          if (root !== null && target !== null && target !== undefined && root.contains(target)) return;
          if (panel !== null && target !== null && target !== undefined && panel.contains(target)) return;
          // Every close path returns focus to the trigger, as the spec requires.
          close(true);
        };
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          if (event.isComposing === true) return;
          event.preventDefault();
          close(true);
        };
        document.addEventListener('mousedown', onMouseDown);
        document.addEventListener('keydown', onKeyDown);
        return () => {
          document.removeEventListener('mousedown', onMouseDown);
          document.removeEventListener('keydown', onKeyDown);
        };
      }, [open, close]);

      // Measure + reposition after layout, then again whenever the panel resizes.
      React.useLayoutEffect(() => {
        if (!open) return undefined;
        updateMenuPosition();
        if (typeof ResizeObserver === 'undefined' || panelRef.current === null) return undefined;
        let observer = null;
        try {
          observer = new ResizeObserver(() => updateMenuPosition());
          observer.observe(panelRef.current);
        } catch (_error) {
          return undefined;
        }
        return () => {
          try {
            if (observer !== null) observer.disconnect();
          } catch (_error) {
            /* Ignore a disconnected observer. */
          }
        };
      }, [open, updateMenuPosition]);

      // Viewport changes keep a fixed panel glued to its trigger.
      React.useEffect(() => {
        if (!open) return undefined;
        if (typeof window === 'undefined' || window === null) return undefined;
        const onViewportChange = () => updateMenuPosition();
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('scroll', onViewportChange, true);
        const visualViewport = window.visualViewport;
        if (visualViewport !== undefined && visualViewport !== null && typeof visualViewport.addEventListener === 'function') {
          visualViewport.addEventListener('resize', onViewportChange);
          visualViewport.addEventListener('scroll', onViewportChange);
        }
        return () => {
          window.removeEventListener('resize', onViewportChange);
          window.removeEventListener('scroll', onViewportChange, true);
          if (visualViewport !== undefined && visualViewport !== null && typeof visualViewport.removeEventListener === 'function') {
            visualViewport.removeEventListener('resize', onViewportChange);
            visualViewport.removeEventListener('scroll', onViewportChange);
          }
        };
      }, [open, updateMenuPosition]);

      // Bring the selected row into view the first time the menu opens.
      React.useLayoutEffect(() => {
        if (!open) return;
        const panel = panelRef.current;
        if (panel === null || typeof panel.querySelector !== 'function') return;
        let selectedRow = null;
        try {
          selectedRow = panel.querySelector('[role="menuitemradio"][aria-checked="true"]');
        } catch (_error) {
          selectedRow = null;
        }
        if (selectedRow !== null && typeof selectedRow.scrollIntoView === 'function') {
          try {
            selectedRow.scrollIntoView({ block: 'nearest' });
          } catch (_error) {
            /* Older engines may not accept the options object. */
          }
        }
      }, [open]);

      /* --- actions -------------------------------------------------- */
      const commitSelection = (selection) => {
        if (controlled) {
          if (typeof props.onSelect !== 'function') return;
          try {
            props.onSelect(selection);
          } catch (_error) {
            console.error('[dsh-model-favorites] controlled selector callback failed:', _error);
          }
          return;
        }
        selectModel(selection);
      };

      const chooseModel = (providerId, modelId) => {
        if (busy) return;
        if (current !== null && current.provider === providerId && current.model === modelId) {
          close(true);
          return;
        }
        const selection = { provider: providerId, model: modelId };
        const effort = inheritedEffort(groups, current, selection);
        if (effort !== undefined) selection.reasoningEffort = effort;
        commitSelection(selection);
        // Close immediately; the directory shows pending state on its own.
        close(true);
      };

      const chooseEffort = (effortId) => {
        if (locked) return;
        if (current === null) return;
        if (typeof effortId !== 'string' || effortId === '') return;
        if (effectiveEffort !== undefined && effortId === effectiveEffort) return;
        commitSelection({ provider: current.provider, model: current.model, reasoningEffort: effortId });
      };

      /**
       * Toggle one favorite: optimistic local update first, then serialize the
       * save behind every earlier save. A failed save rolls the list back to the
       * last successfully persisted content; queued saves after the failure are
       * skipped so a stale snapshot cannot resurrect the failed mutation.
       */
      const toggleFavorite = (providerId, modelId) => {
        const currentFavorites = favoritesRef.current;
        if (currentFavorites.status !== 'ready') return;
        if (busy) return;
        const key = favoriteKey(providerId, modelId);
        const existed = currentFavorites.list.some(
          (item) => isRecord(item) && favoriteKey(textOf(item.provider), textOf(item.model)) === key,
        );
        const nextList = existed
          ? currentFavorites.list.filter(
              (item) => !(isRecord(item) && favoriteKey(textOf(item.provider), textOf(item.model)) === key),
            )
          : currentFavorites.list.concat([{ provider: providerId, model: modelId }]);
        const optimistic = { status: 'ready', list: nextList, revision: currentFavorites.revision, error: null, reason: null };
        favoritesRef.current = optimistic;
        setFavorites(optimistic);
        const token = saveFailureTokenRef.current;
        const wireFavorites = nextList.map((item) => ({ provider: item.provider, model: item.model }));
        saveChainRef.current = saveChainRef.current
          .then(() => {
            if (token !== saveFailureTokenRef.current) return null;
            return favoritesApiRequest('save', { favorites: wireFavorites });
          })
          .then((value) => {
            if (value === null || value === undefined) return;
            const read = readFavoritesValue(value);
            lastSavedRef.current = read.favorites;
            revisionRef.current = read.revision;
            if (mountedRef.current !== true) return;
            const live = favoritesRef.current;
            const next = { status: 'ready', list: live.list, revision: read.revision, error: null, reason: null };
            favoritesRef.current = next;
            setFavorites(next);
          })
          .catch((error) => {
            if (mountedRef.current !== true) return;
            if (token !== saveFailureTokenRef.current) return;
            saveFailureTokenRef.current += 1;
            const next = {
              status: 'error',
              list: lastSavedRef.current,
              revision: revisionRef.current,
              error: errorMessageOf(error),
              reason: 'save',
            };
            favoritesRef.current = next;
            setFavorites(next);
          });
      };

      /* --- open / close --------------------------------------------- */
      const applyTeamMode = (enabled) => {
        if (teamPending || busy) return;
        const target = teamRemote;
        if (target === null) return;
        setTeamPending(true);
        setTeamConfirm(false);
        setToast(null);
        let request;
        try {
          request = target.setEnabled(sessionId, enabled);
        } catch (error) {
          request = Promise.reject(error);
        }
        Promise.resolve(request)
          .then(
            (response) => {
              if (mountedRef.current !== true) return;
              if (response !== undefined && response !== null && response.ok === true) return;
              const detail =
                response !== undefined &&
                response !== null &&
                isRecord(response.error) &&
                typeof response.error.message === 'string'
                  ? response.error.message
                  : 'unknown error';
              setToast(t('teamFailed', { message: detail }));
            },
            (error) => {
              if (mountedRef.current !== true) return;
              setToast(t('teamFailed', { message: errorMessageOf(error) }));
            },
          )
          .finally(() => {
            if (mountedRef.current === true) setTeamPending(false);
          });
      };

      const requestTeamToggle = (enabled) => {
        if (teamPending || busy) return;
        if (!enabled && hasLastUsed) {
          setTeamConfirm(true);
          return;
        }
        applyTeamMode(enabled);
      };

      const handleTriggerClick = () => {
        if (locked || busy) return;
        if (open) {
          close(true);
          return;
        }
        if (status === 'idle') loadModels();
        setToast(null);
        setOpen(true);
      };

      /* --- render helpers ------------------------------------------- */
      const renderStarButton = (providerId, modelId, isFavorite, disabled) =>
        h(
          'button',
          {
            type: 'button',
            className: 'dmf-star' + (isFavorite ? ' dmf-starOn' : ''),
            'aria-pressed': isFavorite,
            'aria-label': isFavorite ? t('favoriteRemove') : t('favoriteAdd'),
            title: isFavorite ? t('favoriteRemove') : t('favoriteAdd'),
            disabled: disabled === true,
            onClick: (event) => {
              event.preventDefault();
              event.stopPropagation();
              if (disabled === true) return;
              toggleFavorite(providerId, modelId);
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
            },
          },
          isFavorite ? starFilledIcon : starOutlineIcon,
        );

      const renderRowCopy = (model, metaText) =>
        h(
          'span',
          { className: 'dmf-rowCopy' },
          h('span', { className: 'dmf-rowName' }, textOf(model.name) || textOf(model.id)),
          typeof metaText === 'string' && metaText !== '' ? h('span', { className: 'dmf-rowMeta' }, metaText) : null,
        );

      const renderCheck = (selected) =>
        h('span', { className: 'dmf-check', 'aria-hidden': 'true' }, selected ? checkIcon : null);

      const handleRowKeyDown = (event, activate) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
        event.preventDefault();
        activate();
      };

      const starDisabled = busy || !favoritesReady;

      const renderFavoriteRow = (entry) => {
        const selected = current !== null && current.provider === entry.group.id && current.model === entry.model.id;
        return h(
          'div',
          {
            key: 'favorite:' + entry.key,
            className: 'dmf-row dmf-favoriteRow' + (busy ? ' dmf-rowDisabled' : ''),
            role: 'menuitemradio',
            'aria-checked': selected,
            'aria-disabled': busy ? true : undefined,
            tabIndex: busy ? -1 : 0,
            title: textOf(entry.model.name),
            onClick: () => {
              if (!busy) chooseModel(entry.group.id, entry.model.id);
            },
            onKeyDown: (event) => {
              handleRowKeyDown(event, () => {
                if (!busy) chooseModel(entry.group.id, entry.model.id);
              });
            },
          },
          renderStarButton(entry.group.id, entry.model.id, true, starDisabled),
          renderRowCopy(entry.model, textOf(entry.group.name) || textOf(entry.group.id)),
          renderCheck(selected),
        );
      };

      const renderGroupRow = (group, model) => {
        const selected = current !== null && current.provider === group.id && current.model === model.id;
        const isFavorite = favoriteKeys.has(favoriteKey(group.id, model.id));
        return h(
          'div',
          {
            key: 'option:' + group.id + ':' + model.id,
            className: 'dmf-row' + (busy ? ' dmf-rowDisabled' : ''),
            role: 'menuitemradio',
            'aria-checked': selected,
            'aria-disabled': busy ? true : undefined,
            tabIndex: busy ? -1 : 0,
            title: textOf(model.name),
            onClick: () => {
              if (!busy) chooseModel(group.id, model.id);
            },
            onKeyDown: (event) => {
              handleRowKeyDown(event, () => {
                if (!busy) chooseModel(group.id, model.id);
              });
            },
          },
          renderStarButton(group.id, model.id, isFavorite, starDisabled),
          renderRowCopy(model, textOf(model.description)),
          renderCheck(selected),
        );
      };

      const renderErrorRow = (key, label, detail, onRetry) =>
        h(
          'div',
          { key, className: 'dmf-error', role: 'alert' },
          h('span', { className: 'dmf-errorText', title: detail }, label),
          h(
            'button',
            {
              type: 'button',
              className: 'dmf-retry',
              onClick: (event) => {
                event.preventDefault();
                event.stopPropagation();
                onRetry();
              },
            },
            t('retry'),
          ),
        );

      /* --- menu content --------------------------------------------- */
      const showLoading = status === 'loading' || status === 'idle';
      const scrollChildren = [];
      if (showLoading) {
        scrollChildren.push(
          h('div', { key: 'status', className: 'dmf-status', role: 'status' }, t('loading')),
        );
      }
      if (stateError !== null) {
        scrollChildren.push(renderErrorRow('models-error', t('error'), stateError, loadModels));
      }
      if (favoriteRows.length > 0) {
        scrollChildren.push(
          h('div', { key: 'favorites-title', className: 'dmf-sectionTitle' }, t('favoritesSection')),
        );
        for (const entry of favoriteRows) scrollChildren.push(renderFavoriteRow(entry));
        scrollChildren.push(h('div', { key: 'favorites-divider', className: 'dmf-divider' }));
      }
      orderedGroups.forEach((group, groupIndex) => {
        const groupTitleId = menuId + '-group-' + String(groupIndex);
        const models = Array.isArray(group.models) ? group.models : NO_MODELS;
        scrollChildren.push(
          h(
            'div',
            {
              key: 'group:' + textOf(group.id),
              className: 'dmf-group',
              role: 'group',
              'aria-labelledby': groupTitleId,
            },
            h('div', { className: 'dmf-sectionTitle', id: groupTitleId }, textOf(group.name) || textOf(group.id)),
            models.map((model) => renderGroupRow(group, model)),
          ),
        );
      });
      if (status === 'ready' && orderedGroups.length === 0 && stateError === null) {
        scrollChildren.push(
          h('div', { key: 'empty', className: 'dmf-empty', role: 'status' }, t('emptyModels')),
        );
      }
      if (favorites.status === 'error') {
        scrollChildren.push(
          renderErrorRow(
            'favorites-error',
            favorites.reason === 'save' ? t('saveFailed') : t('loadFailed'),
            textOf(favorites.error) || 'favorites API failed',
            reloadFavorites,
          ),
        );
      }

      /* --- effort footer -------------------------------------------- */
      let effortFooter = null;
      if (reasoning !== null) {
        effortFooter = h(
          React.Fragment,
          null,
          h('div', { className: 'dmf-divider' }),
          h(EffortControl, {
            efforts,
            committedIndex: resolvedEffortIndex,
            effectiveEffort,
            disabled: locked,
            pending: effortSelecting,
            label: t('effort'),
            t,
            onCommit: (effortId) => chooseEffort(effortId),
          }),
        );
      }

      /* --- agent-team switch (inline, not in a submenu) --------------- */
      const teamSection = teamAvailable
        ? h(
            React.Fragment,
            null,
            h('div', { className: 'dmf-divider' }),
            teamConfirm
              ? h(
                  'div',
                  { className: 'dmf-teamConfirm' },
                  h('div', { className: 'dmf-teamConfirmTitle' }, t('confirmTitle')),
                  h('p', { className: 'dmf-teamDesc' }, t('confirmDescription')),
                  h('p', { className: 'dmf-teamWarning' }, t('confirmWarning')),
                  h(
                    'div',
                    { className: 'dmf-teamActions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dmf-btn',
                        autoFocus: true,
                        disabled: teamPending,
                        onClick: () => setTeamConfirm(false),
                      },
                      t('confirmCancel'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'dmf-btn dmf-btnDanger',
                        disabled: teamPending,
                        onClick: () => applyTeamMode(false),
                      },
                      t('confirmConfirm'),
                    ),
                  ),
                )
              : h(
                  React.Fragment,
                  null,
                  h(
                    'div',
                    { className: 'dmf-teamRow' },
                    h('span', { className: 'dmf-teamLabel', title: t('teamDescription') }, t('teamSwitch')),
                    h(
                      'button',
                      {
                        type: 'button',
                        role: 'switch',
                        className: 'dmf-switch' + (teamEnabled ? ' dmf-switchOn' : ''),
                        'aria-checked': teamEnabled,
                        'aria-label': t('teamSwitch'),
                        disabled: locked || busy || teamPending || !modelSelectionReady,
                        onClick: () => requestTeamToggle(!teamEnabled),
                      },
                      h('span', { className: 'dmf-switchThumb', 'aria-hidden': 'true' }),
                    ),
                  ),
                  teamPending ? h('div', { className: 'dmf-status', role: 'status' }, t('teamSaving')) : null,
                ),
          )
        : null;

      const toastView = toast !== null ? h('div', { className: 'dmf-toast', role: 'alert' }, toast) : null;

      /* --- trigger -------------------------------------------------- */
      const trigger = h(
        'button',
        {
          ref: triggerRef,
          type: 'button',
          className: 'dmf-trigger',
          'data-dsh-model-favorites': 'trigger',
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-controls': open ? menuId : undefined,
          'aria-label': triggerLabel,
          'aria-busy': busy ? true : undefined,
          title: triggerLabel,
          disabled: locked || busy,
          onClick: handleTriggerClick,
        },
        modelIcon,
        h('span', { className: 'dmf-triggerLabel' }, modelLabel),
        effortLabel !== undefined ? h('span', { className: 'dmf-triggerEffort' }, effortLabel) : null,
        busy ? h('span', { className: 'dmf-spinner', 'aria-hidden': 'true' }) : chevronDownIcon,
      );

      /* --- menu portal --------------------------------------------- */
      const menuStyle =
        position !== null
          ? { right: position.right + 'px', bottom: position.bottom + 'px' }
          : { right: '0px', bottom: '0px', visibility: 'hidden' };
      const menu =
        open && typeof document !== 'undefined' && document !== null
          ? ReactDOM.createPortal(
              h(
                'div',
                {
                  ref: panelRef,
                  id: menuId,
                  className: 'dmf-menu',
                  'data-dsh-model-favorites': 'menu',
                  role: 'menu',
                  'aria-label': t('menuAria'),
                  'aria-busy': showLoading || busy ? true : undefined,
                  lang: localeTag !== '' ? localeTag : undefined,
                  style: menuStyle,
                },
                toastView,
                h('div', { className: 'dmf-scroll' }, scrollChildren),
                effortFooter,
                teamSection,
              ),
              document.body,
            )
          : null;

      return h('div', { ref: rootRef, className: 'dmf-root' }, trigger, menu);
    }

    /* ------------------------------------------------------------------ */
    /* Plugin body                                                        */
    /* ------------------------------------------------------------------ */

    /** Register one language dictionary and hand its disposer to `ctx.effect`. */
    function registerDictionary(ctx, locale, language, dictionary) {
      const register = () => {
        try {
          return locale.register(NS, language, dictionary);
        } catch (error) {
          console.warn('[dsh-model-favorites] locale registration failed for ' + language + ':', error);
          return () => {};
        }
      };
      if (typeof ctx.effect !== 'function') {
        register();
        return;
      }
      try {
        ctx.effect(register, 'dsh-model-favorites: ' + language + ' dictionary');
      } catch (error) {
        console.warn('[dsh-model-favorites] locale effect failed for ' + language + ':', error);
        register();
      }
    }

    /**
     * Create the bundle stylesheet and let `ctx.effect` remove it. Never runs at
     * module load: the tag only exists while the plugin is applied.
     */
    function installStyles(ctx) {
      const install = () => {
        if (typeof document === 'undefined' || document === null) return () => {};
        // Drop a stale tag from a previous, interrupted lifecycle before mounting ours.
        try {
          const stale = document.querySelector(STYLE_SELECTOR);
          if (stale !== null && stale.parentNode !== null) stale.parentNode.removeChild(stale);
        } catch (_error) {
          /* A query failure must not stop the stylesheet from mounting. */
        }
        const tag = document.createElement('style');
        tag.dataset.plugin = 'dsh-model-favorites';
        tag.dataset.pluginCss = 'dsh-model-favorites/client.css';
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => {
          try {
            tag.remove();
          } catch (_error) {
            /* The head may already be gone. */
          }
        };
      };
      if (typeof ctx.effect !== 'function') {
        install();
        return;
      }
      try {
        ctx.effect(install, 'dsh-model-favorites: styles');
      } catch (error) {
        console.warn('[dsh-model-favorites] style effect failed:', error);
        install();
      }
    }

    /** Tiny built-in fallback so the seat still labels its controls without locale. */
    function fallbackTranslate(key, params) {
      const template = typeof key === 'string' ? key : '';
      if (params === undefined || params === null || typeof params !== 'object') return template;
      return template.replace(/\{(\w+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
      );
    }

    /**
     * Client plugin body: dictionaries, stylesheet, then the seat registration
     * at priority -2 over `conversation.input.model`.
     *
     * @param ctx - Client root context.
     * @returns {void}
     */
    function apply(ctx) {
      if (ctx === undefined || ctx === null) return;
      const slots = ctx.get('slots');
      const modelDirectories = ctx.get('modelDirectories');
      if (slots === undefined || slots === null || modelDirectories === undefined || modelDirectories === null) return;
      if (typeof slots.inject !== 'function' || typeof slots.register !== 'function') return;
      const sessions = ctx.get('sessions');
      const locale = ctx.get('locale');

      let t = fallbackTranslate;
      if (locale !== undefined && locale !== null && typeof locale.bind === 'function') {
        t = locale.bind(NS);
        if (typeof locale.register === 'function') {
          registerDictionary(ctx, locale, 'en', EN);
          registerDictionary(ctx, locale, 'zh', ZH);
        }
      }
      installStyles(ctx);

      // The agent-team remote is only mounted after `remote.agentTeams` is ready;
      // hold it in a tiny store so the selector re-renders when it attaches/detaches.
      const teamRemote = { current: null, listeners: new Set() };
      const setTeamRemoteRef = (value) => {
        const next = value !== undefined ? value : null;
        if (teamRemote.current === next) return;
        teamRemote.current = next;
        for (const listener of [...teamRemote.listeners]) {
          try {
            listener();
          } catch (_error) {
            /* a listener failure must not break the remote lifecycle */
          }
        }
      };
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['remote', 'remote.agentTeams'], (scope) => {
            const attach = () => {
              let candidate = null;
              try {
                const remote = scope !== undefined && scope !== null ? scope.remote : undefined;
                const agentTeams = remote !== undefined && remote !== null ? remote.agentTeams : undefined;
                if (
                  agentTeams !== undefined &&
                  agentTeams !== null &&
                  typeof agentTeams.setEnabled === 'function'
                ) {
                  candidate = agentTeams;
                }
              } catch (_error) {
                candidate = null;
              }
              setTeamRemoteRef(candidate);
              return () => setTeamRemoteRef(null);
            };
            if (scope !== undefined && scope !== null && typeof scope.effect === 'function') {
              scope.effect(attach, 'dsh-model-favorites: agent-team remote');
            } else {
              attach();
            }
          });
        }
      } catch (error) {
        console.warn('[dsh-model-favorites] agent-team remote injection failed:', error);
      }

      const services = { ctx, modelDirectories, sessions, locale, t, teamRemote };
      const renderSeat = (ownerProps) => {
        const seatProps = isRecord(ownerProps) ? ownerProps : {};
        return h(
          ModelSeatErrorBoundary,
          { sessionId: seatProps.sessionId },
          h(ModelSeat, Object.assign({}, seatProps, { services })),
        );
      };
      // Public (window-level) bridge for other plugins. It renders the exact
      // same ModelSeat as the composer, with an optional controlled draft:
      // pass `selection` ({provider, model, reasoningEffort?} | null) and
      // `onSelect(nextSelection)`. Without `onSelect` the composer behavior is
      // unchanged (writes through the shared model directory).
      const SharedModelSelector = (ownerProps) => {
        const sharedProps = isRecord(ownerProps) ? ownerProps : {};
        const sessionId = typeof sharedProps.sessionId === 'string' ? sharedProps.sessionId : '';
        if (sessionId === '') return null;
        return h(
          ModelSeatErrorBoundary,
          { sessionId },
          h(ModelSeat, {
            services,
            sessionId,
            locked: sharedProps.locked === true,
            selection: isRecord(sharedProps.selection) ? sharedProps.selection : null,
            onSelect: typeof sharedProps.onSelect === 'function' ? sharedProps.onSelect : undefined,
          }),
        );
      };
      const sharedHost = { version: SHARED_UI_VERSION, Selector: SharedModelSelector };
      const installSharedHost = () => {
        const channel = sharedUiChannel();
        if (channel === null) return undefined;
        return channel.register(sharedHost);
      };
      if (typeof ctx.effect === 'function') {
        try {
          ctx.effect(installSharedHost, 'dsh-model-favorites: shared selector bridge');
        } catch (error) {
          console.warn('[dsh-model-favorites] shared selector bridge failed:', error);
        }
      } else {
        installSharedHost();
      }

      try {
        const slotService =
          ctx.slots !== undefined && ctx.slots !== null && typeof ctx.slots.inject === 'function'
            ? ctx.slots
            : slots;
        if (slotService === ctx.slots) {
          ctx.slots.inject(SLOT_NAME, () => ctx.slots.register({ name: SLOT_NAME, priority: -2 }, renderSeat));
        } else {
          slotService.inject(SLOT_NAME, () => slotService.register({ name: SLOT_NAME, priority: -2 }, renderSeat));
        }
      } catch (error) {
        console.warn('[dsh-model-favorites] seat registration failed:', error);
      }
    }

    exports.inject = ['slots', 'modelDirectories', 'locale', 'sessions'];
    exports.apply = apply;
    return module.exports;
  },
});
