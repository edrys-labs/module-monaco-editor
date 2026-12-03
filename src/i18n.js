// The module's own texts in the classroom's languages. Edrys.language picks
// one; a missing language or key falls back to English.
const TEXTS = {
  en: {
    execute: 'Execute',
    reset: 'Reset',
    files: 'Files',
    language: 'Language',
    plaintext: 'Plain Text',
    shared: 'shared',
    sharedTitle: 'Shared: everyone in this room edits this code',
    local: 'local only',
    localTitle: 'Local only: your own copy, kept in this browser',
    unsaved: 'not saved in this browser',
    unsavedTitle: 'Your copy could not be saved in this browser (storage full or blocked)',
  },
  de: {
    execute: 'Ausführen',
    reset: 'Zurücksetzen',
    files: 'Dateien',
    language: 'Sprache',
    plaintext: 'Nur Text',
    shared: 'geteilt',
    sharedTitle: 'Geteilt: alle in diesem Raum bearbeiten diesen Code',
    local: 'nur lokal',
    localTitle: 'Nur lokal: deine eigene Kopie, in diesem Browser gespeichert',
    unsaved: 'nicht in diesem Browser gespeichert',
    unsavedTitle: 'Deine Kopie konnte in diesem Browser nicht gespeichert werden (Speicher voll oder gesperrt)',
  },
  uk: {
    execute: 'Виконати',
    reset: 'Скинути',
    files: 'Файли',
    language: 'Мова',
    plaintext: 'Звичайний текст',
    shared: 'спільний',
    sharedTitle: 'Спільний: усі в цій кімнаті редагують цей код',
    local: 'лише локально',
    localTitle: 'Лише локально: ваша власна копія, збережена в цьому браузері',
    unsaved: 'не збережено в цьому браузері',
    unsavedTitle: 'Не вдалося зберегти вашу копію в цьому браузері (сховище заповнене або заблоковане)',
  },
  ar: {
    execute: 'تنفيذ',
    reset: 'إعادة تعيين',
    files: 'الملفات',
    language: 'اللغة',
    plaintext: 'نص عادي',
    shared: 'مشترك',
    sharedTitle: 'مشترك: كل من في هذه الغرفة يحرر هذا الكود',
    local: 'محلي فقط',
    localTitle: 'محلي فقط: نسختك الخاصة، محفوظة في هذا المتصفح',
    unsaved: 'غير محفوظ في هذا المتصفح',
    unsavedTitle: 'تعذر حفظ نسختك في هذا المتصفح (التخزين ممتلئ أو محظور)',
  },
  es: {
    execute: 'Ejecutar',
    reset: 'Restablecer',
    files: 'Archivos',
    language: 'Lenguaje',
    plaintext: 'Texto plano',
    shared: 'compartido',
    sharedTitle: 'Compartido: todos en esta sala editan este código',
    local: 'solo local',
    localTitle: 'Solo local: tu propia copia, guardada en este navegador',
    unsaved: 'no guardado en este navegador',
    unsavedTitle: 'No se pudo guardar tu copia en este navegador (almacenamiento lleno o bloqueado)',
  },
}

export function t(key) {
  const lang = (window.Edrys?.language || 'en').split('-')[0]
  return TEXTS[lang]?.[key] ?? TEXTS.en[key]
}

// Fills every element marked data-i18n (text) or data-i18n-label (aria-label).
export function translatePage() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n)
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.dataset.i18nLabel))
}

// every language has every key
for (const lang of Object.keys(TEXTS)) {
  for (const key of Object.keys(TEXTS.en)) console.assert(TEXTS[lang][key], `i18n: ${lang}.${key} missing`)
}
