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

Diagram legend, used throughout:

```mermaid
flowchart LR
    dsp["DSP node: does the actual audio work"]:::dsp
    wrap["Wrapper gain: bypass / wet-dry plumbing"]:::wrap
    csn(["ConstantSourceNode: control signal, always running"]):::csn
    ar["Node whose parameter is driven at audio rate"]:::ar
    dsp -->|"solid: audio"| wrap
    csn -.->|"dotted: control signal into a parameter"| ar
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

---

## 1. Where effects sit in playback

Every `player.play()` (each Play, re-run, seek, **and loop pass**) calls `playTrack` for every track, which builds
a fresh effect chain with `buildEffectGraph`. Effects are chained in the order they were first set on the track.

Each track's clips feed its track gain, then its effect chain (red: its parameters are driven at audio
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
            t1["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fx1a["Effect 1<br/>+ 12-65 nodes"]:::ar --> fx1b["Effect n<br/>+ 12-65 nodes"]:::ar
        end
        subgraph R2["Track 2"]
            t2["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fx2a["Effect 1<br/>+ 12-65 nodes"]:::ar --> fx2b["Effect n<br/>+ 12-65 nodes"]:::ar
        end
        subgraph Rn["Track n"]
            tn["Clips<br/>+ n source nodes<br/>+ 1 gain node"]:::dsp --> fxna["Effect 1<br/>+ 12-65 nodes"]:::ar --> fxnb["Effect n<br/>+ 12-65 nodes"]:::ar
        end
        fx1b --> mix
        fx2b --> mix
        fxnb --> mix
        mix["Mix Gain<br/>+ 1 gain node"]:::wrap
        subgraph R0["Track 0 (Mix Track)"]
            m0a["Effect 1<br/>+ 12-65 nodes"]:::ar --> m0b["Effect n<br/>+ 12-65 nodes"]:::ar
        end
        mix --> m0a
    end
    m0b --> out["Master Volume<br/>+ 1 gain node"]:::wrap --> dest(("Speakers"))
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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

All 16 effects, opened up, in the same order as the table in section 5. Each red Effect box in section 1 is an
effect like these, and a track chains its effects in the order they were first set on it. Solid edges carry audio.
Dotted edges are control signals: each orange box is one parameter (2 always-running `ConstantSourceNode`s + a
gate, see 3a), and it drives its target parameters **at audio rate**, every sample. Red nodes have at least one
such parameter. "via inverter" means the signal passes through a gain of -1 first, so each wet/dry pair always sums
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

The base wrapper (BYPASS) around a single gain. No MIX.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    vin["input"]:::wrap --> vgain["volume gain"]:::ar --> vwet["bypass (wet)"]:::ar --> vout["out"]:::wrap
    vin --> vdry["bypassDry"]:::ar --> vout
    vGAIN(["GAIN"]):::csn -.-> vgain
    vBYP(["BYPASS"]):::csn -.-> vdry
    vBYP -.->|"via inverter"| vwet
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    pin["input"]:::wrap --> pL["panLeft gain"]:::ar --> pm["merger<br/>(L, R)"]:::dsp
    pin --> pR["panRight gain"]:::ar --> pm
    pm --> pbyp["bypass (wet)"]:::ar --> pout["out"]:::wrap
    pin --> pbdry["bypassDry"]:::ar --> pout
    pBYP(["BYPASS"]):::csn -.-> pbdry
    pBYP -.->|"via inverter"| pbyp
    pLR(["LEFT_RIGHT"]):::csn -.-> ppl["prePanLeft<br/>(x -0.5)"]:::wrap -.->|"gain"| pL
    pLR -.-> ppr["prePanRight<br/>(x 0.5)"]:::wrap -.->|"gain"| pR
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    cin["input"]:::wrap --> ccomp["compressor"]:::ar
    ccomp --> cbyp["bypass (wet)"]:::ar --> cout["out"]:::wrap
    cin --> cbdry["bypassDry"]:::ar --> cout
    cBYP(["BYPASS"]):::csn -.-> cbdry
    cBYP -.->|"via inverter"| cbyp
    cTHR(["COMPRESSOR_THRESHOLD"]):::csn -.->|"threshold"| ccomp
    cRAT(["COMPRESSOR_RATIO"]):::csn -.->|"ratio"| ccomp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    xpost --> xwet["wetLevel"]:::ar --> xbyp["bypass (wet)"]:::ar --> xout["out"]:::wrap
    xin --> xdry["dryLevel"]:::ar --> xbyp
    xin --> xbdry["bypassDry"]:::ar --> xout
    xMIX(["MIX<br/>(= DISTO_GAIN)"]):::csn -.-> xwet
    xMIX -.->|"via inverter"| xdry
    xBYP(["BYPASS"]):::csn -.-> xbdry
    xBYP -.->|"via inverter"| xbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    win["input"]:::wrap --> wbq["bandpass biquad"]:::ar
    wbq --> wwet["wetLevel"]:::ar --> wbyp["bypass (wet)"]:::ar --> wout["out"]:::wrap
    win --> wdry["dryLevel"]:::ar --> wbyp
    win --> wbdry["bypassDry"]:::ar --> wout
    wPOS(["WAH_POSITION"]):::csn -.->|"frequency"| wbq
    wMIX(["MIX"]):::csn -.-> wwet
    wMIX -.->|"via inverter"| wdry
    wBYP(["BYPASS"]):::csn -.-> wbdry
    wBYP -.->|"via inverter"| wbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    sin["input"]:::wrap --> sws["pitchshifter<br/>AudioWorklet"]:::ar
    sws --> swet["wetLevel"]:::ar --> sbyp["bypass (wet)"]:::ar --> sout["out"]:::wrap
    sin --> sdry["dryLevel"]:::ar --> sbyp
    sin --> sbdry["bypassDry"]:::ar --> sout
    sSH(["PITCHSHIFT_SHIFT"]):::csn -.->|"shift"| sws
    sMIX(["MIX"]):::csn -.-> swet
    sMIX -.->|"via inverter"| sdry
    sBYP(["BYPASS"]):::csn -.-> sbdry
    sBYP -.->|"via inverter"| sbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    fin["input"]:::wrap --> fbq["lowpass biquad"]:::ar
    fbq --> fwet["wetLevel"]:::ar --> fbyp["bypass (wet)"]:::ar --> fout["out"]:::wrap
    fin --> fdry["dryLevel"]:::ar --> fbyp
    fin --> fbdry["bypassDry"]:::ar --> fout
    fFREQ(["FILTER_FREQ"]):::csn -.->|"frequency"| fbq
    fRES(["FILTER_RESONANCE"]):::csn -.->|"Q"| fbq
    fMIX(["MIX"]):::csn -.-> fwet
    fMIX -.->|"via inverter"| fdry
    fBYP(["BYPASS"]):::csn -.-> fbdry
    fBYP -.->|"via inverter"| fbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    din["input"]:::wrap --> ddl["delay"]:::ar
    ddl --> dwet["wetLevel"]:::ar --> dbyp["bypass (wet)"]:::ar --> dout["out"]:::wrap
    din --> ddry["dryLevel"]:::ar --> dbyp
    din --> dbdry["bypassDry"]:::ar --> dout
    ddl --> dfb["feedback gain"]:::ar --> ddl
    dTIME(["DELAY_TIME"]):::csn -.->|"delayTime"| ddl
    dFB(["DELAY_FEEDBACK"]):::csn -.->|"gain"| dfb
    dMIX(["MIX"]):::csn -.-> dwet
    dMIX -.->|"via inverter"| ddry
    dBYP(["BYPASS"]):::csn -.-> dbdry
    dBYP -.->|"via inverter"| dbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    bin["input"]:::wrap --> bbq["bandpass biquad"]:::ar
    bbq --> bwet["wetLevel"]:::ar --> bbyp["bypass (wet)"]:::ar --> bout["out"]:::wrap
    bin --> bdry["dryLevel"]:::ar --> bbyp
    bin --> bbdry["bypassDry"]:::ar --> bout
    bFREQ(["BANDPASS_FREQ"]):::csn -.->|"frequency"| bbq
    bWID(["BANDPASS_WIDTH"]):::csn -.->|"Q"| bbq
    bRES(["BANDPASS_RESONANCE"]):::csn -.->|"Q (adds)"| bbq
    bMIX(["MIX"]):::csn -.-> bwet
    bMIX -.->|"via inverter"| bdry
    bBYP(["BYPASS"]):::csn -.-> bbdry
    bBYP -.->|"via inverter"| bbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    tin["input"]:::wrap --> tig["inputGain"]:::ar
    tig --> twet["wetLevel"]:::ar --> tbyp["bypass (wet)"]:::ar --> tout["out"]:::wrap
    tin --> tdry["dryLevel"]:::ar --> tbyp
    tin --> tbdry["bypassDry"]:::ar --> tout
    tig --> tfb["feedback<br/>(x0.2)"]:::dsp --> tsd["1-sample delay"]:::dsp --> tig
    tlfo(["LFO oscillator<br/>(always running)"]):::csn --> tlg["LFO depth gain"]:::ar
    tlg -.->|"gain"| tig
    tFREQ(["TREMOLO_FREQ"]):::csn -.->|"frequency"| tlfo
    tAMT(["TREMOLO_AMOUNT"]):::csn -.->|"gain"| tlg
    tMIX(["MIX"]):::csn -.-> twet
    tMIX -.->|"via inverter"| tdry
    tBYP(["BYPASS"]):::csn -.-> tbdry
    tBYP -.->|"via inverter"| tbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    gin["input"]:::wrap --> gig["inputGain"]:::ar
    gig --> gwet["wetLevel"]:::ar --> gbyp["bypass (wet)"]:::ar --> gout["out"]:::wrap
    gin --> gdry["dryLevel"]:::ar --> gbyp
    gin --> gbdry["bypassDry"]:::ar --> gout
    gig --> gfb["feedback gain"]:::ar --> gsd["1-sample delay"]:::dsp --> gig
    glfo(["LFO oscillator<br/>(always running)"]):::csn --> grg["ringGain<br/>(x1)"]:::dsp
    grg -.->|"gain"| gig
    gMOD(["RINGMOD_MODFREQ"]):::csn -.->|"frequency"| glfo
    gFB(["RINGMOD_FEEDBACK"]):::csn -.->|"gain"| gfb
    gMIX(["MIX"]):::csn -.-> gwet
    gMIX -.->|"via inverter"| gdry
    gBYP(["BYPASS"]):::csn -.-> gbdry
    gBYP -.->|"via inverter"| gbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    lin["input"]:::wrap --> ldl["delay"]:::ar
    ldl --> lwet["wetLevel"]:::ar --> lbyp["bypass (wet)"]:::ar --> lout["out"]:::wrap
    lin --> ldry["dryLevel"]:::ar --> lbyp
    lin --> lbdry["bypassDry"]:::ar --> lout
    ldl --> lfb["feedback gain"]:::ar --> ldl
    llfo(["LFO oscillator<br/>(always running)"]):::csn --> llg["LFO depth<br/>(x0.003)"]:::dsp
    llg -.->|"delayTime"| ldl
    lLEN(["FLANGER_LENGTH"]):::csn -.->|"delayTime"| ldl
    lFB(["FLANGER_FEEDBACK"]):::csn -.->|"gain"| lfb
    lRATE(["FLANGER_RATE"]):::csn -.->|"frequency"| llfo
    lMIX(["MIX"]):::csn -.-> lwet
    lMIX -.->|"via inverter"| ldry
    lBYP(["BYPASS"]):::csn -.-> lbdry
    lBYP -.->|"via inverter"| lbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    hin["input"]:::wrap --> ha12["allpass 1-2"]:::ar --> ha34["allpass 3-4"]:::ar
    ha34 --> hwet["wetLevel"]:::ar --> hbyp["bypass (wet)"]:::ar --> hout["out"]:::wrap
    hin --> hdry["dryLevel"]:::ar --> hbyp
    hin --> hbdry["bypassDry"]:::ar --> hout
    ha34 --> hfb["feedback gain"]:::ar --> hsd["1-sample delay"]:::dsp --> ha12
    hlfo(["LFO oscillator<br/>(always running)"]):::csn --> hlg["LFO depth<br/>(x300)"]:::dsp
    hlg -.->|"x2 frequency"| ha12
    hlg -.->|"x2 frequency"| ha34
    hMIN(["PHASER_RANGEMIN"]):::csn -.->|"x2 frequency"| ha12
    hMAX(["PHASER_RANGEMAX"]):::csn -.->|"x2 frequency"| ha34
    hFB(["PHASER_FEEDBACK"]):::csn -.->|"gain"| hfb
    hRATE(["PHASER_RATE"]):::csn -.->|"frequency"| hlfo
    hMIX(["MIX"]):::csn -.-> hwet
    hMIX -.->|"via inverter"| hdry
    hBYP(["BYPASS"]):::csn -.-> hbdry
    hBYP -.->|"via inverter"| hbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    ein["input"]:::wrap --> elo["lowshelf"]:::ar --> emid["peaking"]:::ar --> ehi["highshelf"]:::ar
    ehi --> ewet["wetLevel"]:::ar --> ebyp["bypass (wet)"]:::ar --> eout["out"]:::wrap
    ein --> edry["dryLevel"]:::ar --> ebyp
    ein --> ebdry["bypassDry"]:::ar --> eout
    eLF(["EQ3BAND_LOWFREQ"]):::csn -.->|"frequency"| elo
    eLG(["EQ3BAND_LOWGAIN"]):::csn -.->|"gain"| elo
    eMF(["EQ3BAND_MIDFREQ"]):::csn -.->|"frequency"| emid
    eMG(["EQ3BAND_MIDGAIN"]):::csn -.->|"gain"| emid
    eHF(["EQ3BAND_HIGHFREQ"]):::csn -.->|"frequency"| ehi
    eHG(["EQ3BAND_HIGHGAIN"]):::csn -.->|"gain"| ehi
    eMIX(["MIX"]):::csn -.-> ewet
    eMIX -.->|"via inverter"| edry
    eBYP(["BYPASS"]):::csn -.-> ebdry
    eBYP -.->|"via inverter"| ebyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    rin["input"]:::wrap --> rfv["Freeverb<br/>8 combs: delay + lowpass + feedback gain each<br/>8 allpass, splitter, merger, highpass"]:::ar
    rfv --> rwet["wetLevel"]:::ar --> rbyp["bypass (wet)"]:::ar --> rout["out"]:::wrap
    rin --> rdry["dryLevel"]:::ar --> rbyp
    rin --> rbdry["bypassDry"]:::ar --> rout
    rDAMP(["REVERB_DAMPFREQ"]):::csn -.->|"x8 lowpass frequency"| rfv
    rTIME(["REVERB_TIME"]):::csn -.->|"x8 feedback gain"| rfv
    rMIX(["MIX"]):::csn -.-> rwet
    rMIX -.->|"via inverter"| rdry
    rBYP(["BYPASS"]):::csn -.-> rbdry
    rBYP -.->|"via inverter"| rbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    cin["input"]:::wrap --> cdl["8 delays<br/>(one per voice)"]:::ar
    cvg --> cwet["wetLevel"]:::ar --> cbyp["bypass (wet)"]:::ar --> cout["out"]:::wrap
    cin --> cdry["dryLevel"]:::ar --> cbyp
    cin --> cbdry["bypassDry"]:::ar --> cout
    cdl --> cvg["8 voice gains"]:::ar
    clfo(["LFO oscillator<br/>(always running)"]):::csn --> clg["LFO depth gain"]:::ar
    clg -.->|"x8 delayTime"| cdl
    cLEN(["CHORUS_LENGTH"]):::csn -.->|"x8 delayTime"| cdl
    cRATE(["CHORUS_RATE"]):::csn -.->|"frequency"| clfo
    cMOD(["CHORUS_MOD"]):::csn -.->|"gain"| clg
    cVOICE(["8 voice params<br/>(CHORUS_NUMVOICES)"]):::csn -.->|"x8 gain"| cvg
    cMIX(["MIX"]):::csn -.-> cwet
    cMIX -.->|"via inverter"| cdry
    cBYP(["BYPASS"]):::csn -.-> cbdry
    cBYP -.->|"via inverter"| cbyp
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

For one `leak_demo.py` track (VOLUME + REVERB):

| Per track | VOLUME | REVERB | Total |
|---|---|---|---|
| Control-signal parameters (orange) | 2 | 4 | 6 |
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
    bypassSrc(["bypass source<br/>offset = default value"]):::csn --> p
    autoSrc(["automation source<br/>offset = value - default"]):::csn --> gate["gate gain<br/>1 = on, 0 = bypassed"]:::wrap --> p
    p["target AudioParam<br/>(.value = 0, driven at audio rate)"]:::ar
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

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

Example, `setEffect(1, VOLUME, GAIN, -18)` (GAIN's default is 0 dB):

| | Value |
|---|---|
| default source | 1.0 (0 dB) |
| automation source | 0.126 - 1.0 = -0.874 (-18 dB is 0.126) |
| volume gain, gate open | 1.0 + (-0.874) = **0.126** |
| volume gain, DAW bypass (gate closed) | 1.0 + 0 = **1.0** |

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
unrelated to the effect's BYPASS *parameter* (3b), which is itself built from one of these 3-node parameters.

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
    inp["input"]:::wrap --> internals["effect internals"]:::dsp --> wet["bypass (wet) gain"]:::ar --> out["out"]:::wrap
    inp --> dry["bypassDry gain"]:::ar --> out
    BYP["BYPASS param<br/>(3 nodes, 2 sources)"]:::csn --> dry
    BYP --> inv["inverter (gain -1)"]:::wrap --> wet
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

### 3c. `MixableEffect`: adds a wet/dry MIX, another 3 gains + the MIX parameter = 6 nodes

Used by every effect with a MIX parameter (all but VOLUME, PAN, COMPRESSOR, TEMPO).

```mermaid
flowchart LR
    inp["input"]:::wrap --> internals["effect DSP"]:::dsp --> wetL["wetLevel gain"]:::ar --> o["to the base wrapper's wet path"]:::wrap
    inp --> dryL["dryLevel gain"]:::ar --> o
    MIX["MIX param<br/>(3 nodes, 2 sources)"]:::csn --> wetL
    MIX --> inv["inverter (gain -1)"]:::wrap --> dryL
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    inp --> dryL["dryLevel"]:::ar
    inp --> bypDry["bypassDry"]:::ar

    fvIn --> split["splitter"]:::dsp
    fvIn --> fvOut["freeverb out"]:::dsp
    subgraph combs["8 comb filters (4 per channel): 24 nodes"]
        d["delay<br/>(fixed time)"]:::dsp --> lp["lowpass"]:::ar --> fb["feedback gain"]:::ar --> d
    end
    split --> d
    d --> apL["4 allpass L"]:::dsp
    d --> apR["4 allpass R"]:::dsp
    apL --> merge["merger"]:::dsp
    apR --> merge
    merge --> hp["highpass"]:::dsp --> fvOut

    fvOut --> wetL["wetLevel"]:::ar --> byp["bypass (wet)"]:::ar
    dryL --> byp
    byp --> out["out"]:::wrap
    bypDry --> out

    DAMP(["REVERB_DAMPFREQ<br/>2 sources + gate"]):::csn -.->|x8| lp
    TIME(["REVERB_TIME<br/>2 sources + gate"]):::csn -.->|x8| fb
    MIX(["MIX<br/>2 sources + gate + inverter"]):::csn -.-> wetL
    MIX -.-> dryL
    BYP(["BYPASS<br/>2 sources + gate + inverter"]):::csn -.-> bypDry
    BYP -.-> byp

    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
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
    tg["track gain"]:::wrap --> V["VOLUME<br/>12 nodes, 4 sources<br/>3 driven params"]:::ar --> R["REVERB<br/>57 nodes, 8 sources<br/>20 driven params"]:::ar --> mix["mix"]:::wrap
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

**~70 nodes, 12 always-running sources, 23 audio-rate parameters per track.** Rebuilt on every play and loop
pass; the old copy leaks.

### Stage 1: teardown and chain reuse (no change to the graph's shape)

Not a simplification, but it changes how many copies exist. `destroy()` stops every source and disconnects every
node, and chains are reused across loop passes (see "Design: effect chain reuse" in `plan.md`).

```mermaid
flowchart LR
    subgraph before["Before: a new copy per pass"]
        p1["pass 1 chain"]:::ar
        p2["pass 2 chain"]:::ar
        p3["pass 3 chain"]:::ar
        pn["...one leaked copy per pass"]:::ar
    end
    subgraph after["After: one persistent chain"]
        c["track chain<br/>automation re-timed per pass"]:::dsp
    end
    before -- "destroy() + reuse" --> after
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

**Still ~70 nodes per track, but 1 copy instead of 2 (loop) + 1 leaked per pass.** This fixes the silence.

### Stage 2: plain values instead of control signals

Unautomated parameters are set as `.value` (fan-out writes each target). Automated parameters schedule
`setValueAtTime` / `linearRampToValueAtTime` directly on the real AudioParam(s). Bypass gates are replaced by
re-applying or cancelling those schedules.

```mermaid
flowchart LR
    inp["input"]:::wrap --> fvIn["freeverb in"]:::dsp --> combs["8 combs<br/>lowpass freq = 8000, feedback = 0.7<br/>(plain values)"]:::dsp --> ap["8 allpass, merger, highpass"]:::dsp --> fvOut["freeverb out"]:::dsp --> wetL["wetLevel = 0.5"]:::wrap --> byp["bypass (wet) = 1"]:::wrap --> out["out"]:::wrap
    inp --> dryL["dryLevel = 0.5"]:::wrap --> byp
    inp --> bypDry["bypassDry = 0"]:::wrap --> out
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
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
    tg["track gain"]:::wrap --> vol["volume gain"]:::dsp --> inp["reverb in"]:::wrap
    inp --> fv["Freeverb<br/>37 nodes"]:::dsp --> wet["wet"]:::wrap --> out["out"]:::wrap
    inp --> dry["dry"]:::wrap --> out
    out --> mix["mix"]:::wrap
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
```

**~43 nodes per track (from ~70, -39%), 0 always-running sources.** Same sound. Live bypass toggling in the DAW
needs a short crossfade or a rebuild at the switch time instead of an instant gain flip.

### Stage 4 (optional, changes the sound): cheaper reverb DSP

The remaining cost is the Freeverb algorithm itself (8 feedback combs + 8 allpass filters, ~0.88% per instance).
Options, each needing a listening check and team sign-off:

```mermaid
flowchart LR
    inp["reverb in"]:::wrap --> opt1["ConvolverNode<br/>(impulse response)"]:::dsp --> wet["wet"]:::wrap --> out["out"]:::wrap
    inp --> opt2["or: one AudioWorkletNode<br/>(whole Freeverb in one node)"]:::dsp --> wet
    inp --> dry["dry"]:::wrap --> out
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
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

### Measured (2026-12-03, branch `fix-effect-cost`)

Stages 2 and 3 are implemented (stage 1 is the separate leak fix). Details and every step: `process.md`, "Effect cost"
sections of 2026-12-03. As built:

- **Stage 2:** `ScheduledParam` (`effectlibrary.ts`) writes each parameter to its AudioParams (`.value` when
  unautomated; the script's steps and ramps scheduled directly when automated). DAW bypass cancels the schedule and
  sets the default; un-bypass re-applies it from the current time. Live toggles ramp over 10 ms.
- **Stage 3:** the base wrapper is `input` + `wet` (gain 1 - BYPASS); the BYPASS dry gain exists only if BYPASS is
  automated; no `out` node (`connect()` remembers destinations); MIX's dry gain exists only if MIX is automated or
  defaults below 1; VOLUME is one gain node. Whole-effect bypass reconnects (or crossfades, live). PAN keeps its
  gain/merger pan: a `StereoPannerNode` uses a different (equal-power) pan law.
- Only BANDPASS can still start a `ConstantSourceNode` (both of its Q parameters automated). LFO effects keep their
  one oscillator.

Sound: an offline render comparison (`bench/render-compare.html`, 260 cases plus live-toggle variants, against a
frozen copy of the original code) matches to float rounding or within the original's own run-to-run noise, except
COMPRESSOR (-49 to -62 dB): Chrome's compressor used the ratio's intrinsic value (0) for part of its curve when the
ratio arrived as a signal, so the old COMPRESSOR was slightly off from its nominal ratio.

Per effect (`bench/effect-bench.html`, ms of render time per second of audio, one copy; nodes per copy):

| Effect | stage 0 | stage 2 | stage 3 | nodes 0 -> 3 |
|---|---|---|---|---|
| PITCHSHIFT | 19.02 | 17.68 | 17.50 | 18 -> 4 |
| REVERB | 13.34 | 9.16 | 8.88 | 57 -> 40 |
| PHASER | 9.86 | 7.85 | 7.53 | 34 -> 11 |
| CHORUS | 8.08 | 4.07 | 3.72 | 65 -> 21 |
| EQ3BAND | 4.25 | 2.30 | 1.96 | 35 -> 6 |
| FLANGER | 2.89 | 1.46 | 1.11 | 27 -> 7 |
| RINGMOD | 2.57 | 1.06 | 0.72 | 25 -> 8 |
| TREMOLO | 2.52 | 1.18 | 0.84 | 25 -> 8 |
| COMPRESSOR | 2.43 | 1.87 | 1.69 | 15 -> 3 |
| BANDPASS | 2.24 | 1.10 | 0.77 | 24 -> 4 |
| FILTER | 2.14 | 1.09 | 0.78 | 21 -> 4 |
| WAH | 2.04 | 1.11 | 0.77 | 18 -> 4 |
| DELAY | 1.80 | 0.89 | 0.68 | 22 -> 6 |
| DISTORTION | 1.38 | 0.82 | 0.63 | 17 -> 7 |
| PAN | 1.11 | 0.55 | 0.36 | 16 -> 5 |
| VOLUME | 0.78 | 0.38 | 0.06 | 12 -> 1 |

The `leak_demo.py` track (VOLUME + REVERB + track gain), predicted vs measured:

| | Stage 0 | Stage 3 predicted | Stage 3 measured |
|---|---|---|---|
| Nodes | ~70 | ~43 | 42 (1 + 40 + 1) |
| Always-running sources | 12 | 0 | 0 |
| Audio-rate parameters (unautomated) | 23 | 0 | 0 |
| Cost, ms/s | 14.1 | ~9 (from experiment 7) | 8.9 (-37%) |

Real time (`stress.py`, REVERB on every track, single play): clean up to ~50 tracks before, ~55 after; first
fully silent at 60 before, 70-80 after.

Stage 4 (not implemented; prototypes in `bench/stage4-bench.html`): k-rate LFO parameters save 46% of PHASER
(likely inaudible), 16% of CHORUS and 12% of FLANGER (risk of zipper noise); a `ConvolverNode` reproduces REVERB at
its default settings to -61.5 dB but costs 1.7x more offline with a 1 s response (real-time cost with Chrome's
background convolution thread untested); PITCHSHIFT costs 55% of full price even with silent input (worklet call
overhead), so merging worklet nodes would matter as much as cheaper DSP. See `process.md`.
