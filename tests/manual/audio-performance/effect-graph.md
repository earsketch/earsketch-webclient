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
        f4(("<i>AudioParam</i><br/>(not a node)<br/>own value + Σ inputs")):::param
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
    classDef param fill:#ffffff,stroke:#374151,stroke-width:1.5px,color:#111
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
- A white circle is an AudioParam, not a node. Web Audio adds every signal connected to it (the dotted edges
  in) to the param's own value, and that sum is what the node uses (the "applied" edge out). Only the VOLUME
  diagrams draw these; elsewhere dotted edges go straight to the node and the sum is implied.
- Sources follow the same border rule: an automation source (offset scheduled from JavaScript) has a
  green border; an LFO whose frequency is driven by a parameter signal has a red one.
- Red wins over green: a node with a plain base value plus an LFO connected on top (a chorus or flanger delay,
  a phaser allpass) has a red border.
- One box is one node, except: an orange box labeled "(3 nodes)" is one `makeParam` parameter (2
  `ConstantSourceNode`s + a gate gain), and boxes labeled with a count ("8 delays", "4 allpass L", "Effect 1 +
  12-65 nodes") stand for that many.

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
            t1["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fx1a["Effect 1<br/>+ 12-65 nodes"]:::dspAr --> fx1b["Effect n<br/>+ 12-65 nodes"]:::dspAr
        end
        subgraph R2["Track 2"]
            t2["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fx2a["Effect 1<br/>+ 12-65 nodes"]:::dspAr --> fx2b["Effect n<br/>+ 12-65 nodes"]:::dspAr
        end
        subgraph Rn["Track n"]
            tn["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fxna["Effect 1<br/>+ 12-65 nodes"]:::dspAr --> fxnb["Effect n<br/>+ 12-65 nodes"]:::dspAr
        end
        fx1b --> mix
        fx2b --> mix
        fxnb --> mix
        mix["Mix Gain<br/>+ 1 gain node"]:::wrap
        subgraph R0["Track 0 (Mix Track)"]
            m0a["Effect 1<br/>+ 12-65 nodes"]:::dspAr --> m0b["Effect n<br/>+ 12-65 nodes"]:::dspAr
        end
        mix --> m0a
    end
    m0b --> out["Master Volume<br/>+ 1 gain node"]:::wrap --> dest(("Speakers"))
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
Dotted edges are control signals: each orange box labeled "(3 nodes)" is one parameter (2 always-running
`ConstantSourceNode`s + a gate, see 3a), and it drives its target parameters **at audio rate**, every sample; an
orange LFO box is one `OscillatorNode`. Red-bordered nodes have at least one such parameter. "via inverter" means the signal passes through a gain of -1 first, so each wet/dry pair always sums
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

The base wrapper (BYPASS) around a single gain. No MIX. Drawn here with every node, so the two parameters are
opened up: each is a default source, an automation source and a gate (see 3a, "Worked example", for the values).
The other effects below draw each parameter as one "(3 nodes)" box.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    vin["input"]:::wrap --> vgain["volume gain<br/>= 0 + default + gate·auto"]:::dspAr --> vwet["bypass (wet)<br/>= 1 - gate·b"]:::wrapAr --> vout["out"]:::wrap
    vin --> vdry["bypassDry<br/>= 0 + 0 + gate·b"]:::wrapAr --> vout
    subgraph GAINp["GAIN parameter: 3 nodes"]
        gDef(["default source<br/>offset 1.0 (0 dB)"]):::src
        gAuto(["automation source<br/>offset 0, then value - 1.0<br/>once scheduled"]):::srcJs ==> gGate["gate<br/>(1, or 0 if DAW-bypassed)"]:::wrapJs
    end
    gDef -.-> gSum
    gGate -.-> gSum
    gSum(("<i>AudioParam</i><br/>volume.gain<br/>0 + Σ inputs")):::param -.->|"applied"| vgain
    subgraph BYPp["BYPASS parameter: 3 nodes"]
        bDef(["default source<br/>offset 0"]):::src
        bAuto(["automation source<br/>offset 0, then b<br/>once scheduled"]):::srcJs ==> bGate["gate<br/>(1, or 0 if DAW-bypassed)"]:::wrapJs
    end
    bDef -.-> dSum
    bGate -.-> dSum
    dSum(("<i>AudioParam</i><br/>bypassDry.gain<br/>0 + Σ inputs")):::param -.->|"applied"| vdry
    bDef ==> inv["inverter<br/>(x -1)"]:::wrap
    bGate ==> inv
    inv -.-> wSum
    wSum(("<i>AudioParam</i><br/>bypass.gain<br/>1 + Σ inputs")):::param -.->|"applied"| vwet
    vin -->|"only when every automated<br/>param is DAW-bypassed"| vout
    style GAINp fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    style BYPp fill:none,stroke:#9ca3af,stroke-dasharray:4 3
    linkStyle 17 stroke-dasharray:6 4
    classDef param fill:#ffffff,stroke:#374151,stroke-width:1.5px,color:#111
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
    pin["input"]:::wrap --> pL["panLeft gain"]:::dspAr --> pm["merger<br/>(L, R)"]:::dsp
    pin --> pR["panRight gain"]:::dspAr --> pm
    pm --> pbyp["bypass (wet)"]:::wrapAr --> pout["out"]:::wrap
    pin --> pbdry["bypassDry"]:::wrapAr --> pout
    pBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> pbdry
    pBYP -.->|"via inverter"| pbyp
    pLR(["LEFT_RIGHT<br/>(3 nodes)"]):::src -.-> ppl["prePanLeft<br/>(x -0.5)"]:::wrap -.->|"gain"| pL
    pLR -.-> ppr["prePanRight<br/>(x 0.5)"]:::wrap -.->|"gain"| pR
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
    cin["input"]:::wrap --> ccomp["compressor"]:::dspAr
    ccomp --> cbyp["bypass (wet)"]:::wrapAr --> cout["out"]:::wrap
    cin --> cbdry["bypassDry"]:::wrapAr --> cout
    cBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> cbdry
    cBYP -.->|"via inverter"| cbyp
    cTHR(["COMPRESSOR_THRESHOLD<br/>(3 nodes)"]):::src -.->|"threshold"| ccomp
    cRAT(["COMPRESSOR_RATIO<br/>(3 nodes)"]):::src -.->|"ratio"| ccomp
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
    xin["input"]:::wrap --> xpre["preGain<br/>(x3)"]:::dsp --> xws["waveshaper"]:::dsp --> xpost["postGain"]:::dsp
    xpost --> xwet["wetLevel"]:::wrapAr --> xbyp["bypass (wet)"]:::wrapAr --> xout["out"]:::wrap
    xin --> xdry["dryLevel"]:::wrapAr --> xbyp
    xin --> xbdry["bypassDry"]:::wrapAr --> xout
    xMIX(["MIX<br/>(= DISTO_GAIN)<br/>(3 nodes)"]):::src -.-> xwet
    xMIX -.->|"via inverter"| xdry
    xBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> xbdry
    xBYP -.->|"via inverter"| xbyp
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
    win["input"]:::wrap --> wbq["bandpass biquad"]:::dspAr
    wbq --> wwet["wetLevel"]:::wrapAr --> wbyp["bypass (wet)"]:::wrapAr --> wout["out"]:::wrap
    win --> wdry["dryLevel"]:::wrapAr --> wbyp
    win --> wbdry["bypassDry"]:::wrapAr --> wout
    wPOS(["WAH_POSITION<br/>(3 nodes)"]):::src -.->|"frequency"| wbq
    wMIX(["MIX<br/>(3 nodes)"]):::src -.-> wwet
    wMIX -.->|"via inverter"| wdry
    wBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> wbdry
    wBYP -.->|"via inverter"| wbyp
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
    sin["input"]:::wrap --> sws["pitchshifter<br/>AudioWorklet"]:::dspAr
    sws --> swet["wetLevel"]:::wrapAr --> sbyp["bypass (wet)"]:::wrapAr --> sout["out"]:::wrap
    sin --> sdry["dryLevel"]:::wrapAr --> sbyp
    sin --> sbdry["bypassDry"]:::wrapAr --> sout
    sSH(["PITCHSHIFT_SHIFT<br/>(3 nodes)"]):::src -.->|"shift"| sws
    sMIX(["MIX<br/>(3 nodes)"]):::src -.-> swet
    sMIX -.->|"via inverter"| sdry
    sBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> sbdry
    sBYP -.->|"via inverter"| sbyp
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
    fin["input"]:::wrap --> fbq["lowpass biquad"]:::dspAr
    fbq --> fwet["wetLevel"]:::wrapAr --> fbyp["bypass (wet)"]:::wrapAr --> fout["out"]:::wrap
    fin --> fdry["dryLevel"]:::wrapAr --> fbyp
    fin --> fbdry["bypassDry"]:::wrapAr --> fout
    fFREQ(["FILTER_FREQ<br/>(3 nodes)"]):::src -.->|"frequency"| fbq
    fRES(["FILTER_RESONANCE<br/>(3 nodes)"]):::src -.->|"Q"| fbq
    fMIX(["MIX<br/>(3 nodes)"]):::src -.-> fwet
    fMIX -.->|"via inverter"| fdry
    fBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> fbdry
    fBYP -.->|"via inverter"| fbyp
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
    din["input"]:::wrap --> ddl["delay"]:::dspAr
    ddl --> dwet["wetLevel"]:::wrapAr --> dbyp["bypass (wet)"]:::wrapAr --> dout["out"]:::wrap
    din --> ddry["dryLevel"]:::wrapAr --> dbyp
    din --> dbdry["bypassDry"]:::wrapAr --> dout
    ddl --> dfb["feedback gain"]:::dspAr --> ddl
    dTIME(["DELAY_TIME<br/>(3 nodes)"]):::src -.->|"delayTime"| ddl
    dFB(["DELAY_FEEDBACK<br/>(3 nodes)"]):::src -.->|"gain"| dfb
    dMIX(["MIX<br/>(3 nodes)"]):::src -.-> dwet
    dMIX -.->|"via inverter"| ddry
    dBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> dbdry
    dBYP -.->|"via inverter"| dbyp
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
    bin["input"]:::wrap --> bbq["bandpass biquad"]:::dspAr
    bbq --> bwet["wetLevel"]:::wrapAr --> bbyp["bypass (wet)"]:::wrapAr --> bout["out"]:::wrap
    bin --> bdry["dryLevel"]:::wrapAr --> bbyp
    bin --> bbdry["bypassDry"]:::wrapAr --> bout
    bFREQ(["BANDPASS_FREQ<br/>(3 nodes)"]):::src -.->|"frequency"| bbq
    bWID(["BANDPASS_WIDTH<br/>(3 nodes)"]):::src -.->|"Q"| bbq
    bRES(["BANDPASS_RESONANCE<br/>(3 nodes)"]):::src -.->|"Q (adds)"| bbq
    bMIX(["MIX<br/>(3 nodes)"]):::src -.-> bwet
    bMIX -.->|"via inverter"| bdry
    bBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> bbdry
    bBYP -.->|"via inverter"| bbyp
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
    tin["input"]:::wrap --> tig["inputGain"]:::dspAr
    tig --> twet["wetLevel"]:::wrapAr --> tbyp["bypass (wet)"]:::wrapAr --> tout["out"]:::wrap
    tin --> tdry["dryLevel"]:::wrapAr --> tbyp
    tin --> tbdry["bypassDry"]:::wrapAr --> tout
    tig --> tfb["feedback<br/>(x0.2)"]:::dsp --> tsd["1-sample delay"]:::dsp --> tig
    tlfo(["LFO oscillator<br/>(always running)"]):::srcAr ==> tlg["LFO depth gain"]:::dspAr
    tlg -.->|"gain"| tig
    tFREQ(["TREMOLO_FREQ<br/>(3 nodes)"]):::src -.->|"frequency"| tlfo
    tAMT(["TREMOLO_AMOUNT<br/>(3 nodes)"]):::src -.->|"gain"| tlg
    tMIX(["MIX<br/>(3 nodes)"]):::src -.-> twet
    tMIX -.->|"via inverter"| tdry
    tBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> tbdry
    tBYP -.->|"via inverter"| tbyp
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
    gin["input"]:::wrap --> gig["inputGain"]:::dspAr
    gig --> gwet["wetLevel"]:::wrapAr --> gbyp["bypass (wet)"]:::wrapAr --> gout["out"]:::wrap
    gin --> gdry["dryLevel"]:::wrapAr --> gbyp
    gin --> gbdry["bypassDry"]:::wrapAr --> gout
    gig --> gfb["feedback gain"]:::dspAr --> gsd["1-sample delay"]:::dsp --> gig
    glfo(["LFO oscillator<br/>(always running)"]):::srcAr ==> grg["ringGain<br/>(x1)"]:::dsp
    grg -.->|"gain"| gig
    gMOD(["RINGMOD_MODFREQ<br/>(3 nodes)"]):::src -.->|"frequency"| glfo
    gFB(["RINGMOD_FEEDBACK<br/>(3 nodes)"]):::src -.->|"gain"| gfb
    gMIX(["MIX<br/>(3 nodes)"]):::src -.-> gwet
    gMIX -.->|"via inverter"| gdry
    gBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> gbdry
    gBYP -.->|"via inverter"| gbyp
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
    lin["input"]:::wrap --> ldl["delay"]:::dspAr
    ldl --> lwet["wetLevel"]:::wrapAr --> lbyp["bypass (wet)"]:::wrapAr --> lout["out"]:::wrap
    lin --> ldry["dryLevel"]:::wrapAr --> lbyp
    lin --> lbdry["bypassDry"]:::wrapAr --> lout
    ldl --> lfb["feedback gain"]:::dspAr --> ldl
    llfo(["LFO oscillator<br/>(always running)"]):::srcAr ==> llg["LFO depth<br/>(x0.003)"]:::dsp
    llg -.->|"delayTime"| ldl
    lLEN(["FLANGER_LENGTH<br/>(3 nodes)"]):::src -.->|"delayTime"| ldl
    lFB(["FLANGER_FEEDBACK<br/>(3 nodes)"]):::src -.->|"gain"| lfb
    lRATE(["FLANGER_RATE<br/>(3 nodes)"]):::src -.->|"frequency"| llfo
    lMIX(["MIX<br/>(3 nodes)"]):::src -.-> lwet
    lMIX -.->|"via inverter"| ldry
    lBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> lbdry
    lBYP -.->|"via inverter"| lbyp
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
    hin["input"]:::wrap --> ha12["allpass 1-2"]:::dspAr --> ha34["allpass 3-4"]:::dspAr
    ha34 --> hwet["wetLevel"]:::wrapAr --> hbyp["bypass (wet)"]:::wrapAr --> hout["out"]:::wrap
    hin --> hdry["dryLevel"]:::wrapAr --> hbyp
    hin --> hbdry["bypassDry"]:::wrapAr --> hout
    ha34 --> hfb["feedback gain"]:::dspAr --> hsd["1-sample delay"]:::dsp --> ha12
    hlfo(["LFO oscillator<br/>(always running)"]):::srcAr ==> hlg["LFO depth<br/>(x300)"]:::dsp
    hlg -.->|"x2 frequency"| ha12
    hlg -.->|"x2 frequency"| ha34
    hMIN(["PHASER_RANGEMIN<br/>(3 nodes)"]):::src -.->|"x2 frequency"| ha12
    hMAX(["PHASER_RANGEMAX<br/>(3 nodes)"]):::src -.->|"x2 frequency"| ha34
    hFB(["PHASER_FEEDBACK<br/>(3 nodes)"]):::src -.->|"gain"| hfb
    hRATE(["PHASER_RATE<br/>(3 nodes)"]):::src -.->|"frequency"| hlfo
    hMIX(["MIX<br/>(3 nodes)"]):::src -.-> hwet
    hMIX -.->|"via inverter"| hdry
    hBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> hbdry
    hBYP -.->|"via inverter"| hbyp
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
    ein["input"]:::wrap --> elo["lowshelf"]:::dspAr --> emid["peaking"]:::dspAr --> ehi["highshelf"]:::dspAr
    ehi --> ewet["wetLevel"]:::wrapAr --> ebyp["bypass (wet)"]:::wrapAr --> eout["out"]:::wrap
    ein --> edry["dryLevel"]:::wrapAr --> ebyp
    ein --> ebdry["bypassDry"]:::wrapAr --> eout
    eLF(["EQ3BAND_LOWFREQ<br/>(3 nodes)"]):::src -.->|"frequency"| elo
    eLG(["EQ3BAND_LOWGAIN<br/>(3 nodes)"]):::src -.->|"gain"| elo
    eMF(["EQ3BAND_MIDFREQ<br/>(3 nodes)"]):::src -.->|"frequency"| emid
    eMG(["EQ3BAND_MIDGAIN<br/>(3 nodes)"]):::src -.->|"gain"| emid
    eHF(["EQ3BAND_HIGHFREQ<br/>(3 nodes)"]):::src -.->|"frequency"| ehi
    eHG(["EQ3BAND_HIGHGAIN<br/>(3 nodes)"]):::src -.->|"gain"| ehi
    eMIX(["MIX<br/>(3 nodes)"]):::src -.-> ewet
    eMIX -.->|"via inverter"| edry
    eBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> ebdry
    eBYP -.->|"via inverter"| ebyp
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
    rin["input"]:::wrap --> rfv["Freeverb<br/>8 combs: delay + lowpass + feedback gain each<br/>8 allpass, splitter, merger, highpass"]:::dspAr
    rfv --> rwet["wetLevel"]:::wrapAr --> rbyp["bypass (wet)"]:::wrapAr --> rout["out"]:::wrap
    rin --> rdry["dryLevel"]:::wrapAr --> rbyp
    rin --> rbdry["bypassDry"]:::wrapAr --> rout
    rDAMP(["REVERB_DAMPFREQ<br/>(3 nodes)"]):::src -.->|"x8 lowpass frequency"| rfv
    rTIME(["REVERB_TIME<br/>(3 nodes)"]):::src -.->|"x8 feedback gain"| rfv
    rMIX(["MIX<br/>(3 nodes)"]):::src -.-> rwet
    rMIX -.->|"via inverter"| rdry
    rBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> rbdry
    rBYP -.->|"via inverter"| rbyp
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

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    cin["input"]:::wrap --> cdl["8 delays<br/>(one per voice)"]:::dspAr
    cvg --> cwet["wetLevel"]:::wrapAr --> cbyp["bypass (wet)"]:::wrapAr --> cout["out"]:::wrap
    cin --> cdry["dryLevel"]:::wrapAr --> cbyp
    cin --> cbdry["bypassDry"]:::wrapAr --> cout
    cdl --> cvg["8 voice gains"]:::dspAr
    clfo(["LFO oscillator<br/>(always running)"]):::srcAr ==> clg["LFO depth gain"]:::dspAr
    clg -.->|"x8 delayTime"| cdl
    cLEN(["CHORUS_LENGTH<br/>(3 nodes)"]):::src -.->|"x8 delayTime"| cdl
    cRATE(["CHORUS_RATE<br/>(3 nodes)"]):::src -.->|"frequency"| clfo
    cMOD(["CHORUS_MOD<br/>(3 nodes)"]):::src -.->|"gain"| clg
    cVOICE(["8 voice params<br/>(CHORUS_NUMVOICES)<br/>(24 nodes)"]):::src -.->|"x8 gain"| cvg
    cMIX(["MIX<br/>(3 nodes)"]):::src -.-> cwet
    cMIX -.->|"via inverter"| cdry
    cBYP(["BYPASS<br/>(3 nodes)"]):::src -.-> cbdry
    cBYP -.->|"via inverter"| cbyp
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
| Control-signal parameters (orange "(3 nodes)" boxes) | 2 | 4 | 6 |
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
    bypassSrc(["bypass source<br/>offset = default value"]):::src -.-> p
    autoSrc(["automation source<br/>offset 0, then value - default<br/>once scheduled"]):::srcJs ==> gate["gate gain<br/>1 = on, 0 = bypassed"]:::wrapJs -.-> p
    p["target AudioParam<br/>(.value = 0, driven at audio rate)"]:::dspAr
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
    inp["input"]:::wrap --> internals["effect internals"]:::dsp --> wet["bypass (wet) gain"]:::wrapAr --> out["out"]:::wrap
    inp --> dry["bypassDry gain"]:::wrapAr --> out
    BYP["BYPASS param<br/>(3 nodes, 2 sources)"]:::src -.-> dry
    BYP ==> inv["inverter (gain -1)"]:::wrap -.-> wet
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
    inp["input"]:::wrap --> internals["effect DSP"]:::dsp --> wetL["wetLevel gain"]:::wrapAr --> o["to the base wrapper's wet path"]:::wrap
    inp --> dryL["dryLevel gain"]:::wrapAr --> o
    MIX["MIX param<br/>(3 nodes, 2 sources)"]:::src -.-> wetL
    MIX ==> inv["inverter (gain -1)"]:::wrap -.-> dryL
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

---

## 6. REVERB in full

57 nodes. The 8 comb filters each loop a delay through a lowpass and a feedback gain. REVERB_TIME drives all 8
feedback gains and REVERB_DAMPFREQ drives all 8 lowpass frequencies, so **16 parameters are driven at audio rate
inside the reverb**, 8 of them filter frequencies that recompute coefficients every sample.

```mermaid
flowchart LR
    inp["input"]:::wrap --> fvIn["freeverb in<br/>(2 ch)"]:::dsp
    inp --> dryL["dryLevel"]:::wrapAr
    inp --> bypDry["bypassDry"]:::wrapAr

    fvIn --> split["splitter"]:::dsp
    fvIn --> fvOut["freeverb out"]:::dsp
    subgraph combs["8 comb filters (4 per channel): 24 nodes"]
        d["delay<br/>(fixed time)"]:::dsp --> lp["lowpass"]:::dspAr --> fb["feedback gain"]:::dspAr --> d
    end
    split --> d
    d --> apL["4 allpass L"]:::dsp
    d --> apR["4 allpass R"]:::dsp
    apL --> merge["merger"]:::dsp
    apR --> merge
    merge --> hp["highpass"]:::dsp --> fvOut

    fvOut --> wetL["wetLevel"]:::wrapAr --> byp["bypass (wet)"]:::wrapAr
    dryL --> byp
    byp --> out["out"]:::wrap
    bypDry --> out

    DAMP(["REVERB_DAMPFREQ<br/>3 nodes: 2 sources + gate"]):::src -.->|x8| lp
    TIME(["REVERB_TIME<br/>3 nodes: 2 sources + gate"]):::src -.->|x8| fb
    MIX(["MIX<br/>3 nodes: 2 sources + gate + inverter"]):::src -.-> wetL
    MIX -.-> dryL
    BYP(["BYPASS<br/>3 nodes: 2 sources + gate + inverter"]):::src -.-> bypDry
    BYP -.-> byp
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
    tg["track gain"]:::wrap --> V["VOLUME<br/>12 nodes, 4 sources<br/>3 driven params"]:::dspAr --> R["REVERB<br/>57 nodes, 8 sources<br/>20 driven params"]:::dspAr --> mix["mix"]:::wrap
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
        p1["pass 1 chain"]:::dspAr
        p2["pass 2 chain"]:::dspAr
        p3["pass 3 chain"]:::dspAr
        pn["...one leaked copy per pass"]:::dspAr
    end
    subgraph after["After: one persistent chain"]
        c["track chain<br/>automation re-timed per pass"]:::dspAr
    end
    before -- "destroy() + reuse" --> after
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
    inp["input"]:::wrap --> fvIn["freeverb in"]:::dsp --> combs["8 combs<br/>lowpass freq = 8000, feedback = 0.7<br/>(plain values)"]:::dspJs --> ap["8 allpass, merger, highpass"]:::dsp --> fvOut["freeverb out"]:::dsp --> wetL["wetLevel = 0.5"]:::wrapJs --> byp["bypass (wet) = 1"]:::wrapJs --> out["out"]:::wrap
    inp --> dryL["dryLevel = 0.5"]:::wrapJs --> byp
    inp --> bypDry["bypassDry = 0"]:::wrapJs --> out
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
    tg["track gain"]:::wrap --> vol["volume gain"]:::dspJs --> inp["reverb in"]:::wrap
    inp --> fv["Freeverb<br/>37 nodes"]:::dspJs --> wet["wet"]:::wrapJs --> out["out"]:::wrap
    inp --> dry["dry"]:::wrapJs --> out
    out --> mix["mix"]:::wrap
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
    inp["reverb in"]:::wrap --> opt1["ConvolverNode<br/>(impulse response)"]:::dsp --> wet["wet"]:::wrapJs --> out["out"]:::wrap
    inp --> opt2["or: one AudioWorkletNode<br/>(whole Freeverb in one node)"]:::dsp --> wet
    inp --> dry["dry"]:::wrapJs --> out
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
