# The Effect Graph: Nodes, Audio-Rate Parameters, and Refactor Stages

How `setEffect` turns into Web Audio nodes today, which of those nodes run at audio rate, and how the graph
could be simplified step by step. Code references are to `src/audio/effectlibrary.ts`, `src/audio/effects.ts`,
and `src/audio/common.ts`. Measurements are from `process.md` (experiments 2, 6 and 7).

Contents:

1. [Where effects sit in playback](#1-where-effects-sit-in-playback): [project level](#1a-project-level), [track level](#1b-track-level)
2. [The building blocks](#2-the-building-blocks)
3. [What "audio rate" means here](#3-what-audio-rate-means-here)
4. [Every effect, counted](#4-every-effect-counted)
5. [REVERB in full](#5-reverb-in-full)
6. [Refactor stages](#6-refactor-stages)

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

### 1a. Project level

Each track's clip sources feed its track gain, then its effect chain, which ends in the shared mix gain. The
mix runs through track 0's (the mix track's) effects and then the shared output gain, which the player creates
once and keeps for the whole page session.

The circles are a sketch of the real nodes, not a full count. Each effect box shows its kind of DSP and the
wet/dry plumbing; the orange `c` circles stand for parameters (2 always-running `ConstantSourceNode`s + a gate
each, see 2a) and dotted edges are control signals driving a red node's parameter at audio rate. Section 1b
opens each effect up fully, and the box titles give the real node count (from the table in section 4). The
example effects per track are arbitrary.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    %% Tracks are declared n, 2, 1 and the ⋮ hangs off Track 2's last effect: in Mermaid 11 dagre this
    %% draws Track 1, Track 2, ⋮, Track n from top to bottom. Other orders put the rows out of sequence.
    subgraph rebuilt["Rebuilt&nbsp;on&nbsp;every&nbsp;Play,&nbsp;re‑run,&nbsp;seek,&nbsp;and&nbsp;loop&nbsp;pass"]
        direction LR
        subgraph Tc["Track n"]
            cs0((src)):::dsp --> cg((gain)):::wrap
        end
        subgraph Fc["Track n Effects"]
            subgraph Fc0["CHORUS: 65 nodes"]
                c0_i((in)):::wrap --> c0_v1((delay)):::ar & c0_v2((delay)):::ar & c0_v3((delay)):::ar --> c0_w((wet)):::ar --> c0_o((out)):::wrap
                c0_i --> c0_d((dry)):::ar --> c0_o
                c0_l((LFO)):::csn -.-> c0_v1 & c0_v2 & c0_v3
            end
            subgraph Fc1["VOLUME: 12 nodes"]
                c1_i((in)):::wrap --> c1_g((gain)):::ar --> c1_o((out)):::wrap
                c1_i --> c1_d((dry)):::ar --> c1_o
                c1_c1([c]):::csn -.-> c1_g
                c1_c2([c]):::csn -.-> c1_d
            end
        end
        subgraph Tb["Track 2"]
            bs0((src)):::dsp & bs1((src)):::dsp --> bg((gain)):::wrap
        end
        subgraph Fb["Track 2 Effects"]
            subgraph Fb0["DELAY: 22 nodes"]
                b0_i((in)):::wrap --> b0_dl((delay)):::ar --> b0_w((wet)):::ar --> b0_o((out)):::wrap
                b0_dl --> b0_fb((fb)):::ar --> b0_dl
                b0_i --> b0_d((dry)):::ar --> b0_o
                b0_c([c]):::csn -.-> b0_dl
            end
            subgraph Fb1["FILTER: 21 nodes"]
                b1_i((in)):::wrap --> b1_f((lpf)):::ar --> b1_w((wet)):::ar --> b1_o((out)):::wrap
                b1_i --> b1_d((dry)):::ar --> b1_o
                b1_c([c]):::csn -.-> b1_f
            end
        end
        subgraph Ta["Track 1"]
            as0((src)):::dsp & as1((src)):::dsp & as2((src)):::dsp --> ag((gain)):::wrap
        end
        subgraph Fa["Track 1 Effects"]
            subgraph Fa0["VOLUME: 12 nodes"]
                a0_i((in)):::wrap --> a0_g((gain)):::ar --> a0_o((out)):::wrap
                a0_i --> a0_d((dry)):::ar --> a0_o
                a0_c1([c]):::csn -.-> a0_g
                a0_c2([c]):::csn -.-> a0_d
            end
            subgraph Fa1["REVERB: 57 nodes"]
                a1_i((in)):::wrap --> a1_f1((comb)):::ar & a1_f2((comb)):::ar & a1_f3((comb)):::ar --> a1_w((wet)):::ar --> a1_o((out)):::wrap
                a1_i --> a1_d((dry)):::ar --> a1_o
                a1_c([c]):::csn -.-> a1_f1 & a1_f2 & a1_f3
            end
        end
        b1_o ~~~ gap["⋮"]:::gap ~~~ mix
        cg --> c0_i
        c0_o --> c1_i
        c1_o --> mix
        bg --> b0_i
        b0_o --> b1_i
        b1_o --> mix
        ag --> a0_i
        a0_o --> a1_i
        a1_o --> mix
        mix((Mix Gain)):::wrap
        subgraph F0["Track 0 Effects (Mix Track)"]
            subgraph Fz0["FILTER: 21 nodes"]
                z0_i((in)):::wrap --> z0_f((lpf)):::ar --> z0_w((wet)):::ar --> z0_o((out)):::wrap
                z0_i --> z0_d((dry)):::ar --> z0_o
                z0_c([c]):::csn -.-> z0_f
            end
            subgraph Fz1["VOLUME: 12 nodes"]
                z1_i((in)):::wrap --> z1_g((gain)):::ar --> z1_o((out)):::wrap
                z1_i --> z1_d((dry)):::ar --> z1_o
                z1_c1([c]):::csn -.-> z1_g
                z1_c2([c]):::csn -.-> z1_d
            end
        end
        mix --> z0_i
        z0_o --> z1_i
    end
    z1_o --> out((Shared<br/>Output<br/>Gain)):::wrap --> dest(("Speakers"))
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
    classDef gap fill:none,stroke:none,font-size:24px
    style rebuilt fill:none,stroke:#6b7280,stroke-width:2px,stroke-dasharray:6 4
    style Tc fill:#eff6ff,stroke:#2563eb
    style Tb fill:#eff6ff,stroke:#2563eb
    style Ta fill:#eff6ff,stroke:#2563eb
    style Fc fill:#fff5f5,stroke:#dc2626
    style Fb fill:#fff5f5,stroke:#dc2626
    style Fa fill:#fff5f5,stroke:#dc2626
    style F0 fill:#fff5f5,stroke:#dc2626
    style Fc0 fill:#ffffff,stroke:#f87171
    style Fc1 fill:#ffffff,stroke:#f87171
    style Fb0 fill:#ffffff,stroke:#f87171
    style Fb1 fill:#ffffff,stroke:#f87171
    style Fa0 fill:#ffffff,stroke:#f87171
    style Fa1 fill:#ffffff,stroke:#f87171
    style Fz0 fill:#ffffff,stroke:#f87171
    style Fz1 fill:#ffffff,stroke:#f87171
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
until the leak is fixed every replaced copy stays connected to the shared output gain.

### 1b. Track level

A track's clip sources (one per clip repetition) all feed the track gain, then the effects in the order they were
first set on the track, then the Mix Gain.

```mermaid
---
config:
  layout: dagre
---
flowchart LR
    c1["clip source<br/>(repeat 1)"]:::dsp --> tg["track gain"]:::wrap
    c2["clip source<br/>(repeat 2)"]:::dsp --> tg
    tg --> e1["effect 1<br/>(e.g. VOLUME)"]:::ar --> e2["effect 2<br/>(e.g. REVERB)"]:::ar --> en["...more effects"]:::ar --> mix["to Mix Gain (1a)"]:::wrap
    classDef dsp fill:#dbeafe,stroke:#2563eb,color:#0b1b33
    classDef wrap fill:#f3f4f6,stroke:#9ca3af,color:#111
    classDef csn fill:#ffedd5,stroke:#ea580c,color:#3b1300
    classDef ar fill:#fee2e2,stroke:#dc2626,stroke-width:2px,color:#3b0a0a
```

#### Inside each effect

Representative effects, opened up. Solid edges carry audio. Dotted edges are control signals: each orange box is one
parameter (2 always-running `ConstantSourceNode`s + a gate, see 2a), and it drives its target parameters **at audio
rate**, every sample. Red nodes have at least one such parameter. "via inverter" means the signal passes through a
gain of -1 first, so each wet/dry pair always sums to 1. Every effect except VOLUME (and PAN, COMPRESSOR) shares the same
wet/dry (MIX) and bypass (BYPASS) wrapper; only the middle differs.

##### VOLUME: 12 nodes, 4 always-running sources, 3 audio-rate params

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

##### FILTER: 21 nodes, 8 sources, 4 audio-rate gains + 2 biquad params

One lowpass biquad. Its frequency and Q are driven at audio rate, so the filter recomputes its coefficients every
sample even when they never change. BANDPASS and WAH look the same with a bandpass filter.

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

##### REVERB: 57 nodes, 8 sources, 12 audio-rate gains + 8 biquad frequencies

Freeverb: 37 nodes of real DSP (section 5 has the full graph). REVERB_TIME and REVERB_DAMPFREQ each fan out to all 8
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

##### DELAY: 22 nodes, 8 sources, 5 audio-rate gains + 1 delayTime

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

##### CHORUS: 65 nodes, 26 sources + 1 LFO, 13 audio-rate gains + 8 delayTimes + 1 oscillator frequency

8 delay voices, always all built, each with its own voice gain parameter (2 sources each), so 16 of the 26 sources
are voice gains. CHORUS_NUMVOICES only sets voice gains; voices left at 0 still run. Each voice's delay time is
CHORUS_LENGTH plus an LFO wobble, which is the one place audio-rate control is actually needed. FLANGER and PHASER
use the same LFO pattern.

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

| Per track | VOLUME | REVERB | Total |
|---|---|---|---|
| Control-signal parameters (orange) | 2 | 4 | 6 |
| Always-running `ConstantSourceNode`s | 4 | 8 | **12** |
| AudioParams driven at audio rate | 3 gains | 12 gains + 8 lowpass frequencies | **23** |

None of these parameters change in `leak_demo.py`: every value is set once. All 23 could be plain values (stage 2).

When a graph is replaced, `clearAudioGraph` stops the clip sources and sets gains to 0, but `Effect.destroy()`
does nothing (except for pitchshift). The old chain stays connected to the shared output and its control sources
keep running. That is the leak (experiments 1 and 6).

---

## 2. The building blocks

Every effect is built from three pieces. One user-visible effect is several of these stacked.

### 2a. A parameter (`makeParam`): 3 nodes, 2 of them always-running sources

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
unrelated to the effect's BYPASS *parameter* (2b), which is itself built from one of these 3-node parameters.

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
(stage 2 in section 6). A middle ground keeps the two-source design only for parameters that are actually
automated *and* bypassable in the DAW, but given the cost and the leak risk the simpler model is preferable.

### 2b. The `Effect` base wrapper: 5 gains + the BYPASS parameter = 8 nodes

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

### 2c. `MixableEffect`: adds a wet/dry MIX, another 3 gains + the MIX parameter = 6 nodes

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

## 3. What "audio rate" means here

An `AudioParam` with something connected to it is computed for **every sample** (128 per render quantum),
instead of once per quantum or once when set. `makeParam` connects every parameter, so every parameter of every
effect is computed per sample, even one the script never changes. What that costs depends on the target:

| Target parameter | Per-sample cost | Where |
|---|---|---|
| `GainNode.gain` | a multiply per sample: cheap, but it adds up across many wrapper gains | wrappers, VOLUME, feedback loops |
| `DelayNode.delayTime` | interpolated read position per sample | DELAY, CHORUS, FLANGER |
| `BiquadFilterNode.frequency` / `Q` / `gain` | **filter coefficients recomputed per sample** (expensive) | FILTER, BANDPASS, EQ3BAND, WAH, PHASER, REVERB combs |
| `OscillatorNode.frequency` | per-sample frequency | LFOs (CHORUS, FLANGER, PHASER, TREMOLO, RINGMOD) |
| `DynamicsCompressorNode` params | k-rate by spec: once per quantum | COMPRESSOR |
| pitchshift worklet `shift` | per sample (defined by the worklet) | PITCHSHIFT |

LFO-driven parameters (chorus delay times, phaser filter frequencies, tremolo/ringmod gains) really do need
audio rate. The constant-source parameters in almost all scripts don't.

---

## 4. Every effect, counted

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

\* Share of the real-time audio budget per instance, Apple Silicon Mac (experiment 2b).

Patterns:
- **Plumbing outnumbers DSP in almost every effect.** VOLUME is 1 gain of real work inside 11 nodes of plumbing;
  experiment 7 measured its cost as ~100% overhead.
- **CHORUS always builds all 8 voices** (and 8 voice-gain parameters = 16 more sources), even at `CHORUS_NUMVOICES = 1`.
- **REVERB is mostly real DSP** (37 of 57 nodes), so constant parameters saved only ~28% of its cost (experiment 7).

---

## 5. REVERB in full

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

## 6. Refactor stages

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
