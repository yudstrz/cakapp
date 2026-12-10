export function resolveProfileDir(
  env?: Record<string, string | undefined>,
  platform?: NodeJS.Platform | string,
  home?: string,
): string

export function resolveMcpEndpoint(profileDir: string, platform?: NodeJS.Platform | string): string | null

export function createMcpStdioBridge(opts?: {
  platform?: NodeJS.Platform | string
  profileDir?: string
  stdin?: NodeJS.ReadableStream
  stdout?: NodeJS.WritableStream
}): {
  start(): void
  stop(): void
}
