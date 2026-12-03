/**
 * The language people speak in meetings, picked in the note's footer or Settings → Language. English only (the default)
 * tells whisper and Apple's speech it is English, so nothing is guessed; Auto ('multi') leaves whisper to hear which
 * it is; or a specific language code (e.g. 'id', 'ja') locks whisper to that language.
 */
export type Spoken = string
export const SPOKEN: readonly string[] = ['en', 'multi']
export const SPOKEN_LANGUAGES: readonly string[] = [
  'id', 'ms', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'ko', 'zh',
  'ar', 'hi', 'th', 'vi', 'ru', 'tr', 'pl', 'uk', 'sv', 'da', 'fi', 'nb', 'cs', 'ro', 'hu', 'el', 'he', 'tl', 'bn',
]
const ALL_SPOKEN = new Set([...SPOKEN, ...SPOKEN_LANGUAGES])
export const isSpoken = (v: unknown): v is Spoken => typeof v === 'string' && ALL_SPOKEN.has(v)
export const spokenOf = (v: unknown): Spoken => (isSpoken(v) ? v : 'en')
/** what whisper is told for each chunk: English or chosen language, or nothing for Auto (it detects, then keeps each track's language) */
export const whisperLanguage = (s: Spoken): string | undefined => (s === 'multi' ? undefined : s)
/** how many languages whisper can hear (whisper.cpp's g_lang list less Cantonese, which large-v3 added) */
export const WHISPER_LANGUAGES = 99

export function spokenLanguageLabel(code: string, uiLocale = 'en'): string {
  try { return new Intl.DisplayNames([uiLocale], { type: 'language' }).of(code) ?? code } catch { return code }
}
