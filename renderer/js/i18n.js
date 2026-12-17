const STORAGE_KEY = 'librimmich.language';
const localeIndex = window.bridge?.getLanguageIndex
  ? await window.bridge.getLanguageIndex()
  : await fetch(new URL('../lang/index.json', import.meta.url), { cache: 'no-cache' }).then((response) => {
    if (!response.ok) throw new Error(`Could not load language index (${response.status}).`);
    return response.json();
  });
export const languages = localeIndex.languages;
const languageCodes = new Set(languages.map(({ code }) => code));
const defaultLanguage = localeIndex.default;
const preferredLanguage = () => {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (languageCodes.has(saved)) return saved;
  } catch { /* storage may be unavailable */ }
  const browserLanguage = navigator.language?.toLowerCase();
  return languages.find(({ code }) => browserLanguage?.startsWith(code))?.code || defaultLanguage;
};

export const language = preferredLanguage();
export const locale = languages.find(({ code }) => code === language).locale;
document.documentElement.lang = language;
if (window.bridge?.setLanguage) {
  try { await window.bridge.setLanguage(language); }
  catch (error) { console.error('Could not sync the language preference with the desktop app.', error); }
}

const translations = window.bridge?.getLanguagePack
  ? await window.bridge.getLanguagePack(language)
  : await fetch(new URL(`../lang/${language}.json`, import.meta.url), { cache: 'no-cache' }).then((response) => {
    if (!response.ok) throw new Error(`Could not load the ${language} language pack (${response.status}).`);
    return response.json();
  });
const parameterizedTranslations = Object.entries(translations)
  .filter(([template]) => /\{\w+\}/.test(template))
  .map(([template, value]) => {
    const parameters = [];
    const pattern = template.split(/(\{\w+\})/).map((part) => {
      if (/^\{\w+\}$/.test(part)) {
        parameters.push(part.slice(1, -1));
        return '(.+?)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');
    return { pattern: new RegExp(`^${pattern}$`), parameters, value, specificity: template.replace(/\{\w+\}/g, '').length };
  })
  .sort((a, b) => b.specificity - a.specificity);

export function t(value) {
  const text = String(value);
  if (Object.hasOwn(translations, text)) return translations[text];
  for (const entry of parameterizedTranslations) {
    const matches = text.match(entry.pattern);
    if (!matches) continue;
    return entry.parameters.reduce((result, name, index) => result.replaceAll(`{${name}}`, matches[index + 1]), entry.value);
  }
  return text;
}

export async function setLanguage(next) {
  if (!languageCodes.has(next)) throw new Error(`Unsupported language: ${next}`);
  if (window.bridge?.setLanguage) await window.bridge.setLanguage(next);
  try {
    localStorage.setItem(STORAGE_KEY, next);
  } catch (e) {
    throw new Error(`Could not save language preference: ${e.message}`);
  }
  location.reload();
}

function translateNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const original = node.nodeValue.trim();
    const translated = t(original);
    if (translated !== original) {
      const leading = node.nodeValue.match(/^\s*/)[0];
      const trailing = node.nodeValue.match(/\s*$/)[0];
      node.nodeValue = leading + translated + trailing;
    }
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  for (const attr of ['title', 'placeholder', 'aria-label']) {
    if (node.hasAttribute(attr)) node.setAttribute(attr, t(node.getAttribute(attr)));
  }
  node.childNodes.forEach(translateNode);
}

if (language !== defaultLanguage) {
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') translateNode(record.target);
      else record.addedNodes.forEach(translateNode);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  translateNode(document.documentElement);
}
