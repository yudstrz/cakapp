/**
 * Preserves YAML frontmatter properties added in Obsidian or other Markdown editors
 * whenever Cakapp regenerates a backed-up meeting Markdown file.
 */

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function extractFrontmatter(markdown: string): string | null {
  if (!markdown) return null
  const match = FRONTMATTER_RE.exec(markdown)
  return match ? match[1] : null
}

/**
 * Parses top-level YAML frontmatter lines into ordered key/raw-block entries so
 * multi-line arrays (`tags:\n  - work`) and custom scalar properties stay intact.
 */
export function splitFrontmatterEntries(yamlBlock: string): Array<{ key: string; raw: string }> {
  const lines = yamlBlock.split(/\r?\n/)
  const entries: Array<{ key: string; raw: string }> = []
  let currentKey = ''
  let currentLines: string[] = []

  const flush = () => {
    if (currentKey) entries.push({ key: currentKey, raw: currentLines.join('\n') })
  }

  for (const line of lines) {
    const keyMatch = /^([A-Za-z0-9_.-]+)\s*:/.exec(line)
    if (keyMatch) {
      flush()
      currentKey = keyMatch[1]
      currentLines = [line]
    } else if (currentKey) {
      currentLines.push(line)
    }
  }
  flush()
  return entries
}

/**
 * Merges newly generated Cakapp Markdown with any existing YAML frontmatter from disk,
 * keeping all user-added properties (e.g. `tags`, `status`, `project`, `aliases`) untouched.
 */
export function mergePreservedFrontmatter(generatedMarkdown: string, existingFileContent: string | null | undefined): string {
  if (!existingFileContent) return generatedMarkdown
  const existingYaml = extractFrontmatter(existingFileContent)
  if (!existingYaml) return generatedMarkdown

  const existingEntries = splitFrontmatterEntries(existingYaml)
  if (!existingEntries.length) return generatedMarkdown

  const genYaml = extractFrontmatter(generatedMarkdown)
  const body = genYaml !== null ? generatedMarkdown.replace(FRONTMATTER_RE, '') : generatedMarkdown

  if (genYaml === null) {
    return `---\n${existingEntries.map((e) => e.raw).join('\n')}\n---\n\n${body.replace(/^\r?\n+/, '')}`
  }

  const genEntries = splitFrontmatterEntries(genYaml)
  const genKeys = new Set(genEntries.map((e) => e.key.toLowerCase()))
  const preservedUserEntries = existingEntries.filter((e) => !genKeys.has(e.key.toLowerCase()))
  if (!preservedUserEntries.length) return generatedMarkdown

  const combined = [...genEntries.map((e) => e.raw), ...preservedUserEntries.map((e) => e.raw)].join('\n')
  return `---\n${combined}\n---\n\n${body.replace(/^\r?\n+/, '')}`
}
