export const EDITOR_FONT_SIZE_KEY = 'codelens-font-size';
export const EDITOR_TAB_SIZE_KEY = 'codelens-tab-size';
export const EDITOR_AUTOSAVE_KEY = 'codelens-autosave';
export const SETTINGS_CHANGED_EVENT = 'codelens:settings-changed';

export const FONT_LINE_HEIGHT_MAP = {
  '12px': '22px',
  '13px': '24px',
  '14px': '26px',
  '16px': '28px',
};

export function normalizeEditorSettings(raw = {}) {
  const fontSize = FONT_LINE_HEIGHT_MAP[raw.fontSize] ? raw.fontSize : '13px';
  const tabSize = String(raw.tabSize) === '4' ? '4' : '2';
  const autoSave = raw.autoSave !== false && raw.autoSave !== 'false';
  return { fontSize, tabSize, autoSave };
}

export function getEditorSettings() {
  try {
    return normalizeEditorSettings({
      fontSize: localStorage.getItem(EDITOR_FONT_SIZE_KEY) || '13px',
      tabSize: localStorage.getItem(EDITOR_TAB_SIZE_KEY) || '2',
      autoSave: localStorage.getItem(EDITOR_AUTOSAVE_KEY) !== 'false',
    });
  } catch {
    return normalizeEditorSettings();
  }
}

export function applyEditorSettingsToDOM(settings) {
  if (typeof document === 'undefined') return;
  const normalized = normalizeEditorSettings(settings);
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--editor-font-size', normalized.fontSize);
  rootStyle.setProperty('--editor-line-height', FONT_LINE_HEIGHT_MAP[normalized.fontSize]);
  rootStyle.setProperty('--editor-tab-size', normalized.tabSize);
}

export function saveEditorSettings(settings) {
  const normalized = normalizeEditorSettings(settings);
  try {
    localStorage.setItem(EDITOR_FONT_SIZE_KEY, normalized.fontSize);
    localStorage.setItem(EDITOR_TAB_SIZE_KEY, normalized.tabSize);
    localStorage.setItem(EDITOR_AUTOSAVE_KEY, String(normalized.autoSave));
  } catch (err) {
    console.warn('Could not persist editor settings:', err);
  }
  applyEditorSettingsToDOM(normalized);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SETTINGS_CHANGED_EVENT, { detail: normalized }));
  }
  return normalized;
}

export function insertTabIndentation(textarea, currentValue, onChange, tabSize = '2') {
  const indentCount = String(tabSize) === '4' ? 4 : 2;
  const indent = ' '.repeat(indentCount);
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const nextValue = currentValue.substring(0, start) + indent + currentValue.substring(end);
  onChange(nextValue);
  requestAnimationFrame(() => {
    if (textarea) {
      textarea.selectionStart = textarea.selectionEnd = start + indentCount;
    }
  });
}
