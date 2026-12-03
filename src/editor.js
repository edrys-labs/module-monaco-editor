import * as monaco from 'monaco-editor'
// Vendored y-monaco binding: upstream publishes cursor positions with assoc=0,
// which makes an end-of-text caret follow other peers' typing. See the PATCH
// comment in that file.
import { MonacoBinding } from './y-monaco-patched.js'
import { t, translatePage } from './i18n.js'

import JSONWorker from 'url:monaco-editor/esm/vs/language/json/json.worker.js'
import CSSWorker from 'url:monaco-editor/esm/vs/language/css/css.worker.js'
import HTMLWorker from 'url:monaco-editor/esm/vs/language/html/html.worker.js'
import TSWorker from 'url:monaco-editor/esm/vs/language/typescript/ts.worker.js'
import EditorWorker from 'url:monaco-editor/esm/vs/editor/editor.worker.js'

window.MonacoEnvironment = {
  getWorkerUrl(moduleId, label) {
    if (label === 'json') return JSONWorker
    if (label === 'css' || label === 'scss' || label === 'less') return CSSWorker
    if (label === 'html' || label === 'handlebars' || label === 'razor') return HTMLWorker
    if (label === 'typescript' || label === 'javascript') return TSWorker
    return EditorWorker
  },
}

// ─── Module state ─────────────────────────────────────────────────────────────

// Every boolean is opt-in (as `synchronize` in the other edrys modules):
// edrys's settings form saves `false` for each boolean the teacher leaves
// alone, so a default-true flag would be switched off by merely saving it.
const DEFAULTS = {
  value: '',
  runCommand: 'execute',
  language: 'cpp',
  theme: 'auto',
  synchronize: false,
  readOnly: false,
  showLanguageSelector: false,
  editorId: 'default',
}

let editor = null
let cfg = DEFAULTS // set in onReady

// The open files: one entry in single-file mode (name null), one per entry of
// `cfg.file` otherwise. Each has its own Monaco model; the one editor shows
// the active file's model.
let files = []
let active = null

// `config` for everyone, then the role's own config (e.g. `studentConfig`).
// Edrys leaves a config that isn't JSON as a string, and the settings form
// saves blank fields as '': both fall back to the defaults.
function readConfig() {
  const given = (c) =>
    c && typeof c === 'object'
      ? Object.fromEntries(Object.entries(c).filter(([, v]) => v !== '' && v != null))
      : {}
  return {
    ...DEFAULTS,
    ...given(Edrys.module.config),
    ...given(Edrys.module[`${Edrys.role}Config`]),
  }
}

// `file` ({ "main.cpp": "...", "util.h": "..." }, as in module-editor) turns
// on multi-file mode. Anything else — not an object, or no files — is ignored.
function configuredFiles() {
  const file = cfg.file
  if (!file || typeof file !== 'object' || Array.isArray(file)) return null
  const names = Object.keys(file)
  if (names.length === 0) return null
  return names.map((name) => ({ name, value: file[name] == null ? '' : String(file[name]) }))
}

const isMultiFile = () => files.length > 0 && files[0].name !== null

// ─── Helpers ──────────────────────────────────────────────────────────────────

const darkScheme = window.matchMedia?.('(prefers-color-scheme: dark)')

// `auto` (or anything else) follows the classroom's light or dark theme (the
// device's when the page is opened on its own), in the classroom's colours.
// vs-light and vs-dark are Monaco's own themes, whatever the classroom uses.
function resolveTheme() {
  if (cfg.theme === 'vs-dark' || cfg.theme === 'vs-light') return cfg.theme
  const classroom = document.documentElement.dataset.theme || (darkScheme?.matches ? 'dark' : 'light')
  return classroom === 'dark' ? 'edrys-dark' : 'edrys-light'
}

// Monaco takes colours as hex: read them from edrys-module.css (--edrys-*),
// which has the values of the classroom's current theme.
function defineEdrysTheme(name) {
  const css = getComputedStyle(document.documentElement)
  const color = (token) => css.getPropertyValue(`--edrys-${token}`).trim()
  const hex = (token) => color(token).replace('#', '')
  monaco.editor.defineTheme(name, {
    base: name === 'edrys-dark' ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: 'keyword', foreground: hex('keyword') },
      { token: 'number', foreground: hex('number') },
      { token: 'comment', foreground: hex('muted'), fontStyle: 'italic' },
      { token: 'string', foreground: hex('on-warn-pill') },
    ],
    colors: {
      'editor.background': color('bg'),
      'editor.foreground': color('code-text'),
      'editorLineNumber.foreground': color('line-number'),
      'editorLineNumber.activeForeground': color('muted'),
      'editor.lineHighlightBackground': color('code-bg'),
      'editor.lineHighlightBorder': color('code-bg'),
      'editor.selectionBackground': color('selection'),
      'editorCursor.foreground': color('code-text'),
      'editorIndentGuide.background1': color('line'),
      'scrollbarSlider.background': color('scrollbar') + '66',
      'scrollbarSlider.hoverBackground': color('scrollbar') + '99',
    },
  })
}

function applyTheme(theme) {
  if (theme.startsWith('edrys-')) defineEdrysTheme(theme)
  monaco.editor.setTheme(theme)
}

// Deterministic hue from a string so each user gets a consistent cursor color
function stringToHue(str) {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash)
  }
  return Math.abs(hash) % 360
}

function cursorColors(name) {
  const hue = stringToHue(name)
  return { color: `hsl(${hue}, 70%, 55%)`, colorLight: `hsl(${hue}, 70%, 85%)` }
}

// A caret label lands in a CSS string. Awareness state is whatever the peer chose
// to publish, so everything but plain characters is escaped: a peer can't add
// declarations (e.g. a tracking background-image), and any script still shows.
function cssString(text) {
  return Array.from(text)
    .slice(0, 32)
    .join('')
    .replace(/[^\p{L}\p{N} ._-]/gu, (c) => `\\${c.codePointAt(0).toString(16)} `)
}

// y-monaco tags decorations `yRemoteSelection-<clientID>` but never applies the
// peer's colour. Inject one rule set per client from its awareness `user`.
const cursorStyles = new Map()

function ensureCursorStyle(clientID, user) {
  // Awareness merges field-by-field, so `selection` can land before `user`.
  if (!user) return
  const name = String(user.name || 'anon')
  const id = String(user.id || name)
  let style = cursorStyles.get(clientID)
  if (style && style.name === name && style.id === id) return
  if (!style) {
    style = { el: document.head.appendChild(document.createElement('style')) }
    cursorStyles.set(clientID, style)
  }
  style.name = name
  style.id = id
  // The colour comes from the ID, so a rename doesn't change it. !important:
  // Monaco's theme rules outspecify these single-class selectors and would
  // leave every caret the default orange.
  const { color, colorLight } = cursorColors(id)
  style.el.textContent = `
    .yRemoteSelection-${clientID} { background-color: ${colorLight} !important; }
    .yRemoteSelectionHead-${clientID} { border-left-color: ${color} !important; }
    .yRemoteSelectionHead-${clientID}::before { background-color: ${color} !important; content: "${cssString(name)}" !important; }
  `
}

// ─── Language ─────────────────────────────────────────────────────────────────

const EXTENSION_LANGUAGES = {
  c: 'c', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', ino: 'cpp',
  py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript',
  java: 'java', cs: 'csharp', go: 'go', rs: 'rust', sh: 'shell', sql: 'sql',
  html: 'html', css: 'css', json: 'json', yaml: 'yaml', yml: 'yaml',
  md: 'markdown', txt: 'plaintext',
}

// In multi-file mode each file's language follows its extension; files
// without a known one use the configured language.
function languageOf(name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : ''
  if (ext === 'h' && cfg.language === 'c') return 'c'
  return EXTENSION_LANGUAGES[ext] || cfg.language
}

function showLanguage(lang) {
  document.getElementById('lang-badge').textContent = lang
  const sel = document.getElementById('lang-select')
  if (sel.querySelector(`option[value="${lang}"]`)) sel.value = lang
}

// Single-file mode only: multi-file languages come from the file names.
function applyLanguage(lang) {
  monaco.editor.setModelLanguage(files[0].model, lang)
  showLanguage(lang)
}

// With synchronize, the choice goes to everyone in the room.
function setLanguage(lang) {
  if (cfg.synchronize === true) {
    Edrys.updateState(() => {
      Edrys.getState(stateKey('language'), 'Value', lang)
    })
  }
  applyLanguage(lang)
}

// Teachers and stations may get a selector; everyone else sees the language as text.
function initLanguageUI() {
  const canSelect = Edrys.role === 'teacher' || Edrys.role === 'station'
  const showSelector = canSelect && cfg.showLanguageSelector === true && !isMultiFile()
  document.getElementById('lang-select').hidden = !showSelector
  document.getElementById('lang-badge').hidden = showSelector
}

// ─── Role-aware UI ────────────────────────────────────────────────────────────

function applyRoleUI() {
  const readOnly = cfg.readOnly === true
  const canReset = Edrys.role === 'teacher' || Edrys.role === 'station'

  document.getElementById('btn-execute').hidden = readOnly
  const hasValue = files.some((f) => f.value)
  document.getElementById('btn-reset').hidden = !(canReset && hasValue && !readOnly)
}

// ─── Files and tabs ───────────────────────────────────────────────────────────

function openFile(file) {
  if (file === active) return
  if (active) active.viewState = editor.saveViewState()
  active = file
  editor.setModel(file.model)
  if (file.viewState) editor.restoreViewState(file.viewState)
  if (isMultiFile()) {
    showLanguage(file.model.getLanguageId())
    for (const f of files) {
      f.tab.setAttribute('aria-selected', String(f === file))
      f.tab.tabIndex = f === file ? 0 : -1
    }
  }
}

function initTabs() {
  const bar = document.getElementById('tabs')
  for (const file of files) {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.setAttribute('role', 'tab')
    tab.textContent = file.name
    tab.title = file.name
    tab.addEventListener('click', () => {
      openFile(file)
      editor.focus()
    })
    file.tab = tab
    bar.appendChild(tab)
  }
  // Arrow keys move between tabs, as in a WAI-ARIA tablist.
  bar.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    const next = files[(files.indexOf(active) + step + files.length) % files.length]
    openFile(next)
    next.tab.focus()
  })
  bar.hidden = false
  document.body.classList.add('multi-file')
}

// The mode as a pill in the control bar, as in the other edrys modules:
// "shared" (green), "local only" (grey), or "not saved in this browser"
// (amber) when the browser refused to keep the local copy.
let syncStatus = [false, false] // kept to redraw the pill on a language change

function showSyncStatus(sync, unsaved = false) {
  syncStatus = [sync, unsaved]
  const badge = document.getElementById('sync-badge')
  const [key, state] = sync ? ['shared', 'ok'] : unsaved ? ['unsaved', 'warn'] : ['local', '']
  badge.textContent = t(key)
  badge.className = `edrys-pill ${state}`.trim()
  badge.title = t(`${key}Title`)
}

// ─── Sync initialization ──────────────────────────────────────────────────────

// Room state keys, one set per editorId: monaco-<editorId>-<suffix>
function stateKey(suffix) {
  return `monaco-${cfg.editorId}-${suffix}`
}

// The shared text of a file, and the flag that says it got its initial value.
// Single-file keys predate multi-file mode and stay as they were.
function textKey(file) {
  return file.name === null ? stateKey('code') : stateKey(`file:${file.name}`)
}
function initKey(file) {
  return file.name === null ? stateKey('initialized') : stateKey(`file:${file.name}:initialized`)
}

function initSync() {
  const langKey = stateKey('language')
  const room = Edrys.getState()

  // Initial insert, skipped if a peer we have already synced with did it. One
  // flag per file, so a file added to the config later still gets its value.
  Edrys.updateState(() => {
    for (const file of files) {
      const yText = Edrys.getState(textKey(file), 'Text')
      if (!Edrys.getState(initKey(file), 'Value')) {
        Edrys.getState(initKey(file), 'Value', true)
        if (file.value) yText.insert(0, file.value)
      }
    }
  })

  // Shared awareness for cursors — graceful fallback if unavailable.
  let awareness = null
  try {
    awareness = Edrys.getState(stateKey('cursors'), 'Awareness')
    // Every peer derives the caret colour from the ID.
    let published
    const publishUser = () => {
      const name = Edrys.liveUser?.username || Edrys.liveUser?.displayName || Edrys.username || 'anon'
      if (name === published) return
      published = name
      awareness.setLocalStateField('user', { name, id: Edrys.username || 'anon' })
    }
    publishUser()
    Edrys.onUpdate(publishUser)
  } catch (_) {
    awareness = null
  }

  // Style peers as their state arrives; 'change' covers those already present
  // at join as well as later arrivals.
  if (awareness) {
    const styleKnownClients = () => {
      awareness.getStates().forEach((state, clientID) => {
        ensureCursorStyle(clientID, state && state.user)
      })
    }
    awareness.on('change', styleKnownClients)
    styleKnownClients()
  }

  // The badge's dot is briefly amber when edits arrive from other peers (not our own typing).
  const badge = document.getElementById('sync-badge')
  let flashTimer = null
  const flash = (event) => {
    if (event.transaction.local) return
    badge.classList.add('syncing')
    clearTimeout(flashTimer)
    flashTimer = setTimeout(() => badge.classList.remove('syncing'), 400)
  }

  // A file's Y.Text can be replaced: peers that open the editor before seeing
  // each other's state each create one, and Yjs keeps only one. A binding left
  // on a dropped Y.Text would neither send nor receive edits, so bind to
  // whatever the room holds and rebind when that changes. Every file stays
  // bound, not only the open one; the binding draws carets only while its
  // model is shown.
  const bind = (file) => {
    const current = Edrys.getState(textKey(file), 'Text')
    if (current === file.yText) return
    if (file.binding) {
      file.binding.destroy()
      file.yText.unobserve(flash)
    }
    file.yText = current
    file.binding = new MonacoBinding(current, file.model, new Set([editor]), awareness)
    current.observe(flash)
  }
  files.forEach(bind)

  // Read now as well: a late joiner gets no change event for a language the
  // teacher picked before it arrived. Multi-file languages are not shared.
  const applySharedLanguage = () => {
    if (isMultiFile()) return
    const lang = Edrys.getState(langKey, 'Value')
    if (lang && lang !== files[0].model.getLanguageId()) applyLanguage(lang)
  }
  applySharedLanguage()

  room.observe((event) => {
    for (const file of files) {
      if (event.keysChanged.has(textKey(file))) bind(file)
    }
    if (event.keysChanged.has(langKey)) applySharedLanguage()
  })
}

// ─── Actions ──────────────────────────────────────────────────────────────────

// Sends the selection, or all code, to the modules listening on runCommand.
// Multi-file mode sends every file as {"file": {name: code}}, the format of
// module-editor that pyxtermjs, avr8js and micropython-simulator read.
function execute() {
  if (isMultiFile()) {
    const file = Object.fromEntries(files.map((f) => [f.name, f.model.getValue()]))
    Edrys.sendMessage(cfg.runCommand, JSON.stringify({ file }))
    return
  }
  const selection = editor.getSelection()
  const code =
    selection && !selection.isEmpty()
      ? editor.getModel().getValueInRange(selection)
      : editor.getValue()
  Edrys.sendMessage(cfg.runCommand, code)
}

// ─── Local copy ───────────────────────────────────────────────────────────────

// Without synchronize, each person's own code is kept in their browser (per
// class and room, by Edrys.setItem), so a reload or a room change does not
// lose it. Stored with the configured start code: when the teacher changes
// that, the old copy is dropped and the new start code shows. Never used
// with synchronize, where the room's shared text holds the code.
function localKey(file) {
  return `${textKey(file)}-local`
}

function restoreLocal(file) {
  try {
    const saved = JSON.parse(Edrys.getItem(localKey(file)))
    if (saved && saved.start === file.value && typeof saved.code === 'string') return saved.code
  } catch (error) {
    console.warn('Could not restore the local copy:', error)
  }
  return file.value
}

function bindLocal(file) {
  const save = () => {
    clearTimeout(file.saveTimer)
    file.saveTimer = null
    try {
      Edrys.setItem(localKey(file), JSON.stringify({ start: file.value, code: file.model.getValue() }))
      showSyncStatus(false)
    } catch (error) {
      console.warn('Could not save the local copy:', error)
      showSyncStatus(false, true)
    }
  }
  file.model.onDidChangeContent(() => {
    clearTimeout(file.saveTimer)
    file.saveTimer = setTimeout(save, 500)
  })
  // a reload within the debounce still keeps the last keystrokes
  window.addEventListener('pagehide', () => file.saveTimer && save())
}

// Restores every file to its configured code.
function reset() {
  if (cfg.synchronize === true) {
    // yText.length is the authoritative CRDT length — not the Monaco model snapshot.
    Edrys.updateState(() => {
      for (const file of files) {
        const yText = Edrys.getState(textKey(file), 'Text')
        yText.delete(0, yText.length)
        yText.insert(0, file.value)
      }
    })
  } else {
    for (const file of files) file.model.setValue(file.value)
  }
}

// ─── Entry point ──────────────────────────────────────────────────────────────

Edrys.onReady(() => {
  cfg = readConfig()
  const theme = resolveTheme()

  // Models start empty: with synchronize the shared text fills them.
  // Without it, each starts from this person's saved copy, or the configured code.
  const sync = cfg.synchronize === true
  files = (configuredFiles() || [{ name: null, value: cfg.value }]).map((f) => ({
    ...f,
    model: monaco.editor.createModel(sync ? '' : restoreLocal(f), f.name === null ? cfg.language : languageOf(f.name)),
  }))
  if (!sync) files.forEach(bindLocal)

  if (theme.startsWith('edrys-')) defineEdrysTheme(theme)
  editor = monaco.editor.create(document.getElementById('editor'), {
    model: null,
    theme,
    readOnly: cfg.readOnly === true,
    automaticLayout: true,
    fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
    fontSize: 13,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    // Room for the peer name label, which floats above the caret on line 1.
    padding: { top: 16 },
    scrollbar: {
      vertical: 'visible',
      horizontal: 'auto',
      useShadows: false,
      verticalHasArrows: false,
      horizontalHasArrows: false,
      alwaysConsumeMouseWheel: false,
    },
  })

  applyTheme(theme)
  // auto: keep following the classroom when its theme changes
  if (theme !== cfg.theme) {
    Edrys.onTheme?.(() => applyTheme(resolveTheme()))
    darkScheme?.addEventListener('change', () => applyTheme(resolveTheme()))
  }
  // Monaco measures its font once: again when the module font has loaded
  document.fonts?.load("13px 'JetBrains Mono Variable'").then(() => monaco.editor.remeasureFonts())

  if (isMultiFile()) initTabs()
  else showLanguage(cfg.language)
  openFile(files[0])

  // Without synchronize every peer edits its own copy (setLanguage stays local too).
  if (sync) initSync()

  showSyncStatus(sync)
  translatePage()
  Edrys.onLanguage?.(() => {
    translatePage()
    showSyncStatus(...syncStatus)
  })
  applyRoleUI()
  initLanguageUI()

  document.getElementById('btn-execute').addEventListener('click', execute)
  document.getElementById('btn-reset').addEventListener('click', reset)
  document.getElementById('lang-select').addEventListener('change', (e) => setLanguage(e.target.value))
})
