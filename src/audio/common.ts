// Common types & functions used by `player` and `renderer`
import { buildEffectGraph } from "./effects"
import { Effect } from "./effectlibrary"
import { Clip, Track } from "common"
import esconsole from "../esconsole"
import { TempoMap } from "../app/tempo"

export interface ProjectGraph {
    tracks: TrackGraph[]
    mix: GainNode
    // Set by clearAudioGraph: a pending release (the graph is ringing out), or true once released.
    releaseTimer?: number
    released?: boolean
}

export interface TrackGraph {
    clips: AudioBufferSourceNode[]
    effects: { [key: string]: Effect }
    output: GainNode
}

// Longest effect tail to wait for when ringing out (a DELAY with high feedback could otherwise ring for minutes).
export const MAX_TAIL_TIME = 8

// Graphs whose inputs have stopped but whose effect tails are still ringing.
const ringingGraphs = new Set<ProjectGraph>()

export const getRingingGraphCount = () => ringingGraphs.size

// Stop a project graph's clips at `delay` seconds from now and release the graph.
// ringOut = false: cut the output at that moment (pause, stop).
// ringOut = true: let effect tails (e.g. reverb, delay) ring on after the clips stop, then release the graph once the
// longest tail has died out. Used at loop passes and at the end of the song.
// Safe to call more than once: a later cut stops a graph that is ringing out.
export function clearAudioGraph(projectGraph: ProjectGraph, delay = 0, ringOut = false) {
    if (projectGraph.released) return
    if (projectGraph.releaseTimer !== undefined) {
        if (ringOut) return // already ringing out
        window.clearTimeout(projectGraph.releaseTimer)
    } else {
        stopInputs(projectGraph, delay)
    }

    if (ringOut) {
        const tail = Math.min(MAX_TAIL_TIME, Math.max(0, ...projectGraph.tracks.flatMap(
            track => Object.values(track.effects).map(effect => effect.tailTime()))))
        ringingGraphs.add(projectGraph)
        projectGraph.releaseTimer = window.setTimeout(() => releaseGraph(projectGraph), (delay + tail) * 1000)
    } else {
        // Use the graph's own context: the renderer clears graphs built on an OfflineAudioContext.
        projectGraph.mix.gain.setValueAtTime(0, projectGraph.mix.context.currentTime + delay)
        projectGraph.releaseTimer = window.setTimeout(() => releaseGraph(projectGraph), delay * 1000)
    }
}

// Cut every graph that is still ringing out (e.g. on pause).
export function cutRingingGraphs() {
    for (const graph of ringingGraphs) {
        clearAudioGraph(graph)
    }
}

// Stop the clips and silence the track inputs, so effects receive no new audio.
function stopInputs(projectGraph: ProjectGraph, delay: number) {
    const time = projectGraph.mix.context.currentTime + delay
    for (const track of projectGraph.tracks) {
        track.output.gain.setValueAtTime(0, time)
        for (const source of track.clips) {
            if (source !== undefined) {
                source.stop(time)
                window.setTimeout(() => source.disconnect(), delay * 1000)
            }
        }
    }
}

// Detach everything from the master output so the graph stops being processed and can be collected.
function releaseGraph(projectGraph: ProjectGraph) {
    ringingGraphs.delete(projectGraph)
    projectGraph.released = true
    for (const track of projectGraph.tracks) {
        for (const effect of Object.values(track.effects)) {
            effect.destroy()
        }
        track.output.disconnect()
    }
    projectGraph.mix.disconnect()
}

function playClip(context: BaseAudioContext, clip: Clip, trackGain: GainNode, tempoMap: TempoMap, startTime: number, endTime: number, waStartTime: number) {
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
    return source
}

export function playTrack(
    context: BaseAudioContext,
    trackIndex: number, track: Track, out: GainNode, tempoMap: TempoMap,
    startTime: number, endTime: number, waStartTime: number,
    mix: GainNode, trackBypass: string[], useLimiter = false
): TrackGraph {
    esconsole("Bypassing effects: " + JSON.stringify(trackBypass), ["DEBUG", "PLAYER"])

    // construct the effect graph
    const { effects, input: effectInput, output: effectOutput } = buildEffectGraph(context, track, tempoMap, startTime, waStartTime, trackBypass)
    effectOutput.connect(trackIndex === 0 ? out : mix)
    const trackGain = new GainNode(context)
    const clips = []
    // process each clip in the track
    for (const clipData of track.clips) {
        const clip = playClip(context, clipData, trackGain, tempoMap, startTime, endTime, waStartTime)
        if (clip) clips.push(clip)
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
