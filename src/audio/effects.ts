// Construct Web Audio node graphs for effects and schedule automation
import { TempoMap } from "../app/tempo"
import { Track } from "common"
import esconsole from "../esconsole"
import {
    Effect, BandpassEffect, ChorusEffect, CompressorEffect, DelayEffect, DistortionEffect,
    Eq3BandEffect, FilterEffect, FlangerEffect, PanEffect, PhaserEffect, PitchshiftEffect,
    ReverbEffect, RingmodEffect, TempoEffect, TremoloEffect, VolumeEffect, WahEffect,
} from "./effectlibrary"

export const EFFECT_MAP: { [key: string]: typeof Effect } = {
    TEMPO: TempoEffect,
    VOLUME: VolumeEffect,
    DELAY: DelayEffect,
    FILTER: FilterEffect,
    COMPRESSOR: CompressorEffect,
    PAN: PanEffect,
    BANDPASS: BandpassEffect,
    EQ3BAND: Eq3BandEffect,
    CHORUS: ChorusEffect,
    FLANGER: FlangerEffect,
    PHASER: PhaserEffect,
    TREMOLO: TremoloEffect,
    DISTORTION: DistortionEffect,
    PITCHSHIFT: PitchshiftEffect,
    RINGMOD: RingmodEffect,
    WAH: WahEffect,
    REVERB: ReverbEffect,
}

// Build an audio node graph for a track's effects and schedule its automation from `startTime` to `endTime`.
export function buildEffectGraph(
    context: BaseAudioContext, track: Track, tempoMap: TempoMap,
    startTime: number, endTime: number, waStartTime: number, bypassedEffects: string[]
) {
    const graph = createEffectGraph(context, track, bypassedEffects)
    scheduleAutomation(graph.effects, track, tempoMap, startTime, endTime, waStartTime)
    return graph
}

// Build the audio node graph for a track's effects, without scheduling any automation.
export function createEffectGraph(context: BaseAudioContext, track: Track, bypassedEffects: string[]) {
    esconsole("Building audio node graph", "debug")

    // Only one effect is needed per automation track.
    // This keeps track of the effects we have already created.
    const effects: { [key: string]: Effect } = {}

    // Audio node graph can be constructed like a linked list
    let firstNode: AudioNode | undefined
    // Shim to avoid special flags & cases in first iteration.
    let lastNode = { connect(target: AudioNode) { firstNode = target } }

    // Site of the Great Refactoring, in which a for loop of 1,633 lines was reformed down to 127
    // (including this comment, with another 152 lines of code in another module).
    // Before the Great Refactoring, there were a number of mysterious exceptions in the code.
    // These have been preserved, just in case they are significant or our users have scripts that expect them.
    // However, we should rid ourselves of these as soon as we can determine that it is safe to do so.
    // Some exceptions have been removed since the original Great Refactoring. The remaining ones are:
    // - In the "Apply defaults" sections, Eq3Band skips EQ3BAND_HIGHFREQ.
    //   This seems probably unintentional. There's also something weird in Eq3Band creation where the high freq is set to 0.
    // - Distortion's DISTO_GAIN is basically an alias for MIX, with the result that some logic is skipped
    //   when setting one or the other (presumably to avoid overwriting whichever parameter was just set).
    for (const [effect, automations] of Object.entries(track.effects)) {
        if (effect === "TEMPO") {
            // Dummy effect, not handled in audio graph.
            continue
        }

        const EffectType = EFFECT_MAP[effect]
        // Create node for effect.
        const node = new EffectType(context)
        lastNode.connect(node.input)

        for (const parameter of Object.keys(automations)) {
            node.automations.add(parameter)
            // Bypass parameter automation if requested
            const fullName = effect + "-" + parameter
            if (bypassedEffects.includes(fullName)) {
                esconsole("Bypassed effect: " + fullName, "debug")
                node.parameters[parameter].setBypass(true)
            }
        }
        node.updateBypass()
        effects[effect] = node
        lastNode = node
    }

    return { effects, input: firstNode, output: lastNode }
}

// Schedule a track's effect automation for one stretch of playback: song time `startTime` to `endTime`,
// with `startTime` heard at context time `waStartTime`.
// Nothing is scheduled after `endTime`, so a loop can schedule each pass on the same effects:
// a ramp that crosses the loop end stops at the value it reaches there, and the next pass starts from its own
// starting value at that same moment.
export function scheduleAutomation(
    effects: { [key: string]: Effect }, track: Track, tempoMap: TempoMap,
    startTime: number, endTime: number, waStartTime: number
) {
    const endTimeWA = waStartTime + endTime - startTime
    for (const [effect, automations] of Object.entries(track.effects)) {
        if (effect === "TEMPO") continue
        const EffectType = EFFECT_MAP[effect]
        const node = effects[effect]

        for (const [parameter, envelope] of Object.entries(automations)) {
            const param = node.parameters[parameter]

            // Find most recent point and upcoming point. (Ignore earlier points.)
            let i, nextPoint
            let prevPoint = envelope[0]
            for (i = 1; i < envelope.length; i++) {
                if (tempoMap.measureToTime(envelope[i].measure) > startTime) {
                    nextPoint = envelope[i]
                    break
                }
                prevPoint = envelope[i]
            }

            let lastShape = prevPoint.shape
            // Scale values from the ranges the user passes into the API to the ranges our Web Audio nodes expect.
            let lastValue = EffectType.scale(parameter, prevPoint.value)
            if (lastShape === "linear" && nextPoint !== undefined) {
                // Interpolate between previous point and next point, in scaled units: Web Audio ramps linearly in
                // those (e.g. in gain, not dB), so this is the value the ramp passes through at `startTime`.
                const prevTime = tempoMap.measureToTime(prevPoint.measure)
                const nextTime = tempoMap.measureToTime(nextPoint.measure)
                const frac = (startTime - prevTime) / (nextTime - prevTime)
                lastValue += frac * (EffectType.scale(parameter, nextPoint.value) - lastValue)
            }
            let lastTime = waStartTime
            param.setValueAtTime(lastValue, waStartTime)

            // Schedule future points, up to `endTime`.
            for (; i < envelope.length; i++) {
                const time = waStartTime + tempoMap.measureToTime(envelope[i].measure) - startTime
                const value = EffectType.scale(parameter, envelope[i].value)
                if (time > endTimeWA) {
                    if (lastShape !== "square") {
                        // End a ramp that crosses `endTime` at the value it reaches there.
                        const frac = (endTimeWA - lastTime) / (time - lastTime)
                        param.linearRampToValueAtTime(lastValue + frac * (value - lastValue), endTimeWA)
                    }
                    break
                }
                if (lastShape === "square") {
                    param.setValueAtTime(value, time)
                } else {
                    param.linearRampToValueAtTime(value, time)
                }
                lastShape = envelope[i].shape
                lastValue = value
                lastTime = time
            }
        }
    }
}
