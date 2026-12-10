import { describe, expect, it } from 'vitest'
import { diarizeSegments, shouldDiarizeSegments } from '../src/main/asr/diarize'
import { readCallDetail, zoomTile, type AxWindow } from '../src/main/callNames/parse'
import { nameFor } from '../src/main/callNames/attribute'
import { mergeCallAndInviteAttendees } from '../src/shared/people'
import { Watcher } from '../src/main/watch'
import type { Meeting } from '../src/main/store'

function synthVoice(freqHz: number, overtoneHz: number, durationMs = 1200): Float32Array {
  const n = Math.floor((durationMs / 1000) * 16_000)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / 16_000
    out[i] = 0.25 * Math.sin(2 * Math.PI * freqHz * t) + 0.15 * Math.sin(2 * Math.PI * overtoneHz * t)
  }
  return out
}

describe('Phase 3: On-device Speaker Diarization (Beta)', () => {
  it('stays inactive whenever the call app already named remote speakers', () => {
    expect(
      shouldDiarizeSegments([
        { track: 'them', speaker: 'Riley Okafor' },
        { track: 'them', speaker: null },
      ]),
    ).toBe(false)
    expect(
      shouldDiarizeSegments([
        { track: 'them', speaker: null },
        { track: 'them', speaker: null },
      ]),
    ).toBe(true)
  })

  it('distinguishes Speaker 1 and Speaker 2 by acoustic voice signature when unnamed', () => {
    const segs = [
      { id: 1, track: 'them' as const, speaker: null, startMs: 0, endMs: 1200 },
      { id: 2, track: 'them' as const, speaker: null, startMs: 1500, endMs: 2700 },
      { id: 3, track: 'them' as const, speaker: null, startMs: 3000, endMs: 4200 },
      { id: 4, track: 'them' as const, speaker: null, startMs: 4500, endMs: 5700 },
    ]
    const v1 = synthVoice(160, 480)
    const v2 = synthVoice(255, 2100)
    const slices: Record<number, Float32Array> = { 0: v1, 1500: v2, 3000: v1, 4500: v2 }

    const assigned = diarizeSegments(segs, (s) => slices[s] ?? null)
    expect(assigned).toEqual([
      { id: 1, speaker: 'Speaker 1' },
      { id: 2, speaker: 'Speaker 2' },
      { id: 3, speaker: 'Speaker 1' },
      { id: 4, speaker: 'Speaker 2' },
    ])
  })
})

describe('Phase 3: Zoom accuracy & attendee deduplication', () => {
  it('extracts unmuted speakers, raised-hand, no-audio, and dial-in participants cleanly', () => {
    expect(zoomTile('Riley Okafor, Hand raised, No audio')).toEqual({
      name: 'Riley Okafor',
      talking: false,
    })
    expect(zoomTile('+1 (415) 555-0199, Telephone')).toEqual({
      name: '+1 (415) 555-0199',
      talking: false,
    })

    const win: AxWindow[] = [
      {
        title: 'Zoom Meeting',
        tree: {
          r: 'AXWindow',
          k: [
            { r: 'push button', t: 'Participants (3)' },
            { r: 'AXTabGroup', d: 'You (me), Computer audio muted, Video on' },
            { r: 'AXTabGroup', d: 'Sam Rivera, Computer audio unmuted, Video off' },
            { r: 'AXTabGroup', d: 'Alex Chen, Hand raised, No audio' },
          ],
        },
      },
    ]

    const reading = readCallDetail('zoom', win)
    expect(reading.callCount).toBe(3)
    expect(reading.unmuted).toEqual(['Sam Rivera'])
    expect(reading.participants).toContain('Alex Chen')
    expect(
      nameFor({ startMs: 0, endMs: 1500 }, [{ ms: 0, ...reading }], { myNames: ['You (me)'] }),
    ).toBe('Sam Rivera')
  })

  it('names 1-on-1 Zoom counterparts early even when self-view is hidden and respects slow-Zoom grace', async () => {
    const win: AxWindow[] = [
      {
        title: 'Zoom Meeting',
        tree: {
          r: 'AXWindow',
          k: [
            { r: 'push button', t: 'Participants (2)' },
            { r: 'AXTabGroup', d: 'Okafor, Riley, Computer audio unmuted, Video on' },
          ],
        },
      },
    ]
    const reading = readCallDetail('zoom', win)
    expect(
      nameFor({ startMs: 0, endMs: 2000 }, [{ ms: 0, ...reading }], { myNames: ['Sam Rivera'] }),
    ).toBe('Okafor, Riley')

    // Slow Zoom / helper stall must not trigger premature auto-stop mid-call.
    let clock = 10_000
    let stopped = false
    const activeMeeting: Meeting = {
      id: 'zoom-slow-1',
      title: 'Zoom Call',
      startedAt: 0,
      endedAt: null,
      eventId: null,
      app: 'Zoom',
      attendees: [],
      state: 'recording',
      language: null,
      titleSource: 'generic',
    }
    const watcher = new Watcher({
      now: () => clock,
      active: () => activeMeeting,
      bindApp: () => activeMeeting,
      offer: () => {},
      askStop: () => {},
      hide: () => {},
      silentMs: () => 90_000,
      autoStopOn: () => true,
      autoStop: () => { stopped = true },
      read: async () => {
        // Simulate Zoom helper hanging for 10 seconds before returning empty micApps
        clock += 10_000
        return { micApps: [], events: [] }
      },
    })
    await watcher.tick()
    expect(stopped).toBe(false)
  })

  it('deduplicates people appearing by call name and invite email / "Last, First"', () => {
    const merged = mergeCallAndInviteAttendees(
      [
        { name: 'riley.okafor@acme.com', email: 'riley.okafor@acme.com' },
        { name: 'Chen, Alex', email: 'alex@acme.com' },
      ],
      ['Riley Okafor', 'Alex Chen', 'Dana Kim'],
    )

    expect(merged).toEqual([
      { name: 'Riley Okafor', email: 'riley.okafor@acme.com' },
      { name: 'Alex Chen', email: 'alex@acme.com' },
      { name: 'Dana Kim', email: null },
    ])
  })
})
