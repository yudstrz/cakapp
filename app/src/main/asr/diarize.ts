import type { Segment } from '../store'

export type DiarizeAssignment = { id: number; speaker: string }

/**
 * Post-meeting on-device acoustic speaker diarization (Beta).
 * Stays inactive whenever the call app already named at least one remote segment.
 */
export function shouldDiarizeSegments(
  segments: readonly Pick<Segment, 'track' | 'speaker'>[],
): boolean {
  const remote = segments.filter((s) => s.track === 'them')
  if (remote.length < 2) return false
  return !remote.some((s) => typeof s.speaker === 'string' && s.speaker.trim().length > 0)
}

/**
 * Computes a compact 16-dimensional L2-normalized voice feature vector from 16 kHz mono audio:
 * - 12 log-energy Goertzel sub-bands (150 Hz .. 3400 Hz) capturing formant timbre
 * - Fundamental pitch frequency estimate (80 Hz .. 320 Hz autocorrelation peak)
 * - Zero-crossing rate, RMS energy, and spectral tilt
 */
export function extractVoiceFeature(samples: Float32Array, sampleRate = 16_000): Float32Array | null {
  if (samples.length < sampleRate * 0.25) return null

  const frameLen = Math.min(samples.length, sampleRate * 3)
  const slice = samples.subarray(0, frameLen)

  // Skip near-silent slices
  let sumSq = 0
  let zcr = 0
  for (let i = 0; i < frameLen; i++) {
    const x = slice[i]
    sumSq += x * x
    if (i > 0 && ((slice[i - 1] >= 0 && x < 0) || (slice[i - 1] < 0 && x >= 0))) zcr++
  }
  const rms = Math.sqrt(sumSq / frameLen)
  if (rms < 0.003) return null

  const bands = [160, 240, 340, 480, 680, 920, 1220, 1600, 2050, 2550, 3100, 3600]
  const feat = new Float32Array(16)
  const n = Math.min(frameLen, 4096)

  for (let b = 0; b < bands.length; b++) {
    const omega = (2 * Math.PI * bands[b]) / sampleRate
    const coeff = 2 * Math.cos(omega)
    let q1 = 0
    let q2 = 0
    for (let i = 0; i < n; i++) {
      const q0 = coeff * q1 - q2 + slice[i]
      q2 = q1
      q1 = q0
    }
    const power = Math.max(1e-12, q1 * q1 + q2 * q2 - q1 * q2 * coeff)
    feat[b] = Math.log10(power + 1)
  }

  // Pitch autocorrelation estimate across lag range 50..200 samples (80..320 Hz at 16 kHz)
  const minLag = Math.max(20, Math.floor(sampleRate / 320))
  const maxLag = Math.min(n - 1, Math.floor(sampleRate / 80))
  let bestCorr = -1
  let bestLag = minLag
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let corr = 0
    for (let i = 0; i < n - lag; i += 2) {
      corr += slice[i] * slice[i + lag]
    }
    if (corr > bestCorr) {
      bestCorr = corr
      bestLag = lag
    }
  }
  const pitchNorm = (maxLag - bestLag) / Math.max(1, maxLag - minLag)
  const lowBand = (feat[0] + feat[1] + feat[2] + feat[3]) / 4
  const highBand = (feat[8] + feat[9] + feat[10] + feat[11]) / 4

  feat[12] = pitchNorm * 3.0
  feat[13] = (zcr / frameLen) * 10.0
  feat[14] = lowBand - highBand
  feat[15] = Math.log10(rms * 1000 + 1)

  let norm = 0
  for (let i = 0; i < feat.length; i++) norm += feat[i] * feat[i]
  norm = Math.sqrt(norm) || 1
  for (let i = 0; i < feat.length; i++) feat[i] /= norm

  return feat
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) dot += a[i] * b[i]
  return dot
}

export type DiarizeOpts = {
  sampleRate?: number
  similarityThreshold?: number
  maxSpeakers?: number
}

/**
 * Clusters remote (`them`) segments by acoustic voice signature and labels them
 * `Speaker 1`, `Speaker 2`, ... only when 2+ distinct voices are detected.
 */
export function diarizeSegments(
  segments: readonly Pick<Segment, 'id' | 'track' | 'speaker' | 'startMs' | 'endMs'>[],
  readSlice: (startMs: number, endMs: number) => Float32Array | null,
  opts: DiarizeOpts = {},
): DiarizeAssignment[] {
  if (!shouldDiarizeSegments(segments)) return []

  const sampleRate = opts.sampleRate ?? 16_000
  const threshold = opts.similarityThreshold ?? 0.96
  const maxSpeakers = opts.maxSpeakers ?? 12

  const remote = [...segments]
    .filter((s) => s.track === 'them')
    .sort((a, b) => a.startMs - b.startMs)

  const clusters: Array<{ centroid: Float32Array; count: number; label: string }> = []
  const assigned: Array<{ id: number; feat: Float32Array | null; clusterIdx: number }> = []

  for (const seg of remote) {
    const slice = readSlice(seg.startMs, seg.endMs)
    const feat = slice ? extractVoiceFeature(slice, sampleRate) : null
    if (!feat) {
      assigned.push({ id: seg.id, feat: null, clusterIdx: -1 })
      continue
    }

    let bestIdx = -1
    let bestSim = -1
    for (let i = 0; i < clusters.length; i++) {
      const sim = cosineSimilarity(feat, clusters[i].centroid)
      if (sim > bestSim) {
        bestSim = sim
        bestIdx = i
      }
    }

    if (bestIdx >= 0 && (bestSim >= threshold || clusters.length >= maxSpeakers)) {
      const c = clusters[bestIdx]
      const n = c.count + 1
      for (let d = 0; d < c.centroid.length; d++) {
        c.centroid[d] = (c.centroid[d] * c.count + feat[d]) / n
      }
      // Renormalize centroid
      let norm = 0
      for (let d = 0; d < c.centroid.length; d++) norm += c.centroid[d] * c.centroid[d]
      norm = Math.sqrt(norm) || 1
      for (let d = 0; d < c.centroid.length; d++) c.centroid[d] /= norm
      c.count = n
      assigned.push({ id: seg.id, feat, clusterIdx: bestIdx })
    } else {
      const centroid = new Float32Array(feat)
      const label = `Speaker ${clusters.length + 1}`
      clusters.push({ centroid, count: 1, label })
      assigned.push({ id: seg.id, feat, clusterIdx: clusters.length - 1 })
    }
  }

  // Only label when multiple distinct speakers are found; otherwise keep single remote voice clean.
  if (clusters.length < 2) return []

  const out: DiarizeAssignment[] = []
  let lastLabel = clusters[0].label
  for (const item of assigned) {
    if (item.clusterIdx >= 0) {
      lastLabel = clusters[item.clusterIdx].label
    }
    out.push({ id: item.id, speaker: lastLabel })
  }
  return out
}

/**
 * Decodes just enough 16 kHz mono PCM from an async stream into memory-bounded segments
 * (up to `maxDurationMs`, default 90 minutes) to return an indexed `(startMs, endMs)` reader.
 */
export async function buildRemoteSliceReader(
  stream: AsyncIterable<Float32Array>,
  maxDurationMs = 90 * 60_000,
): Promise<(startMs: number, endMs: number) => Float32Array | null> {
  const sampleRate = 16_000
  const maxSamples = Math.round((maxDurationMs / 1000) * sampleRate)
  const parts: Float32Array[] = []
  let total = 0
  for await (const chunk of stream) {
    if (!chunk.length) continue
    const remain = maxSamples - total
    if (remain <= 0) break
    const take = chunk.length > remain ? chunk.subarray(0, remain) : chunk
    const copy = new Float32Array(take.length)
    copy.set(take)
    parts.push(copy)
    total += copy.length
  }
  if (!total) return () => null

  const full = new Float32Array(total)
  let offset = 0
  for (const p of parts) {
    full.set(p, offset)
    offset += p.length
  }

  return (startMs: number, endMs: number) => {
    const startIdx = Math.max(0, Math.floor((startMs / 1000) * sampleRate))
    const endIdx = Math.min(full.length, Math.ceil((endMs / 1000) * sampleRate))
    if (endIdx <= startIdx) return null
    return full.subarray(startIdx, endIdx)
  }
}
