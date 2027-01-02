// Lightweight language detection for generated prompts and notes.
// Recognised codes: zh, en, ja, ko, es, fr, de, pt, it, ru.
// Anything else falls back to English templates.

function foldLatin(s) {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[’‘`´]/g, "'")
    .toLowerCase()
}

const LATIN_HINTS = {
  es: [
    'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'que', 'y',
    'en', 'para', 'por', 'con', 'se', 'su', 'sus', 'es', 'son', 'muy', 'pero',
    'como', 'cuando', 'tambien', 'quiero', 'necesito', 'hacer', 'crear', 'puedes',
    'podrias', 'gracias', 'hola', 'aplicacion', 'pagina', 'archivo', 'proyecto',
    'tarea', 'arreglar', 'corregir', 'funciona', 'favor', 'esta', 'este', 'eso',
  ],
  fr: [
    'le', 'les', 'une', 'des', 'du', 'et', 'pour', 'par', 'avec', 'dans', 'est',
    'sont', 'tres', 'mais', 'comme', 'quand', 'aussi', 'je', 'tu', 'nous', 'vous',
    'ils', 'elles', 'veux', 'voudrais', 'besoin', 'faire', 'creer', 'pouvez',
    'peux', 'pourrais', 'merci', 'bonjour', 'salut', 'fichier', 'projet', 'tache',
    'corriger', 'ca', 'cette', 'mon', 'ton', 'notre', 'votre', 'plait',
  ],
  de: [
    'der', 'die', 'das', 'den', 'dem', 'ein', 'eine', 'einen', 'einem', 'einer',
    'und', 'ist', 'sind', 'nicht', 'mit', 'fur', 'von', 'zu', 'im', 'am', 'auf',
    'aus', 'bei', 'nach', 'uber', 'unter', 'vor', 'wie', 'wenn', 'auch', 'aber',
    'oder', 'ich', 'du', 'wir', 'ihr', 'bitte', 'danke', 'hallo', 'machen',
    'erstellen', 'haben', 'mochte', 'will', 'brauche', 'kannst', 'konntest',
    'anwendung', 'datei', 'projekt', 'aufgabe', 'reparieren', 'funktioniert',
    'mein', 'dein', 'unser', 'euer', 'diese', 'dieser', 'dieses',
  ],
  pt: [
    'um', 'uma', 'uns', 'umas', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'por',
    'para', 'com', 'que', 'se', 'nao', 'muito', 'muita', 'mas', 'como', 'quando',
    'tambem', 'eu', 'voce', 'ele', 'ela', 'nos', 'preciso', 'quero', 'fazer',
    'criar', 'pode', 'poderia', 'obrigado', 'obrigada', 'ola', 'aplicacao',
    'arquivo', 'projeto', 'tarefa', 'corrigir', 'funciona', 'favor', 'isso',
    'este', 'esta', 'esse', 'essa',
  ],
  it: [
    'il', 'lo', 'gli', 'le', 'uno', 'di', 'del', 'della', 'dei', 'delle', 'in',
    'per', 'con', 'su', 'che', 'se', 'non', 'molto', 'molta', 'ma', 'come',
    'quando', 'anche', 'io', 'lui', 'lei', 'noi', 'voi', 'loro', 'voglio',
    'vorrei', 'bisogno', 'fare', 'creare', 'puoi', 'potresti', 'grazie', 'ciao',
    'applicazione', 'file', 'progetto', 'attivita', 'correggere', 'funziona',
    'questo', 'questa', 'questi', 'queste', 'favore', 'sono', 'essere',
  ],
  en: [
    'the', 'an', 'of', 'to', 'in', 'on', 'for', 'with', 'and', 'or', 'is', 'are',
    'was', 'were', 'be', 'been', 'being', 'it', 'this', 'that', 'these', 'those',
    'i', 'you', 'he', 'she', 'we', 'they', 'my', 'your', 'his', 'her', 'our',
    'their', 'want', 'need', 'please', 'can', 'could', 'would', 'should', 'make',
    'build', 'create', 'write', 'fix', 'help', 'thanks', 'thank', 'hello', 'hi',
    'not', "don't", "doesn't", "didn't", 'what', 'how', 'why', 'when', 'where',
    'which', 'who', 'will', 'have', 'has', 'do', 'does', 'did', 'app',
    'application', 'file', 'project', 'task', 'bug', 'feature',
  ],
}

const LATIN_HINTS_RE = Object.fromEntries(
  Object.entries(LATIN_HINTS).map(([code, words]) => {
    const body = words
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|')
    return [code, new RegExp(`(?<![a-z0-9_])(?:${body})(?![a-z0-9_])`, 'g')]
  }),
)

const CJK_SPAN = /[\u3400-\u4dbf\u4e00-\u9fff]/
const KANA_SPAN = /[\u3040-\u30ff\u31f0-\u31ff]/
const HANGUL_SPAN = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/
const CYRILLIC_SPAN = /[\u0400-\u04ff]/
const LATIN_SPAN = /[A-Za-z]/

export function detectLang(text) {
  const s = String(text ?? '')
  if (!s.trim()) return 'unknown'
  if (KANA_SPAN.test(s)) return 'ja'
  if (HANGUL_SPAN.test(s)) return 'ko'
  if (CYRILLIC_SPAN.test(s)) return 'ru'
  if (CJK_SPAN.test(s)) return 'zh'
  if (!LATIN_SPAN.test(s)) return 'unknown'
  const folded = foldLatin(s)
  let best = 'en'
  let bestScore = 0
  for (const [code, re] of Object.entries(LATIN_HINTS_RE)) {
    const matches = folded.match(re)
    const score = matches ? matches.length : 0
    if (score > bestScore) {
      best = code
      bestScore = score
    }
  }
  return best
}

export function prefersZh(text) {
  const lang = detectLang(text)
  return lang === 'zh' || lang === 'unknown'
}
