# The Effect Graph: Nodes, Audio-Rate Parameters, and Refactor Stages

How `setEffect` turns into Web Audio nodes today, which of those nodes run at audio rate, and how the graph
could be simplified step by step. Code references are to `src/audio/effectlibrary.ts`, `src/audio/effects.ts`,
and `src/audio/common.ts`. Measurements are from `process.md` (experiments 2, 6 and 7).

Contents:

1. [Where effects sit in playback](#1-where-effects-sit-in-playback)
2. [Inside every effect](#2-inside-every-effect)
3. [The building blocks](#3-the-building-blocks)
4. [What "audio rate" means here](#4-what-audio-rate-means-here)
5. [Every effect, counted](#5-every-effect-counted)
6. [REVERB in full](#6-reverb-in-full)
7. [Refactor stages](#7-refactor-stages)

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
  its type lists several (`8 × DelayNode`, `37 nodes`).
- Each `makeParam` parameter is a dashed group of its 3 nodes: a default source and an automation source
  (`ConstantSourceNode`s) and a gate (`GainNode`). The default source and the gate both connect to every target,
  and the target adds them up (see `effect-graph.md` section 3a).
- "Signal In" and "Signal Out" (no box) mark where audio enters and leaves an effect.
- Dotted edge labels name the AudioParam the signal goes into (`gain.value`, `frequency.value`, ...). The signal
  is added to that param's own `.value`; it doesn't replace it.

---

## 1. Where effects sit in playback

Every `player.play()` (each Play, re-run, seek, **and loop pass**) calls `playTrack` for every track, which builds
a fresh effect chain with `buildEffectGraph`. Effects are chained in the order they were first set on the track.

Each track's clips feed its track gain, then its effect chain (red border: its parameters are driven at audio
rate, see section 2), which ends in the shared mix gain. The mix runs through track 0's (the mix track's) effects
and then the master volume (a gain node), which the player creates once and keeps for the whole page session.
Node counts are per copy of the graph (from the table in section 5).

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    subgraph rebuilt["Rebuilt&nbsp;on&nbsp;every&nbsp;Play,&nbsp;re‑run,&nbsp;seek,&nbsp;and&nbsp;loop&nbsp;pass"]
        direction LR
        subgraph R1["Track 1"]
            t1["<i>n × AudioBufferSourceNode + GainNode</i><br/>Clips<br/>Sources + track gain"]:::dsp --> fx1a["<i>12-65 nodes</i><br/>Effect 1"]:::dspAr --> fx1b["<i>12-65 nodes</i><br/>Effect n"]:::dspAr
        end
        subgraph R2["Track 2"]
            t2["<i>n × AudioBufferSourceNode + GainNode</i><br/>Clips<br/>Sources + track gain"]:::dsp --> fx2a["<i>12-65 nodes</i><br/>Effect 1"]:::dspAr --> fx2b["<i>12-65 nodes</i><br/>Effect n"]:::dspAr
        end
        subgraph Rn["Track n"]
            tn["<i>n × AudioBufferSourceNode + GainNode</i><br/>Clips<br/>Sources + track gain"]:::dsp --> fxna["<i>12-65 nodes</i><br/>Effect 1"]:::dspAr --> fxnb["<i>12-65 nodes</i><br/>Effect n"]:::dspAr
        end
        fx1b --> mix
        fx2b --> mix
        fxnb --> mix
        mix["<i>GainNode</i><br/>Mix Gain"]:::wrap
        subgraph R0["Track 0 (Mix Track)"]
            m0a["<i>12-65 nodes</i><br/>Effect 1"]:::dspAr --> m0b["<i>12-65 nodes</i><br/>Effect n"]:::dspAr
        end
        mix --> m0a
    end
    m0b --> out["<i>GainNode</i><br/>Master Volume"]:::wrap --> dest(("Speakers"))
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
    style rebuilt fill:none,stroke:#6b7280,stroke-width:2px,stroke-dasharray:6 4
    style R1 fill:none,stroke:#9ca3af,stroke-width:1.5px
    style R2 fill:none,stroke:#9ca3af,stroke-width:1.5px
    style Rn fill:none,stroke:#9ca3af,stroke-width:1.5px
    style R0 fill:none,stroke:#9ca3af,stroke-width:1.5px
```

**Per graph:** `2 + Σ tracks (1 + clip repeats + effect nodes)`. A track with no effects is just its gain plus
its clip sources; each effect adds 12 (VOLUME) to 65 (CHORUS) nodes; most effects are 15-25, REVERB 57.

| Script | Tracks | Per track | One graph | Live while looping (today) |
|---|---|---|---|---|
| `leak_demo.py` (VOLUME + REVERB, 1 clip) | 15 | 1 + 1 + 12 + 57 = 71 | ~1,070 | 2 copies + 1 leaked per pass |
| `stress.py` 20 x REVERB | 20 | 1 + ~5-17 clips + 57 | ~1,300-1,500 | 2 copies + 2 leaked per re-run |
| 8 tracks, no effects, 16 clip repeats each | 8 | 1 + 16 | ~140 | 2 copies (old copies are idle: nothing keeps running without effects) |

Clip sources are created only for clips in the play range, and they stop and get released normally. The
effect nodes are what accumulate: in loop mode everything in the dashed box exists twice (current pass + next pass), and
until the leak is fixed every replaced copy stays connected to the master volume.

---

## 2. Inside every effect

All 16 effects, opened up, in the same order as the table in section 5. Each red-bordered Effect box in section 1 is an
effect like these, and a track chains its effects in the order they were first set on it. Solid edges carry audio.
Dotted edges are control signals: each dashed group is one parameter (2 always-running sources + a gate, see
3a), and it drives its target parameters **at audio rate**, every sample; an orange LFO box is one
`OscillatorNode`. Red-bordered nodes have at least one such parameter. "via inverter" means the signal passes through a gain of -1 first, so each wet/dry pair always sums
to 1. Every effect except VOLUME, PAN and COMPRESSOR shares the same wet/dry (MIX) and bypass (BYPASS) wrapper;
only the middle differs.

- [VOLUME](#volume-12-nodes-4-always-running-sources-3-audio-rate-params): 12 nodes, the base wrapper around one gain
- [PAN](#pan-16-nodes-4-sources-4-audio-rate-gains): 16 nodes, two gains and a stereo merger, no MIX
- [COMPRESSOR](#compressor-15-nodes-6-sources-2-audio-rate-gains--2-k-rate-compressor-params): 15 nodes, one compressor with k-rate params, no MIX
- [DISTORTION](#distortion-17-nodes-4-sources-4-audio-rate-gains): 17 nodes, fixed waveshaper, only wrapper params
- [WAH](#wah-18-nodes-6-sources-4-audio-rate-gains--1-biquad-frequency): 18 nodes, one bandpass with an audio-rate frequency
- [PITCHSHIFT](#pitchshift-18-nodes-6-sources-4-audio-rate-gains--1-worklet-param): 18 nodes, one AudioWorklet, the most expensive per instance
- [FILTER](#filter-21-nodes-8-sources-4-audio-rate-gains--2-biquad-params): 21 nodes, one lowpass with audio-rate frequency and Q
- [DELAY](#delay-22-nodes-8-sources-5-audio-rate-gains--1-delaytime): 22 nodes, a delay line with a feedback loop
- [BANDPASS](#bandpass-24-nodes-10-sources-4-audio-rate-gains--2-biquad-params): 24 nodes, one bandpass, two params summed into Q
- [TREMOLO](#tremolo-25-nodes-8-sources--1-lfo-6-audio-rate-gains--1-oscillator-frequency): 25 nodes, an LFO on a gain, with feedback
- [RINGMOD](#ringmod-25-nodes-8-sources--1-lfo-6-audio-rate-gains--1-oscillator-frequency): 25 nodes, like TREMOLO at full depth
- [FLANGER](#flanger-27-nodes-10-sources--1-lfo-5-audio-rate-gains--1-delaytime--1-oscillator-frequency): 27 nodes, an LFO on a short delay, with feedback
- [PHASER](#phaser-34-nodes-12-sources--1-lfo-5-audio-rate-gains--4-biquad-frequencies--1-oscillator-frequency): 34 nodes, an LFO sweeping 4 allpass filters
- [EQ3BAND](#eq3band-35-nodes-16-sources-4-audio-rate-gains--6-biquad-params): 35 nodes, 3 filters, 6 audio-rate params
- [REVERB](#reverb-57-nodes-8-sources-12-audio-rate-gains--8-biquad-frequencies): 57 nodes, Freeverb, the second most expensive per instance
- [CHORUS](#chorus-65-nodes-26-sources--1-lfo-13-audio-rate-gains--8-delaytimes--1-oscillator-frequency): 65 nodes, 8 delay voices driven by an LFO, the most nodes

#### VOLUME: 12 nodes, 4 always-running sources, 3 audio-rate params

The base wrapper (BYPASS) around a single gain. No MIX. Each of its two parameters is a default source, an
automation source and a gate (see 3a, "Worked example", for the values); every effect below draws its parameters
the same way.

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

#### PAN: 16 nodes, 4 sources, 4 audio-rate gains

The base wrapper (no MIX) around a two-gain panner. LEFT_RIGHT goes through two fixed gains (x -0.5 and x 0.5)
and is added to each side's gain, which starts at 0.5, so -1 is full left and 1 full right. A channel merger turns
the mono input into stereo.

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
    subgraph pBYPP["BYPASS Parameter: 3 Nodes"]
        pBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        pBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> pBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    pBYPDef -.->|"gain.value"| pbdry
    pBYPGate -.->|"gain.value"| pbdry
    pBYPDef -.->|"gain.value, via inverter"| pbyp
    pBYPGate -.->|"gain.value, via inverter"| pbyp
    subgraph pLRP["LEFT_RIGHT Parameter: 3 Nodes"]
        pLRDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        pLRAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> pLRGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    pLRDef ==> ppl["<i>GainNode</i><br/>Pre Pan Left<br/>(x -0.5)"]:::wrap -.->|"gain.value"| pL
    pLRGate ==> ppl
    pLRDef ==> ppr["<i>GainNode</i><br/>Pre Pan Right<br/>(x 0.5)"]:::wrap -.->|"gain.value"| pR
    pLRGate ==> ppr
    sigIn["Signal In"]:::ghost --> pin
    pout --> sigOut["Signal Out"]:::ghost
    style pBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style pLRP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### COMPRESSOR: 15 nodes, 6 sources, 2 audio-rate gains + 2 k-rate compressor params

The base wrapper (no MIX) around one `DynamicsCompressorNode`. Its ratio and threshold are k-rate: a connected
signal is read once per 128-sample block rather than every sample, so driving them costs less than driving a biquad.
Attack, release and knee are fixed.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>GainNode</i><br/>Input"]:::wrap --> ccomp["<i>DynamicsCompressorNode</i><br/>Compressor"]:::dspAr
    ccomp --> cbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> cout["<i>GainNode</i><br/>Out"]:::wrap
    cin --> cbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> cout
    subgraph cBYPP["BYPASS Parameter: 3 Nodes"]
        cBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        cBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> cBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cBYPDef -.->|"gain.value"| cbdry
    cBYPGate -.->|"gain.value"| cbdry
    cBYPDef -.->|"gain.value, via inverter"| cbyp
    cBYPGate -.->|"gain.value, via inverter"| cbyp
    subgraph cTHRP["COMPRESSOR_THRESHOLD Parameter: 3 Nodes"]
        cTHRDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset -18"]):::src
        cTHRAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - -18<br/>once scheduled"]):::srcJs ==> cTHRGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cTHRDef -.->|"threshold.value"| ccomp
    cTHRGate -.->|"threshold.value"| ccomp
    subgraph cRATP["COMPRESSOR_RATIO Parameter: 3 Nodes"]
        cRATDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 10"]):::src
        cRATAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 10<br/>once scheduled"]):::srcJs ==> cRATGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cRATDef -.->|"ratio.value"| ccomp
    cRATGate -.->|"ratio.value"| ccomp
    sigIn["Signal In"]:::ghost --> cin
    cout --> sigOut["Signal Out"]:::ghost
    style cBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cTHRP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cRATP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### DISTORTION: 17 nodes, 4 sources, 4 audio-rate gains

A fixed gain, a waveshaper with a curve computed once at construction, and a fixed make-up gain. DISTO_GAIN is
just another name for MIX, so the only control signals are the wrapper's.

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
    subgraph xMIXP["MIX Parameter (= DISTO_GAIN): 3 Nodes"]
        xMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.5"]):::src
        xMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.5<br/>once scheduled"]):::srcJs ==> xMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    xMIXDef -.->|"gain.value"| xwet
    xMIXGate -.->|"gain.value"| xwet
    xMIXDef -.->|"gain.value, via inverter"| xdry
    xMIXGate -.->|"gain.value, via inverter"| xdry
    subgraph xBYPP["BYPASS Parameter: 3 Nodes"]
        xBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        xBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> xBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    xBYPDef -.->|"gain.value"| xbdry
    xBYPGate -.->|"gain.value"| xbdry
    xBYPDef -.->|"gain.value, via inverter"| xbyp
    xBYPGate -.->|"gain.value, via inverter"| xbyp
    sigIn["Signal In"]:::ghost --> xin
    xout --> sigOut["Signal Out"]:::ghost
    style xMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style xBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### WAH: 18 nodes, 6 sources, 4 audio-rate gains + 1 biquad frequency

One bandpass biquad with a fixed Q of 1.25. WAH_POSITION sweeps its frequency (350 Hz to 10 kHz) at audio rate,
so the filter recomputes its coefficients every sample.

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
    subgraph wPOSP["WAH_POSITION Parameter: 3 Nodes"]
        wPOSDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 350 (position 0)"]):::src
        wPOSAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 350<br/>once scheduled"]):::srcJs ==> wPOSGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    wPOSDef -.->|"frequency.value"| wbq
    wPOSGate -.->|"frequency.value"| wbq
    subgraph wMIXP["MIX Parameter: 3 Nodes"]
        wMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        wMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> wMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    wMIXDef -.->|"gain.value"| wwet
    wMIXGate -.->|"gain.value"| wwet
    wMIXDef -.->|"gain.value, via inverter"| wdry
    wMIXGate -.->|"gain.value, via inverter"| wdry
    subgraph wBYPP["BYPASS Parameter: 3 Nodes"]
        wBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        wBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> wBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    wBYPDef -.->|"gain.value"| wbdry
    wBYPGate -.->|"gain.value"| wbdry
    wBYPDef -.->|"gain.value, via inverter"| wbyp
    wBYPGate -.->|"gain.value, via inverter"| wbyp
    sigIn["Signal In"]:::ghost --> win
    wout --> sigOut["Signal Out"]:::ghost
    style wPOSP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style wMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style wBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### PITCHSHIFT: 18 nodes, 6 sources, 4 audio-rate gains + 1 worklet param

One `AudioWorkletNode` (mono) that runs JavaScript on the audio thread for every block, which is why one
PITCHSHIFT costs about as much as a whole REVERB. It is the only effect whose `destroy()` does anything.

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
    subgraph sSHP["PITCHSHIFT_SHIFT Parameter: 3 Nodes"]
        sSHDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        sSHAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> sSHGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    sSHDef -.->|"shift.value"| sws
    sSHGate -.->|"shift.value"| sws
    subgraph sMIXP["MIX Parameter: 3 Nodes"]
        sMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        sMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> sMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    sMIXDef -.->|"gain.value"| swet
    sMIXGate -.->|"gain.value"| swet
    sMIXDef -.->|"gain.value, via inverter"| sdry
    sMIXGate -.->|"gain.value, via inverter"| sdry
    subgraph sBYPP["BYPASS Parameter: 3 Nodes"]
        sBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        sBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> sBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    sBYPDef -.->|"gain.value"| sbdry
    sBYPGate -.->|"gain.value"| sbdry
    sBYPDef -.->|"gain.value, via inverter"| sbyp
    sBYPGate -.->|"gain.value, via inverter"| sbyp
    sigIn["Signal In"]:::ghost --> sin
    sout --> sigOut["Signal Out"]:::ghost
    style sSHP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style sMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style sBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### FILTER: 21 nodes, 8 sources, 4 audio-rate gains + 2 biquad params

One lowpass biquad. Its frequency and Q are driven at audio rate, so the filter recomputes its coefficients every
sample even when they never change.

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
    subgraph fFREQP["FILTER_FREQ Parameter: 3 Nodes"]
        fFREQDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1000"]):::src
        fFREQAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1000<br/>once scheduled"]):::srcJs ==> fFREQGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    fFREQDef -.->|"frequency.value"| fbq
    fFREQGate -.->|"frequency.value"| fbq
    subgraph fRESP["FILTER_RESONANCE Parameter: 3 Nodes"]
        fRESDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 4.2 (0.8 scaled to Q)"]):::src
        fRESAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 4.2<br/>once scheduled"]):::srcJs ==> fRESGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    fRESDef -.->|"Q.value"| fbq
    fRESGate -.->|"Q.value"| fbq
    subgraph fMIXP["MIX Parameter: 3 Nodes"]
        fMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        fMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> fMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    fMIXDef -.->|"gain.value"| fwet
    fMIXGate -.->|"gain.value"| fwet
    fMIXDef -.->|"gain.value, via inverter"| fdry
    fMIXGate -.->|"gain.value, via inverter"| fdry
    subgraph fBYPP["BYPASS Parameter: 3 Nodes"]
        fBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        fBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> fBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    fBYPDef -.->|"gain.value"| fbdry
    fBYPGate -.->|"gain.value"| fbdry
    fBYPDef -.->|"gain.value, via inverter"| fbyp
    fBYPGate -.->|"gain.value, via inverter"| fbyp
    sigIn["Signal In"]:::ghost --> fin
    fout --> sigOut["Signal Out"]:::ghost
    style fFREQP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style fRESP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style fMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style fBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### DELAY: 22 nodes, 8 sources, 5 audio-rate gains + 1 delayTime

A delay line with a feedback loop. Driving `delayTime` at audio rate makes the delay interpolate its read position
every sample. (The delay is created with the default 1 s maximum, though DELAY_TIME accepts up to 4 s.)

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
    subgraph dTIMEP["DELAY_TIME Parameter: 3 Nodes"]
        dTIMEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.3 (300 ms)"]):::src
        dTIMEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.3<br/>once scheduled"]):::srcJs ==> dTIMEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    dTIMEDef -.->|"delayTime.value"| ddl
    dTIMEGate -.->|"delayTime.value"| ddl
    subgraph dFBP["DELAY_FEEDBACK Parameter: 3 Nodes"]
        dFBDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.562 (-5 dB)"]):::src
        dFBAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.562<br/>once scheduled"]):::srcJs ==> dFBGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    dFBDef -.->|"gain.value"| dfb
    dFBGate -.->|"gain.value"| dfb
    subgraph dMIXP["MIX Parameter: 3 Nodes"]
        dMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.5"]):::src
        dMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.5<br/>once scheduled"]):::srcJs ==> dMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    dMIXDef -.->|"gain.value"| dwet
    dMIXGate -.->|"gain.value"| dwet
    dMIXDef -.->|"gain.value, via inverter"| ddry
    dMIXGate -.->|"gain.value, via inverter"| ddry
    subgraph dBYPP["BYPASS Parameter: 3 Nodes"]
        dBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        dBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> dBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    dBYPDef -.->|"gain.value"| dbdry
    dBYPGate -.->|"gain.value"| dbdry
    dBYPDef -.->|"gain.value, via inverter"| dbyp
    dBYPGate -.->|"gain.value, via inverter"| dbyp
    sigIn["Signal In"]:::ghost --> din
    dout --> sigOut["Signal Out"]:::ghost
    style dTIMEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style dFBP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style dMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style dBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### BANDPASS: 24 nodes, 10 sources, 4 audio-rate gains + 2 biquad params

One bandpass biquad. BANDPASS_WIDTH and BANDPASS_RESONANCE both drive the same Q, so their signals add: at the
defaults Q is 3 + 3 = 6.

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
    subgraph bFREQP["BANDPASS_FREQ Parameter: 3 Nodes"]
        bFREQDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 800"]):::src
        bFREQAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 800<br/>once scheduled"]):::srcJs ==> bFREQGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bFREQDef -.->|"frequency.value"| bbq
    bFREQGate -.->|"frequency.value"| bbq
    subgraph bWIDP["BANDPASS_WIDTH Parameter: 3 Nodes"]
        bWIDDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 3 (0.5 scaled)"]):::src
        bWIDAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 3<br/>once scheduled"]):::srcJs ==> bWIDGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bWIDDef -.->|"Q.value"| bbq
    bWIDGate -.->|"Q.value"| bbq
    subgraph bRESP["BANDPASS_RESONANCE Parameter: 3 Nodes"]
        bRESDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 3 (0.5 scaled)"]):::src
        bRESAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 3<br/>once scheduled"]):::srcJs ==> bRESGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bRESDef -.->|"Q.value (adds)"| bbq
    bRESGate -.->|"Q.value (adds)"| bbq
    subgraph bMIXP["MIX Parameter: 3 Nodes"]
        bMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        bMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> bMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bMIXDef -.->|"gain.value"| bwet
    bMIXGate -.->|"gain.value"| bwet
    bMIXDef -.->|"gain.value, via inverter"| bdry
    bMIXGate -.->|"gain.value, via inverter"| bdry
    subgraph bBYPP["BYPASS Parameter: 3 Nodes"]
        bBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        bBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> bBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    bBYPDef -.->|"gain.value"| bbdry
    bBYPGate -.->|"gain.value"| bbdry
    bBYPDef -.->|"gain.value, via inverter"| bbyp
    bBYPGate -.->|"gain.value, via inverter"| bbyp
    sigIn["Signal In"]:::ghost --> bin
    bout --> sigOut["Signal Out"]:::ghost
    style bFREQP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style bWIDP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style bRESP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style bMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style bBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### TREMOLO: 25 nodes, 8 sources + 1 LFO, 6 audio-rate gains + 1 oscillator frequency

An LFO wobbles the gain of `inputGain`. A fixed 0.2 feedback loop (through a one-sample delay, which Web Audio
requires in a cycle) feeds the output back into it.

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
    tig --> tfb["<i>GainNode</i><br/>Feedback<br/>(x0.2)"]:::dsp --> tsd["<i>DelayNode</i><br/>1-sample Delay"]:::dsp --> tig
    tlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> tlg["<i>GainNode</i><br/>LFO Depth Gain"]:::dspAr
    tlg -.->|"gain.value"| tig
    subgraph tFREQP["TREMOLO_FREQ Parameter: 3 Nodes"]
        tFREQDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 4"]):::src
        tFREQAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 4<br/>once scheduled"]):::srcJs ==> tFREQGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    tFREQDef -.->|"frequency.value"| tlfo
    tFREQGate -.->|"frequency.value"| tlfo
    subgraph tAMTP["TREMOLO_AMOUNT Parameter: 3 Nodes"]
        tAMTDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.501 (-6 dB)"]):::src
        tAMTAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.501<br/>once scheduled"]):::srcJs ==> tAMTGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    tAMTDef -.->|"gain.value"| tlg
    tAMTGate -.->|"gain.value"| tlg
    subgraph tMIXP["MIX Parameter: 3 Nodes"]
        tMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        tMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> tMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    tMIXDef -.->|"gain.value"| twet
    tMIXGate -.->|"gain.value"| twet
    tMIXDef -.->|"gain.value, via inverter"| tdry
    tMIXGate -.->|"gain.value, via inverter"| tdry
    subgraph tBYPP["BYPASS Parameter: 3 Nodes"]
        tBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        tBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> tBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    tBYPDef -.->|"gain.value"| tbdry
    tBYPGate -.->|"gain.value"| tbdry
    tBYPDef -.->|"gain.value, via inverter"| tbyp
    tBYPGate -.->|"gain.value, via inverter"| tbyp
    sigIn["Signal In"]:::ghost --> tin
    tout --> sigOut["Signal Out"]:::ghost
    style tFREQP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style tAMTP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style tMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style tBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### RINGMOD: 25 nodes, 8 sources + 1 LFO, 6 audio-rate gains + 1 oscillator frequency

The same shape as TREMOLO, but the LFO depth is fixed at 1 (full ring modulation) and the feedback amount is the
parameter.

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
    gig --> gfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> gsd["<i>DelayNode</i><br/>1-sample Delay"]:::dsp --> gig
    glfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> grg["<i>GainNode</i><br/>Ring Gain<br/>(x1)"]:::dsp
    grg -.->|"gain.value"| gig
    subgraph gMODP["RINGMOD_MODFREQ Parameter: 3 Nodes"]
        gMODDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 40"]):::src
        gMODAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 40<br/>once scheduled"]):::srcJs ==> gMODGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    gMODDef -.->|"frequency.value"| glfo
    gMODGate -.->|"frequency.value"| glfo
    subgraph gFBP["RINGMOD_FEEDBACK Parameter: 3 Nodes"]
        gFBDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        gFBAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> gFBGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    gFBDef -.->|"gain.value"| gfb
    gFBGate -.->|"gain.value"| gfb
    subgraph gMIXP["MIX Parameter: 3 Nodes"]
        gMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        gMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> gMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    gMIXDef -.->|"gain.value"| gwet
    gMIXGate -.->|"gain.value"| gwet
    gMIXDef -.->|"gain.value, via inverter"| gdry
    gMIXGate -.->|"gain.value, via inverter"| gdry
    subgraph gBYPP["BYPASS Parameter: 3 Nodes"]
        gBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        gBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> gBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    gBYPDef -.->|"gain.value"| gbdry
    gBYPGate -.->|"gain.value"| gbdry
    gBYPDef -.->|"gain.value, via inverter"| gbyp
    gBYPGate -.->|"gain.value, via inverter"| gbyp
    sigIn["Signal In"]:::ghost --> gin
    gout --> sigOut["Signal Out"]:::ghost
    style gMODP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style gFBP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style gMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style gBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### FLANGER: 27 nodes, 10 sources + 1 LFO, 5 audio-rate gains + 1 delayTime + 1 oscillator frequency

One short delay with feedback. Its delay time is FLANGER_LENGTH plus an LFO wobble of fixed depth (3 ms), so like
CHORUS it genuinely needs audio-rate control.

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
    subgraph lLENP["FLANGER_LENGTH Parameter: 3 Nodes"]
        lLENDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.006 (6 ms)"]):::src
        lLENAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.006<br/>once scheduled"]):::srcJs ==> lLENGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    lLENDef -.->|"delayTime.value"| ldl
    lLENGate -.->|"delayTime.value"| ldl
    subgraph lFBP["FLANGER_FEEDBACK Parameter: 3 Nodes"]
        lFBDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.0032 (-50 dB)"]):::src
        lFBAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.0032<br/>once scheduled"]):::srcJs ==> lFBGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    lFBDef -.->|"gain.value"| lfb
    lFBGate -.->|"gain.value"| lfb
    subgraph lRATEP["FLANGER_RATE Parameter: 3 Nodes"]
        lRATEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.6"]):::src
        lRATEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.6<br/>once scheduled"]):::srcJs ==> lRATEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    lRATEDef -.->|"frequency.value"| llfo
    lRATEGate -.->|"frequency.value"| llfo
    subgraph lMIXP["MIX Parameter: 3 Nodes"]
        lMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        lMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> lMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    lMIXDef -.->|"gain.value"| lwet
    lMIXGate -.->|"gain.value"| lwet
    lMIXDef -.->|"gain.value, via inverter"| ldry
    lMIXGate -.->|"gain.value, via inverter"| ldry
    subgraph lBYPP["BYPASS Parameter: 3 Nodes"]
        lBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        lBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> lBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    lBYPDef -.->|"gain.value"| lbdry
    lBYPGate -.->|"gain.value"| lbdry
    lBYPDef -.->|"gain.value, via inverter"| lbyp
    lBYPGate -.->|"gain.value, via inverter"| lbyp
    sigIn["Signal In"]:::ghost --> lin
    lout --> sigOut["Signal Out"]:::ghost
    style lLENP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style lFBP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style lRATEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style lMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style lBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### PHASER: 34 nodes, 12 sources + 1 LFO, 5 audio-rate gains + 4 biquad frequencies + 1 oscillator frequency

Four allpass biquads in series with a feedback loop. An LFO of fixed depth (300 Hz) sweeps all four frequencies,
so all four recompute their coefficients every sample; that is why PHASER is the third most expensive effect.
RANGEMIN sets the base frequency of the first two filters and RANGEMAX of the last two.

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
    ha34 --> hfb["<i>GainNode</i><br/>Feedback Gain"]:::dspAr --> hsd["<i>DelayNode</i><br/>1-sample Delay"]:::dsp --> ha12
    hlfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> hlg["<i>GainNode</i><br/>LFO Depth<br/>(x300)"]:::dsp
    hlg -.->|"x2 frequency.value"| ha12
    hlg -.->|"x2 frequency.value"| ha34
    subgraph hMINP["PHASER_RANGEMIN Parameter: 3 Nodes"]
        hMINDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 440"]):::src
        hMINAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 440<br/>once scheduled"]):::srcJs ==> hMINGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hMINDef -.->|"x2 frequency.value"| ha12
    hMINGate -.->|"x2 frequency.value"| ha12
    subgraph hMAXP["PHASER_RANGEMAX Parameter: 3 Nodes"]
        hMAXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1600"]):::src
        hMAXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1600<br/>once scheduled"]):::srcJs ==> hMAXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hMAXDef -.->|"x2 frequency.value"| ha34
    hMAXGate -.->|"x2 frequency.value"| ha34
    subgraph hFBP["PHASER_FEEDBACK Parameter: 3 Nodes"]
        hFBDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.708 (-3 dB)"]):::src
        hFBAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.708<br/>once scheduled"]):::srcJs ==> hFBGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hFBDef -.->|"gain.value"| hfb
    hFBGate -.->|"gain.value"| hfb
    subgraph hRATEP["PHASER_RATE Parameter: 3 Nodes"]
        hRATEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.5"]):::src
        hRATEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.5<br/>once scheduled"]):::srcJs ==> hRATEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hRATEDef -.->|"frequency.value"| hlfo
    hRATEGate -.->|"frequency.value"| hlfo
    subgraph hMIXP["MIX Parameter: 3 Nodes"]
        hMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        hMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> hMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hMIXDef -.->|"gain.value"| hwet
    hMIXGate -.->|"gain.value"| hwet
    hMIXDef -.->|"gain.value, via inverter"| hdry
    hMIXGate -.->|"gain.value, via inverter"| hdry
    subgraph hBYPP["BYPASS Parameter: 3 Nodes"]
        hBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        hBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> hBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    hBYPDef -.->|"gain.value"| hbdry
    hBYPGate -.->|"gain.value"| hbdry
    hBYPDef -.->|"gain.value, via inverter"| hbyp
    hBYPGate -.->|"gain.value, via inverter"| hbyp
    sigIn["Signal In"]:::ghost --> hin
    hout --> sigOut["Signal Out"]:::ghost
    style hMINP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style hMAXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style hFBP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style hRATEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style hMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style hBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### EQ3BAND: 35 nodes, 16 sources, 4 audio-rate gains + 6 biquad params

Three biquads in series (low shelf, mid peak, high shelf), each with its frequency and gain driven at audio rate:
six parameters, so 12 of the 16 sources. All three filters recompute their coefficients every sample.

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
    subgraph eLFP["EQ3BAND_LOWFREQ Parameter: 3 Nodes"]
        eLFDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 200"]):::src
        eLFAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 200<br/>once scheduled"]):::srcJs ==> eLFGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eLFDef -.->|"frequency.value"| elo
    eLFGate -.->|"frequency.value"| elo
    subgraph eLGP["EQ3BAND_LOWGAIN Parameter: 3 Nodes"]
        eLGDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        eLGAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> eLGGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eLGDef -.->|"gain.value"| elo
    eLGGate -.->|"gain.value"| elo
    subgraph eMFP["EQ3BAND_MIDFREQ Parameter: 3 Nodes"]
        eMFDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 200"]):::src
        eMFAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 200<br/>once scheduled"]):::srcJs ==> eMFGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eMFDef -.->|"frequency.value"| emid
    eMFGate -.->|"frequency.value"| emid
    subgraph eMGP["EQ3BAND_MIDGAIN Parameter: 3 Nodes"]
        eMGDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        eMGAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> eMGGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eMGDef -.->|"gain.value"| emid
    eMGGate -.->|"gain.value"| emid
    subgraph eHFP["EQ3BAND_HIGHFREQ Parameter: 3 Nodes"]
        eHFDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 200"]):::src
        eHFAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 200<br/>once scheduled"]):::srcJs ==> eHFGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eHFDef -.->|"frequency.value"| ehi
    eHFGate -.->|"frequency.value"| ehi
    subgraph eHGP["EQ3BAND_HIGHGAIN Parameter: 3 Nodes"]
        eHGDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        eHGAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> eHGGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eHGDef -.->|"gain.value"| ehi
    eHGGate -.->|"gain.value"| ehi
    subgraph eMIXP["MIX Parameter: 3 Nodes"]
        eMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        eMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> eMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eMIXDef -.->|"gain.value"| ewet
    eMIXGate -.->|"gain.value"| ewet
    eMIXDef -.->|"gain.value, via inverter"| edry
    eMIXGate -.->|"gain.value, via inverter"| edry
    subgraph eBYPP["BYPASS Parameter: 3 Nodes"]
        eBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        eBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> eBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    eBYPDef -.->|"gain.value"| ebdry
    eBYPGate -.->|"gain.value"| ebdry
    eBYPDef -.->|"gain.value, via inverter"| ebyp
    eBYPGate -.->|"gain.value, via inverter"| ebyp
    sigIn["Signal In"]:::ghost --> ein
    eout --> sigOut["Signal Out"]:::ghost
    style eLFP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eLGP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eMFP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eMGP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eHFP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eHGP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style eBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### REVERB: 57 nodes, 8 sources, 12 audio-rate gains + 8 biquad frequencies

Freeverb: 37 nodes of real DSP (section 6 has the full graph). REVERB_TIME and REVERB_DAMPFREQ each fan out to all 8
comb filters.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    rin["<i>GainNode</i><br/>Input"]:::wrap --> rfv["<i>37 nodes</i><br/>Freeverb<br/>8 combs: delay + lowpass + feedback gain each<br/>8 allpass, splitter, merger, highpass"]:::dspAr
    rfv --> rwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> rbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> rout["<i>GainNode</i><br/>Out"]:::wrap
    rin --> rdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> rbyp
    rin --> rbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> rout
    subgraph rDAMPP["REVERB_DAMPFREQ Parameter: 3 Nodes"]
        rDAMPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 8000"]):::src
        rDAMPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 8000<br/>once scheduled"]):::srcJs ==> rDAMPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    rDAMPDef -.->|"x8 lowpass frequency.value"| rfv
    rDAMPGate -.->|"x8 lowpass frequency.value"| rfv
    subgraph rTIMEP["REVERB_TIME Parameter: 3 Nodes"]
        rTIMEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.7 (3500 scaled)"]):::src
        rTIMEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.7<br/>once scheduled"]):::srcJs ==> rTIMEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    rTIMEDef -.->|"x8 feedback gain.value"| rfv
    rTIMEGate -.->|"x8 feedback gain.value"| rfv
    subgraph rMIXP["MIX Parameter: 3 Nodes"]
        rMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        rMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> rMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    rMIXDef -.->|"gain.value"| rwet
    rMIXGate -.->|"gain.value"| rwet
    rMIXDef -.->|"gain.value, via inverter"| rdry
    rMIXGate -.->|"gain.value, via inverter"| rdry
    subgraph rBYPP["BYPASS Parameter: 3 Nodes"]
        rBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        rBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> rBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    rBYPDef -.->|"gain.value"| rbdry
    rBYPGate -.->|"gain.value"| rbdry
    rBYPDef -.->|"gain.value, via inverter"| rbyp
    rBYPGate -.->|"gain.value, via inverter"| rbyp
    sigIn["Signal In"]:::ghost --> rin
    rout --> sigOut["Signal Out"]:::ghost
    style rDAMPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style rTIMEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style rMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style rBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

#### CHORUS: 65 nodes, 26 sources + 1 LFO, 13 audio-rate gains + 8 delayTimes + 1 oscillator frequency

8 delay voices, always all built, each with its own voice gain parameter (2 sources each), so 16 of the 26 sources
are voice gains. CHORUS_NUMVOICES only sets voice gains; voices left at 0 still run. Each voice's delay time is
CHORUS_LENGTH plus an LFO wobble, one of the few places audio-rate control is actually needed (FLANGER,
PHASER, TREMOLO and RINGMOD are the others).

Every node is drawn (65; the two inverters are implied by the "via inverter" edges).

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["<i>GainNode</i><br/>Input"]:::wrap
    cwet["<i>GainNode</i><br/>Wet Level"]:::wrapAr --> cbyp["<i>GainNode</i><br/>Bypass (Wet)"]:::wrapAr --> cout["<i>GainNode</i><br/>Out"]:::wrap
    cin --> cdry["<i>GainNode</i><br/>Dry Level"]:::wrapAr --> cbyp
    cin --> cbdry["<i>GainNode</i><br/>Bypass Dry"]:::wrapAr --> cout
    clfo(["<i>OscillatorNode</i><br/>LFO Oscillator<br/>(always running)"]):::srcAr ==> clg["<i>GainNode</i><br/>LFO Depth Gain"]:::dspAr
    subgraph cLENP["CHORUS_LENGTH Parameter: 3 Nodes"]
        cLENDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.015 (15 ms)"]):::src
        cLENAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.015<br/>once scheduled"]):::srcJs ==> cLENGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    subgraph cRATEP["CHORUS_RATE Parameter: 3 Nodes"]
        cRATEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.5"]):::src
        cRATEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.5<br/>once scheduled"]):::srcJs ==> cRATEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cRATEDef -.->|"frequency.value"| clfo
    cRATEGate -.->|"frequency.value"| clfo
    subgraph cMODP["CHORUS_MOD Parameter: 3 Nodes"]
        cMODDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.0007 (0.7 / 1000)"]):::src
        cMODAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.0007<br/>once scheduled"]):::srcJs ==> cMODGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cMODDef -.->|"gain.value"| clg
    cMODGate -.->|"gain.value"| clg
    subgraph cMIXP["MIX Parameter: 3 Nodes"]
        cMIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        cMIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> cMIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cMIXDef -.->|"gain.value"| cwet
    cMIXGate -.->|"gain.value"| cwet
    cMIXDef -.->|"gain.value, via inverter"| cdry
    cMIXGate -.->|"gain.value, via inverter"| cdry
    subgraph cBYPP["BYPASS Parameter: 3 Nodes"]
        cBYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        cBYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> cBYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    cBYPDef -.->|"gain.value"| cbdry
    cBYPGate -.->|"gain.value"| cbdry
    cBYPDef -.->|"gain.value, via inverter"| cbyp
    cBYPGate -.->|"gain.value, via inverter"| cbyp
    cin --> d1["<i>DelayNode</i><br/>Delay 1"]:::dspAr --> g1["<i>GainNode</i><br/>Voice Gain 1"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d1
    cLENDef -.->|"delayTime.value"| d1
    cLENGate -.->|"delayTime.value"| d1
    subgraph v1P["Voice 1 Parameter: 3 Nodes"]
        v1Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        v1Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, stays 0<br/>(default is already 1)"]):::srcJs ==> v1Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v1Def -.->|"gain.value"| g1
    v1Gate -.->|"gain.value"| g1
    cin --> d2["<i>DelayNode</i><br/>Delay 2"]:::dspAr --> g2["<i>GainNode</i><br/>Voice Gain 2"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d2
    cLENDef -.->|"delayTime.value"| d2
    cLENGate -.->|"delayTime.value"| d2
    subgraph v2P["Voice 2 Parameter: 3 Nodes"]
        v2Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v2Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 2"]):::srcJs ==> v2Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v2Def -.->|"gain.value"| g2
    v2Gate -.->|"gain.value"| g2
    cin --> d3["<i>DelayNode</i><br/>Delay 3"]:::dspAr --> g3["<i>GainNode</i><br/>Voice Gain 3"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d3
    cLENDef -.->|"delayTime.value"| d3
    cLENGate -.->|"delayTime.value"| d3
    subgraph v3P["Voice 3 Parameter: 3 Nodes"]
        v3Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v3Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 3"]):::srcJs ==> v3Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v3Def -.->|"gain.value"| g3
    v3Gate -.->|"gain.value"| g3
    cin --> d4["<i>DelayNode</i><br/>Delay 4"]:::dspAr --> g4["<i>GainNode</i><br/>Voice Gain 4"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d4
    cLENDef -.->|"delayTime.value"| d4
    cLENGate -.->|"delayTime.value"| d4
    subgraph v4P["Voice 4 Parameter: 3 Nodes"]
        v4Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v4Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 4"]):::srcJs ==> v4Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v4Def -.->|"gain.value"| g4
    v4Gate -.->|"gain.value"| g4
    cin --> d5["<i>DelayNode</i><br/>Delay 5"]:::dspAr --> g5["<i>GainNode</i><br/>Voice Gain 5"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d5
    cLENDef -.->|"delayTime.value"| d5
    cLENGate -.->|"delayTime.value"| d5
    subgraph v5P["Voice 5 Parameter: 3 Nodes"]
        v5Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v5Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 5"]):::srcJs ==> v5Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v5Def -.->|"gain.value"| g5
    v5Gate -.->|"gain.value"| g5
    cin --> d6["<i>DelayNode</i><br/>Delay 6"]:::dspAr --> g6["<i>GainNode</i><br/>Voice Gain 6"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d6
    cLENDef -.->|"delayTime.value"| d6
    cLENGate -.->|"delayTime.value"| d6
    subgraph v6P["Voice 6 Parameter: 3 Nodes"]
        v6Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v6Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 6"]):::srcJs ==> v6Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v6Def -.->|"gain.value"| g6
    v6Gate -.->|"gain.value"| g6
    cin --> d7["<i>DelayNode</i><br/>Delay 7"]:::dspAr --> g7["<i>GainNode</i><br/>Voice Gain 7"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d7
    cLENDef -.->|"delayTime.value"| d7
    cLENGate -.->|"delayTime.value"| d7
    subgraph v7P["Voice 7 Parameter: 3 Nodes"]
        v7Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v7Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 7"]):::srcJs ==> v7Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v7Def -.->|"gain.value"| g7
    v7Gate -.->|"gain.value"| g7
    cin --> d8["<i>DelayNode</i><br/>Delay 8"]:::dspAr --> g8["<i>GainNode</i><br/>Voice Gain 8"]:::dspAr --> cwet
    clg -.->|"delayTime.value"| d8
    cLENDef -.->|"delayTime.value"| d8
    cLENGate -.->|"delayTime.value"| d8
    subgraph v8P["Voice 8 Parameter: 3 Nodes"]
        v8Def(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        v8Auto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then 1<br/>once NUMVOICES ≥ 8"]):::srcJs ==> v8Gate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    v8Def -.->|"gain.value"| g8
    v8Gate -.->|"gain.value"| g8
    sigIn["Signal In"]:::ghost --> cin
    cout --> sigOut["Signal Out"]:::ghost
    style cLENP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cRATEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cMODP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cMIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style cBYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v1P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v2P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v3P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v4P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v5P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v6P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v7P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style v8P fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

For one `leak_demo.py` track (VOLUME + REVERB):

| Per track | VOLUME | REVERB | Total |
|---|---|---|---|
| Control-signal parameters (dashed parameter groups) | 2 | 4 | 6 |
| Always-running `ConstantSourceNode`s | 4 | 8 | **12** |
| AudioParams driven at audio rate | 3 gains | 12 gains + 8 lowpass frequencies | **23** |

None of these parameters change in `leak_demo.py`: every value is set once. All 23 could be plain values (stage 2).

When a graph is replaced, `clearAudioGraph` stops the clip sources and sets gains to 0, but `Effect.destroy()`
does nothing (except for pitchshift). The old chain stays connected to the master volume and its control sources
keep running. That is the leak (experiments 1 and 6).

---

## 3. The building blocks

Every effect is built from three pieces. One user-visible effect is several of these stacked.

### 3a. A parameter (`makeParam`): 3 nodes, 2 of them always-running sources

Each effect parameter, automated or not, gets this. The parameter's own value is set to 0, and its real value
arrives as an audio signal: a constant source holding the default, plus a second constant source carrying
automation, which passes through a gate so it can be bypassed.

```mermaid
flowchart LR
    bypassSrc(["<i>ConstantSourceNode</i><br/>Default Source<br/>Named bypass in the code<br/>Offset = default value"]):::src -.-> p
    autoSrc(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - default<br/>once scheduled"]):::srcJs ==> gate["<i>GainNode</i><br/>Gate<br/>1 = on, 0 = bypassed"]:::wrapJs -.-> p
    p["<i>AudioParam</i><br/>Target Param<br/>(.value = 0, driven at audio rate)"]:::dspAr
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

The three nodes ([`makeParam`](../../../src/audio/effectlibrary.ts), lines 23-49):

| # | Node | Variable in the code | Holds |
|---|---|---|---|
| 1 | `ConstantSourceNode` | `bypass` (misleading name, see below) | the parameter's **default** value; never changes |
| 2 | `ConstantSourceNode` | `automation` | **script value minus default**; `setEffect` values and ramps are scheduled here |
| 3 | `GainNode` | `automationGate` | 1 normally, 0 when the parameter is bypassed in the DAW |

Source 1 and the gate (carrying source 2) are both connected to every target. Before connecting, `makeParam` sets
each target **AudioParam's** own `.value` to 0. A target that is an **AudioNode** (an inverter gain, say) is just
fed the signal and keeps its own settings.

One parameter can fan out to several targets. For example, REVERB_DAMPFREQ drives all 8 comb filters.

#### Why two sources

The target parameter's own `.value` is forced to 0, and Web Audio adds every signal connected to a parameter
to that value. So the parameter's real value is the sum of the two sources:

```
param = default source + (gate x automation source)
      = default        + (gate x (value - default))
```

- **Default source** (named `bypass` in the code): holds the parameter's default value. It never changes.
- **Automation source**: carries the script's values as an offset from the default. `setEffect` values and
  ramps are scheduled on its `offset` (`setValueAtTime` / `linearRampToValueAtTime`), then pass through the gate.
- **Gate**: the DAW's per-parameter bypass. Gate 1 means default + offset = the script's value. Gate 0 drops the
  automation, so the parameter falls back to its default without rescheduling anything.

#### Worked example: VOLUME's two parameters

VOLUME has two of these parameters, GAIN and BYPASS, each 3 nodes.

**GAIN**, for `setEffect(1, VOLUME, GAIN, -18)` (GAIN's default is 0 dB). Target: `volume.gain`.

| Node | Value |
|---|---|
| default source | `dbToFloat(0)` = 1.0 |
| automation source | 0.126 - 1.0 = -0.874 (-18 dB is 0.126) |
| gate | 1 |
| `volume.gain`, gate open | 0 + 1.0 + (-0.874) = **0.126** |
| `volume.gain`, DAW bypass (gate closed) | 0 + 1.0 + 0 = **1.0** |

**BYPASS**, the same three nodes with different targets (the base wrapper, 3b). Default 0 (not bypassed); call
the script's value b.

| Node | Value |
|---|---|
| default source | 0 |
| automation source | b - 0 = b |
| gate | 1 |
| target 1: `bypassDry.gain` (an AudioParam, so `.value` forced to 0) | 0 + b = **b** |
| target 2: `inverter` (a GainNode of -1, so not zeroed), which feeds `bypass.gain` | `bypass.gain` keeps its own value 1: 1 + (-b) = **1 - b** |

So BYPASS = 0 gives dry 0 and wet 1 (effect on), and BYPASS = 1 gives dry 1 and wet 0 (effect off). The inverter
is a 4th node, but it is counted in the wrapper (3b), not in the parameter.

All 12 of VOLUME's nodes:

| Part | Nodes | Count |
|---|---|---|
| Base wrapper (3b) | `input`, `out`, `bypass` (wet gain), `bypassDry`, `inverter` | 5 |
| The effect itself | `volume` gain | 1 |
| GAIN parameter | default source, automation source, gate | 3 |
| BYPASS parameter | default source, automation source, gate | 3 |
| **Total** | 4 of them always-running sources | **12** |

Neither source changes value unless automation is scheduled on it, yet both are started when the graph is built
and run every sample for as long as the graph exists. Neither is ever stopped, because `destroy()` does nothing.
That is also why a replaced graph never goes away (the leak).

#### The counting rule

Every parameter costs **2 always-running sources + 1 gate**, whether the script sets it or not. Every effect has a
BYPASS parameter (from the base class), and every effect with a wet/dry mix also has MIX. So:

| Effect | Parameters | Always-running sources |
|---|---|---|
| VOLUME | BYPASS, GAIN | 4 |
| DELAY | BYPASS, MIX, DELAY_TIME, DELAY_FEEDBACK | 8 |
| REVERB | BYPASS, MIX, REVERB_TIME, REVERB_DAMPFREQ | 8 |
| CHORUS | BYPASS, MIX, CHORUS_LENGTH, CHORUS_RATE, CHORUS_MOD, + 8 voice gains | 26 |

The naming is easy to misread. The `bypass` source inside every parameter is just the default value. It is
unrelated to the effect's BYPASS *parameter* (3b), which is itself built from one of these 3-node parameters, and to
the wrapper's `bypass` (wet) gain. So the BYPASS parameter contains its own source named `bypass`, which drives the
gain named `bypass` through the inverter. If this code is touched, renaming the source to something like
`defaultSource` would remove most of the confusion.

#### Assessment: is two sources per parameter a good design?

Clever, and it solves real problems, but it pays an always-on cost for a rare need. Reasonable for a
prototype; the wrong default for a playback engine students run on Chromebooks.

**What it does well.** One mechanism handles three awkward problems:

1. **Instant per-parameter bypass in the DAW.** Closing the gate falls back to the default immediately; reopening
   it resumes the automation exactly where it would be. Nothing is cancelled or rescheduled.
2. **One schedule, many targets.** REVERB_DAMPFREQ drives 8 filters; its automation is scheduled once, on one
   source, and fans out for free.
3. **Derived values.** The wet/dry and bypass crossfades need `dry = 1 - wet`. Feeding the signal through a -1
   gain makes that automatic for any automation shape.

It is also uniform: every parameter of every effect is built the same way, which made 16 effects quick to write
and consistently behaved.

**What it costs:**

- **Always on.** Every parameter pays 2 running sources and a gate, even when the script sets it once or never,
  which is the common case.
- **Everything at audio rate.** Even static filter frequencies recompute coefficients every sample. Experiment 7:
  ~100% of VOLUME's cost and ~28% of REVERB's.
- **Teardown must be perfect.** Sources that are never stopped keep the whole graph alive, so one missing
  `destroy()` became the leak.
- **Node count and readability.** Most of the ~320 plumbing nodes in a 10-track graph, and the code is harder to
  follow (a `bypass` source that isn't the BYPASS parameter).

**Each benefit is cheap to get another way:**

| Need | Alternative | Runtime cost |
|---|---|---|
| Unchanging parameter | set `.value` directly | none |
| Automation | `setValueAtTime` / `linearRampToValueAtTime` on the real parameter | only while ramping |
| Fan-out to 8 targets | schedule the same events on each target | 8 scheduling calls instead of 1 |
| `dry = 1 - wet` | schedule the complement on the dry gain | none; exact, because EarSketch only uses steps and linear ramps, and `1 - (linear ramp)` is a linear ramp |
| DAW per-parameter bypass | cancel that parameter's schedule and set the default; on un-bypass, re-apply the saved schedule from the current time | a little JavaScript per click |

The DAW bypass toggle is the one real loss: it moves from "flip a gate" to rescheduling logic. But that runs once per
click, instead of every sample for every parameter.

**Recommendation:** plain values by default, direct scheduling for automation, bypass handled in JavaScript
(stage 2 in section 7). A middle ground keeps the two-source design only for parameters that are actually
automated *and* bypassable in the DAW, but given the cost and the leak risk the simpler model is preferable.

### 3b. The `Effect` base wrapper: 5 gains + the BYPASS parameter = 8 nodes

Crossfades between the dry input and the processed signal. An inverter makes `wet = 1 - dry`.

```mermaid
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> internals["<i>AudioNodes</i><br/>Effect Internals"]:::dsp --> wet["<i>GainNode</i><br/>Bypass (Wet) Gain"]:::wrapAr --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> dry["<i>GainNode</i><br/>Bypass Dry Gain"]:::wrapAr --> out
    subgraph BYPP["BYPASS Parameter: 3 Nodes"]
        BYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        BYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> BYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    BYPDef -.->|"gain.value"| dry
    BYPGate -.->|"gain.value"| dry
    BYPDef ==> inv["<i>GainNode</i><br/>Inverter (Gain -1)"]:::wrap -.->|"gain.value"| wet
    BYPGate ==> inv
    sigIn["Signal In"]:::ghost --> inp
    out --> sigOut["Signal Out"]:::ghost
    style BYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

### 3c. `MixableEffect`: adds a wet/dry MIX, another 3 gains + the MIX parameter = 6 nodes

Used by every effect with a MIX parameter (all but VOLUME, PAN, COMPRESSOR, TEMPO).

```mermaid
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> internals["<i>AudioNodes</i><br/>Effect DSP"]:::dsp --> wetL["<i>GainNode</i><br/>Wet Level Gain"]:::wrapAr --> o["<i>GainNode</i><br/>To the Base Wrapper's Wet Path"]:::wrap
    inp --> dryL["<i>GainNode</i><br/>Dry Level Gain"]:::wrapAr --> o
    subgraph MIXP["MIX Parameter: 3 Nodes"]
        MIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        MIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> MIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    MIXDef -.->|"gain.value"| wetL
    MIXGate -.->|"gain.value"| wetL
    MIXDef ==> inv["<i>GainNode</i><br/>Inverter (Gain -1)"]:::wrap -.->|"gain.value"| dryL
    MIXGate ==> inv
    sigIn["Signal In"]:::ghost --> inp
    style MIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

So **every effect with MIX starts at 14 nodes and 4 always-running sources** before doing any audio work
(8 for the base wrapper + 6 for MIX).

---

## 4. What "audio rate" means here

An `AudioParam` with something connected to it is computed for **every sample** (128 per render quantum),
instead of once per quantum or once when set. `makeParam` connects every parameter, so every parameter of every
effect is computed per sample, even one the script never changes. What that costs depends on the target:

| Target parameter | Per-sample cost | Where |
|---|---|---|
| `GainNode.gain` | a multiply per sample: cheap, but it adds up across many wrapper gains | wrappers, VOLUME, feedback loops |
| `DelayNode.delayTime` | interpolated read position per sample | DELAY, CHORUS, FLANGER |
| `BiquadFilterNode.frequency` / `Q` / `gain` | **filter coefficients recomputed per sample** when the value changes (3.3x a fixed biquad); a constant signal costs only ~1.3x | FILTER, BANDPASS, EQ3BAND, WAH, PHASER, REVERB combs |
| `OscillatorNode.frequency` | per-sample frequency | LFOs (CHORUS, FLANGER, PHASER, TREMOLO, RINGMOD) |
| `DynamicsCompressorNode` params | k-rate by spec: once per quantum | COMPRESSOR |
| pitchshift worklet `shift` | per sample (defined by the worklet) | PITCHSHIFT |

LFO-driven parameters (chorus delay times, phaser filter frequencies, tremolo/ringmod gains) really do need
audio rate. The constant-source parameters in almost all scripts don't. Measured in experiment 9
(`process.md`): Chrome appears to compute a block-constant signal once per block, so the constant sources
mostly cost their own extra nodes. The per-sample price is real only for LFOs and automation ramps.

---

## 5. Every effect, counted

Counted from `effectlibrary.ts`. "Driven params" = AudioParams receiving an audio-rate signal.
Always-running sources = `ConstantSourceNode`s (+ LFO `OscillatorNode`s).

| Effect | Nodes | Always-running sources | Real DSP nodes | Driven params | Cost per instance* |
|---|---|---|---|---|---|
| VOLUME | 12 | 4 | 1 | 3 (gains) | 0.06% |
| PAN | 16 | 4 | 5 | 4 (gains) | 0.11% |
| COMPRESSOR | 15 | 6 | 1 | 2 gains + 2 k-rate | 0.18% |
| DISTORTION | 17 | 4 | 3 | 4 (gains) | 0.13% |
| WAH | 18 | 6 | 1 | 4 gains + 1 biquad | 0.12% |
| PITCHSHIFT | 18 | 6 | 1 | 4 gains + 1 worklet | 1.25% |
| FILTER | 21 | 8 | 1 | 4 gains + 2 biquad | 0.14% |
| DELAY | 22 | 8 | 2 | 5 gains + 1 delayTime | 0.19% |
| BANDPASS | 24 | 10 | 1 | 4 gains + 2 biquad (Q driven twice) | 0.14% |
| TREMOLO | 25 | 8 + 1 LFO | 5 | 6 gains + 1 osc | 0.24% |
| RINGMOD | 25 | 8 + 1 LFO | 5 | 6 gains + 1 osc | 0.24% |
| FLANGER | 27 | 10 + 1 LFO | 4 | 5 gains + 1 delayTime + 1 osc | 0.30% |
| PHASER | 34 | 12 + 1 LFO | 8 | 5 gains + 4 biquad + 1 osc | 0.98% |
| EQ3BAND | 35 | 16 | 3 | 4 gains + 6 biquad (3 frequencies, 3 shelf/peak gains) | 0.23% |
| REVERB | 57 | 8 | 37 | 12 gains + 8 biquad | 1.30% |
| CHORUS | 65 | 26 + 1 LFO | 18 | 13 gains + 8 delayTime + 1 osc | 0.59% |

\* Share of the real-time audio budget per instance, Apple Silicon Mac (experiment 2b). Experiment 9 re-measured
each effect in isolation (`bench/effect-bench.html`, median of 5) and got the same order, except PITCHSHIFT (1.8%)
edges out REVERB (1.2%) and EQ3BAND measures ~1.8x higher (0.42%).

Patterns:
- **Plumbing outnumbers DSP in almost every effect.** VOLUME is 1 gain of real work inside 11 nodes of plumbing;
  experiment 7 measured its cost as ~100% overhead.
- **CHORUS always builds all 8 voices** (and 8 voice-gain parameters = 16 more sources), even at `CHORUS_NUMVOICES = 1`.
- **REVERB is mostly real DSP** (37 of 57 nodes), so constant parameters saved only ~28% of its cost (experiment 7).

---

## 6. REVERB in full

57 nodes. The 8 comb filters each loop a delay through a lowpass and a feedback gain. REVERB_TIME drives all 8
feedback gains and REVERB_DAMPFREQ drives all 8 lowpass frequencies, so **16 parameters are driven at audio rate
inside the reverb**, 8 of them filter frequencies that recompute coefficients every sample.

```mermaid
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

    subgraph DAMPP["REVERB_DAMPFREQ Parameter: 3 Nodes"]
        DAMPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 8000"]):::src
        DAMPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 8000<br/>once scheduled"]):::srcJs ==> DAMPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    DAMPDef -.->|"x8 frequency.value"| lp
    DAMPGate -.->|"x8 frequency.value"| lp
    subgraph TIMEP["REVERB_TIME Parameter: 3 Nodes"]
        TIMEDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0.7 (3500 scaled)"]):::src
        TIMEAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 0.7<br/>once scheduled"]):::srcJs ==> TIMEGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    TIMEDef -.->|"x8 gain.value"| fb
    TIMEGate -.->|"x8 gain.value"| fb
    subgraph MIXP["MIX Parameter: 3 Nodes (+ inverter, not drawn)"]
        MIXDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 1"]):::src
        MIXAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value - 1<br/>once scheduled"]):::srcJs ==> MIXGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    MIXDef -.->|"gain.value"| wetL
    MIXGate -.->|"gain.value"| wetL
    MIXDef -.->|"gain.value"| dryL
    MIXGate -.->|"gain.value"| dryL
    subgraph BYPP["BYPASS Parameter: 3 Nodes (+ inverter, not drawn)"]
        BYPDef(["<i>ConstantSourceNode</i><br/>Default Source<br/>Offset 0"]):::src
        BYPAuto(["<i>ConstantSourceNode</i><br/>Automation Source<br/>Offset 0, then value<br/>once scheduled"]):::srcJs ==> BYPGate["<i>GainNode</i><br/>Gate<br/>1, or 0 if DAW-bypassed"]:::wrapJs
    end
    BYPDef -.->|"gain.value"| bypDry
    BYPGate -.->|"gain.value"| bypDry
    BYPDef -.->|"gain.value"| byp
    BYPGate -.->|"gain.value"| byp
    sigIn["Signal In"]:::ghost --> inp
    out --> sigOut["Signal Out"]:::ghost
    style DAMPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style TIMEP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style MIXP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style BYPP fill:none,stroke:#9ca3af,stroke-dasharray:4 3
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

| | Count |
|---|---|
| Freeverb DSP (8 combs x 3, 8 allpass, splitter, merger, highpass, in/out gains) | 37 |
| Wrapper gains (base 5 + mixable 3) | 8 |
| Parameter nodes (4 params x (2 sources + gate)) | 12 |
| **Total** | **57** |
| Always-running sources | 8 |
| AudioParams driven at audio rate | 20 (8 lowpass frequencies, 8 feedback gains, 4 wrapper gains) |

---

## 7. Refactor stages

Shown for one `leak_demo.py` track (VOLUME then REVERB), today ~70 nodes. Each stage keeps the sound identical
unless noted, and is checked with an offline render comparison.

### Stage 0: today

```mermaid
flowchart LR
    tg["<i>GainNode</i><br/>Track Gain"]:::wrap --> V["<i>12 nodes</i><br/>VOLUME<br/>4 sources, 3 driven params"]:::dspAr --> R["<i>57 nodes</i><br/>REVERB<br/>8 sources, 20 driven params"]:::dspAr --> mix["<i>GainNode</i><br/>Mix"]:::wrap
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

**~70 nodes, 12 always-running sources, 23 audio-rate parameters per track.** Rebuilt on every play and loop
pass; the old copy leaks.

### Stage 1: teardown and chain reuse (no change to the graph's shape)

Not a simplification, but it changes how many copies exist. `destroy()` stops every source and disconnects every
node, and chains are reused across loop passes (see "Design: effect chain reuse" in `plan.md`).

```mermaid
flowchart LR
    subgraph before["Before: a new copy per pass"]
        p1["<i>Effect nodes</i><br/>Pass 1 Chain"]:::dspAr
        p2["<i>Effect nodes</i><br/>Pass 2 Chain"]:::dspAr
        p3["<i>Effect nodes</i><br/>Pass 3 Chain"]:::dspAr
        pn["<i>Effect nodes</i><br/>...<br/>One leaked copy per pass"]:::dspAr
    end
    subgraph after["After: one persistent chain"]
        c["<i>Effect nodes</i><br/>Track Chain<br/>Automation re-timed per pass"]:::dspAr
    end
    before -- "destroy() + reuse" --> after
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

**Still ~70 nodes per track, but 1 copy instead of 2 (loop) + 1 leaked per pass.** This fixes the silence.

### Stage 2: plain values instead of control signals

Unautomated parameters are set as `.value` (fan-out writes each target). Automated parameters schedule
`setValueAtTime` / `linearRampToValueAtTime` directly on the real AudioParam(s). Bypass gates are replaced by
re-applying or cancelling those schedules.

```mermaid
flowchart LR
    inp["<i>GainNode</i><br/>Input"]:::wrap --> fvIn["<i>GainNode</i><br/>Freeverb In"]:::dsp --> combs["<i>8 × (DelayNode + BiquadFilterNode + GainNode)</i><br/>8 Combs<br/>Lowpass freq = 8000, feedback = 0.7<br/>(plain values)"]:::dspJs --> ap["<i>9 × BiquadFilterNode + ChannelMergerNode</i><br/>8 Allpass, Merger, Highpass"]:::dsp --> fvOut["<i>GainNode</i><br/>Freeverb Out"]:::dsp --> wetL["<i>GainNode</i><br/>Wet Level = 0.5"]:::wrapJs --> byp["<i>GainNode</i><br/>Bypass (Wet) = 1"]:::wrapJs --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> dryL["<i>GainNode</i><br/>Dry Level = 0.5"]:::wrapJs --> byp
    inp --> bypDry["<i>GainNode</i><br/>Bypass Dry = 0"]:::wrapJs --> out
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

| Per track | Stage 0 | Stage 2 |
|---|---|---|
| Nodes | ~70 | ~52 (-26%) |
| Always-running sources | 12 | **0** |
| Audio-rate parameters (unautomated script) | 23 | **0** |
| Cost (experiment 7) | VOLUME 0.06% + REVERB 1.23% | VOLUME ~0% + REVERB ~0.88% |

Automated parameters still change smoothly: a parameter with automation events is computed per sample only
while a ramp is active.

### Stage 3: slim wrappers

Bypass by reconnecting (input straight to out, or through the effect) instead of a gain crossfade with an inverter.
Wet/dry as two gains set from JavaScript (`dry = 1 - mix`), with no inverter node. VOLUME becomes a single gain.

```mermaid
flowchart LR
    tg["<i>GainNode</i><br/>Track Gain"]:::wrap --> vol["<i>GainNode</i><br/>Volume Gain"]:::dspJs --> inp["<i>GainNode</i><br/>Reverb In"]:::wrap
    inp --> fv["<i>37 nodes</i><br/>Freeverb"]:::dspJs --> wet["<i>GainNode</i><br/>Wet"]:::wrapJs --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> dry["<i>GainNode</i><br/>Dry"]:::wrapJs --> out
    out --> mix["<i>GainNode</i><br/>Mix"]:::wrap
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

**~43 nodes per track (from ~70, -39%), 0 always-running sources.** Same sound. Live bypass toggling in the DAW
needs a short crossfade or a rebuild at the switch time instead of an instant gain flip.

### Stage 4 (optional, changes the sound): cheaper reverb DSP

The remaining cost is the Freeverb algorithm itself (8 feedback combs + 8 allpass filters, ~0.88% per instance).
Options, each needing a listening check and team sign-off:

```mermaid
flowchart LR
    inp["<i>GainNode</i><br/>Reverb In"]:::wrap --> opt1["<i>ConvolverNode</i><br/>Convolver<br/>Impulse response"]:::dsp --> wet["<i>GainNode</i><br/>Wet"]:::wrapJs --> out["<i>GainNode</i><br/>Out"]:::wrap
    inp --> opt2["<i>AudioWorkletNode</i><br/>Or: Reverb Worklet<br/>Whole Freeverb in one node"]:::dsp --> wet
    inp --> dry["<i>GainNode</i><br/>Dry"]:::wrapJs --> out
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

**~5 nodes per reverb, ~7 per demo track.** Whether either is actually cheaper isn't measured. Convolution cost grows with impulse
response length, and a worklet runs DSP in JavaScript. Benchmark both against stage 3 before choosing.

### Summary

| Stage | Nodes per demo track | Always-running sources | Audio-rate params | Copies in loop mode | Sound |
|---|---|---|---|---|---|
| 0. today | ~70 | 12 | 23 | 2 + 1 leaked per pass | reference |
| 1. teardown + reuse | ~70 | 12 | 23 | **1** | same (tails carry across passes) |
| 2. plain values | ~52 | **0** | **0** (unautomated) | 1 | same |
| 3. slim wrappers | ~43 | 0 | 0 | 1 | same |
| 4. new reverb DSP | ~7 | 0 | 0 | 1 | changes |
