import { dbToFloat } from "./utils"

interface ParamInfo {
    default: number
    min: number
    max: number
    scale?: (x: number, info: ParamInfo) => number
}

// Parameter scaling functions
const linearScale = (min: number, max: number) =>
    (value: number, info: ParamInfo) => (value - info.min) / (info.max - info.min) * (max - min) + min
const millisecondsToSeconds = (ms: number) => ms / 1000
const percentToFraction = (percent: number) => percent / 100

export interface WrappedAudioParam {
    setValueAtTime(value: number, time: number): void
    linearRampToValueAtTime(value: number, time: number): void
    /** DAW per-parameter bypass: fall back to the default value. `fade` (seconds) avoids a click while playing. */
    setBypass(bypass: boolean, fade?: number): void
    getBypass(): boolean
}

/** Where a parameter's value is written: `param` gets `offset + scale * value`. */
export interface ParamTarget {
    param: AudioParam
    scale: number
    offset: number
}

interface ParamEvent {
    ramp: boolean
    value: number
    time: number
}

const toTarget = (target: AudioParam | ParamTarget) =>
    target instanceof AudioParam ? { param: target, scale: 1, offset: 0 } : target

// An effect parameter, written straight to its target AudioParams: `.value` while unautomated, and the script's
// automation is scheduled on them directly, so nothing runs on the audio thread except while a ramp is in progress.
// (This replaces two always-running ConstantSourceNodes and a gate gain per parameter.)
// The events are kept, so the DAW's per-parameter bypass can cancel them (falling back to the default) and
// re-apply them from the current time.
export class ScheduledParam implements WrappedAudioParam {
    private events: ParamEvent[] = []
    private targets: ParamTarget[] = []
    private bypassed = false

    // `beforeFirstEvent` runs when the parameter is first automated (to add targets lazily).
    constructor(private context: BaseAudioContext, readonly defaultValue: number,
        targets: (AudioParam | ParamTarget)[] = [], public beforeFirstEvent?: () => void) {
        for (const target of targets) this.addTarget(target)
    }

    /** Write this parameter to another AudioParam too, including any automation already scheduled. */
    addTarget(target: AudioParam | ParamTarget) {
        const t = toTarget(target)
        this.targets.push(t)
        t.param.value = t.offset + t.scale * this.defaultValue
        if (!this.bypassed) {
            for (const event of this.events) this.apply(t, event)
        }
    }

    /** Stop writing to `param` (cancels the automation scheduled on it; its value is left to the caller). */
    removeTarget(param: AudioParam) {
        param.cancelScheduledValues(0)
        this.targets = this.targets.filter(t => t.param !== param)
    }

    setValueAtTime(value: number, time: number) {
        this.schedule({ ramp: false, value, time })
    }

    linearRampToValueAtTime(value: number, time: number) {
        this.schedule({ ramp: true, value, time })
    }

    private schedule(event: ParamEvent) {
        if (this.events.length === 0 && this.beforeFirstEvent) {
            this.beforeFirstEvent()
            this.beforeFirstEvent = undefined
        }
        this.events.push(event)
        if (!this.bypassed) {
            for (const t of this.targets) this.apply(t, event)
        }
    }

    private apply(t: ParamTarget, { ramp, value, time }: ParamEvent) {
        const v = t.offset + t.scale * value
        if (ramp) {
            t.param.linearRampToValueAtTime(v, time)
        } else {
            t.param.setValueAtTime(v, time)
        }
    }

    /** The automation's value at `time`, following Web Audio's rules for steps and linear ramps. */
    private valueAt(time: number) {
        // Web Audio keeps events sorted by time (stable for equal times).
        const events = this.events.map((e, i) => ({ ...e, i })).sort((a, b) => a.time - b.time || a.i - b.i)
        let prev = { time: 0, value: this.defaultValue }
        for (const event of events) {
            if (event.time <= time) {
                prev = event
            } else {
                if (event.ramp) {
                    return prev.value + (event.value - prev.value) * (time - prev.time) / (event.time - prev.time)
                }
                break
            }
        }
        return prev.value
    }

    setBypass(bypass: boolean, fade = 0) {
        if (bypass === this.bypassed) return
        this.bypassed = bypass
        // Never automated: the value is the default either way.
        if (this.events.length === 0) return
        const now = this.context.currentTime
        const from = bypass ? this.valueAt(now) : this.defaultValue
        const end = now + fade
        const to = bypass ? this.defaultValue : this.valueAt(end)
        const rest = bypass ? [] : this.events.filter(e => e.time > end)
        for (const t of this.targets) {
            t.param.cancelScheduledValues(now)
            if (fade > 0) {
                t.param.setValueAtTime(t.offset + t.scale * from, now)
                t.param.linearRampToValueAtTime(t.offset + t.scale * to, end)
            } else {
                t.param.setValueAtTime(t.offset + t.scale * to, now)
            }
            // A ramp in progress continues from here along the same line.
            for (const event of rest) this.apply(t, event)
        }
    }

    getBypass() {
        return this.bypassed
    }
}

export class Effect {
    static DEFAULT_PARAM = ""
    static PARAMETERS: { [key: string]: ParamInfo } = { BYPASS: { default: 0.0, min: 0.0, max: 1.0 } }
    readonly parameters: { [key: string]: WrappedAudioParam } = {}
    context: BaseAudioContext
    input: GainNode
    // Subclasses connect their internal nodes to `output`.
    output: AudioNode
    // The effect's own output: its gain is the wet side of the BYPASS parameter (1 - BYPASS).
    protected wet: GainNode
    // The dry side of BYPASS (input * BYPASS). Only created once BYPASS is automated; until then it would be 0.
    private bypassDry?: GainNode
    // Where `connect` sent the effect's output.
    private destinations: AudioNode[] = []
    // Whole effect bypassed in the DAW (see updateBypass).
    private bypassed = false
    // Crossfader for live bypass toggles; created on the first one.
    private fader?: { wet: GainNode, dry: GainNode }
    // This information is needed to determine when all automations are bypassed (to bypass the effect itself).
    automations: Set<string> = new Set()

    // `inputIsOutput`: the effect is a single gain node, used as both input and output (VOLUME).
    constructor(context: BaseAudioContext, inputIsOutput = false) {
        this.context = context
        this.input = new GainNode(context)
        this.wet = inputIsOutput ? this.input : new GainNode(context)
        this.output = this.wet
        const bypass = this.setupParam("BYPASS")
        bypass.beforeFirstEvent = () => this.automateBypass(bypass)
    }

    // BYPASS is automated: crossfade the effect (wet = 1 - BYPASS) with its input (dry = BYPASS).
    protected automateBypass(bypass: ScheduledParam) {
        bypass.addTarget({ param: this.wet.gain, scale: -1, offset: 1 })
        this.bypassDry = new GainNode(this.context)
        bypass.addTarget(this.bypassDry.gain)
        this.input.connect(this.bypassDry)
        // Send it wherever the effect's output goes.
        if (this.fader) {
            this.bypassDry.connect(this.fader.wet)
        } else if (!this.bypassed) {
            for (const destination of this.destinations) this.bypassDry.connect(destination)
        }
    }

    connect(target: AudioNode) {
        this.destinations.push(target)
        for (const node of this.outputNodes()) node.connect(target)
    }

    destroy() {}

    /** A parameter's default value, scaled to the range its Web Audio nodes expect. */
    defaultValue(name: string) {
        const effectType = this.constructor as typeof Effect
        return effectType.scale(name, effectType.PARAMETERS[name].default)
    }

    static scale(parameter: string, value: number) {
        return (this.PARAMETERS[parameter].scale ?? (x => x))(value, this.PARAMETERS[parameter])
    }

    /** Set up a parameter that writes its value straight to `targets` (see ScheduledParam). */
    setupParam(name: string, ...targets: (AudioParam | ParamTarget)[]) {
        const param = new ScheduledParam(this.context, this.defaultValue(name), targets)
        this.parameters[name] = param
        return param
    }

    // The nodes carrying the effect's output.
    private tails() { return this.bypassDry ? [this.wet, this.bypassDry] : [this.wet] }

    // Nodes connected to the destinations in the current state.
    private outputNodes(): AudioNode[] {
        if (this.fader) return [this.fader.wet, this.fader.dry]
        return this.bypassed ? [this.input] : this.tails()
    }

    /**
     * Bypass the whole effect if all its automations are bypassed (the DAW's bypass buttons).
     * With `fade` (seconds, while playing) it crossfades between the effect and its input instead of switching,
     * so the toggle doesn't click. Otherwise (building the graph before it plays) it reconnects the input around
     * the effect.
     */
    updateBypass(fade = 0) {
        const bypass = [...this.automations].every(p => this.parameters[p].getBypass())
        if (bypass === this.bypassed) return
        const before = this.outputNodes()
        this.bypassed = bypass
        if (fade > 0 && !this.fader) {
            // From now on, route through a crossfader, starting from the state before this toggle.
            const wet = new GainNode(this.context, { gain: bypass ? 1 : 0 })
            const dry = new GainNode(this.context, { gain: bypass ? 0 : 1 })
            for (const node of this.tails()) node.connect(wet)
            this.input.connect(dry)
            this.fader = { wet, dry }
            this.reconnect(before)
        }
        if (this.fader) {
            const now = this.context.currentTime
            for (const [gain, to] of [[this.fader.wet.gain, bypass ? 0 : 1], [this.fader.dry.gain, bypass ? 1 : 0]] as const) {
                const from = gain.value
                gain.cancelScheduledValues(now)
                gain.setValueAtTime(from, now)
                gain.linearRampToValueAtTime(to, now + fade)
            }
        } else {
            this.reconnect(before)
        }
    }

    // Replace the connections from `before` to the destinations with the current state's output nodes.
    private reconnect(before: AudioNode[]) {
        for (const destination of this.destinations) {
            for (const node of before) node.disconnect(destination)
            for (const node of this.outputNodes()) node.connect(destination)
        }
    }
}

class MixableEffect extends Effect {
    static override PARAMETERS = { MIX: { min: 0.0, max: 1.0, default: 1.0 }, ...super.PARAMETERS }

    constructor(context: BaseAudioContext) {
        super(context)
        const wetLevel = new GainNode(context)
        wetLevel.connect(this.output)
        this.output = wetLevel // for subclasses

        // wet = MIX, dry = 1 - MIX. At MIX = 1 (most effects' default) there is no dry signal, so the dry gain is
        // only created if MIX is automated or defaults to something else.
        const mix = this.setupParam("MIX", wetLevel.gain)
        const addDry = () => {
            const dryLevel = new GainNode(context)
            this.input.connect(dryLevel)
            dryLevel.connect(this.wet)
            mix.addTarget({ param: dryLevel.gain, scale: -1, offset: 1 })
        }
        if (mix.defaultValue === 1) {
            mix.beforeFirstEvent = addDry
        } else {
            addDry()
        }
    }
}

export class VolumeEffect extends Effect {
    static override DEFAULT_PARAM = "GAIN"
    static override PARAMETERS = { GAIN: { default: 0.0, min: -60, max: 12, scale: dbToFloat }, ...super.PARAMETERS }
    private gain: ScheduledParam

    // A single gain node, unless BYPASS is automated.
    constructor(context: BaseAudioContext) {
        super(context, true)
        this.gain = this.setupParam("GAIN", this.input.gain)
    }

    protected override automateBypass(bypass: ScheduledParam) {
        // BYPASS needs the signal before the volume: split into input -> volume -> wet.
        const volume = new GainNode(this.context)
        this.gain.removeTarget(this.input.gain)
        this.input.gain.value = 1
        this.gain.addTarget(volume.gain)
        this.wet = new GainNode(this.context)
        this.input.connect(volume).connect(this.wet)
        this.output = this.wet
        // Called while the graph is built, before anything is connected to the effect's output.
        super.automateBypass(bypass)
    }
}

export class DelayEffect extends MixableEffect {
    static override DEFAULT_PARAM = "DELAY_TIME"
    static override PARAMETERS = {
        DELAY_TIME: { min: 0.0, max: 4000.0, default: 300, scale: millisecondsToSeconds },
        DELAY_FEEDBACK: { min: -120.0, max: -1.0, default: -5.0, scale: dbToFloat },
        ...super.PARAMETERS,
        MIX: { ...super.PARAMETERS.MIX, default: 0.5 },
    }

    constructor(context: BaseAudioContext) {
        super(context)
        const delay = new DelayNode(context)
        const feedback = new GainNode(context)
        this.input.connect(delay)
        delay.connect(feedback)
        delay.connect(this.output)
        feedback.connect(delay)

        this.setupParam("DELAY_TIME", delay.delayTime)
        this.setupParam("DELAY_FEEDBACK", feedback.gain)
    }
}

export class FilterEffect extends MixableEffect {
    static override DEFAULT_PARAM = "FILTER_FREQ"
    static override PARAMETERS = {
        FILTER_FREQ: { min: 20.0, max: 20000.0, default: 1000.0 },
        FILTER_RESONANCE: { min: 0.0, max: 1.0, default: 0.8, scale: linearScale(1, 5) },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const filter = new BiquadFilterNode(context, { type: "lowpass" })
        this.input.connect(filter)
        filter.connect(this.output)

        this.setupParam("FILTER_FREQ", filter.frequency)
        this.setupParam("FILTER_RESONANCE", filter.Q)
    }
}

export class CompressorEffect extends Effect {
    static override DEFAULT_PARAM = "COMPRESSOR_THRESHOLD"
    static override PARAMETERS = {
        COMPRESSOR_THRESHOLD: { min: -30.0, max: 0.0, default: -18.0 },
        COMPRESSOR_RATIO: { min: 1.0, max: 100.0, default: 10.0 },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const compressor = new DynamicsCompressorNode(context, { attack: 0.01, release: 0.150, knee: 3.0 })
        this.input.connect(compressor)
        compressor.connect(this.output)

        this.setupParam("COMPRESSOR_RATIO", compressor.ratio)
        this.setupParam("COMPRESSOR_THRESHOLD", compressor.threshold)
    }
}

export class PanEffect extends Effect {
    static override DEFAULT_PARAM = "LEFT_RIGHT"
    static override PARAMETERS = {
        LEFT_RIGHT: { min: -100.0, max: 100.0, default: 0.0, scale: linearScale(-1, 1) },
        ...super.PARAMETERS,
    }

    // Pre-Refactoring comment:
    // "Currently the splitter node is not being used since sox returns mono.
    //  But I am keeping it commented for future use."
    constructor(context: AudioContext) {
        super(context)
        const panLeft = new GainNode(context, { gain: 0.5 })
        const panRight = new GainNode(context, { gain: 0.5 })
        // const splitter = context.createChannelSplitter(2)
        const merger = new ChannelMergerNode(context, { numberOfInputs: 2 })
        // this.input.connect(node.splitter)
        // splitter.connect(panLeft, 0)
        // splitter.connect(panRight, 1)
        this.input.connect(panLeft)
        this.input.connect(panRight)
        panLeft.connect(merger, 0, 0)
        panRight.connect(merger, 0, 1)
        merger.connect(this.output)

        // left = 0.5 - 0.5 * LEFT_RIGHT, right = 0.5 + 0.5 * LEFT_RIGHT
        this.setupParam("LEFT_RIGHT", { param: panLeft.gain, scale: -0.5, offset: 0.5 }, { param: panRight.gain, scale: 0.5, offset: 0.5 })
    }
}

export class BandpassEffect extends MixableEffect {
    static override DEFAULT_PARAM = "BANDPASS_FREQ"
    static override PARAMETERS = {
        BANDPASS_FREQ: { min: 20.0, max: 20000.0, default: 800.0 },
        BANDPASS_WIDTH: { min: 0.0, max: 1.0, default: 0.5, scale: linearScale(1, 5) },
        BANDPASS_RESONANCE: { min: 0.0, max: 1.0, default: 0.5, scale: linearScale(1, 5) },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const bandpass = new BiquadFilterNode(context, { type: "bandpass" })
        this.input.connect(bandpass)
        bandpass.connect(this.output)

        this.setupParam("BANDPASS_FREQ", bandpass.frequency)

        // BANDPASS_WIDTH and BANDPASS_RESONANCE both set the filter's Q: their values add up. The first of the two to
        // be automated is scheduled on Q itself (offset by the other's default). If the other is automated too, it
        // goes through a ConstantSourceNode added to Q, carrying the difference from its default.
        const [width, resonance] = ["BANDPASS_WIDTH", "BANDPASS_RESONANCE"].map(name => {
            const param = new ScheduledParam(context, this.defaultValue(name), [], () => automate(param))
            this.parameters[name] = param
            return param
        })
        bandpass.Q.value = width.defaultValue + resonance.defaultValue
        let qTaken = false
        const automate = (param: ScheduledParam) => {
            if (!qTaken) {
                qTaken = true
                const other = param === width ? resonance : width
                param.addTarget({ param: bandpass.Q, scale: 1, offset: other.defaultValue })
            } else {
                const delta = new ConstantSourceNode(context, { offset: 0 })
                delta.connect(bandpass.Q)
                delta.start()
                this.sources.push(delta)
                param.addTarget({ param: delta.offset, scale: 1, offset: -param.defaultValue })
            }
        }
    }

    sources: ConstantSourceNode[] = []

    override destroy() {
        super.destroy()
        for (const source of this.sources) source.stop()
    }
}

export class Eq3BandEffect extends MixableEffect {
    static override DEFAULT_PARAM = "EQ3BAND_LOWGAIN"
    static override PARAMETERS = {
        EQ3BAND_LOWGAIN: { min: -24.0, max: 18.0, default: 0.0 },
        EQ3BAND_LOWFREQ: { min: 20.0, max: 20000.0, default: 200.0 },
        EQ3BAND_MIDGAIN: { min: -24.0, max: 18.0, default: 0.0 },
        EQ3BAND_MIDFREQ: { min: 20.0, max: 20000.0, default: 200.0 },
        EQ3BAND_HIGHGAIN: { min: -24.0, max: 18.0, default: 0.0 },
        EQ3BAND_HIGHFREQ: { min: 20.0, max: 20000.0, default: 200.0 },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const lowshelf = new BiquadFilterNode(context, { type: "lowshelf" })
        const midpeak = new BiquadFilterNode(context, { type: "peaking" })
        const highshelf = new BiquadFilterNode(context, { type: "highshelf" })
        this.input.connect(lowshelf)
        lowshelf.connect(midpeak)
        midpeak.connect(highshelf)
        highshelf.connect(this.output)

        this.setupParam("EQ3BAND_LOWGAIN", lowshelf.gain)
        this.setupParam("EQ3BAND_LOWFREQ", lowshelf.frequency)
        this.setupParam("EQ3BAND_MIDGAIN", midpeak.gain)
        this.setupParam("EQ3BAND_MIDFREQ", midpeak.frequency)
        this.setupParam("EQ3BAND_HIGHGAIN", highshelf.gain)
        this.setupParam("EQ3BAND_HIGHFREQ", highshelf.frequency)
    }
}

export class ChorusEffect extends MixableEffect {
    static override DEFAULT_PARAM = "CHORUS_LENGTH"
    static override PARAMETERS = {
        CHORUS_LENGTH: { min: 1.0, max: 250.0, default: 15.0, scale: millisecondsToSeconds },
        CHORUS_NUMVOICES: { min: 1.0, max: 8.0, default: 1.0 },
        CHORUS_RATE: { min: 0.1, max: 16.0, default: 0.5 },
        // scale by a factor of 1000. Essentially, it scales the amplitude of the LFO. This has to be scaled down
        // to get a realistic effect as we are modulating delay values.
        CHORUS_MOD: { min: 0.0, max: 1.0, default: 0.7, scale: (x: number) => x / 1000 },
        ...super.PARAMETERS,
    }

    static MAX_VOICES = 8

    constructor(context: AudioContext) {
        super(context)
        const inputDelay = [...Array(ChorusEffect.MAX_VOICES)].map(_ => context.createDelay())
        const inputDelayGain = [...Array(ChorusEffect.MAX_VOICES)].map(_ => context.createGain())
        const lfo = new OscillatorNode(context)
        const lfoGain = new GainNode(context)
        // Only the first delay node (voice) is active initially.
        const voiceGains = inputDelayGain.map((g, i) => new ScheduledParam(context, i === 0 ? 1 : 0, [g.gain]))
        lfo.start()
        lfo.connect(lfoGain)
        for (let i = 0; i < ChorusEffect.MAX_VOICES; i++) {
            this.input.connect(inputDelay[i])
            // LFO controls the delay time of each node
            lfoGain.connect(inputDelay[i].delayTime)
            inputDelay[i].connect(inputDelayGain[i])
            inputDelayGain[i].connect(this.output)
        }

        this.setupParam("CHORUS_LENGTH", ...inputDelay.map(d => d.delayTime))
        this.parameters.CHORUS_NUMVOICES = {
            // Presumably this should also set the deactivated voices' gain to 0,
            // but the pre-Refactor code doesn't do that, so this doesn't either.
            setValueAtTime(value: number, time: number) {
                for (let i = 0; i < value; i++) {
                    voiceGains[i].setValueAtTime(1, time)
                }
            },
            linearRampToValueAtTime(value: number, time: number) {
                for (let i = 0; i < value; i++) {
                    voiceGains[i].linearRampToValueAtTime(1, time)
                }
            },
            setBypass(bypass: boolean, fade?: number) {
                voiceGains.map((g: WrappedAudioParam) => g.setBypass(bypass, fade))
            },
            getBypass() {
                return voiceGains[0].getBypass()
            },
        }
        this.setupParam("CHORUS_RATE", lfo.frequency)
        this.setupParam("CHORUS_MOD", lfoGain.gain)
    }
}

export class FlangerEffect extends MixableEffect {
    static override DEFAULT_PARAM = "FLANGER_LENGTH"
    static override PARAMETERS = {
        FLANGER_LENGTH: { min: 0.0, max: 200.0, default: 6.0, scale: millisecondsToSeconds },
        FLANGER_FEEDBACK: { min: -80.0, max: -1.0, default: -50.0, scale: dbToFloat },
        FLANGER_RATE: { min: 0.001, max: 100.0, default: 0.6 },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const inputDelay = new DelayNode(context)
        const feedback = new GainNode(context)
        const lfo = new OscillatorNode(context)
        // Pre-Refactor comment: "FIXED!? No parameter to change this??"
        const lfoGain = new GainNode(context, { gain: 0.003 })
        lfo.start()
        this.input.connect(inputDelay)
        lfo.connect(lfoGain)
        // LFO controls the delay time of the delay element
        lfoGain.connect(inputDelay.delayTime)
        inputDelay.connect(this.output)
        inputDelay.connect(feedback)
        feedback.connect(inputDelay)

        this.setupParam("FLANGER_LENGTH", inputDelay.delayTime)
        this.setupParam("FLANGER_FEEDBACK", feedback.gain)
        this.setupParam("FLANGER_RATE", lfo.frequency)
    }
}

export class PhaserEffect extends MixableEffect {
    static override DEFAULT_PARAM = "PHASER_RATE"
    static override PARAMETERS = {
        PHASER_RATE: { min: 0.0, max: 10.0, default: 0.5 },
        PHASER_FEEDBACK: { min: -120.0, max: -1.0, default: -3.0, scale: dbToFloat },
        PHASER_RANGEMIN: { min: 40.0, max: 20000.0, default: 440.0 },
        PHASER_RANGEMAX: { min: 40.0, max: 20000.0, default: 1600.0 },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const lfo = new OscillatorNode(context)
        const feedback = new GainNode(context)
        // Create a 4 stage all pass filter.
        const allpass = [...Array(4)].map(_ => new BiquadFilterNode(context, { type: "allpass" }))
        const shortDelay = new DelayNode(context, { delayTime: 1 / context.sampleRate })
        // Pre-Refactor comment: "FIXED!? No parameter to change this??"
        const lfoGain = new GainNode(context, { gain: 300 })
        lfo.start()
        lfo.connect(lfoGain)
        let lastNode = this.input
        for (const filter of allpass) {
            lfoGain.connect(filter.frequency)
            lastNode.connect(filter)
            lastNode = filter
        }
        allpass[3].connect(this.output)
        allpass[3].connect(feedback)
        feedback.connect(shortDelay) // avoid zero-delay cycle
        shortDelay.connect(allpass[0])

        this.setupParam("PHASER_RANGEMIN", allpass[0].frequency, allpass[1].frequency)
        this.setupParam("PHASER_RANGEMAX", allpass[2].frequency, allpass[3].frequency)
        this.setupParam("PHASER_FEEDBACK", feedback.gain)
        this.setupParam("PHASER_RATE", lfo.frequency)
    }
}

export class TremoloEffect extends MixableEffect {
    static override DEFAULT_PARAM = "TREMOLO_FREQ"
    static override PARAMETERS = {
        TREMOLO_FREQ: { min: 0.0, max: 100.0, default: 4.0 },
        TREMOLO_AMOUNT: { min: -60.0, max: 0.0, default: -6.0, scale: dbToFloat },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const lfo = new OscillatorNode(context)
        const lfoGain = new GainNode(context)
        // Pre-Refactor comment: "FIXED!? No parameter to change this??"
        const feedback = new GainNode(context, { gain: 0.2 }) // "Some initial value"
        const shortDelay = new DelayNode(context, { delayTime: 1 / context.sampleRate })
        const inputGain = new GainNode(context)
        lfo.start()
        this.input.connect(inputGain)
        lfo.connect(lfoGain)
        inputGain.connect(this.output)
        inputGain.connect(feedback)
        feedback.connect(shortDelay) // avoid zero-delay cycle
        shortDelay.connect(inputGain)
        lfoGain.connect(inputGain.gain)

        this.setupParam("TREMOLO_FREQ", lfo.frequency)
        this.setupParam("TREMOLO_AMOUNT", lfoGain.gain)
    }
}

export class DistortionEffect extends MixableEffect {
    static override DEFAULT_PARAM = "DISTO_GAIN"
    static override PARAMETERS = {
        DISTO_GAIN: { min: 0.0, max: 50.0, default: 20.0, scale: linearScale(0, 1) },
        ...super.PARAMETERS,
        MIX: { ...super.PARAMETERS.MIX, default: 0.5 },
    }

    constructor(context: AudioContext) {
        super(context)
        const waveshaper = new WaveShaperNode(context)
        const preGain = new GainNode(context, { gain: 3 })
        const postGain = new GainNode(context, { gain: Math.pow(1 / preGain.gain.value, 0.6) })
        // Define nonlinear distortion curve.
        const k = preGain.gain.value * 100
        const n = 22050
        const curve = new Float32Array(n)
        const deg = Math.PI / 180
        for (let i = 0; i < n; i++) {
            const x = i * 2 / n - 1
            curve[i] = (3 + k) * x * 20 * deg / (Math.PI + k * Math.abs(x))
        }
        waveshaper.curve = curve
        this.input.connect(preGain)
        preGain.connect(waveshaper)
        waveshaper.connect(postGain)
        postGain.connect(this.output)
        // TODO: DISTO_GAIN is apparently an alias for MIX, per the old code. Can we get rid of this?
        this.parameters.DISTO_GAIN = this.parameters.MIX
    }
}

export class PitchshiftEffect extends MixableEffect {
    static override DEFAULT_PARAM = "PITCHSHIFT_SHIFT"
    static override PARAMETERS = { PITCHSHIFT_SHIFT: { min: -12.0, max: 12.0, default: 0.0 }, ...super.PARAMETERS }
    shifter: AudioWorkletNode | null

    constructor(context: AudioContext) {
        super(context)
        this.shifter = new AudioWorkletNode(context, "pitchshifter", { channelCount: 1, channelCountMode: "explicit" })
        this.input.connect(this.shifter)
        this.shifter.connect(this.output)

        this.setupParam("PITCHSHIFT_SHIFT", this.shifter.parameters.get("shift")!)
    }

    override destroy() {
        if (this.shifter) {
            this.shifter.port.postMessage("destroy")
            this.shifter.disconnect()
            this.shifter = null
        } else {
            console.error("destroy() called twice; should never happen.")
        }
    }
}

export class TempoEffect extends Effect {
    static override DEFAULT_PARAM = "TEMPO"
    static override PARAMETERS = { TEMPO: { min: 45, max: 220, default: 0 } }
    // Dummy effect, handled outside of Web Audio graph.
}

export class RingmodEffect extends MixableEffect {
    static override DEFAULT_PARAM = "RINGMOD_MODFREQ"
    static override PARAMETERS = {
        RINGMOD_MODFREQ: { min: 0.0, max: 100.0, default: 40.0 },
        RINGMOD_FEEDBACK: { min: 0.0, max: 100.0, default: 0.0, scale: percentToFraction },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const lfo = new OscillatorNode(context)
        const feedback = new GainNode(context)
        const shortDelay = new DelayNode(context, { delayTime: 1 / context.sampleRate })
        // Pre-Refactor commment: "FIXED!? Looks like we don't need to control depth of ring modulation"
        const ringGain = new GainNode(context, { gain: 1.0 })
        const inputGain = new GainNode(context)
        lfo.start()
        this.input.connect(inputGain)
        lfo.connect(ringGain)
        inputGain.connect(this.output)
        inputGain.connect(feedback)
        feedback.connect(shortDelay) // avoid zero-delay cycle
        shortDelay.connect(inputGain)
        ringGain.connect(inputGain.gain)

        this.setupParam("RINGMOD_MODFREQ", lfo.frequency)
        this.setupParam("RINGMOD_FEEDBACK", feedback.gain)
    }
}

export class WahEffect extends MixableEffect {
    static override DEFAULT_PARAM = "WAH_POSITION"
    static override PARAMETERS = {
        // position of 0 to 1 must sweep frequencies in a certain range, say 350Hz to 10Khz
        WAH_POSITION: { min: 0.0, max: 1.0, default: 0.0, scale: linearScale(350, 10000) },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const bandpass = new BiquadFilterNode(context, { type: "bandpass", Q: 1.25 })
        this.input.connect(bandpass)
        bandpass.connect(this.output)

        this.setupParam("WAH_POSITION", bandpass.frequency)
    }
}

export class ReverbEffect extends MixableEffect {
    static override DEFAULT_PARAM = "REVERB_DAMPFREQ"
    static override PARAMETERS = {
        REVERB_TIME: { min: 0.0, max: 4000, default: 3500, scale: (t: number) => ((0.8 / 4000) * (t - 4000)) + 0.8 },
        REVERB_DAMPFREQ: { min: 200, max: 18000, default: 8000 },
        ...super.PARAMETERS,
    }

    constructor(context: AudioContext) {
        super(context)
        const reverb = Freeverb(context) as any
        // TODO: These statements were here pre-Refactor, but I'm quite sure they don't do anything!
        reverb.roomSize = 0.1
        reverb.dampening = 3000
        this.input.connect(reverb)
        reverb.connect(this.output)

        this.setupParam("REVERB_TIME", ...reverb.combFilters.map((f: any) => f.resonance))
        this.setupParam("REVERB_DAMPFREQ", ...reverb.combFilters.map((f: any) => f.dampening))
    }
}

// Looks like the functions below originally came from an old version of Tone.js?
// Whoever brought it over here did not leave a link nor attribution...
// TODO: Fix this.
const COMB_FILTER_TUNINGS = [1557 / 48000, 1617 / 48000, 1491 / 48000, 1422 / 48000, 1277 / 48000, 1356 / 48000, 1188 / 48000, 1116 / 48000]
const ALLPASS_FILTER_FREQUENCIES = [225, 556, 441, 341]

const Freeverb = (context: AudioContext) => {
    const node: GainNode & { combFilters?: AudioNode[] } = new GainNode(context, { channelCountMode: "explicit", channelCount: 2 })
    const output = new GainNode(context)
    const merger = new ChannelMergerNode(context, { numberOfInputs: 2 })
    const splitter = new ChannelSplitterNode(context, { numberOfOutputs: 2 })
    const highpass = new BiquadFilterNode(context, { type: "highpass", frequency: 200 })

    node.connect(output)
    node.connect(splitter)
    merger.connect(highpass)
    highpass.connect(output)

    const combFilters = []
    const allpassFiltersL = []
    const allpassFiltersR = []

    // all pass filter on left
    for (let l = 0; l < ALLPASS_FILTER_FREQUENCIES.length; l++) {
        const allpassL = new BiquadFilterNode(context, { type: "allpass", frequency: ALLPASS_FILTER_FREQUENCIES[l] })
        allpassFiltersL.push(allpassL)
        if (allpassFiltersL[l - 1]) {
            allpassFiltersL[l - 1].connect(allpassL)
        }
    }

    // all pass filter on right
    for (let r = 0; r < ALLPASS_FILTER_FREQUENCIES.length; r++) {
        const allpassR = new BiquadFilterNode(context, { type: "allpass" })
        allpassR.frequency.value = ALLPASS_FILTER_FREQUENCIES[r] + 23 / 48000 // For stereo spread
        allpassFiltersR.push(allpassR)
        if (allpassFiltersR[r - 1]) {
            allpassFiltersR[r - 1].connect(allpassR)
        }
    }

    allpassFiltersL[allpassFiltersL.length - 1].connect(merger, 0, 0)
    allpassFiltersR[allpassFiltersR.length - 1].connect(merger, 0, 1)

    // comb filters
    for (let c = 0; c < COMB_FILTER_TUNINGS.length; c++) {
        const combFilterNode = LowpassCombFilter(context)
        combFilterNode.delayTime.value = COMB_FILTER_TUNINGS[c]
        if (c < COMB_FILTER_TUNINGS.length / 2) {
            splitter.connect(combFilterNode, 0)
            combFilterNode.connect(allpassFiltersL[0])
        } else {
            splitter.connect(combFilterNode, 1)
            combFilterNode.connect(allpassFiltersR[0])
        }
        combFilters.push(combFilterNode)
    }

    node.connect = output.connect.bind(output)
    node.disconnect = output.disconnect.bind(output)
    node.combFilters = combFilters
    return node
}

const LowpassCombFilter = (context: AudioContext) => {
    const node: DelayNode & { dampening?: AudioParam, resonance?: AudioParam } = new DelayNode(context, { delayTime: 0.1 })
    const output = new BiquadFilterNode(context, { type: "lowpass", Q: 0.15 })
    const feedback = new GainNode(context)
    node.dampening = output.frequency
    node.resonance = feedback.gain
    node.resonance.value = 0.5
    node.connect(output)
    output.connect(feedback)
    feedback.connect(node)
    return node
}
