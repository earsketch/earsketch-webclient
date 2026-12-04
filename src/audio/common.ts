// Common types & functions used by `player` and `renderer`
import { buildEffectGraph, scheduleAutomation } from "./effects"
import { Effect } from "./effectlibrary"
import { Clip, Track } from "common"
import context from "./context"
import esconsole from "../esconsole"
import { TempoMap } from "../app/tempo"

export interface ProjectGraph {
    tracks: TrackGraph[]
    mix: GainNode
    cleared?: boolean
}

export interface TrackGraph {
    clips: AudioBufferSourceNode[]
    effects: { [key: string]: Effect }
    output: GainNode
}

export function clearAudioGraph(projectGraph: ProjectGraph, delay = 0) {
    // The player can clear a graph more than once (e.g. refresh() clears it ahead of the handover, then the
    // handover clears it again). Effects must only be destroyed once.
    const destroyEffects = !projectGraph.cleared
    projectGraph.cleared = true
    for (const track of projectGraph.tracks) {
        track.output.gain.setValueAtTime(0, context.currentTime + delay)
        for (const source of track.clips) {
            if (source !== undefined) {
                source.stop(context.currentTime + delay)
                window.setTimeout(() => source.disconnect(), delay * 1000)
            }
        }
    }
    projectGraph.mix.gain.setValueAtTime(0, context.currentTime + delay)
    if (!destroyEffects) return
    window.setTimeout(() => {
        for (const track of projectGraph.tracks) {
            for (const effect of Object.values(track.effects)) {
                effect.destroy()
            }
        }
    }, delay * 1000)
}

function playClip(context: BaseAudioContext, clip: Clip, trackGain: GainNode, tempoMap: TempoMap, startTime: number, endTime: number, waStartTime: number, clips: AudioBufferSourceNode[]) {
    const clipStartTime = tempoMap.measureToTime(clip.measure)
    const clipEndTime = clipStartTime + clip.audio.duration
    // the clip duration may be shorter than the buffer duration if the loop end is set before the clip end
    const clipDuration = clipEndTime > endTime ? endTime - clipStartTime : clipEndTime - clipStartTime

    if (startTime >= clipEndTime || endTime < clipStartTime) {
        // case: clip is entirely outside of the play region: skip the clip
        return
    }

    const source = new AudioBufferSourceNode(context, { buffer: clip.audio })
    if (startTime >= clipStartTime && startTime < clipEndTime) {
        // case: clip is playing from the middle
        const clipStartOffset = startTime - clipStartTime
        // clips -> track gain -> effect tree
        source.start(waStartTime, clipStartOffset, clipDuration - clipStartOffset)
    } else {
        // case: clip is in the future
        const untilClipStart = clipStartTime - startTime
        source.start(waStartTime + untilClipStart, 0, clipDuration)
    }

    source.connect(trackGain)
    clips.push(source)
    // A looping graph gets new sources every pass, so forget each one once it has played.
    source.addEventListener("ended", () => {
        source.disconnect()
        const i = clips.indexOf(source)
        if (i !== -1) clips.splice(i, 1)
    }, { once: true })
}

export function playTrack(
    context: BaseAudioContext,
    trackIndex: number, track: Track, out: GainNode, tempoMap: TempoMap,
    startTime: number, endTime: number, waStartTime: number,
    mix: GainNode, trackBypass: string[], useLimiter = false
): TrackGraph {
    esconsole("Bypassing effects: " + JSON.stringify(trackBypass), ["DEBUG", "PLAYER"])

    // construct the effect graph
    const { effects, input: effectInput, output: effectOutput } = buildEffectGraph(context, track, tempoMap, startTime, endTime, waStartTime, trackBypass)
    effectOutput.connect(trackIndex === 0 ? out : mix)
    const trackGain = new GainNode(context)
    const clips: AudioBufferSourceNode[] = []
    // process each clip in the track
    for (const clipData of track.clips) {
        playClip(context, clipData, trackGain, tempoMap, startTime, endTime, waStartTime, clips)
    }

    // connect the track output to the effect tree
    if (trackIndex === 0) {
        // special case: mix track
        if (useLimiter) {
            // TODO: Apply limiter after effects, not before.
            const limiter = context.createDynamicsCompressor()
            limiter.threshold.value = -1
            limiter.knee.value = 0
            limiter.ratio.value = 10000 // high compression ratio
            limiter.attack.value = 0 // as fast as possible
            limiter.release.value = 0.1 // could be a bit shorter

            mix.connect(limiter)
            limiter.connect(effectInput ?? out)
        } else {
            mix.connect(effectInput ?? out)
        }
        trackGain.connect(out)
    } else {
        trackGain.connect(effectInput ?? mix)
    }

    return { clips, effects, output: trackGain }
}

// Schedule another stretch of playback (a loop pass) on an existing graph: new clip sources into the same tracks,
// and automation on the same effects. Effects keep running across passes, so their tails ring into the next pass.
export function schedulePass(
    context: BaseAudioContext, projectGraph: ProjectGraph, tracks: Track[], tempoMap: TempoMap,
    startTime: number, endTime: number, waStartTime: number
) {
    projectGraph.tracks.forEach((trackGraph, i) => {
        scheduleAutomation(trackGraph.effects, tracks[i], tempoMap, startTime, endTime, waStartTime)
        for (const clipData of tracks[i].clips) {
            playClip(context, clipData, trackGraph.output, tempoMap, startTime, endTime, waStartTime, trackGraph.clips)
        }
    })
}
