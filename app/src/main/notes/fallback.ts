import type { Llm } from './enhance'

/**
 * Deterministic extractive fallback Llm used when native local AI (node-llama-cpp) cannot load
 * — for example on Windows without Visual C++ Redistributable — and Cloud AI is unavailable.
 */
export function createFallbackLlm(): Llm {
  return {
    contextSize: 32_768,
    count: async (texts) => texts.map((t) => Math.ceil(t.length / 4)),
    chat: async (prompt, onToken) => {
      const result = summarizeFromPrompt(prompt)
      if (result) onToken(result)
      return result
    },
    readAhead: async () => {},
  }
}

function summarizeFromPrompt(prompt: string): string {
  if (/Write a short title|title for this meeting/i.test(prompt)) {
    const titleMatch = prompt.match(/^Meeting:\s*(.+)$/m)
    const existing = titleMatch?.[1]?.trim()
    return existing && existing !== 'Untitled' ? existing : ''
  }
  if (/Write ONLY the "## Next steps"/i.test(prompt) || /Now write only the "## Next steps"/i.test(prompt)) {
    return 'NONE'
  }
  const transcriptMatch = prompt.match(/<transcript>\s*([\s\S]*?)\s*<\/transcript>/)
  const notesMatch = prompt.match(/<notes>\s*([\s\S]*?)\s*<\/notes>/)
  const rawTranscript = transcriptMatch?.[1]?.trim() ?? ''
  const rawNotes = notesMatch?.[1]?.trim() ?? ''
  const lines = rawTranscript.split('\n').map((l) => l.trim()).filter(Boolean)
  const noteLines = rawNotes.split('\n').map((l) => l.trim()).filter(Boolean)
  if (!lines.length && !noteLines.length) return ''

  const sections: string[] = []
  if (noteLines.length) {
    sections.push('## Notes', ...noteLines.slice(0, 8).map((l) => (l.startsWith('-') ? l : `- ${l}`)))
  }
  const highlights = lines
    .filter((l) => l.length > 15)
    .slice(0, 12)
    .map((l) => `- ${l.length > 220 ? `${l.slice(0, 217).trimEnd()}…` : l}`)
  if (highlights.length) {
    sections.push('## Discussion', ...highlights)
  }
  const actionRe = /\b(will|need to|going to|follow up|send|prepare|share|check|update|schedule|akan|tolong|kirim|siapkan|follow-up)\b/i
  const actions = lines
    .filter((l) => actionRe.test(l))
    .slice(0, 5)
    .map((l) => {
      const m = /^([^:]{1,40}):\s*(.+)$/.exec(l)
      return m ? `- **${m[1]}:** ${m[2]}` : `- ${l}`
    })
  if (actions.length) {
    sections.push('## Next steps', ...actions)
  }
  return sections.join('\n')
}
