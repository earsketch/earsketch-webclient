# Effect Refactors: Making Each Effect Cheaper

One section per effect: what it builds today, where the cost goes, and how to make it cheaper, with before and
after audio graphs. Builds on `effect-graph.md` (how the graph is built, the building blocks, the refactor
stages) and on the measurements in `process.md` (experiments 2, 7 and 9, and the REVERB worklet and shared bus
entries on `audio-perf-fix-reverb-worklet-bus`). Code references are to `src/audio/effectlibrary.ts` unless noted.

Each section marks its changes as **same sound** (should pass an offline render comparison against today's
graph) or **changes the sound** (needs a listening check and team sign-off). Projected costs come from adding up
experiment 9's per-node costs (9b), not from measuring the refactored effect, so treat them as estimates until
benchmarked with `bench/effect-bench.html`.

Contents:

- [Every effect, counted](#every-effect-counted)
- [How scripts use each effect](#how-scripts-use-each-effect)
- [Shared changes: the wrapper and parameters](#shared-changes-the-wrapper-and-parameters)
- One section per effect, in table order: [VOLUME](#volume), [PAN](#pan), [COMPRESSOR](#compressor),
  [DISTORTION](#distortion), [WAH](#wah), [PITCHSHIFT](#pitchshift), [FILTER](#filter), [DELAY](#delay),
  [BANDPASS](#bandpass), [TREMOLO](#tremolo), [RINGMOD](#ringmod), [FLANGER](#flanger), [PHASER](#phaser),
  [EQ3BAND](#eq3band), [REVERB](#reverb), [CHORUS](#chorus)
- [Summary](#summary)

Diagram legend, used throughout (the same in `effect-graph.md` and `effect-refactors.md`):

```mermaid
flowchart LR
    subgraph legFill["Fill: what the node is"]
        direction LR
        f1["DSP node"]:::dsp
        f2["Wrapper or routing<br/>(bypass, wet/dry, inverter,<br/>effect input/out, neighbours)"]:::wrap
        f3(["Source node<br/>(ConstantSourceNode, LFO)"]):::src
    end
    subgraph legBorder["Border: how its parameters are set"]
        direction LR
        b1["thin: fixed, or no parameters"]:::dsp
        b2["thick red: driven by a signal<br/>at audio rate"]:::dspAr
        b3["thick green: plain value or<br/>scheduled from JavaScript"]:::dspJs
        b4["dashed: built only<br/>under some condition"]:::dspJsOpt
    end
    subgraph legEdges["Edges"]
        direction LR
        e1["node"]:::wrap -->|"solid: audio"| e2["node"]:::wrap
        e3(["source"]):::src -.->|"dotted: control signal<br/>into a parameter"| e4["node"]:::dspAr
        e5(["source"]):::src ==>|"thick: control signal<br/>into a node's input"| e6["node"]:::wrap
        e7["node"]:::wrap -->|"dashed: audio path only<br/>under some condition"| e8["node"]:::wrap
    end
    linkStyle 3 stroke-dasharray:6 4
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
    style legFill fill:none,stroke:#9ca3af
    style legBorder fill:none,stroke:#9ca3af
    style legEdges fill:none,stroke:#9ca3af
```

- Fill and border are independent: a red-bordered grey box is a wet/dry or bypass gain driven at audio rate, a
  green-bordered blue box is a filter whose parameters are set from JavaScript.
- Sources follow the same border rule: an automation source (offset scheduled from JavaScript) has a
  green border; an LFO whose frequency is driven by a parameter signal has a red one.
- Red wins over green: a node with a plain base value plus an LFO connected on top (a chorus or flanger delay,
  a phaser allpass) has a red border.
- Every box reads top to bottom: its Web Audio type (italic), its name, then any notes. One box is one node unless
  its type lists several: an orange box typed `2 × ConstantSourceNode + GainNode` is one `makeParam` parameter
  (2 sources + a gate gain), and types like `8 × DelayNode` or `37 nodes` stand for that many.
- "Signal In" and "Signal Out" (no box) mark where audio enters and leaves an effect.
- Dotted edge labels name the AudioParam the signal goes into (`gain.value`, `frequency.value`, ...). The signal
  is added to that param's own `.value`; it doesn't replace it.

---

## Every effect, counted

From `effect-graph.md` section 5. Counted from `effectlibrary.ts`. "Driven params" = AudioParams receiving an
audio-rate signal. Always-running sources = `ConstantSourceNode`s (+ LFO `OscillatorNode`s).

| Effect | Nodes | Always-running sources | Driven params | Real DSP nodes | Cost per instance* |
|---|---|---|---|---|---|
| VOLUME | 12 | 4 | 3 (gains) | 1 | 0.06% |
| PAN | 16 | 4 | 4 (gains) | 5 | 0.11% |
| COMPRESSOR | 15 | 6 | 2 gains + 2 k-rate | 1 | 0.18% |
| DISTORTION | 17 | 4 | 4 (gains) | 3 | 0.13% |
| WAH | 18 | 6 | 4 gains + 1 biquad | 1 | 0.12% |
| PITCHSHIFT | 18 | 6 | 4 gains + 1 worklet | 1 | 1.25% |
| FILTER | 21 | 8 | 4 gains + 2 biquad | 1 | 0.14% |
| DELAY | 22 | 8 | 5 gains + 1 delayTime | 2 | 0.19% |
| BANDPASS | 24 | 10 | 4 gains + 2 biquad (Q driven twice) | 1 | 0.14% |
| TREMOLO | 25 | 8 + 1 LFO | 6 gains + 1 osc | 5 | 0.24% |
| RINGMOD | 25 | 8 + 1 LFO | 6 gains + 1 osc | 5 | 0.24% |
| FLANGER | 27 | 10 + 1 LFO | 5 gains + 1 delayTime + 1 osc | 4 | 0.30% |
| PHASER | 34 | 12 + 1 LFO | 5 gains + 4 biquad + 1 osc | 8 | 0.98% |
| EQ3BAND | 35 | 16 | 4 gains + 6 biquad (3 frequencies, 3 shelf/peak gains) | 3 | 0.23% |
| REVERB | 57 | 8 | 12 gains + 8 biquad | 37 | 1.30% |
| CHORUS | 65 | 26 + 1 LFO | 13 gains + 8 delayTime + 1 osc | 18 | 0.59% |

\* Share of the real-time audio budget per instance, Apple Silicon Mac (experiment 2b). Experiment 9 re-measured
each effect in isolation (`bench/effect-bench.html`, median of 5) and got the same order, except PITCHSHIFT (1.8%)
edges out REVERB (1.2%) and EQ3BAND measures ~1.8x higher (0.42%).

Patterns:
- **Plumbing outnumbers DSP in almost every effect.** VOLUME is 1 gain of real work inside 11 nodes of plumbing;
  experiment 7 measured its cost as ~100% overhead.
- **CHORUS always builds all 8 voices** (and 8 voice-gain parameters = 16 more sources), even at `CHORUS_NUMVOICES = 1`.
- **REVERB is mostly real DSP** (37 of 57 nodes), so constant parameters saved only ~28% of its cost (experiment 7).

The sections below use experiment 9's numbers in ms of render time per second of audio for one copy
(10 ms/s = 1% of one core), since they come with per-node costs that the projections can be built from:

| Node (experiment 9b) | ms/s |
|---|---|
| AudioWorkletNode (pitchshifter) | 17.0 |
| BiquadFilterNode, LFO-driven frequency | 1.98 |
| DynamicsCompressorNode | 1.97 |
| BiquadFilterNode, constant audio-rate frequency | 0.77 |
| BiquadFilterNode, fixed | 0.59 |
| OscillatorNode | 0.35 |
| DelayNode, LFO-driven delayTime | 0.30 |
| DelayNode, fixed | 0.22 |
| WaveShaperNode | 0.20 |
| GainNode, LFO-driven gain / ChannelMergerNode | 0.11 |
| GainNode, fixed | 0.055 |
| ConstantSourceNode | 0.05 |

## How scripts use each effect

From the `setEffect` call log (`working/seteffect-log-alltime-20261204.txt`, local only, 810,670 calls whose
effect name could be parsed). These are calls in script source, not effect instances at run time, but they show
which effects matter and which parameters are actually automated. "Ramps" = calls with an end value (6 or 7
arguments).

| Effect | Calls | Share | Ramps | Parameters set most |
|---|---|---|---|---|
| VOLUME | 645,262 | 79.6% | 75.0% | GAIN (99.7%) |
| DELAY | 59,276 | 7.3% | 5.3% | DELAY_TIME, DELAY_FEEDBACK, MIX |
| DISTORTION | 25,027 | 3.1% | 13.4% | DISTO_GAIN, MIX |
| REVERB | 17,891 | 2.2% | 11.1% | REVERB_TIME, MIX, REVERB_DAMPFREQ |
| PITCHSHIFT | 13,273 | 1.6% | 23.4% | PITCHSHIFT_SHIFT |
| PAN | 11,634 | 1.4% | 25.9% | LEFT_RIGHT |
| CHORUS | 11,112 | 1.4% | 8.2% | MIX, CHORUS_LENGTH, CHORUS_NUMVOICES |
| FILTER | 10,505 | 1.3% | 71.9% | FILTER_FREQ |
| BANDPASS | 6,670 | 0.8% | 10.5% | BANDPASS_FREQ, MIX, BANDPASS_RESONANCE |
| COMPRESSOR | 2,521 | 0.3% | 11.3% | COMPRESSOR_THRESHOLD, COMPRESSOR_RATIO |
| TREMOLO | 1,626 | 0.2% | 17.8% | TREMOLO_FREQ |
| EQ3BAND | 1,567 | 0.2% | 11.9% | EQ3BAND_LOWGAIN, EQ3BAND_HIGHGAIN |
| PHASER | 1,487 | 0.2% | 17.8% | PHASER_RATE |
| WAH | 1,171 | 0.1% | 32.7% | WAH_POSITION, MIX |
| FLANGER | 1,039 | 0.1% | 27.2% | FLANGER_LENGTH, FLANGER_FEEDBACK |
| RINGMOD | 609 | 0.1% | 17.7% | RINGMOD_MODFREQ |

Takeaways: VOLUME is most of what scripts ask for, so its few nodes are multiplied across almost every track.
Most parameters are set once and never change. FILTER and VOLUME are the only effects automated most of the time.
BYPASS is rare (under 2,000 calls across all effects).

---

## Shared changes: the wrapper and parameters

Every effect below assumes these. They are stages 2 and 3 of `effect-graph.md` section 7, with one addition:
BYPASS and MIX folded into a single wet/dry pair.

### Today

Every parameter is `makeParam`: 3 nodes driving the real AudioParam(s) at audio rate. A **default source**
(`ConstantSourceNode`, named `bypass` in the code) holds the default value; an **automation source** (a second
`ConstantSourceNode`) holds the script's value minus the default and carries `setEffect` schedules; a **gate**
(`GainNode`, 1, or 0 when DAW-bypassed) passes the automation through. Target AudioParams have their own `.value`
forced to 0, so each adds up to default + gate × (value - default). Details and VOLUME worked through in
`effect-graph.md` section 3a; the [VOLUME](#volume) section below draws all 6 parameter nodes. Every effect has the BYPASS crossfade (5 gains + BYPASS parameter = 8 nodes), and every effect
with MIX adds another crossfade (3 gains + MIX parameter = 6 nodes). Shown here for an effect with MIX:

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> dsp["<i>AudioNodes</i><br/>Effect DSP"]:::dspAr --> wetL["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> byp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> dryL["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> byp
    inp --> bypDry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> out
    P(["<i>2 × ConstantSourceNode + GainNode</i><br/>Each DSP Parameter"]):::src -.->|"param.value"| dsp
    MIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| wetL
    MIX ==> inv1["<i>GainNode</i><br/>Inverter (-1)"]:::wrap -.->|"gain.value"| dryL
    BYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| bypDry
    BYP ==> inv2["<i>GainNode</i><br/>Inverter (-1)"]:::wrap -.->|"gain.value"| byp
    sigIn["Signal In"]:::ghost --> inp
    out --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**14 nodes and 4 always-running sources before any DSP, plus 3 nodes and 2 sources per DSP parameter.**

Two smaller problems in the same code:

- When every automated parameter is bypassed in the DAW, `updateBypass` connects `input` straight to `out`, but
  leaves `input` connected to the DSP, so the effect keeps computing a signal nobody hears.
- `Effect.destroy()` does nothing (except PITCHSHIFT), so nothing is ever stopped (the leak, fix 1).

### After

1. **Plain values for unautomated parameters.** Write `.value` on every target (fan-out = one write per target).
   No sources, no gate. *Same sound.*
2. **Direct scheduling for automated parameters.** `buildEffectGraph` already walks each envelope and calls
   `setValueAtTime` / `linearRampToValueAtTime`; send those calls to the real AudioParam(s) instead of to an
   automation source. A parameter is then computed per sample only while a ramp is running. *Same sound.*
3. **One wet/dry pair for both MIX and BYPASS.** With BYPASS = b and MIX = m, today's output is
   `b·x + (1-b)·(m·fx + (1-m)·x)`, which is `w·fx + (1-w)·x` with **w = (1-b)·m**. So one wet gain (w) and one
   dry gain (1-w), both scheduled from JavaScript, replace 2 crossfades, 2 inverters and 2 parameters.
   *Same sound* whenever b and m don't ramp at the same time (then w is a product of a ramp and a constant, still a
   linear ramp). If both ramp at once, w is quadratic: split the overlap into short linear ramps, or keep
   today's nodes for that one effect.
4. **Leave out what is constant.**
   - w = 1 for the whole play range (no BYPASS, MIX left at 1): no wet or dry gain at all, `input → DSP → out`.
   - BYPASS = 1 for the whole play range: don't build the DSP, `input → out`.
   - A DSP parameter at an identity value for the whole play range (VOLUME at 0 dB, an EQ band at 0 dB): leave
     that node out. Per-effect sections list which values qualify.
5. **DAW bypass toggles in JavaScript.** Toggling a parameter's bypass cancels its schedule and sets the default
   (or re-applies the saved envelope from the current time). Bypassing everything disconnects the DSP from
   `input` too. Simplest version: a bypass click re-plays from the current position, which rebuilds the graph
   with the new bypass set. *Same sound*, but a toggle is no longer an instant gain flip.
6. **`destroy()` stops and disconnects everything** (fix 1; needed regardless).

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> dsp["<i>AudioNodes</i><br/>Effect DSP<br/>(params: plain values<br/>or direct schedules)"]:::dspJs --> wet["<i>GainNode</i><br/>Wet Gain<br/>w = (1-BYPASS)·MIX"]:::wrapJs --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> dry["<i>GainNode</i><br/>Dry Gain<br/>1 - w"]:::wrapJs --> out
    sigIn["Signal In"]:::ghost --> inp
    out --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**4 wrapper nodes (input, wet, dry, out) and 0 always-running sources, or 0-1 wrapper nodes when w is always 1.**
Experiment 7 measured what steps 1-2 alone save: ~100% of VOLUME's cost and ~28% of REVERB's.

The per-effect "after" diagrams below show the full 4-node wrapper. The node counts in the summary use it too, so
they are the worst case for effects whose MIX is left at its default of 1.

---

## VOLUME

**Today: 12 nodes, 4 always-running sources, 0.8 ms/s. 80% of all `setEffect` calls; 75% of them ramps.**

One gain of real work. Everything else is the BYPASS crossfade and the two parameters (GAIN, BYPASS). Experiment
9 adds it up exactly: 8 gains x ~0.07 + 4 sources x 0.05 = 0.76 ms/s against 0.77 measured. All of it is overhead.

Drawn with every node: GAIN and BYPASS are each a default source, an automation source and a gate. GAIN's default
source holds 1.0 (0 dB) and its automation source the script's value minus 1.0, so `volume.gain` (forced to 0)
adds up to the script's value. BYPASS's sources hold 0 and b; they feed `bypassDry.gain` (forced to 0, so b) and,
through the inverter, `bypass.gain` (kept at 1, so 1 - b). All 12: 5 wrapper nodes (`input`, `out`, `bypass`,
`bypassDry`, `inverter`) + 1 volume gain + 3 + 3 parameter nodes. Values worked through in `effect-graph.md`
section 3a ("Worked example: VOLUME's two parameters").

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    sigIn["Signal In"]:::ghost --> vin["<i>GainNode</i><br/>Input"]:::wrap --> vgain["<i>GainNode</i><br/>Volume Gain<br/>= 0 + default + gate·auto"]:::dspAr --> vwet["<i>GainNode</i><br/>Bypass (Wet)<br/>= 1 - gate·b"]:::wrapAr --> vout["<i>GainNode</i><br/>Out"]:::wrap --> sigOut["Signal Out"]:::ghost
    vin --> vdry["<i>GainNode</i><br/>Bypass Dry<br/>= 0 + 0 + gate·b"]:::wrapAr --> vout
    subgraph GAINp["GAIN Parameter: 3 Nodes"]
        gDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1.0 (0 dB)"]):::src
        gAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1.0<br/>once scheduled"]):::srcJs ==> gGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    gDef -.->|"gain.value"| vgain
    gGate -.->|"gain.value"| vgain
    subgraph BYPp["BYPASS Parameter: 3 Nodes"]
        bDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        bAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then b<br/>once scheduled"]):::srcJs ==> bGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bDef -.->|"gain.value"| vdry
    bGate -.->|"gain.value"| vdry
    bDef ==> inv["<i>GainNode</i><br/>Inverter<br/>Gain = -1"]:::wrap
    bGate ==> inv
    inv -.->|"gain.value"| vwet
    vin -->|"only when every automated<br/>param is DAW-bypassed"| vout
    style GAINp fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style BYPp fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    linkStyle 16 stroke-dasharray:6 4
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
    classDef ghost fill:none,stroke:none,color:#6b7280
```

### Refactor

1. **One gain node, scheduled directly.** GAIN ramps go straight onto `gain`. *Same sound.*
2. **Fold BYPASS into the same gain.** With BYPASS = b and GAIN = g, today's output is `b·x + (1-b)·g·x`, so a
   single gain of **b + (1-b)·g** is identical. Exact whenever b and g don't ramp at the same time (BYPASS is
   almost always a step). *Same sound.*
3. **No node at all at unity.** GAIN at 0 dB and no BYPASS for the whole play range: leave the effect out of the
   chain. *Same sound.*
4. Optional: when VOLUME is the first effect on a track, its gain could be scheduled on the track gain that
   `playTrack` already creates (`common.ts`), saving the last node. Mute currently writes `trackGain.gain.value = 0`,
   which scheduled automation would override, so mute would have to move to its own gain. Probably not worth it.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    vin["<i>AudioNode</i><br/>Previous Node<br/>Track gain or previous effect"]:::wrap --> vgain["<i>GainNode</i><br/>Volume Gain<br/>b + (1-b)·GAIN, scheduled"]:::dspJs --> vnext["<i>AudioNode</i><br/>Next Node<br/>Next effect or mix"]:::wrap
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 1 node (0 at unity), 0 sources, ~0.06 ms/s (from 0.8).** The biggest win in this document in practice,
because VOLUME is on most tracks: a 20-track project with VOLUME everywhere drops 220 nodes and 80 running sources.

---

## PAN

**Today: 16 nodes, 4 sources, 1.1 ms/s. 1.4% of calls; 26% ramps.**

Two gains and a channel merger. LEFT_RIGHT (x, -1..1) arrives through two fixed gains (x -0.5, x 0.5) and adds to
each side's base gain of 0.5, so left = 0.5 - 0.5x and right = 0.5 + 0.5x (a linear pan law: -6 dB each at
center). The merger's inputs are mono, so a stereo input is **downmixed to mono** before panning. No MIX.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    pin["<i>GainNode</i><br/>Input"]:::wrap --> pL["<i>GainNode</i><br/>Pan Left Gain"]:::dspAr --> pm["<i>ChannelMergerNode</i><br/>Merger<br/>(L, R)"]:::dsp
    pin --> pR["<i>GainNode</i><br/>Pan Right Gain"]:::dspAr --> pm
    pm --> pbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> pout["<i>GainNode</i><br/>Out"]:::wrap
    pin --> pbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> pout
    pBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| pbdry
    pBYP -.->|"gain.value, via inverter"| pbyp
    pLR(["<i>2 × ConstantSourceNode + GainNode</i><br/>LEFT_RIGHT"]):::src ==> ppl["<i>GainNode</i><br/>Pre Pan Left<br/>(x -0.5)"]:::wrap -.->|"gain.value"| pL
    pLR ==> ppr["<i>GainNode</i><br/>Pre Pan Right<br/>(x 0.5)"]:::wrap -.->|"gain.value"| pR
    sigIn["Signal In"]:::ghost --> pin
    pout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Schedule each side directly.** For every LEFT_RIGHT point x, set panLeft to `0.5 - 0.5x` and panRight to
   `0.5 + 0.5x`. Both are linear in x, so a linear ramp in x is a linear ramp on each gain. The two pre-pan gains
   and the parameter's sources go away. *Same sound.*
2. **Shared wrapper** for BYPASS (rare for PAN): no wrapper at all when BYPASS is unused. *Same sound.*
3. Optional, **changes the sound**: replace all of it with one `StereoPannerNode`. That is an equal-power pan
   (-3 dB at center, not -6 dB) and it keeps a stereo input stereo instead of folding it to mono, so center-panned
   tracks get louder and stereo sounds keep their width. Arguably what students expect, but existing mixes
   would change level.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    pin["<i>GainNode</i><br/>Input"]:::wrap --> pL["<i>GainNode</i><br/>Pan Left Gain<br/>0.5 - 0.5·LR (scheduled)"]:::dspJs --> pm["<i>ChannelMergerNode</i><br/>Merger<br/>(L, R)"]:::dsp --> pout["<i>AudioNode</i><br/>Next Node"]:::wrap
    pin --> pR["<i>GainNode</i><br/>Pan Right Gain<br/>0.5 + 0.5·LR (scheduled)"]:::dspJs --> pm
    subgraph alt["Or (changes the sound)"]
        pin2["<i>GainNode</i><br/>Input"]:::wrap --> sp["<i>StereoPannerNode</i><br/>Stereo Panner<br/>pan = LR (scheduled)"]:::dspJs --> pout2["<i>AudioNode</i><br/>Next Node"]:::wrap
    end
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
    sigIn["Signal In"]:::ghost --> pin
    style alt fill:none,stroke:#9ca3af,stroke-dasharray:6 4
```

**After: 4 nodes (input, 2 gains, merger), 0 sources, ~0.28 ms/s (from 1.1). With `StereoPannerNode`: 1 node.**

---

## COMPRESSOR

**Today: 15 nodes, 6 sources, 2.4 ms/s. 0.3% of calls; 11% ramps.**

One `DynamicsCompressorNode` (attack 10 ms, release 150 ms, knee 3 dB fixed) inside the BYPASS wrapper. Ratio and
threshold are k-rate by spec, so the parameter signals are read once per block. The compressor node itself is
1.97 of the 2.4 ms/s; the plumbing is the other ~0.4.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>GainNode</i><br/>Input"]:::wrap --> ccomp["<i>DynamicsCompressorNode</i><br/>Compressor"]:::dspAr
    ccomp --> cbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> cout["<i>GainNode</i><br/>Out"]:::wrap
    cin --> cbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> cout
    cBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| cbdry
    cBYP -.->|"gain.value, via inverter"| cbyp
    cTHR(["<i>2 × ConstantSourceNode + GainNode</i><br/>COMPRESSOR_THRESHOLD"]):::src -.->|"threshold.value"| ccomp
    cRAT(["<i>2 × ConstantSourceNode + GainNode</i><br/>COMPRESSOR_RATIO"]):::src -.->|"ratio.value"| ccomp
    sigIn["Signal In"]:::ghost --> cin
    cout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Plain values / direct schedules** on `threshold` and `ratio`. *Same sound.*
2. **Shared wrapper**: no wrapper when BYPASS is unused. *Same sound.*
3. Nothing more to gain inside: the compressor is one native node. If many tracks compress with the same
   settings, a shared compressor bus would cut it to one instance, but compressing a sum is not the same as
   summing compressed tracks (**changes the sound**), so this isn't recommended. Applying COMPRESSOR on the mix
   track (track 0) already gets that behavior when a student wants it.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>AudioNode</i><br/>Previous Node"]:::wrap --> ccomp["<i>DynamicsCompressorNode</i><br/>Compressor<br/>Threshold, ratio: plain values<br/>or schedules"]:::dspJs --> cout["<i>AudioNode</i><br/>Next Node"]:::wrap
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 1 node, 0 sources, ~2.0 ms/s (from 2.4).** A small saving: COMPRESSOR is cheap in nodes but the native
compressor costs about 3 biquads.

---

## DISTORTION

**Today: 17 nodes, 4 sources, 1.4 ms/s. 3.1% of calls (third most used); 13% ramps.**

A fixed pre-gain (x3), a waveshaper, and a fixed make-up gain (x (1/3)^0.6 ≈ 0.517). DISTO_GAIN is an alias for
MIX (`this.parameters.DISTO_GAIN = this.parameters.MIX`), so the amount of distortion never changes; only the
wet/dry balance does. The 22,050-point curve is recomputed in JavaScript every time the effect is built (every
Play, seek and loop pass).

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    xin["<i>GainNode</i><br/>Input"]:::wrap --> xpre["<i>GainNode</i><br/>Pre Gain<br/>(x3)"]:::dsp --> xws["<i>WaveShaperNode</i><br/>Waveshaper"]:::dsp --> xpost["<i>GainNode</i><br/>Post Gain"]:::dsp
    xpost --> xwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> xbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> xout["<i>GainNode</i><br/>Out"]:::wrap
    xin --> xdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> xbyp
    xin --> xbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> xout
    xMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX<br/>(= DISTO_GAIN)"]):::src -.->|"gain.value"| xwet
    xMIX -.->|"gain.value, via inverter"| xdry
    xBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| xbdry
    xBYP -.->|"gain.value, via inverter"| xbyp
    sigIn["Signal In"]:::ghost --> xin
    xout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Fold both fixed gains into the curve.** The waveshaper clamps its input to [-1, 1] and interpolates linearly
   between curve points, so `post · curve(clamp(3x))` can be baked into a new curve over [-1, 1]. With
   `3·(N-1) + 1` points (66,148 for today's N = 22,050) every old curve point and both clamp corners land on a new
   point, so the result matches to float rounding. *Same sound* (confirm with a render comparison).
2. **Compute the curve once** at module load and reuse it (the `curve` setter copies the array, so sharing is
   safe). Saves ~22k-66k iterations of JavaScript per DISTORTION per Play.
3. **Shared wrapper.** MIX defaults to 0.5, so DISTORTION almost always needs both wet and dry gains. *Same sound.*
4. Optional, **changes the sound**: make DISTO_GAIN control the drive (pick one of a few precomputed curves, or
   a pre-gain before the waveshaper) instead of duplicating MIX. That is what the name promises; the comment in
   `effects.ts` already flags the alias as something to remove.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    xin["<i>GainNode</i><br/>Input"]:::wrap --> xws["<i>WaveShaperNode</i><br/>Waveshaper<br/>(gains baked into curve,<br/>curve computed once)"]:::dsp --> xwet["<i>GainNode</i><br/>Wet Gain<br/>w (scheduled)"]:::wrapJs --> xout["<i>GainNode</i><br/>Out"]:::wrap
    xin --> xdry["<i>GainNode</i><br/>Dry Gain<br/>1 - w (scheduled)"]:::wrapJs --> xout
    sigIn["Signal In"]:::ghost --> xin
    xout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 5 nodes, 0 sources, ~0.42 ms/s (from 1.4).**

---

## WAH

**Today: 18 nodes, 6 sources, 1.9 ms/s. 0.1% of calls; 33% ramps.**

One bandpass biquad, Q fixed at 1.25. WAH_POSITION (0-1) maps linearly to 350 Hz-10 kHz on its frequency. A wah
is meant to be swept, and a third of WAH calls are ramps.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    win["<i>GainNode</i><br/>Input"]:::wrap --> wbq["<i>BiquadFilterNode</i><br/>Bandpass Biquad"]:::dspAr
    wbq --> wwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> wbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> wout["<i>GainNode</i><br/>Out"]:::wrap
    win --> wdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> wbyp
    win --> wbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> wout
    wPOS(["<i>2 × ConstantSourceNode + GainNode</i><br/>WAH_POSITION"]):::src -.->|"frequency.value"| wbq
    wMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| wwet
    wMIX -.->|"gain.value, via inverter"| wdry
    wBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| wbdry
    wBYP -.->|"gain.value, via inverter"| wbyp
    sigIn["Signal In"]:::ghost --> win
    wout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Direct schedule on `frequency`.** The position-to-Hz mapping is linear, so ramps stay linear. *Same sound.*
2. **Shared wrapper.** *Same sound.*
3. Optional: **`frequency.automationRate = "k-rate"`**. While a ramp runs, an a-rate biquad frequency recomputes
   the filter coefficients every sample (1.98 ms/s, experiment 9b); k-rate does it once per 128-sample block
   (~0.6-0.77). Constant values cost the same either way (the REVERB worklet work found k-rate saves nothing
   there). The filter would step every 2.9 ms during a sweep. With Q at 1.25 that is unlikely to be audible,
   but it **may change the sound**: listen to a fast full-range sweep before adopting it. The same option
   applies to FILTER, BANDPASS and EQ3BAND.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    win["<i>GainNode</i><br/>Input"]:::wrap --> wbq["<i>BiquadFilterNode</i><br/>Bandpass Biquad<br/>Frequency scheduled<br/>(optionally k-rate)"]:::dspJs --> wwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> wout["<i>GainNode</i><br/>Out"]:::wrap
    win --> wdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> wout
    sigIn["Signal In"]:::ghost --> win
    wout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 5 nodes, 0 sources, ~0.8 ms/s (from 1.9); while sweeping ~2.2 a-rate or ~0.8-1.0 k-rate.**

---

## PITCHSHIFT

**Today: 18 nodes, 6 sources, 18.2 ms/s, the most expensive effect per copy. 1.6% of calls; 23% ramps.**

One `AudioWorkletNode` running a WASM phase vocoder (`lib/pitchshift/dsp.c`), forced to mono
(`channelCount: 1, channelCountMode: "explicit"`, so stereo input is downmixed). The worklet alone is 17.0 of the
18.2 ms/s; the plumbing is ~1.2. Per 128-sample block it does: shift a 1,024-sample window, a Hann window, a
forward real FFT, `convert` (per bin of 513: `hypotf`, `atan2f`, `fmodf`), `unconvert` (per bin: `cosf`,
`sinf`), an inverse FFT, a second window, overlap-add and a resample. That is 8x overlap and ~2,500 transcendental
calls per block, ~49 µs per block at 44.1 kHz. It runs this whether the input is silent or not, and whether the
shift is 0 or not.

The processor reads only `parameters.shift[0]`, so the shift is effectively k-rate already, but the param is
declared a-rate and driven by `makeParam`, so Chrome fills a 128-value array for it every block.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    sin["<i>GainNode</i><br/>Input"]:::wrap --> sws["<i>AudioWorkletNode</i><br/>Pitchshifter"]:::dspAr
    sws --> swet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> sbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> sout["<i>GainNode</i><br/>Out"]:::wrap
    sin --> sdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> sbyp
    sin --> sbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> sout
    sSH(["<i>2 × ConstantSourceNode + GainNode</i><br/>PITCHSHIFT_SHIFT"]):::src -.->|"shift.value"| sws
    sMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| swet
    sMIX -.->|"gain.value, via inverter"| sdry
    sBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| sbdry
    sBYP -.->|"gain.value, via inverter"| sbyp
    sigIn["Signal In"]:::ghost --> sin
    sout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

The plumbing is only ~7% here; the work is inside the worklet.

1. **Shared wrapper**, plain value or direct schedule on `shift`, and declare `shift` with
   `automationRate: "k-rate"` in `parameterDescriptors` (it only ever reads index 0). *Same sound.*
2. **Skip the vocoder while silent.** EarSketch tracks have gaps between clips. Once the input has been zero long
   enough that the 1,024-sample input window and the overlap-add buffer are both all zeros, every bin has zero
   magnitude and the output is exactly zero. In that state skip the FFTs and trig and run only the phase
   accumulator update (`accumphase[i] += hopOut · 2πi/1024`, which is what `convert`/`unconvert` reduce to for a
   zero-magnitude bin): 513 additions instead of ~49 µs, and **bit-exact**. Same idea as the REVERB worklet's
   idle check on `audio-perf-fix-reverb-worklet-bus`. A project with gaps saves in proportion to its silence.
3. **Faster DSP build.** Profile first (Chrome's audio thread profiler, or time `_processBlock` in a bench), but
   the per-bin trig is the likely hotspot ahead of the FFT. Options, roughly in order of effort: build with
   `-msimd128`; replace the Moore FFT with a SIMD real FFT (PFFFT, KissFFT); cheap polynomial `atan2`/`sincos`;
   `-ffast-math`. These change rounding, so output is not bit-exact; compare renders (should be well below
   -60 dB) rather than expecting equality.
4. Optional, **changes the sound**: when the shift is 0 for the whole play range, leave the worklet out. Today a
   shift of 0 still resynthesizes through the vocoder, which adds latency (roughly a window, ~20 ms; not
   measured) and slight smearing, so removing it makes that track earlier and cleaner.
5. Optional, **changes the sound**, bigger: when PITCHSHIFT is the first effect and the shift is constant,
   pre-render each clip through the shifter once and cache it (the way time-stretching already works, and the
   clip cache in `plan-clip-cache.md`), so playback costs nothing. Per-clip shifting differs from shifting the
   track's sum where clips overlap or butt together (the vocoder isn't linear across clip boundaries), and
   automated shifts would still need the live node.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    sin["<i>GainNode</i><br/>Input"]:::wrap --> sws["<i>AudioWorkletNode</i><br/>Pitchshifter<br/>Shift: k-rate, scheduled<br/>Idle skip while silent<br/>(optionally SIMD FFT)"]:::dspJs --> swet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> sout["<i>GainNode</i><br/>Out"]:::wrap
    sin --> sdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> sout
    sigIn["Signal In"]:::ghost --> sin
    sout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 5 nodes, 0 sources, ~17.2 ms/s while sounding (from 18.2), near zero while silent. Steps 3 and 5 are
where the large wins are, and both need measuring.**

---

## FILTER

**Today: 21 nodes, 8 sources, 2.1 ms/s. 1.3% of calls; 72% ramps, the most automated effect after VOLUME.**

One lowpass biquad. FILTER_FREQ goes to `frequency` unscaled; FILTER_RESONANCE (0-1) maps linearly to Q 1-5.
Students mostly use it for filter sweeps.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    fin["<i>GainNode</i><br/>Input"]:::wrap --> fbq["<i>BiquadFilterNode</i><br/>Lowpass Biquad"]:::dspAr
    fbq --> fwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> fbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> fout["<i>GainNode</i><br/>Out"]:::wrap
    fin --> fdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> fbyp
    fin --> fbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> fout
    fFREQ(["<i>2 × ConstantSourceNode + GainNode</i><br/>FILTER_FREQ"]):::src -.->|"frequency.value"| fbq
    fRES(["<i>2 × ConstantSourceNode + GainNode</i><br/>FILTER_RESONANCE"]):::src -.->|"Q.value"| fbq
    fMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| fwet
    fMIX -.->|"gain.value, via inverter"| fdry
    fBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| fbdry
    fBYP -.->|"gain.value, via inverter"| fbyp
    sigIn["Signal In"]:::ghost --> fin
    fout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Direct schedules on `frequency` and `Q`** (both mappings are linear, so ramps stay ramps). *Same sound.*
2. **Shared wrapper.** MIX defaults to 1, so a FILTER without MIX or BYPASS needs no wrapper at all: just the
   biquad. *Same sound.*
3. Optional: **k-rate `frequency` and `Q`**, as for [WAH](#wah). This matters more here than anywhere else,
   because most FILTERs are sweeping: a ramp costs ~1.98 ms/s a-rate vs ~0.6-0.77 k-rate. With Q up to 5 a
   2.9 ms step could be faintly audible on a slow, resonant sweep: **may change the sound**, check by ear.
4. Note for the future, not efficiency: a linear ramp in Hz sounds lopsided (most of the sweep happens at the top).
   `exponentialRampToValueAtTime` would sound more natural, but **changes the sound** of existing scripts.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    fin["<i>GainNode</i><br/>Input"]:::wrap --> fbq["<i>BiquadFilterNode</i><br/>Lowpass Biquad<br/>Frequency, Q scheduled<br/>(optionally k-rate)"]:::dspJs --> fwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> fout["<i>GainNode</i><br/>Out"]:::wrap
    fin --> fdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> fout
    sigIn["Signal In"]:::ghost --> fin
    fout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 5 nodes, or 1 (the biquad) with MIX at 1 and no BYPASS; 0 sources; ~0.6-0.8 ms/s (from 2.1); while
sweeping ~2.0-2.2 a-rate or ~0.6-1.0 k-rate.**

---

## DELAY

**Today: 22 nodes, 8 sources, 1.8 ms/s. 7.3% of calls, the second most used effect; 5% ramps.**

A delay line with a feedback gain in a loop. DELAY_TIME (ms) goes to `delayTime`, DELAY_FEEDBACK (dB) to the
feedback gain. MIX defaults to 0.5. Almost every DELAY is set once and left alone.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    din["<i>GainNode</i><br/>Input"]:::wrap --> ddl["<i>DelayNode</i><br/>Delay"]:::dspAr
    ddl --> dwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> dbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> dout["<i>GainNode</i><br/>Out"]:::wrap
    din --> ddry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> dbyp
    din --> dbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> dout
    ddl --> dfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> ddl
    dTIME(["<i>2 × ConstantSourceNode + GainNode</i><br/>DELAY_TIME"]):::src -.->|"delayTime.value"| ddl
    dFB(["<i>2 × ConstantSourceNode + GainNode</i><br/>DELAY_FEEDBACK"]):::src -.->|"gain.value"| dfb
    dMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| dwet
    dMIX -.->|"gain.value, via inverter"| ddry
    dBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| dbdry
    dBYP -.->|"gain.value, via inverter"| dbyp
    sigIn["Signal In"]:::ghost --> din
    dout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Plain values / direct schedules** on `delayTime` and the feedback gain. A constant `delayTime` lets the
   delay read at a fixed offset instead of interpolating a position every sample. DELAY_FEEDBACK is in dB, so a
   ramp in dB is not a linear ramp in gain: schedule it as today's code effectively does (the dB value is
   converted per envelope point and ramped linearly in gain), which keeps it identical. *Same sound.*
2. **Shared wrapper**, with both wet and dry gains (MIX defaults to 0.5). *Same sound.*
3. Bug found while reading, **changes the sound** for affected scripts: the `DelayNode` is created with the
   default 1 s maximum, but DELAY_TIME accepts up to 4,000 ms, so anything above 1,000 ms is silently clamped to
   1 s. Pass `maxDelayTime` as the largest DELAY_TIME in the envelope (rounded up), which also avoids allocating a
   4 s buffer when a script only asks for 300 ms.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    din["<i>GainNode</i><br/>Input"]:::wrap --> ddl["<i>DelayNode</i><br/>Delay<br/>delayTime: plain value<br/>maxDelayTime from envelope"]:::dspJs
    ddl --> dwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> dout["<i>GainNode</i><br/>Out"]:::wrap
    din --> ddry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> dout
    ddl --> dfb["<i>GainNode</i><br/>Feedback Gain<br/>(plain value)"]:::dspJs --> ddl
    sigIn["Signal In"]:::ghost --> din
    dout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 6 nodes, 0 sources, ~0.5 ms/s (from 1.8).** Worth doing early: DELAY is the second most common effect.

---

## BANDPASS

**Today: 24 nodes, 10 sources, 2.2 ms/s. 0.8% of calls; 11% ramps.**

One bandpass biquad. BANDPASS_FREQ goes to `frequency`. BANDPASS_WIDTH and BANDPASS_RESONANCE (each 0-1, mapped
to 1-5) are both connected to `Q`, so their signals add: Q = 2-10, 6 at the defaults. Neither name does what it
says on its own: a wider band should mean a *lower* Q, but raising WIDTH raises Q just like RESONANCE does.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    bin["<i>GainNode</i><br/>Input"]:::wrap --> bbq["<i>BiquadFilterNode</i><br/>Bandpass Biquad"]:::dspAr
    bbq --> bwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> bbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> bout["<i>GainNode</i><br/>Out"]:::wrap
    bin --> bdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> bbyp
    bin --> bbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> bout
    bFREQ(["<i>2 × ConstantSourceNode + GainNode</i><br/>BANDPASS_FREQ"]):::src -.->|"frequency.value"| bbq
    bWID(["<i>2 × ConstantSourceNode + GainNode</i><br/>BANDPASS_WIDTH"]):::src -.->|"Q.value"| bbq
    bRES(["<i>2 × ConstantSourceNode + GainNode</i><br/>BANDPASS_RESONANCE"]):::src -.->|"Q.value (adds)"| bbq
    bMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| bwet
    bMIX -.->|"gain.value, via inverter"| bdry
    bBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| bbdry
    bBYP -.->|"gain.value, via inverter"| bbyp
    sigIn["Signal In"]:::ghost --> bin
    bout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Direct schedule on `frequency`.** *Same sound.*
2. **Merge WIDTH and RESONANCE into one Q schedule in JavaScript.** Both are piecewise linear, so their sum is
   piecewise linear with breakpoints at the union of both envelopes' points: evaluate both at every breakpoint
   and schedule the sums on `Q`. Unautomated, it is just `Q.value = scale(WIDTH) + scale(RESONANCE)`. This is the
   one place where a parameter has two sources feeding one AudioParam, and computing the sum up front is exact.
   *Same sound.* (DAW bypass of one of the two re-merges with that one at its default.)
3. **Shared wrapper.** *Same sound.*
4. Optional: k-rate `frequency`/`Q` as for [WAH](#wah) (**may change the sound**). And separately, making WIDTH
   lower Q (Q = f(RESONANCE) / f(WIDTH), say) would match the name but **changes the sound** of every script that
   sets WIDTH.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    bin["<i>GainNode</i><br/>Input"]:::wrap --> bbq["<i>BiquadFilterNode</i><br/>Bandpass Biquad<br/>Frequency scheduled<br/>Q = WIDTH + RESONANCE<br/>(merged in JS)"]:::dspJs --> bwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> bout["<i>GainNode</i><br/>Out"]:::wrap
    bin --> bdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> bout
    sigIn["Signal In"]:::ghost --> bin
    bout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 5 nodes (1 with MIX at 1 and no BYPASS), 0 sources, ~0.6-0.8 ms/s (from 2.2).**

---

## TREMOLO

**Today: 25 nodes, 8 sources + 1 LFO, 2.5 ms/s. 0.2% of calls; 18% ramps.**

An LFO (sine, TREMOLO_FREQ Hz) through a depth gain (TREMOLO_AMOUNT, dB to linear, 0.5 at the default -6 dB)
drives `inputGain.gain`. `inputGain` keeps its default base gain of 1, so the gain swings 1 ± depth (0.5-1.5 at
the defaults). A fixed 0.2 feedback loop runs from `inputGain`'s output back to its input through a "1-sample"
`DelayNode`. Web Audio clamps a delay inside a cycle to at least one render quantum, so the loop is really 128
samples (2.9 ms), which adds a faint comb coloration at multiples of ~345 Hz (the REVERB worklet work ran into
this same rule). The LFO genuinely needs audio rate; the rest is plumbing.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    tin["<i>GainNode</i><br/>Input"]:::wrap --> tig["<i>GainNode</i><br/>Input Gain"]:::dspAr
    tig --> twet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> tbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> tout["<i>GainNode</i><br/>Out"]:::wrap
    tin --> tdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> tbyp
    tin --> tbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> tout
    tig --> tfb["<i>GainNode</i><br/>Feedback<br/>(x0.2)"]:::dsp --> tsd["<i>DelayNode</i><br/>'1-sample' Delay<br/>(really 128)"]:::dsp --> tig
    tlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> tlg["<i>GainNode</i><br/>LFO Depth Gain"]:::dspAr
    tlg -.->|"gain.value"| tig
    tFREQ(["<i>2 × ConstantSourceNode + GainNode</i><br/>TREMOLO_FREQ"]):::src -.->|"frequency.value"| tlfo
    tAMT(["<i>2 × ConstantSourceNode + GainNode</i><br/>TREMOLO_AMOUNT"]):::src -.->|"gain.value"| tlg
    tMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| twet
    tMIX -.->|"gain.value, via inverter"| tdry
    tBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| tbdry
    tBYP -.->|"gain.value, via inverter"| tbyp
    sigIn["Signal In"]:::ghost --> tin
    tout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Direct schedules** on `lfo.frequency` (TREMOLO_FREQ) and the depth gain (TREMOLO_AMOUNT). *Same sound.*
2. **Bake a constant depth into the oscillator.** When TREMOLO_AMOUNT is never automated, build the LFO from
   `createPeriodicWave([0, 0], [0, depth], { disableNormalization: true })`: a sine with peak `depth`, so the depth
   gain goes away. Chrome's built-in sine is also a wavetable, so this should match to float rounding; confirm
   with a render comparison. *Same sound.* (Saves one gain; small.)
3. **Shared wrapper.** *Same sound.*
4. Optional, **changes the sound**: drop the feedback loop (2 nodes). A tremolo doesn't need feedback, and the
   128-sample comb it creates is almost certainly unintended. Separately, the LFO starts when the graph is built,
   not on the beat, so its phase is arbitrary and jumps at every loop pass and seek; starting it at the play time
   with a beat-aligned phase would make tremolo repeatable.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    tin["<i>GainNode</i><br/>Input"]:::wrap --> tig["<i>GainNode</i><br/>Input Gain<br/>(base 1)"]:::dspAr
    tig --> twet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> tout["<i>GainNode</i><br/>Out"]:::wrap
    tin --> tdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> tout
    tig --> tfb["<i>GainNode</i><br/>Feedback (x0.2)"]:::dsp --> tsd["<i>DelayNode</i><br/>Delay<br/>(128 samples in the cycle)"]:::dsp --> tig
    tlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>Frequency scheduled<br/>Peak = depth (PeriodicWave)"]):::srcJs -.->|"gain.value"| tig
    sigIn["Signal In"]:::ghost --> tin
    tout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 8 nodes (9 if TREMOLO_AMOUNT is automated), 1 running source (the LFO), ~0.95 ms/s (from 2.5); 6 nodes
and ~0.65 ms/s without the feedback loop.**

---

## RINGMOD

**Today: 25 nodes, 8 sources + 1 LFO, 2.6 ms/s. 0.1% of calls (the least used); 18% ramps.**

TREMOLO's shape with the depth fixed at 1 (`ringGain`, x1) and the feedback as the parameter (RINGMOD_FEEDBACK,
0-100%, default **0**). `inputGain` keeps its base gain of 1, so its gain is 1 + sin(...), swinging 0-2: that is
100% amplitude modulation, not a true ring modulator (which multiplies by the sine alone, base 0). At the default
feedback the loop is built and runs but adds exactly nothing.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    gin["<i>GainNode</i><br/>Input"]:::wrap --> gig["<i>GainNode</i><br/>Input Gain"]:::dspAr
    gig --> gwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> gbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> gout["<i>GainNode</i><br/>Out"]:::wrap
    gin --> gdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> gbyp
    gin --> gbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> gout
    gig --> gfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> gsd["<i>DelayNode</i><br/>'1-sample' Delay<br/>(really 128)"]:::dsp --> gig
    glfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> grg["<i>GainNode</i><br/>Ring Gain<br/>(x1)"]:::dsp
    grg -.->|"gain.value"| gig
    gMOD(["<i>2 × ConstantSourceNode + GainNode</i><br/>RINGMOD_MODFREQ"]):::src -.->|"frequency.value"| glfo
    gFB(["<i>2 × ConstantSourceNode + GainNode</i><br/>RINGMOD_FEEDBACK"]):::src -.->|"gain.value"| gfb
    gMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| gwet
    gMIX -.->|"gain.value, via inverter"| gdry
    gBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| gbdry
    gBYP -.->|"gain.value, via inverter"| gbyp
    sigIn["Signal In"]:::ghost --> gin
    gout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Remove `ringGain`**: a gain of exactly 1. Connect the LFO straight to `inputGain.gain`. *Same sound.*
2. **Direct schedules** on `lfo.frequency` and the feedback gain. *Same sound.*
3. **Leave out the feedback loop when RINGMOD_FEEDBACK is 0** for the whole play range (the default and the usual
   case: under 1 in 10 RINGMOD calls touch anything but MODFREQ). A gain of 0 contributes exactly 0. *Same sound.*
4. **Shared wrapper.** *Same sound.*
5. Optional, **changes the sound**: make it a real ring modulator by setting `inputGain`'s base gain to 0.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    gin["<i>GainNode</i><br/>Input"]:::wrap --> gig["<i>GainNode</i><br/>Input Gain<br/>(base 1)"]:::dspAr
    gig --> gwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> gout["<i>GainNode</i><br/>Out"]:::wrap
    gin --> gdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> gout
    gig -->|"only if FEEDBACK > 0"| gfb["<i>GainNode</i><br/>Feedback Gain<br/>(scheduled)"]:::dspJsOpt --> gsd["<i>DelayNode</i><br/>Delay"]:::dspOpt --> gig
    glfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>Frequency scheduled"]):::srcJs -.->|"gain.value"| gig
    sigIn["Signal In"]:::ghost --> gin
    gout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 6 nodes (8 with feedback), 1 running source (the LFO), ~0.7 ms/s (from 2.6; ~1.0 with feedback).**

---

## FLANGER

**Today: 27 nodes, 10 sources + 1 LFO, 2.9 ms/s. 0.1% of calls; 27% ramps.**

One short delay with a feedback loop. Its `delayTime` is FLANGER_LENGTH plus an LFO (FLANGER_RATE Hz) through a
fixed depth gain of 0.003 (±3 ms). The LFO-driven delay time genuinely needs audio rate. Because the delay sits
in a cycle, Web Audio clamps it to at least 128 samples (2.9 ms), so with the default 6 ms ± 3 ms the sweep
bottoms out against the clamp, and FLANGER_LENGTH below ~3 ms behaves like 3 ms.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    lin["<i>GainNode</i><br/>Input"]:::wrap --> ldl["<i>DelayNode</i><br/>Delay"]:::dspAr
    ldl --> lwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> lbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> lout["<i>GainNode</i><br/>Out"]:::wrap
    lin --> ldry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> lbyp
    lin --> lbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> lout
    ldl --> lfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> ldl
    llfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> llg["<i>GainNode</i><br/>LFO Depth<br/>(x0.003)"]:::dsp
    llg -.->|"delayTime.value"| ldl
    lLEN(["<i>2 × ConstantSourceNode + GainNode</i><br/>FLANGER_LENGTH"]):::src -.->|"delayTime.value"| ldl
    lFB(["<i>2 × ConstantSourceNode + GainNode</i><br/>FLANGER_FEEDBACK"]):::src -.->|"gain.value"| lfb
    lRATE(["<i>2 × ConstantSourceNode + GainNode</i><br/>FLANGER_RATE"]):::src -.->|"frequency.value"| llfo
    lMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| lwet
    lMIX -.->|"gain.value, via inverter"| ldry
    lBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| lbdry
    lBYP -.->|"gain.value, via inverter"| lbyp
    sigIn["Signal In"]:::ghost --> lin
    lout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **FLANGER_LENGTH as the `delayTime` base value** (`delayTime.value`, or a direct schedule), with the LFO still
   connected on top; Web Audio adds a connected signal to the param's own value, which is exactly what the
   constant source does today. *Same sound.*
2. **Bake the fixed 0.003 depth into the oscillator** with a `PeriodicWave` of peak 0.003
   (`disableNormalization: true`, see [TREMOLO](#tremolo)), removing the depth gain. *Same sound* (confirm by render).
3. **Direct schedules** on the feedback gain and `lfo.frequency`. *Same sound.*
4. **Shared wrapper.** *Same sound.*
5. Optional, **changes the sound**: give the delay its own small worklet or move the feedback out of the Web
   Audio cycle so short lengths aren't clamped to 2.9 ms. Real flangers sweep down to well under 1 ms; this one
   can't. Not an efficiency change.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    lin["<i>GainNode</i><br/>Input"]:::wrap --> ldl["<i>DelayNode</i><br/>Delay<br/>delayTime.value = LENGTH"]:::dspAr
    ldl --> lwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> lout["<i>GainNode</i><br/>Out"]:::wrap
    lin --> ldry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> lout
    ldl --> lfb["<i>GainNode</i><br/>Feedback Gain<br/>(scheduled)"]:::dspJs --> ldl
    llfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>Peak 0.003 (PeriodicWave)<br/>Frequency scheduled"]):::srcJs -.->|"delayTime.value (adds)"| ldl
    sigIn["Signal In"]:::ghost --> lin
    lout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 7 nodes, 1 running source (the LFO), ~0.93 ms/s (from 2.9).**

---

## PHASER

**Today: 34 nodes, 12 sources + 1 LFO, 9.3 ms/s, the third most expensive effect. 0.2% of calls; 18% ramps.**

Four allpass biquads in series, with a feedback loop (PHASER_FEEDBACK, dB, default -3 dB ≈ 0.71) through a
"1-sample" delay that is really 128 samples, as in TREMOLO. One LFO (PHASER_RATE Hz) through a fixed x300 gain
sweeps all four frequencies by ±300 Hz around a base: PHASER_RANGEMIN for filters 1-2, PHASER_RANGEMAX for 3-4.
(So the names are misleading: they are two centre frequencies, not the ends of a sweep, and a RANGEMIN under
300 Hz sweeps below 0 Hz, where the biquad clamps.)

Unlike most effects, PHASER's cost is real DSP: experiment 9 adds it up as 4 LFO-driven biquads (4 x 1.98 =
7.9 ms/s) plus ~2.3 for everything else, against 9.3 measured. The plumbing is under 15%.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    hin["<i>GainNode</i><br/>Input"]:::wrap --> ha12["<i>2 × BiquadFilterNode</i><br/>Allpass 1-2"]:::dspAr --> ha34["<i>2 × BiquadFilterNode</i><br/>Allpass 3-4"]:::dspAr
    ha34 --> hwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> hbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> hout["<i>GainNode</i><br/>Out"]:::wrap
    hin --> hdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> hbyp
    hin --> hbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> hout
    ha34 --> hfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> hsd["<i>DelayNode</i><br/>'1-sample' Delay<br/>(really 128)"]:::dsp --> ha12
    hlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> hlg["<i>GainNode</i><br/>LFO Depth<br/>(x300)"]:::dsp
    hlg -.->|"x2 frequency.value"| ha12
    hlg -.->|"x2 frequency.value"| ha34
    hMIN(["<i>2 × ConstantSourceNode + GainNode</i><br/>PHASER_RANGEMIN"]):::src -.->|"x2 frequency.value"| ha12
    hMAX(["<i>2 × ConstantSourceNode + GainNode</i><br/>PHASER_RANGEMAX"]):::src -.->|"x2 frequency.value"| ha34
    hFB(["<i>2 × ConstantSourceNode + GainNode</i><br/>PHASER_FEEDBACK"]):::src -.->|"gain.value"| hfb
    hRATE(["<i>2 × ConstantSourceNode + GainNode</i><br/>PHASER_RATE"]):::src -.->|"frequency.value"| hlfo
    hMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| hwet
    hMIX -.->|"gain.value, via inverter"| hdry
    hBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| hbdry
    hBYP -.->|"gain.value, via inverter"| hbyp
    sigIn["Signal In"]:::ghost --> hin
    hout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Base frequencies as plain values** (`frequency.value` = RANGEMIN on filters 1-2, RANGEMAX on 3-4) with the
   LFO still connected on top, plus direct schedules for feedback and rate. *Same sound.*
2. **Bake the x300 depth into the oscillator** (`PeriodicWave` with peak 300, see [TREMOLO](#tremolo)). *Same
   sound* (confirm by render).
3. **Shared wrapper.** *Same sound.* Steps 1-3 together save only ~0.5 ms/s, because the biquads are the cost.
4. **k-rate allpass frequencies: the change that matters.** `frequency.automationRate = "k-rate"` on all four
   makes Chrome compute the coefficients once per 128-sample block instead of every sample: about 0.6-0.77 ms/s
   per filter instead of 1.98, ~5 ms/s saved per PHASER (more than half). How far the frequency moves in one block:
   at the default 0.5 Hz rate, at most 2π · 0.5 · 300 · 128/44100 ≈ 2.7 Hz; at the 10 Hz maximum, ~55 Hz. Steps
   that small against a slowly moving notch should be inaudible at normal rates, but it **may change the sound**
   at high rates: listen at PHASER_RATE 0.5, 3 and 10 before adopting. Needs a bench run with the LFO connected
   (experiment 9 measured k-rate only with constant inputs).
5. Optional: **a phaser worklet** (4 allpasses + feedback in one node, coefficients updated every 16-32
   samples). Probably cheaper still and could use a true one-sample feedback, but that **changes the sound** (the
   128-sample feedback is part of today's character) and is more code to own. Only worth it if step 4 isn't
   enough.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    hin["<i>GainNode</i><br/>Input"]:::wrap --> ha12["<i>2 × BiquadFilterNode</i><br/>Allpass 1-2<br/>Base = RANGEMIN<br/>k-rate frequency"]:::dspAr --> ha34["<i>2 × BiquadFilterNode</i><br/>Allpass 3-4<br/>Base = RANGEMAX<br/>k-rate frequency"]:::dspAr
    ha34 --> hwet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> hout["<i>GainNode</i><br/>Out"]:::wrap
    hin --> hdry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> hout
    ha34 --> hfb["<i>GainNode</i><br/>Feedback Gain<br/>(scheduled)"]:::dspJs --> hsd["<i>DelayNode</i><br/>Delay<br/>(128 samples in the cycle)"]:::dsp --> ha12
    hlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>Peak 300 (PeriodicWave)<br/>Frequency scheduled"]):::srcJs -.->|"x4 frequency.value (adds)"| ha12
    hlfo -.->|"frequency.value"| ha34
    sigIn["Signal In"]:::ghost --> hin
    hout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 11 nodes, 1 running source (the LFO), ~8.8 ms/s with steps 1-3 (from 9.3), ~3.5-4 ms/s with k-rate
filters.**

---

## EQ3BAND

**Today: 35 nodes, 16 sources, 4.2 ms/s (experiment 9; 2b measured about half that, unexplained). 0.2% of calls;
12% ramps.**

Three biquads in series: low shelf, mid peak (Q 1) and high shelf. Six parameters (a gain in dB and a frequency
for each band), so 12 of the 16 sources. Every band is built and runs even when its gain is 0 dB. Scripts mostly
set EQ3BAND_LOWGAIN and sometimes EQ3BAND_HIGHGAIN; the mid band and the frequencies are rarely touched. All three
frequencies default to 200 Hz, so the default "high" shelf boosts or cuts everything above 200 Hz.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    ein["<i>GainNode</i><br/>Input"]:::wrap --> elo["<i>BiquadFilterNode</i><br/>Lowshelf"]:::dspAr --> emid["<i>BiquadFilterNode</i><br/>Peaking"]:::dspAr --> ehi["<i>BiquadFilterNode</i><br/>Highshelf"]:::dspAr
    ehi --> ewet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> ebyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> eout["<i>GainNode</i><br/>Out"]:::wrap
    ein --> edry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> ebyp
    ein --> ebdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> eout
    eLF(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_LOWFREQ"]):::src -.->|"frequency.value"| elo
    eLG(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_LOWGAIN"]):::src -.->|"gain.value"| elo
    eMF(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_MIDFREQ"]):::src -.->|"frequency.value"| emid
    eMG(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_MIDGAIN"]):::src -.->|"gain.value"| emid
    eHF(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_HIGHFREQ"]):::src -.->|"frequency.value"| ehi
    eHG(["<i>2 × ConstantSourceNode + GainNode</i><br/>EQ3BAND_HIGHGAIN"]):::src -.->|"gain.value"| ehi
    eMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| ewet
    eMIX -.->|"gain.value, via inverter"| edry
    eBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| ebdry
    eBYP -.->|"gain.value, via inverter"| ebyp
    sigIn["Signal In"]:::ghost --> ein
    eout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **Plain values / direct schedules** on all six params (gains are already in dB on the biquad, so dB ramps stay
   linear). *Same sound.* Removes 12 of the 16 sources.
2. **Build only the bands that do something.** A shelf or peaking biquad at 0 dB is the identity: with A = 1 the
   numerator and denominator coefficients are equal (for the low shelf, b0 = a0 = 2 + 2α, b1 = a1 = -4 cos ω,
   b2 = a2 = 2 - 2α), so H(z) = 1. Leave out any band whose gain is 0 dB for the whole play range. In the common
   case (only LOWGAIN set) that is 1 biquad instead of 3. *Same sound* (float rounding of the coefficients aside,
   ~-140 dB).
3. **Shared wrapper.** MIX defaults to 1, so usually no wrapper. *Same sound.*
4. Optional: k-rate params for automated sweeps, as for [WAH](#wah) (**may change the sound**).

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    ein["<i>GainNode</i><br/>Input"]:::wrap --> elo["<i>BiquadFilterNode</i><br/>Lowshelf<br/>(only if LOWGAIN ≠ 0 dB)"]:::dspJsOpt --> emid["<i>BiquadFilterNode</i><br/>Peaking<br/>(only if MIDGAIN ≠ 0 dB)"]:::dspJsOpt --> ehi["<i>BiquadFilterNode</i><br/>Highshelf<br/>(only if HIGHGAIN ≠ 0 dB)"]:::dspJsOpt
    ehi --> ewet["<i>GainNode</i><br/>Wet Gain"]:::wrapJs --> eout["<i>GainNode</i><br/>Out"]:::wrap
    ein --> edry["<i>GainNode</i><br/>Dry Gain"]:::wrapJs --> eout
    sigIn["Signal In"]:::ghost --> ein
    eout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 1-3 biquads, plus the 4-node wrapper only when MIX or BYPASS is used; 0 sources; ~0.6 ms/s for one
band, ~1.8-2.0 for three (from 4.2).**

---

## REVERB

**Today: 57 nodes, 8 sources, 11.7 ms/s, the second most expensive effect. 2.2% of calls; 11% ramps.**

Freeverb-style: the input is split to two channels, 4 lowpass-feedback comb filters per channel (fixed delay,
lowpass at REVERB_DAMPFREQ with Q 0.15, feedback gain from REVERB_TIME, 0-0.8), then 4 allpass biquads per
channel, a merger, and a 200 Hz highpass. REVERB_TIME and REVERB_DAMPFREQ each fan out to all 8 combs, so 16
parameters inside the reverb are driven at audio rate. The Freeverb input also connects straight to its own
output, so the "wet" signal already contains the dry signal (at MIX 1, the default, you hear dry + reverb).

Unlike most effects, 37 of the 57 nodes are real DSP, so plumbing is only ~28% of the cost (experiment 7).

Dead code found while reading (removing it is *same sound*):
- `reverb.roomSize = 0.1` and `reverb.dampening = 3000` set plain JavaScript properties nothing reads.
- The right channel's allpass frequencies add `23 / 48000` **Hz** (0.0005 Hz). In Freeverb, 23 is a stereo spread
  in *samples* of delay; here it does nothing, so the left and right allpass chains are identical.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> fvIn["<i>GainNode</i><br/>Freeverb In<br/>(2 ch)"]:::dsp
    inp --> dryL["<i>GainNode</i><br/>Dry Level"]:::wrapAr
    inp --> bypDry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr
    fvIn --> split["<i>ChannelSplitterNode</i><br/>Splitter"]:::dsp
    fvIn --> fvOut["<i>GainNode</i><br/>Freeverb Out"]:::dsp
    subgraph combs["8 comb filters (4 per channel): 24 nodes"]
        d["<i>DelayNode</i><br/>Delay<br/>(fixed time)"]:::dsp --> lp["<i>BiquadFilterNode</i><br/>Lowpass"]:::dspAr --> fb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> d
    end
    split --> d
    d --> apL["<i>4 × BiquadFilterNode</i><br/>4 Allpass L"]:::dsp
    d --> apR["<i>4 × BiquadFilterNode</i><br/>4 Allpass R"]:::dsp
    apL --> merge["<i>ChannelMergerNode</i><br/>Merger"]:::dsp
    apR --> merge
    merge --> hp["<i>BiquadFilterNode</i><br/>Highpass"]:::dsp --> fvOut
    fvOut --> wetL["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> byp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr
    dryL --> byp
    byp --> out["<i>GainNode</i><br/>Out"]:::wrap
    bypDry --> out
    DAMP(["<i>2 × ConstantSourceNode + GainNode</i><br/>REVERB_DAMPFREQ"]):::src -.->|x8| lp
    TIME(["<i>2 × ConstantSourceNode + GainNode</i><br/>REVERB_TIME"]):::src -.->|x8| fb
    MIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX<br/>Plus an inverter"]):::src -.->|"gain.value"| wetL
    MIX -.->|"gain.value"| dryL
    BYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS<br/>Plus an inverter"]):::src -.->|"gain.value"| bypDry
    BYP -.->|"gain.value"| byp
    sigIn["Signal In"]:::ghost --> inp
    out --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

REVERB has already been worked through on `audio-perf-fix-reverb-worklet-bus` (see `process.md` there). Offline
cost per track, 20 tracks (`bench/reverb-bench.html`):

| Option | ms/s per track | % of today | Nodes per track | Sound |
|---|---|---|---|---|
| Today: native Freeverb per track | 12.0 | 100% | 57 | reference |
| Native, TIME/DAMPFREQ scheduled directly on the 16 comb params | | ~80% | 51 | same |
| Native, direct params + half the combs | | ~60% | 39 | changes |
| **A. Worklet REVERB per track** | 6.7 | 55% | 21 | same (-48 dB vs native) |
| **B. Shared bus, native reverb, real sends** | 1.57 | 13% | 17.9 | same* |
| **A + B. Shared bus, worklet reverb** | 1.35 | 11% | 16.1 | same* |
| Shared bus, plain gain sends (the shared wrapper above) | 0.42 | 4% | 2.1 | same* |

\* A shared bus is exact for tracks with the same REVERB_TIME and REVERB_DAMPFREQ envelopes, because the reverb is
linear and time-invariant for fixed parameters: reverb(a) + reverb(b) = reverb(a + b). Tracks with different
settings need separate buses.

In real time (`stress.py`), the worklet raised the reverb track limit from ~45 to ~180 tracks with loop off, and
the shared bus to ~300-350 (the bus is one reverb, so the sends set the limit).

1. **Worklet REVERB** (`src/audio/worklets/reverb.js` on that branch): one node reproducing the native graph
   sample-aligned, including the 128-frame cycle latency in the combs, with an idle skip once the tail is below
   -120 dB. *Same sound* to -48 dB.
2. **Shared bus per distinct (REVERB_TIME, REVERB_DAMPFREQ) envelope.** Each track keeps only its send (MIX and
   BYPASS), and the bus holds one reverb. *Same sound* for matching settings.
3. **Shared wrapper on the sends.** With the bus in place, the send's plumbing is most of what's left
   (~1.0 of 1.35 ms/s); plain gain sends get it to 0.42. *Same sound.*
4. Remove the dead code listed above. *Same sound.*
5. Optional, **changes the sound**: restore Freeverb's real stereo spread (23 samples of extra delay on the right
   channel), or replace the biquad allpasses with true Schroeder allpass delays for more diffusion. Either is
   easy inside the worklet.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    subgraph A["A. Per track: worklet"]
        ain["<i>GainNode</i><br/>Input"]:::wrap --> arv["<i>AudioWorkletNode</i><br/>Reverb<br/>8 combs + 8 allpass + highpass<br/>Feedback, damping scheduled<br/>Idle skip"]:::dspJs --> aout["<i>GainNode</i><br/>Out"]:::wrap
    end
    subgraph B["B. Shared bus (A + B)"]
        t1["<i>GainNode</i><br/>Track 1<br/>Track gain"]:::wrap --> s1["<i>GainNode</i><br/>Send Gain<br/>MIX·(1-BYPASS)"]:::wrapJs
        t2["<i>GainNode</i><br/>Track 2<br/>Track gain"]:::wrap --> s2["<i>GainNode</i><br/>Send Gain"]:::wrapJs
        tn["<i>GainNode</i><br/>Track n<br/>Track gain"]:::wrap --> sn["<i>GainNode</i><br/>Send Gain"]:::wrapJs
        s1 --> bus["<i>AudioWorkletNode</i><br/>Reverb Bus<br/>One per distinct TIME/DAMPFREQ"]:::dspJs
        s2 --> bus
        sn --> bus
        bus --> mix["<i>GainNode</i><br/>Mix"]:::wrap
        t1 -->|"dry"| mix
        t2 -->|"dry"| mix
        tn -->|"dry"| mix
    end
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
    sigIn["Signal In"]:::ghost --> ain
    aout --> sigOut["Signal Out"]:::ghost
    style A fill:none,stroke:#9ca3af
    style B fill:none,stroke:#9ca3af
```

**After: per track, 1 node (MIX at 1) to 5 (wet/dry wrapper) and ~6.5 ms/s; on a shared bus, ~2 nodes and
~0.4 ms/s per track plus one reverb per distinct setting.**

---

## CHORUS

**Today: 65 nodes, 26 sources + 1 LFO, 7.4 ms/s, the most nodes of any effect. 1.4% of calls; 8% ramps.**

Eight delay "voices", always all built, each followed by its own voice gain with its own `makeParam` (voice 1
defaults to gain 1, voices 2-8 to 0). CHORUS_NUMVOICES sets the gains of voices 1..n to 1 and never sets any
back to 0, so after `NUMVOICES = 4` then `2`, four voices still play. CHORUS_LENGTH (ms) and one shared LFO
(CHORUS_RATE Hz, depth CHORUS_MOD / 1000 s) drive the delay time of all eight.

The key observation: **every voice is the same signal.** All eight delays take the same input, and their
`delayTime`s are driven by the same CHORUS_LENGTH sources and the same LFO, so each voice computes exactly the
same delayed signal. n active voices are one voice times n. Today's CHORUS_NUMVOICES is effectively a wet-level
boost, and 7 of the 8 delay lines (plus 16 sources) are redundant work.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>GainNode</i><br/>Input"]:::wrap --> cdl["<i>8 × DelayNode</i><br/>8 Delays<br/>(one per voice)"]:::dspAr
    cvg --> cwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> cbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> cout["<i>GainNode</i><br/>Out"]:::wrap
    cin --> cdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> cbyp
    cin --> cbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> cout
    cdl --> cvg["<i>8 × GainNode</i><br/>8 Voice Gains"]:::dspAr
    clfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> clg["<i>GainNode</i><br/>LFO Depth Gain"]:::dspAr
    clg -.->|"x8 delayTime.value"| cdl
    cLEN(["<i>2 × ConstantSourceNode + GainNode</i><br/>CHORUS_LENGTH"]):::src -.->|"x8 delayTime.value"| cdl
    cRATE(["<i>2 × ConstantSourceNode + GainNode</i><br/>CHORUS_RATE"]):::src -.->|"frequency.value"| clfo
    cMOD(["<i>2 × ConstantSourceNode + GainNode</i><br/>CHORUS_MOD"]):::src -.->|"gain.value"| clg
    cVOICE(["<i>8 × (2 × ConstantSourceNode + GainNode)</i><br/>8 Voice Params<br/>(CHORUS_NUMVOICES)"]):::src -.->|"x8 gain.value"| cvg
    cMIX(["<i>2 × ConstantSourceNode + GainNode</i><br/>MIX"]):::src -.->|"gain.value"| cwet
    cMIX -.->|"gain.value, via inverter"| cdry
    cBYP(["<i>2 × ConstantSourceNode + GainNode</i><br/>BYPASS"]):::src -.->|"gain.value"| cbdry
    cBYP -.->|"gain.value, via inverter"| cbyp
    sigIn["Signal In"]:::ghost --> cin
    cout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

### Refactor

1. **One delay line instead of eight.** Its `delayTime.value` is CHORUS_LENGTH (or a direct schedule), with the
   LFO connected on top. *Same sound*, to float rounding (`n · y` instead of `y + y + ... + y`).
2. **One voice-count gain instead of eight voice gains.** Replay today's per-voice logic in JavaScript (each
   NUMVOICES point sets or ramps voices 1..n toward 1, voice 1 starts at 1) and schedule the **sum** of the voice
   gains on one gain. Each voice's envelope is piecewise linear with the same breakpoints, so the sum is too,
   and the schedule is exact. Keep the quirks (voices never turn off; playback from mid-song only applies the
   most recent point) so existing projects sound the same. *Same sound.* Unautomated, it is just
   `gain.value = n`.
3. **Fold the voice count into the wet gain**: wet = n · (1-BYPASS) · MIX, exact under the same "not two ramps
   at once" condition as the shared wrapper. Saves one more node. *Same sound.*
4. **Bake a constant CHORUS_MOD into the LFO** with a `PeriodicWave` (see [TREMOLO](#tremolo)), dropping the depth
   gain. Direct schedule on `lfo.frequency`. *Same sound* (confirm by render).
5. **Shared wrapper.** *Same sound.*
6. Optional, **changes the sound**: make CHORUS a real chorus, with each voice at a different LFO phase and base
   delay, so voices thicken the sound instead of just raising its level. That needs one delay per *active*
   voice again (build only up to the largest NUMVOICES in the envelope, never all 8), and existing projects
   that set NUMVOICES would sound different and quieter. A team decision, separate from the efficiency work.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>GainNode</i><br/>Input"]:::wrap --> cdl["<i>DelayNode</i><br/>1 Delay<br/>delayTime.value = LENGTH"]:::dspAr --> cwet["<i>GainNode</i><br/>Wet Gain<br/>n voices · (1-BYPASS) · MIX<br/>(scheduled)"]:::wrapJs --> cout["<i>GainNode</i><br/>Out"]:::wrap
    cin --> cdry["<i>GainNode</i><br/>Dry Gain<br/>1 - MIX·(1-BYPASS)"]:::wrapJs --> cout
    clfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>Peak = CHORUS_MOD (PeriodicWave)<br/>Frequency scheduled"]):::srcJs -.->|"delayTime.value (adds)"| cdl
    sigIn["Signal In"]:::ghost --> cin
    cout --> sigOut["Signal Out"]:::ghost
    classDef ghost fill:none,stroke:none,color:#6b7280
    classDef dsp fill:#dbeafe,stroke:#93c5fd,color:#0b1b33
    classDef dspAr fill:#dbeafe,stroke:#dc2626,stroke-width:3px,color:#0b1b33
    classDef dspJs fill:#dbeafe,stroke:#16a34a,stroke-width:3px,color:#0b1b33
    classDef dspOpt fill:#dbeafe,stroke:#93c5fd,stroke-dasharray:5 3,color:#0b1b33
    classDef dspJsOpt fill:#dbeafe,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#d1d5db,color:#111
    classDef wrapAr fill:#f3f4f6,stroke:#dc2626,stroke-width:3px,color:#111
    classDef wrapJs fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,color:#111
    classDef wrapJsOpt fill:#f3f4f6,stroke:#16a34a,stroke-width:3px,stroke-dasharray:5 3,color:#111
    classDef src fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef srcAr fill:#ffedd5,stroke:#dc2626,stroke-width:3px,color:#3b1300
    classDef srcJs fill:#ffedd5,stroke:#16a34a,stroke-width:3px,color:#3b1300
```

**After: 6 nodes (8 with CHORUS_MOD automated and the voice gain kept separate), 1 running source (the LFO),
~0.9 ms/s (from 7.4), with the same sound.** The biggest per-instance saving in this document: 65 nodes to 6,
about 88% of the cost.

---

## Summary

"After" counts the same-sound changes only, with the full 4-node wet/dry wrapper where the effect has MIX. Costs
are ms of render time per second of audio for one copy: "before" is experiment 9, "after" is a projection from
experiment 9b's node costs.

| Effect | Nodes | Running sources | ms/s (same sound) | Further, with a listening check or a sound change |
|---|---|---|---|---|
| VOLUME | 12 → **1** (0 at unity) | 4 → 0 | 0.8 → ~0.06 | |
| PAN | 16 → 4 | 4 → 0 | 1.1 → ~0.28 | `StereoPannerNode`: 1 node, equal-power, keeps stereo |
| COMPRESSOR | 15 → 1 | 6 → 0 | 2.4 → ~2.0 | |
| DISTORTION | 17 → 5 | 4 → 0 | 1.4 → ~0.42 | make DISTO_GAIN the drive, not a MIX alias |
| WAH | 18 → 5 | 6 → 0 | 1.9 → ~0.8 | k-rate frequency for cheaper sweeps |
| PITCHSHIFT | 18 → 5 | 6 → 0 | 18.2 → ~17.2, ~0 while silent | SIMD/faster FFT and trig; skip at shift 0; pre-render clips |
| FILTER | 21 → 5 (1 at MIX 1) | 8 → 0 | 2.1 → ~0.6-0.8 | k-rate frequency/Q for cheaper sweeps |
| DELAY | 22 → 6 | 8 → 0 | 1.8 → ~0.5 | fix the 1 s `maxDelayTime` clamp (bug) |
| BANDPASS | 24 → 5 (1 at MIX 1) | 10 → 0 | 2.2 → ~0.6-0.8 | k-rate; make WIDTH widen the band |
| TREMOLO | 25 → 8 | 8 + LFO → LFO | 2.5 → ~0.95 | drop the feedback loop: 6 nodes, ~0.65 |
| RINGMOD | 25 → 6 (8 with feedback) | 8 + LFO → LFO | 2.6 → ~0.7 | true ring modulation |
| FLANGER | 27 → 7 | 10 + LFO → LFO | 2.9 → ~0.93 | lengths under 2.9 ms |
| PHASER | 34 → 11 | 12 + LFO → LFO | 9.3 → ~8.8 | **k-rate allpasses: ~3.5-4** |
| EQ3BAND | 35 → 1-3 (+4 with MIX) | 16 → 0 | 4.2 → ~0.6-2.0 | k-rate for sweeps |
| REVERB | 57 → 1-5 (worklet) | 8 → 0 | 11.7 → ~6.5; shared bus ~0.4 per track | real stereo spread, more diffusion |
| CHORUS | 65 → **6** | 26 + LFO → LFO | 7.4 → **~0.9** | a real multi-voice chorus |

### Suggested order

By how much each saves in real projects (usage x saving), and how risky it is:

1. **Shared wrapper and parameters** (plain values, direct schedules, one wet/dry pair, `destroy()`). One change
   in `Effect`/`MixableEffect`/`makeParam` and `buildEffectGraph`, and every effect gets most of its saving.
   VOLUME alone is 80% of `setEffect` calls.
2. **VOLUME as a single gain**, then **DELAY** (7% of calls): small changes on the most common effects.
3. **CHORUS to one delay line**: same sound, 88% cheaper, self-contained.
4. **REVERB worklet and shared bus**: already built and measured on `audio-perf-fix-reverb-worklet-bus`.
5. **DISTORTION curve folding, EQ3BAND band skipping, RINGMOD feedback skipping**: small, exact, local.
6. **PITCHSHIFT idle skip and k-rate `shift`**: exact; then profile the WASM before a faster build.
7. **PHASER k-rate allpasses**, and k-rate sweeps for FILTER/WAH/BANDPASS/EQ3BAND: big for PHASER, but each
   needs a listening check.
8. The sound-changing options last, each as its own team decision.

### How to verify "same sound"

Extend the approach of `reverb.spec.js` on `audio-perf-fix-reverb-worklet-bus` (Vitest browser mode,
`tests/vitest/scripts/`): for each effect, render the current class and the refactored one from the same input in
an `OfflineAudioContext`, with (a) defaults, (b) every parameter set once, (c) step and ramp automation on each
parameter, and (d) BYPASS and MIX stepping. Compare the difference energy against the reference: changes marked
*same sound* should land at float-rounding level (well below -90 dB), except the PeriodicWave LFOs and the
DISTORTION curve, which should still be far below audibility (< -60 dB). Then re-run `bench/effect-bench.html`
to replace this document's projected costs with measured ones.
