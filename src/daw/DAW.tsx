import React, { useEffect, useLayoutEffect, useState, useRef } from "react"
import { useSelector, useDispatch } from "react-redux"
import { useTranslation } from "react-i18next"
import i18n from "i18next"
import * as d3 from "d3"

import * as appState from "../app/appState"
import { EFFECT_MAP } from "../audio/effects"
import { setReady } from "../bubble/bubbleState"
import * as daw from "./dawState"
import * as ESUtils from "../esutils"
import * as player from "../audio/player"
import * as types from "common"
import esconsole from "../esconsole"
import store, { RootState } from "../reducers"
import { getLinearPoints, TempoMap } from "../app/tempo"
import * as WaveformCache from "../app/waveformcache"
import { addUIClick } from "../cai/dialogue/student"
import { clearDAWHoverLine, setDAWHoverLine, setDAWPlayingLines, jumpToLine } from "../ide/Editor"
import { selectEditorCursorLine, selectPlayArrows, selectScriptMatchesDAW } from "../ide/ideState"
import classNames from "classnames"
import * as uiLogger from "../app/uiLogger"
import reporter from "../app/reporter"

export const callbacks = {
    runScript: () => {},
    toggleMetronome: () => {},
    toggleLoop: () => {},
    toggleMute: () => {},
    focusVolumeSlider: () => {},
    reset: () => {},
}

// Width of track control box
const X_OFFSET = 110

function formatSourceLines(sourceLines: number[]): string {
    return `Line: ${sourceLines[0] ?? 0}`
}

// Ctrl+I is a native browser shortcut in some browsers (e.g. Firefox's Page Info dialog),
// so jump-to-editor handlers must prevent it before running their own action.
function onCtrlI(e: React.KeyboardEvent, action: () => void) {
    if (e.ctrlKey && e.key === "i") {
        e.preventDefault()
        action()
    }
}

const Header = () => {
    const dispatch = useDispatch()
    const hideDAW = useSelector(appState.selectHideDAW)
    const playLength = useSelector(daw.selectPlayLength)
    const bubble = useSelector((state: RootState) => state.bubble)
    const playing = useSelector(daw.selectPlaying)
    const soloMute = useSelector(daw.selectSoloMute)
    const metronome = useSelector(daw.selectMetronome)
    const tracks = useSelector(daw.selectTracks)
    const loop = useSelector(daw.selectLoop)
    const autoScroll = useSelector(daw.selectAutoScroll)
    const embedMode = useSelector(appState.selectEmbedMode)
    const embeddedScriptName = useSelector(appState.selectEmbeddedScriptName)
    const [embedCompiled, setEmbedCompiled] = useState(false)
    const needCompile = embedMode && !embedCompiled
    const { t } = useTranslation()

    const playbackStartedCallback = () => {
        dispatch(daw.setPlaying(true))
        dispatch(daw.setPendingPosition(null))
    }

    const playbackEndedCallback = () => {
        dispatch(daw.setPlaying(false))
        playPosition.set(1)
    }

    const play = (range?: { start: number, end: number }) => {
        if (bubble.active && bubble.currentPage === 4 && !bubble.readyToProceed) {
            dispatch(setReady(true))
        }

        // In embedded mode, play button doubles as run button.
        if (embedMode && !embedCompiled) {
            callbacks.runScript()
            setEmbedCompiled(true)
            return
        }

        dispatch(daw.setPlaying(false))

        if (range) {
            player.startPreview()
        } else if (playPosition.get() >= playLength) {
            playPosition.set(loop.selection ? loop.start : 1)
        }

        player.callbacks.onStartedCallback = playbackStartedCallback
        player.callbacks.onFinishedCallback = playbackEndedCallback
        player.play(range?.start ?? playPosition.get(), 0, range?.end ?? 0)
        uiLogger.event("play", "daw", { preview: !!range })

        // player does not preserve volume state between plays
        player.setVolume(volumeMuted ? -60 : volume)
    }

    const pause = () => {
        player.pause()
        dispatch(daw.setPlaying(false))
        uiLogger.event("pause", "daw")
    }

    const toggleMetronome = () => {
        dispatch(daw.setMetronome(!metronome))
        player.setMutedTracks(daw.getMuted(tracks, soloMute, !metronome))
    }

    const toggleLoop = () => {
        const newLoop = { ...loop, on: !loop.on, selection: false }
        dispatch(daw.setLoop(newLoop))
        player.setLoop(newLoop)
    }

    const shareScriptLink = `${SITE_BASE_URI}/?sharing=${useSelector(appState.selectEmbeddedShareID)}`

    const [volume, setVolume] = useState(0) // in dB
    const [volumeMuted, setVolumeMuted] = useState(false)
    const minVolume = -20

    const mute = (value: boolean) => {
        setVolumeMuted(value)
        player.setVolume(value ? -60 : volume)
    }

    const changeVolume = (value: number) => {
        setVolume(value)
        if (value === minVolume) {
            mute(true)
        } else {
            setVolumeMuted(false)
            player.setVolume(value)
        }
    }

    const reset = () => {
        // Rewind to start (of loop or timeline).
        const pos = loop.selection ? loop.start : 1
        player.setPosition(pos)

        if (playing) {
            dispatch(daw.setPendingPosition(pos))
        } else {
            playPosition.set(pos)
        }
    }

    callbacks.toggleMetronome = toggleMetronome
    callbacks.toggleLoop = toggleLoop
    callbacks.toggleMute = () => mute(!volumeMuted)
    callbacks.focusVolumeSlider = () =>
        (document.getElementById("dawVolumeSlider") as HTMLInputElement | null)?.focus()
    callbacks.reset = reset

    const [titleKey, setTitleKey] = useState<string | null>(null)

    const usePlayPauseShortcut = (playing: boolean, play: (range?: { start: number, end: number }) => void, pause: () => void, hasDAWData: boolean) => {
        useEffect(() => {
            const handleKeyPress = (event: KeyboardEvent) => {
            // Ctrl (ctrlKey) and spacebar key press
                if ((event.ctrlKey) && event.key === " " && hasDAWData) {
                    event.preventDefault()

                    // Toggle between play and pause based on current state.
                    // If a clip is currently focused, play just its (already-soloed) range.
                    if (playing) {
                        pause()
                    } else {
                        play(focusedClipRange ?? undefined)
                    }
                    uiLogger.shortcut("Ctrl+Space", "daw")
                    reporter.keyboardShortcut("Ctrl+Space")
                }
            }
            // Attach keydown event listener
            window.addEventListener("keydown", handleKeyPress)
            return () => {
                window.removeEventListener("keydown", handleKeyPress)
            }
        }, [playing, play, pause, hasDAWData]) // Effect runs when 'playing', 'play', or 'pause' changes, DawData state
    }
    // Check if DAW is null
    const hasDAWData = useSelector(daw.selectHasDAWData)
    usePlayPauseShortcut(playing, play, pause, hasDAWData)
    const el = useRef<HTMLDivElement>(null)

    useEffect(() => {
        let dawResizeAnimationFrame: number | undefined
        // Update title/icon display whenever element size changes.
        const observer = new ResizeObserver(entries => {
            dawResizeAnimationFrame = window.requestAnimationFrame(() => {
                const width = entries[0].contentRect.width
                const shortKey = "daw.shortTitle"
                const longKey = "daw.title"
                if (embedMode) {
                    setTitleKey(hideDAW ? null : shortKey)
                } else if (width > 590) {
                    setTitleKey(longKey)
                } else if (width > 405) {
                    setTitleKey(shortKey)
                } else {
                    setTitleKey(null)
                }
            })
        })
        el.current && observer.observe(el.current)

        return () => {
            if (el.current) observer.unobserve(el.current)
            // clean up an oustanding animation frame request if it exists
            if (dawResizeAnimationFrame) window.cancelAnimationFrame(dawResizeAnimationFrame)
        }
    }, [el])

    return <div ref={el} id="dawHeader" className="grow-0 bg-white dark:bg-gray-900" style={{ WebkitTransform: "translate3d(0,0,0)" }}>
        {/* TODO: don't use bootstrap classes */}
        {/* DAW Label */}
        <div id="daw-label">
            <span className="panel-label">
                {titleKey &&
                <h2 className="font-semibold font-sans text-black dark:text-white pl-2">{t(titleKey).toLocaleUpperCase()}</h2>}
            </span>
        </div>
        {embedMode && <div>
            <a target="_blank" href={shareScriptLink} rel="noreferrer"> Click here to view in EarSketch </a>
        </div>}
        {/* Transport Buttons */}
        <nav className="daw-transport-container space-x-5" aria-label={t("ariaDescriptors:daw.transportControls")}>
            {/* Beginning */}
            <span className="daw-transport-button">
                <button aria-label={t("daw.tooltip.reset")} type="submit" className="dark:text-white hover:opacity-70" data-toggle="tooltip" data-placement="bottom" title={t("daw.tooltip.reset")} onClick={reset}>
                    <span className="icon icon-first"></span>
                </button>
            </span>

            {/* Play/Pause — single button so focus is retained when toggling via keyboard */}
            {/* Prevent embedded mode race condition by waiting for embeddedScriptName to populate before showing */}
            {(!embedMode || (embedMode && embeddedScriptName)) && <span id="daw-play-button" className="daw-transport-button">
                <button
                    aria-label={playing ? t("daw.tooltip.pause") : t("daw.tooltip.play")}
                    type="button"
                    className={playing ? "dark:text-white hover:opacity-70" : ("hover:opacity-70 text-green-600" + (needCompile ? " flashButton" : ""))}
                    title={playing ? t("daw.tooltip.pause") : t("daw.tooltip.play")}
                    onClick={() => { if (playing) { pause(); addUIClick("project - pause") } else { play(); addUIClick("project - play") } }}
                >
                    <span className={playing ? "icon icon-pause2" : "icon icon-play4"}></span>
                </button>
            </span>}

            {/* Loop */}
            <span className="daw-transport-button">
                <button aria-label={t("daw.tooltip.loopProject")} role="switch" aria-checked={loop.on} type="submit" className={"dark:text-white hover:opacity-70" + (loop.on ? " btn-clear-warning" : "")} data-toggle="tooltip" data-placement="bottom" title={t("daw.tooltip.loopProject")} onClick={() => { toggleLoop(); addUIClick("loop " + (!loop.on ? "on" : "off")) }}>
                    <span className="icon icon-loop"></span>
                </button>
            </span>

            {/* Autoscroll */}
            <span className="daw-transport-button rotate-90">
                <button aria-label={t("daw.tooltip.autoScroll")} role="switch" aria-checked={autoScroll} className={"dark:text-white hover:opacity-70" + (autoScroll ? " btn-clear-warning" : "")} data-toggle="tooltip" data-placement="bottom" title={t("daw.tooltip.autoScroll")} onClick={() => dispatch(daw.setAutoScroll(!autoScroll))}>
                    <span className="icon icon-move-up"></span>
                </button>
            </span>

            {/* Metronome */}
            <span className="daw-transport-button">
                <button aria-label={t("daw.tooltip.toggleMetronome")} id="dawMetronomeButton" role="switch" aria-checked={metronome} className={"dark:text-white hover:opacity-70" + (metronome ? " btn-clear-warning" : "")} data-toggle="tooltip" title={t("daw.tooltip.toggleMetronome")} data-placement="bottom" onClick={() => { toggleMetronome(); addUIClick("metronome " + (!metronome ? "on" : "off")) }}>
                    <span className="icon icon-meter3"></span>
                </button>
            </span>

            {/* Volume Control */}
            <span className="daw-transport-button" id="volume-control">
                <span onClick={() => mute(!volumeMuted)}>
                    <button aria-label={t("daw.tooltip.toggleVolume")} id="muteButton" role="switch" aria-checked={volumeMuted} className="dark:text-white hover:opacity-70" style={{ width: "40px" }} title={t("daw.tooltip.toggleVolume")} data-toggle="tooltip" data-placement="bottom">
                        <span className={"icon icon-volume-" + (volumeMuted ? "mute" : "high")}></span>
                    </button>
                </span>
                <span className="daw-transport-button">
                    <input id="dawVolumeSlider" type="range" min={minVolume} max="0" value={volumeMuted ? minVolume : volume} onChange={e => changeVolume(+e.target.value)} title="Volume Control" aria-label="Volume Control"/>
                </span>
            </span>
        </nav>
    </div>
}

const EffectParameter = ({ firstParameter, lastParameter, allParamsBypassed, bypassed, effect, parameter, effectHeight, toggleBypass, mute, effectColor, envelope }:
{ firstParameter: boolean, lastParameter: boolean, allParamsBypassed: boolean, bypassed: boolean, effect: string, parameter: string, effectHeight: number, toggleBypass: (a: string) => void, mute: boolean, effectColor: string, envelope: types.Envelope }) => {
    const { t } = useTranslation()
    const effectSizeClassSmall = effectHeight <= 35
    const effectSizeClassExtraSmall = effectHeight <= 25

    const dawEffectCtrlClasses = classNames({
        "dawEffectCtrl bg-gray-200 sticky left-0 px-0.5 border-l-4 border-r border-gray-400 dark:border-gray-700 flex flex-col items-center justify-end": true,
        "border-b": lastParameter,
        "text-gray-400 dark:text-gray-700": bypassed,
        "text-gray-700 dark:text-gray-400": !bypassed,
        "border-t": firstParameter,
    })
    const effectLabelClasses = classNames({
        "ml-0.5 w-full justify-start": true,
        "text-xs": effectSizeClassSmall,
        "text-sm": !effectSizeClassSmall,
        "text-gray-400 dark:text-gray-700": allParamsBypassed,
        "text-gray-700 dark:text-gray-400": !allParamsBypassed,
    })
    const bypassButtonClasses = classNames({
        "w-full text-xs text-left border rounded px-1 mb-0.5": true,
        "py-0.5": !effectSizeClassSmall,
        "border-gray-300": bypassed,
        "border-gray-500": !bypassed,
    })
    const bypassIconClasses = classNames({
        "icon-switch pr-1": true,
        "text-green-800": !bypassed,
    })
    return <div id="dawTrackEffectContainer" style={{ height: effectHeight + "px" }}>
        <div className={dawEffectCtrlClasses}>
            {firstParameter && !effectSizeClassExtraSmall &&
            <div className={effectLabelClasses}>{effect}</div>}
            <button
                className={bypassButtonClasses}
                onClick={() => toggleBypass(`${effect}-${parameter}`)} disabled={mute}
                title={t("daw.bypass")}>
                <span className={bypassIconClasses}></span>
                {parameter.replace(effect + "_", "")}
            </button>
        </div>
        <Automation color={effectColor} effect={effect} parameter={parameter}
            envelope={envelope}
            bypass={bypassed} mute={mute}
            showName={effectSizeClassExtraSmall && firstParameter}/>
    </div>
}

const Track = ({ color, mute, soloMute, toggleSoloMute, bypass, toggleBypass, track }: {
    color: daw.Color, mute: boolean, soloMute: daw.SoloMute, bypass: string[],
    toggleSoloMute: (a: "solo" | "mute") => void, toggleBypass: (a: string) => void, track: types.Track
}) => {
    const playLength = useSelector(daw.selectPlayLength)
    const xScale = useSelector(daw.selectXScale)
    const trackHeight = useSelector(daw.selectTrackHeight)
    const effectHeight = useSelector(daw.selectEffectHeight)
    const showEffects = useSelector(daw.selectShowEffects)
    const trackEffects = Object.entries(track.effects)
    const effectColor = color + "55"

    const { t } = useTranslation()

    const soloButtonClasses = classNames({
        "text-xs h-min px-1.5 py-0.5 rounded-lg dark:text-white dawSoloButton": true,
        active: soloMute === "solo",
    })
    const muteButtonClasses = classNames({
        "text-xs h-min px-1.5 py-0.5 rounded-lg dark:text-white dawMuteButton": true,
        active: soloMute === "mute",
    })
    const trackClasses = classNames({
        "daw-track": true,
        mute,
    })

    return <div style={{ width: X_OFFSET + xScale(playLength) + "px" }}>
        <div className="dawTrackContainer" style={{ height: trackHeight + "px" }}>
            <div className="dawTrackCtrl flex sticky left-0 border border-l-0 border-gray-300 dark:border-gray-600 bg-gray-50">
                <h3 className="sr-only">{t("ariaDescriptors:daw.track", { label: track.label })}</h3>
                <div className="dawTrackName text-gray-700 dark:text-gray-400 prevent-selection">{track.label}</div>
                {track.buttons &&
                <div className="justify-center items-center flex space-x-3 w-4/5">
                    <button className={soloButtonClasses} onClick={() => { toggleSoloMute("solo"); addUIClick("solo: " + track.label + (soloMute === "solo" ? " off" : " on")) }} title={soloMute === "solo" ? t("daw.tooltip.unsoloTrack", { name: track.label }) : t("daw.tooltip.soloTrack", { name: track.label })} aria-label={soloMute === "solo" ? t("daw.tooltip.unsoloTrack", { name: track.label }) : t("daw.tooltip.soloTrack", { name: track.label })}>{t("daw.abbreviation.solo")}</button>
                    <button className={muteButtonClasses} onClick={() => { toggleSoloMute("mute"); addUIClick("mute: " + track.label + (soloMute === "mute" ? " off" : " on")) }} title={soloMute === "mute" ? t("daw.tooltip.unmuteTrack", { name: track.label }) : t("daw.tooltip.muteTrack", { name: track.label })} aria-label={soloMute === "mute" ? t("daw.tooltip.unmute") : t("daw.tooltip.mute")}>{t("daw.abbreviation.mute")}</button>
                </div>}
            </div>
            <div className={trackClasses}>
                {(() => {
                    // Group clips by primary source line to compute family extents, sizes,
                    // and per-clip positions (for beat pattern aria descriptions).
                    const familyRanges: Record<number, { start: number, end: number }> = {}
                    const familyCounts: Record<number, number> = {}
                    const familyHasLoopChildren: Record<number, boolean> = {}
                    for (const c of track.clips) {
                        const key = c.sourceLines[0]
                        if (key === undefined) continue
                        const cStart = c.measure
                        const cEnd = c.measure + c.end - c.start
                        familyCounts[key] = (familyCounts[key] ?? 0) + 1
                        if (c.loopChild) familyHasLoopChildren[key] = true
                        if (!familyRanges[key]) {
                            familyRanges[key] = { start: cStart, end: cEnd }
                        } else {
                            familyRanges[key].start = Math.min(familyRanges[key].start, cStart)
                            familyRanges[key].end = Math.max(familyRanges[key].end, cEnd)
                        }
                    }
                    const familyIndexCounters: Record<number, number> = {}
                    return track.clips.map((clip: types.Clip, index: number) => {
                        const key = clip.sourceLines[0]
                        familyIndexCounters[key] = (familyIndexCounters[key] ?? 0) + 1
                        return <Clip
                            key={index} color={color} clip={clip}
                            familyRange={familyRanges[key]}
                            familyIndex={familyIndexCounters[key]}
                            familySize={familyCounts[key] ?? 1}
                            familyHasLoopChildren={familyHasLoopChildren[key] ?? false}
                        />
                    })
                })()}
            </div>
        </div>
        {showEffects &&
                trackEffects.map(([effect, automations], effectsIndex) =>
                    <div key={effect} className="select-none">
                        {Object.entries(automations).map(([parameter, envelope], automationsIndex) => {
                            const firstParameter = automationsIndex === 0
                            const lastParameter = (automationsIndex === Object.entries(automations).length - 1) && (effectsIndex === trackEffects.length - 1)
                            const allParamsBypassed = Object.keys(automations).every(parameter => bypass.includes(`${effect}-${parameter}`))
                            const bypassed = bypass.includes(`${effect}-${parameter}`)
                            return <EffectParameter key={parameter} {...{ firstParameter, lastParameter, allParamsBypassed, bypassed, effect, parameter, effectHeight, toggleBypass, mute, effectColor, envelope }}/>
                        })}
                    </div>
                )}
    </div>
}

const drawWaveform = (element: HTMLElement, waveform: number[], width: number, height: number) => {
    const cvs = d3.select(element).select("canvas")
        .attr("width", width)
        .attr("height", height)
        .node() as HTMLCanvasElement

    const interval = width / waveform.length
    const zero = height / 2

    const ctx = cvs.getContext("2d")!
    ctx.strokeStyle = "#427EB0"
    ctx.fillStyle = "#181818"
    ctx.lineWidth = interval > 1 ? interval * 0.9 : interval // give some space between bins
    ctx.beginPath()
    for (let i = 0; i < waveform.length; i++) {
        const pos = i * interval + 0.5 // pixel offset needed to avoid canvas blurriness
        // TODO: include this scaling in the preprocessing if possible
        const magScaled = waveform[i] * height / 2
        ctx.moveTo(pos, zero + magScaled)
        ctx.lineTo(pos, zero - magScaled)
    }
    ctx.stroke()
    ctx.closePath()
}

// Clips narrower than this get no waveform canvas: the waveform (30 bins per measure) can't be seen, and every
// canvas costs paint time and a GPU context. With tens of thousands of canvases, Chrome keeps evicting and
// restoring their contexts, which keeps the page busy even when idle.
const MIN_WAVEFORM_WIDTH = 8

const Clip = ({ color, clip, familyRange, familyIndex, familySize, familyHasLoopChildren }: { color: daw.Color, clip: types.Clip, familyRange?: { start: number, end: number }, familyIndex: number, familySize: number, familyHasLoopChildren: boolean }) => {
    const xScale = useSelector(daw.selectXScale)
    const trackHeight = useSelector(daw.selectTrackHeight)
    const scriptMatchesDAW = useSelector(selectScriptMatchesDAW)
    const editorCursorLine = useSelector(selectEditorCursorLine)
    const tracks = useSelector(daw.selectTracks)
    const soloMute = useSelector(daw.selectSoloMute)
    const metronome = useSelector(daw.selectMetronome)
    const { t } = useTranslation()
    // Minimum width prevents clips from vanishing on zoom out.d
    const width = Math.max(xScale(clip.end - clip.start + 1), 2)
    const offset = xScale(clip.measure)
    const element = useRef<HTMLButtonElement>(null)
    const focusedFromCtrlI = useRef(false)
    const sourceLines = clip.sourceLines
    const primaryLine = sourceLines[0]
    const sourceHighlight = scriptMatchesDAW && editorCursorLine != null && sourceLines.includes(editorCursorLine)
    const playStart = familyRange?.start ?? clip.measure
    const playEnd = familyRange?.end ?? (clip.measure + clip.end - clip.start)

    // Classify clip type for aria-label.
    const singleClipEnd = clip.measure + clip.end - clip.start
    const actuallyLoops = clip.loop && playEnd > singleClipEnd + 0.01
    // makeBeat: loop=false. makeBeatSlice: loop=true but no loopChildren (unlike fitMedia expansion).
    const isBeatPattern = !clip.loop || (!familyHasLoopChildren && familySize > 1)
    const clipLengthMeasures = clip.end - clip.start
    // Family-range clip type (used for Ctrl+I announcement).
    // isBeatPattern checked first: makeBeatSlice has loop=true but is still a beat pattern.
    let clipType: string
    if (isBeatPattern) {
        clipType = t("ariaDescriptors:daw.clipBeatPattern", { index: familyIndex, count: familySize })
    } else if (actuallyLoops) {
        clipType = t("ariaDescriptors:daw.clipLooping", { end: playEnd.toFixed(2) })
    } else {
        clipType = t("ariaDescriptors:daw.clipLength", { count: clipLengthMeasures })
    }
    // For Tab navigation, start/end already convey the range, so only call out beat patterns.
    const clipTypeForTab = isBeatPattern
        ? t("ariaDescriptors:daw.clipBeatPattern", { index: familyIndex, count: familySize })
        : t("ariaDescriptors:daw.clip")
    const sourceLineDesc = t("ariaDescriptors:daw.clipSourceLine", { line: primaryLine })
    // Tab reads aria-label (individual clip range); Ctrl+I reads data-family-aria (full family range).
    const clipAriaLabel = t("ariaDescriptors:daw.clipDescriptionTab", { track: clip.track, start: clip.measure.toFixed(2), end: singleClipEnd.toFixed(2), type: clipTypeForTab, filekey: clip.filekey })
    const familyAriaLabel = t("ariaDescriptors:daw.clipDescription", { track: clip.track, start: playStart.toFixed(2), end: playEnd.toFixed(2), type: clipType, filekey: clip.filekey, callStack: sourceLineDesc })

    const showWaveform = width >= MIN_WAVEFORM_WIDTH

    useEffect(() => {
        if (showWaveform && element.current && WaveformCache.checkIfExists(clip)) {
            const waveform = WaveformCache.get(clip)
            drawWaveform(element.current, waveform, width, trackHeight)
        }
    }, [clip, xScale, trackHeight, showWaveform])

    return <button
        ref={element}
        className={`dawAudioClipContainer${clip.loopChild ? " loop" : ""} border${sourceHighlight ? " source-highlight" : ""}`}
        data-source-line={primaryLine}
        data-source-lines={sourceLines.join(",")}
        data-track={clip.track}
        data-family-aria={familyAriaLabel}
        style={{ background: color, width: width + "px", left: offset + "px", borderColor: `rgb(from ${color} calc(r - 70) calc(g - 70) calc(b - 70))` }}
        onMouseEnter={() => {
            scriptMatchesDAW && setDAWHoverLine(color, sourceLines)
        }} onMouseLeave={clearDAWHoverLine}
        onMouseDown={(e: React.MouseEvent) => {
            // A plain click should do nothing at all; only Option/Alt+click focuses the clip
            // (for solo-isolation and Ctrl+Space preview scoping), same as Tab and Ctrl+I.
            if (!e.altKey) e.preventDefault()
        }}
        onFocus={() => {
            // Jumping here from the editor (Ctrl+I) isolates this clip's track (or, if this
            // call site generated clips on several tracks, all of those tracks) so the
            // listener can hear and see just what they jumped to.
            if (savedSoloMute === null) savedSoloMute = soloMute
            focusedFromCtrlI.current = daw.takePendingJumpToDAW()
            const tracksToIsolate = daw.takePendingTrackIsolation()
            const isolated: Record<number, daw.SoloMute> = {}
            for (const t of tracksToIsolate ?? [clip.track]) isolated[t] = "solo"
            store.dispatch(daw.setSoloMute(isolated))
            player.setMutedTracks(daw.getMuted(tracks, isolated, metronome))
            // Remember this clip's range so Ctrl+Space plays just this clip (or, if this focus
            // came from a Ctrl+I jump, the full family range) instead of the whole arrangement.
            focusedClipRange = {
                start: focusedFromCtrlI.current ? playStart : clip.measure,
                end: focusedFromCtrlI.current ? playEnd : singleClipEnd,
            }
        }}
        onBlur={() => {
            // Leaving the clip (Tab to another element, click elsewhere, Ctrl+I back to the
            // editor) restores normal solo/mute so nothing stays isolated unattended. Only stop
            // playback if this clip's own preview is what's playing — leave unrelated
            // whole-arrangement playback alone.
            focusedClipRange = null
            if (player.isPreviewing()) {
                player.pause()
                store.dispatch(daw.setPlaying(false))
                player.clearPreview()
            }
            const restored = savedSoloMute ?? soloMute
            store.dispatch(daw.setSoloMute(restored))
            player.setMutedTracks(daw.getMuted(tracks, restored, metronome))
            savedSoloMute = null
        }}
        title={scriptMatchesDAW ? formatSourceLines(sourceLines) : t("daw.needsSync")}
        aria-label={clipAriaLabel}
        onKeyDown={(e: React.KeyboardEvent) => onCtrlI(e, () => {
            // The subsequent onBlur (triggered by jumpToLine shifting focus to the editor)
            // restores normal playback and visuals.
            jumpToLine(primaryLine)
            uiLogger.shortcut("Ctrl+I", "daw-clip")
            reporter.keyboardShortcut("Ctrl+I")
        })}
    >
        <div className="clipWrapper">
            <div style={{ width: width + "px" }} className="clipName prevent-selection">{clip.filekey}</div>
            {showWaveform && <canvas></canvas>}
        </div>
    </button>
}

const Automation = ({ effect, parameter, color, envelope, bypass, mute, showName }: {
    effect: string, parameter: string, color: daw.Color, envelope: types.Envelope, bypass: boolean, mute: boolean, showName: boolean
}) => {
    const playLength = useSelector(daw.selectPlayLength)
    const xScale = useSelector(daw.selectXScale)
    const effectHeight = useSelector(daw.selectEffectHeight)
    const scriptMatchesDAW = useSelector(selectScriptMatchesDAW)
    // const editorCursorLine = useSelector(selectEditorCursorLine)
    const { t } = useTranslation()
    const element = useRef<HTMLDivElement>(null)
    const [focusedPoint, setFocusedPoint] = useState<number | null>(null)

    const info = EFFECT_MAP[effect].PARAMETERS[parameter]

    const x = d3.scaleLinear()
        .domain([1, playLength + 1])
        .range([0, xScale(playLength + 1)])
    const y = d3.scaleLinear()
        .domain([info.min, info.max])
        .range([effectHeight - 5, 5])

    // helper function to build a d3 plot of the effect
    const drawEffectWaveform = () => {
        const points = getLinearPoints(envelope)
        // draw a line to the end
        points.push({ measure: playLength + 1, value: points[points.length - 1].value })
        // map (x,y) pairs into a line
        const line = d3.line().x((d: typeof points[0]) => x(d.measure)).y((d: typeof points[0]) => y(d.value))
        return line(points)
    }

    useEffect(() => {
        // update SVG waveform
        d3.select(element.current)
            .select("svg.effectSvg")
            .select("path")
            .attr("d", drawEffectWaveform())
    })

    return <div ref={element} className={"dawTrackEffect" + (bypass || mute ? " bypassed" : "")} style={{ background: color, width: xScale(playLength) + "px" }}>
        {effect !== "TEMPO" && showName && <div className="clipName">{effect}</div>}
        <svg className="effectSvg">
            <path></path>
            {envelope.map((point, i) => {
                const pointLines = point.sourceLines
                // const sourceHighlight = scriptMatchesDAW && editorCursorLine != null && pointLines.includes(editorCursorLine)
                return <React.Fragment key={i}>
                    <circle cx={x(point.measure)} cy={y(point.value)} r={focusedPoint === i ? 5 : 2} fill="steelblue" />
                    <circle
                        cx={x(point.measure)} cy={y(point.value)} r={8} pointerEvents="all"
                        tabIndex={0}
                        aria-label={t("ariaDescriptors:daw.automationPoint", { effect, parameter, measure: point.measure.toFixed(2), value: point.value < 0 ? `negative ${Math.abs(point.value)}` : point.value, line: pointLines[0] })}
                        data-source-line={pointLines[0]}
                        data-source-lines={pointLines.join(",")}
                        onMouseEnter={() => { setFocusedPoint(i); scriptMatchesDAW && setDAWHoverLine(color, pointLines) }}
                        onMouseLeave={() => { setFocusedPoint(null); clearDAWHoverLine() }}
                        onFocus={() => { setFocusedPoint(i); scriptMatchesDAW && setDAWHoverLine(color, pointLines) }}
                        onBlur={() => { setFocusedPoint(null); clearDAWHoverLine() }}
                        onKeyDown={(e: React.KeyboardEvent) => onCtrlI(e, () => {
                            jumpToLine(pointLines[0])
                            uiLogger.shortcut("Ctrl+I", "daw-automation")
                            reporter.keyboardShortcut("Ctrl+I")
                        })}
                    >
                        {/* eslint-disable-next-line react/jsx-indent */}
                        <title>({point.measure}, {point.value})&#010;{scriptMatchesDAW ? formatSourceLines(pointLines) : t("daw.needsSync")}</title>
                    </circle>
                    {/* TODO: re-enable once accessible styling is decided */}
                    {/* {sourceHighlight && <circle cx={x(point.measure)} cy={y(point.value)} r={7} fill="none" stroke="rgb(255, 153, 0)" strokeWidth={3} pointerEvents="none" />} */}
                </React.Fragment>
            })}
        </svg>
    </div>
}

const MixTrack = ({ color, bypass, toggleBypass, track }: {
    color: daw.Color, bypass: string[], toggleBypass: (a: string) => void, track: types.Track
}) => {
    const playLength = useSelector(daw.selectPlayLength)
    const xScale = useSelector(daw.selectXScale)
    const trackHeight = useSelector(daw.selectTrackHeight)
    const mixTrackHeight = useSelector(daw.selectMixTrackHeight)
    const showEffects = useSelector(daw.selectShowEffects)
    const trackWidth = useSelector(daw.selectTrackWidth)
    const effectSizeClassSmall = trackHeight <= 35
    const effectSizeClassExtraSmall = trackHeight <= 25
    const { t } = useTranslation()

    const hideMixTrackLabel = trackWidth < 950

    return <div style={{ width: X_OFFSET + xScale(playLength) + "px" }}>
        <h3 className="sr-only">{track.label}</h3>
        <div className="dawTrackContainer" style={{ height: mixTrackHeight + "px" }}>
            <div className="dawTrackCtrl sticky left-0 bg-gray-50 border-gray-300 border-b">
                <div className="mixTrackFiller text-gray-700 dark:text-gray-400">{track.label}</div>
            </div>
            <div className="daw-track">
                <div className="mixTrackFiller" style={{ background: color }}>{!hideMixTrackLabel && <span>{t("daw.mixTrack").toLocaleUpperCase()}</span>}</div>
            </div>
        </div>
        {showEffects &&
        Object.entries(track.effects).map(([effect, automations]) =>
            Object.entries(automations).map(([parameter, envelope]) => {
                const effectParamIsBypassed = bypass.includes(`${effect}-${parameter}`)
                const dawEffectCtrlClasses = classNames({
                    "dawEffectCtrl bg-gray-200 sticky left-0 px-0.5 flex flex-col items-center justify-center border-gray-400 border-b border-r": true,
                    "text-gray-400 dark:text-gray-700": effectParamIsBypassed,
                    "text-gray-700 dark:text-gray-400": !effectParamIsBypassed,
                    "text-sm": effectSizeClassSmall,
                    "text-base": !effectSizeClassSmall,
                })
                const bypassButtonClasses = classNames({
                    "w-full text-xs text-left border rounded px-1": true,
                    "border-gray-300": effectParamIsBypassed,
                    "border-gray-500": !effectParamIsBypassed,
                })
                const bypassIconClasses = classNames({
                    "icon-switch pr-1": true,
                    "text-green-800": !effectParamIsBypassed,
                })
                if (effect === "TEMPO" && new TempoMap(envelope).points.length === 1) {
                    // Constant tempo: don't show the tempo curve.
                    return null
                }
                return <div key={`${effect}-${parameter}`} id="dawTrackEffectContainer" style={{ height: trackHeight + "px" }}>
                    <div className={dawEffectCtrlClasses}>
                        {effect === "TEMPO"
                            ? <div>TEMPO</div>
                            : null}
                        {effect !== "TEMPO" && !effectSizeClassExtraSmall &&
                            <div>{effect}</div>}
                        {effect !== "TEMPO" &&
                            <button
                                className={bypassButtonClasses}
                                onClick={() => toggleBypass(`${effect}-${parameter}`)}
                                title={t("daw.bypass")}>
                                <span className={bypassIconClasses}></span>
                                {parameter.replace(effect + "_", "")}
                            </button>}
                    </div>
                    <Automation color={color} effect={effect} parameter={parameter} envelope={envelope} bypass={bypass.includes(`${effect}-${parameter}`)} mute={false} showName={effectSizeClassExtraSmall} />
                </div>
            }))}
    </div>
}

const Cursor = ({ position }: { position: number }) => {
    const pendingPosition = useSelector(daw.selectPendingPosition)
    return pendingPosition === null ? <div className="daw-cursor pointer-events-none" style={{ left: position + "px" }}></div> : null
}

// The playhead positions its own element from the play position store, so moving it re-renders nothing.
const Playhead = () => {
    const xScale = useSelector(daw.selectXScale)
    const element = useRef<HTMLDivElement>(null)
    // Layout effect: placed before the first paint and after zooming, without a frame at the old position.
    useLayoutEffect(() => {
        const place = (position: number) => {
            if (element.current) element.current.style.left = xScale(position) + "px"
        }
        place(playPosition.get())
        return playPosition.subscribe(place)
    }, [xScale])
    return <div ref={element} className="daw-marker pointer-events-none"></div>
}

const SchedPlayhead = () => {
    const pendingPosition = useSelector(daw.selectPendingPosition)
    const xScale = useSelector(daw.selectXScale)
    return pendingPosition === null ? null : <div className="daw-sched-marker" style={{ left: xScale(pendingPosition) }}></div>
}

const Measureline = ({ setCursorPosition }: { setCursorPosition: (pos: number) => void }) => {
    const dispatch = useDispatch()
    const xScale = useSelector(daw.selectXScale)
    const intervals = useSelector(daw.selectMeasurelineZoomIntervals)
    const playLength = useSelector(daw.selectPlayLength)
    const playing = useSelector(daw.selectPlaying)
    const element = useRef<HTMLDivElement>(null)
    const [focusedMeasure, setFocusedMeasure] = useState(1)
    const { t } = useTranslation()

    const moveTo = (measure: number) => {
        setFocusedMeasure(measure)
        setCursorPosition(xScale(measure))
    }

    const handleSliderKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === "ArrowRight") {
            e.preventDefault()
            moveTo(Math.min(focusedMeasure + 1, playLength))
            uiLogger.shortcut("ArrowRight", "daw-measureline")
            reporter.keyboardShortcut("daw-measureline: ArrowRight")
        } else if (e.key === "ArrowLeft") {
            e.preventDefault()
            moveTo(Math.max(focusedMeasure - 1, 1))
            uiLogger.shortcut("ArrowLeft", "daw-measureline")
            reporter.keyboardShortcut("daw-measureline: ArrowLeft")
        } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            player.setPosition(focusedMeasure)
            playPosition.set(focusedMeasure)
            dispatch(daw.setPendingPosition(playing ? focusedMeasure : null))
            uiLogger.shortcut(e.key, "daw-measureline")
            reporter.keyboardShortcut(`daw-measureline: ${e.key}`)
        }
    }

    useEffect(() => {
        let n = 1

        // create d3 axis
        const measureline = d3.axisBottom(xScale) // scale ticks according to zoom
            .tickValues(d3.range(1, playLength + 1, intervals.tickInterval))
            .tickSize(15)
            .tickFormat((d: any) => {
                // choose the next tick based on interval
                if (n === 1) {
                    n = intervals.labelInterval + d
                    return d
                } else {
                    if (d === n) {
                        n = intervals.labelInterval + n
                        return d
                    }
                }
                return ""
            })

        // append axis to timeline dom element
        d3.select(element.current).select("svg.axis g")
            .call(measureline)
            .selectAll("text")
            // move the first text element to fit inside the view
            .style("text-anchor", "start")
            .attr("y", 2)
            .attr("x", 3)

        d3.select(element.current).selectAll("svg .tick")
            .selectAll("line, text")
            .attr("class", "stroke-gray-900 dark:stroke-white")

        if (intervals.tickDivision > 1) {
            let n = 1
            d3.select(element.current).selectAll("svg .tick")
                .filter((d: any) => {
                    if (n === 1) {
                        n = intervals.tickDivision + d
                        return false
                    } else {
                        if (d === n) {
                            n = intervals.tickDivision + n
                            return false
                        }
                    }
                    return true
                })
                .select("line")
                .attr("y1", 8)
                .attr("y2", 15)
        } else {
            d3.select(element.current).selectAll("svg .tick")
                .filter((d: number) => d % 1 !== 0)
                .select("line")
                .attr("y1", 8)
                .attr("y2", 15)

            d3.select(element.current).selectAll("svg .tick")
                .filter((d: number) => d % 1 === 0)
                .select("line")
                .attr("y1", 0)
                .attr("y2", 15)
        }
    })

    return <>
        <h2 id="daw-measureline-heading" className="sr-only">{t("ariaDescriptors:daw.timeline")}</h2>
        <div
            ref={element}
            id="daw-measureline"
            role="slider"
            aria-labelledby="daw-measureline-heading"
            aria-label={t("ariaDescriptors:daw.measurelineLabel")}
            aria-valuenow={focusedMeasure}
            aria-valuemin={1}
            aria-valuemax={playLength}
            aria-valuetext={t("ariaDescriptors:daw.measureValueText", { measure: focusedMeasure, total: playLength })}
            tabIndex={0}
            className="relative w-full"
            style={{ top: "-1px", minWidth: X_OFFSET + xScale(playLength + 1) + "px" }}
            onKeyDown={handleSliderKeyDown}
        >
            <svg className="axis">
                <g></g>
            </svg>
        </div>
    </>
}

const Timeline = () => {
    const tempoMap = useSelector(daw.selectTempoMap)
    const xScale = useSelector(daw.selectXScale)
    const playLength = useSelector(daw.selectPlayLength)
    const songDuration = useSelector(daw.selectSongDuration)
    const intervals = useSelector(daw.selectTimelineZoomIntervals)
    const element = useRef<HTMLDivElement>(null)

    const ticks: number[] = d3.range(0, songDuration + 1, intervals.tickInterval)

    return <div ref={element} id="daw-timeline" className="relative w-full" style={{ minWidth: X_OFFSET + xScale(playLength + 1) + "px" }} tabIndex={-1}>
        <svg className="axis stroke-gray-900 dark:stroke-white">
            <g>
                {ticks.map(t => {
                    const measure = tempoMap.timeToMeasure(t)
                    return <g key={t} className="tick" transform={`translate(${xScale(measure)},0)`}>
                        <line y2={t % intervals.labelInterval === 0 ? 6 : 2} x2={0} />
                        {t % intervals.labelInterval === 0 &&
                        <text dy=".71em" y={6} x={2}>
                            {d3.timeFormat("%M:%S")(new Date(1970, 0, 1, 0, 0, t))}
                        </text>}
                    </g>
                })}
            </g>
        </svg>
    </div>
}

const rms = (array: Float32Array) => {
    return Math.sqrt(array.map(v => v ** 2).reduce((a, b) => a + b) / array.length)
}

const prepareWaveforms = (tracks: types.Track[], tempoMap: TempoMap) => {
    esconsole("preparing a waveform to draw", "daw")

    // ignore the mix track (0)
    for (let i = 1; i < tracks.length; i++) {
        tracks[i].clips.forEach(clip => {
            if (!WaveformCache.checkIfExists(clip)) {
                // Use pre-timestretching audio, since measures pass linearly in the DAW.
                const waveform = clip.sourceAudio.getChannelData(0)

                // Start/end locations within the clip's audio buffer, in samples.
                const tempo = clip.tempo ?? tempoMap.points[0].tempo
                const sfStart = ESUtils.measureToTime(clip.start, tempo) * clip.sourceAudio.sampleRate
                const sfEnd = ESUtils.measureToTime(clip.end, tempo) * clip.sourceAudio.sampleRate

                // suppress error when clips are overlapped
                if (sfEnd <= sfStart) {
                    return null
                }

                // extract waveform portion actually used
                const subFrames = waveform.subarray(sfStart, sfEnd)

                const out = []
                const N = 30 // resolution; total samples to draw per measure

                // downsample to N values using block-wise RMS
                const outNumSamps = (clip.end - clip.start) * N
                for (let i = 0; i < outNumSamps; i++) {
                    const blStart = i / outNumSamps * subFrames.length
                    const blEnd = (i + 1) / outNumSamps * subFrames.length
                    out[i] = rms(subFrames.subarray(blStart, blEnd))
                }

                // check: makebeat need special loop treatment or not???
                WaveformCache.add(clip, out)
            }
        })
    }
}

let lastTab: string | null = null

// The play position, in measures. Not React state: during playback it changes every 60 ms, and as state on the root
// DAW it re-rendered the whole tree (every track and clip) each time. Readers call get() when they need it (click
// handlers); the playhead subscribes and moves its own element.
const playPosition = (() => {
    let position = 1
    const listeners = new Set<(position: number) => void>()
    return {
        get: () => position,
        set(value: number) {
            position = value
            for (const listener of listeners) listener(value)
        },
        subscribe(listener: (position: number) => void) {
            listeners.add(listener)
            return () => { listeners.delete(listener) }
        },
    }
})()

// Solo/mute state saved when Ctrl+I focus-isolates a clip's track, so it can be restored
// when jumping back to the editor. null means no isolation is currently active.
let savedSoloMute: Record<number, daw.SoloMute> | null = null

// Start/end measures of the currently focused clip (Tab or Ctrl+I), so Ctrl+Space can play
// just that clip's range instead of the whole arrangement. null means no clip is focused.
let focusedClipRange: { start: number, end: number } | null = null

// Scroll the DAW so that `element` is within the visible area of the track timeline.
// Updates ghost bars (#daw-x-scroll, #daw-y-scroll) as the primary mechanism — the useEffect
// reads them after every render to keep the container in sync. Also sets the container directly
// as a timing guard for browsers that fire scroll events asynchronously (e.g. Safari).
export function scrollDAWToElement(element: HTMLElement) {
    const container = window.document.getElementById("daw-container") as HTMLDivElement | null
    const xScroll = window.document.getElementById("daw-x-scroll") as HTMLDivElement | null
    const yScroll = window.document.getElementById("daw-y-scroll") as HTMLDivElement | null
    if (!container) return

    // Horizontal: element.offsetLeft is relative to .daw-track (position: relative), which
    // itself starts at X_OFFSET inside the scrollable content. So the clip's position within
    // the visible timeline region is just element.offsetLeft (no X_OFFSET subtraction needed).
    if (xScroll) {
        const clipLeft = element.offsetLeft
        const clipRight = clipLeft + element.offsetWidth
        const viewLeft = container.scrollLeft
        const viewRight = viewLeft + container.clientWidth - X_OFFSET
        let newScrollLeft: number | null = null
        if (clipLeft < viewLeft) {
            newScrollLeft = Math.max(0, clipLeft)
        } else if (clipRight > viewRight) {
            newScrollLeft = clipRight - (container.clientWidth - X_OFFSET)
        }
        if (newScrollLeft !== null) {
            container.scrollLeft = newScrollLeft
            const frac = newScrollLeft / (container.scrollWidth - container.clientWidth)
            xScroll.scrollLeft = frac * (xScroll.scrollWidth - xScroll.clientWidth)
        }
    }

    // Vertical: use getBoundingClientRect to get viewport-relative positions so we don't need
    // to know the clip's exact offsetTop chain. Account for the sticky Timeline+Measureline header.
    if (yScroll) {
        const elRect = element.getBoundingClientRect()
        const cRect = container.getBoundingClientRect()
        const stickyHeader = container.querySelector(".sticky") as HTMLElement | null
        const stickyHeight = stickyHeader?.offsetHeight ?? 0
        let newScrollTop: number | null = null
        if (elRect.top < cRect.top + stickyHeight) {
            newScrollTop = Math.max(0, container.scrollTop + elRect.top - cRect.top - stickyHeight)
        } else if (elRect.bottom > cRect.bottom) {
            newScrollTop = container.scrollTop + elRect.bottom - cRect.bottom
        }
        if (newScrollTop !== null) {
            container.scrollTop = newScrollTop
            const frac = newScrollTop / (container.scrollHeight - container.clientHeight)
            yScroll.scrollTop = frac * (yScroll.scrollHeight - yScroll.clientHeight)
        }
    }
}

export function setDAWData(result: types.DAWData) {
    const { dispatch, getState } = store
    let state = getState()

    const tempoMap = new TempoMap(result)
    WaveformCache.clear()
    prepareWaveforms(result.tracks, tempoMap)
    dispatch(daw.setTempoMap(tempoMap))

    const playLength = result.length + 1
    dispatch(daw.setPlayLength(playLength))

    const tracks: types.Track[] = []
    result.tracks.forEach((track, index) => {
        // create a (shallow) copy of the track so that we can
        // add stuff to it without affecting the reference which
        // we want to preserve (e.g., for the autograder)
        track = Object.assign({}, track)
        tracks.push(track)

        // Copy clips, too... because somehow dispatch(daw.setTracks(tracks)) is doing a deep freeze, preventing clip.source from being set by player.
        track.clips = track.clips.map(c => Object.assign({}, c))

        track.visible = true
        track.label = index
        track.buttons = true // show solo/mute buttons
    })

    const mix = tracks[0]

    if (mix !== undefined) {
        mix.visible = Object.keys(mix.effects).length > 1 || tempoMap.points.length > 1
        // change mute to metronome state
        mix.mute = !state.daw.metronome
        // the mix track is special
        mix.label = i18n.t("daw.mix").toLocaleUpperCase()
        mix.buttons = false
    }

    if (lastTab !== state.tabs.activeTabID) {
        // User switched tabs since the last run.
        dispatch(daw.setMetronome(false))
        dispatch(daw.setShowEffects(true))
        dispatch(daw.setPlaying(false))
        playPosition.set(1)
        dispatch(daw.shuffleTrackColors())
        dispatch(daw.setSoloMute({}))
        dispatch(daw.setBypass({}))
        // Set zoom based on play length.
        // (The `max()` puts a cap on zoom when dealing with a small number of measures.)
        const trackWidth = 64000 / Math.max(playLength, 8)
        dispatch(daw.setTrackWidth(trackWidth))
        dispatch(daw.setTrackHeight(45))
        lastTab = state.tabs.activeTabID
        // Get updated state after dispatches:
        state = getState()
    }

    // Without copying clips above, this dispatch freezes all of the clips, which breaks player.
    dispatch(daw.setTracks(tracks))

    player.setDAWData(result, daw.getMuted(tracks, state.daw.soloMute, state.daw.metronome), daw.selectBypass(state))

    // sanity checks
    const newLoop = Object.assign({}, state.daw.loop)
    if (state.daw.loop.start > playLength) {
        newLoop.start = 1
    }
    if (state.daw.loop.end > playLength) {
        newLoop.end = playLength
    }
    dispatch(daw.setLoop(newLoop))
}

export const DAW = () => {
    const dispatch = useDispatch()
    const xScale = useSelector(daw.selectXScale)
    const trackColors = useSelector(daw.selectTrackColors)
    const playLength = useSelector(daw.selectPlayLength)
    const [cursorPosition, setCursorPosition] = useState(0)
    const tracks = useSelector(daw.selectTracks)
    const showEffects = useSelector(daw.selectShowEffects)
    const hasEffects = tracks.some(track => Object.keys(track.effects).length > 0)
    const metronome = useSelector(daw.selectMetronome)
    const bypass = useSelector(daw.selectBypass)
    const soloMute = useSelector(daw.selectSoloMute)
    const muted = useSelector(daw.selectMuted)
    const playing = useSelector(daw.selectPlaying)

    const embeddedScriptName = useSelector(appState.selectEmbeddedScriptName)
    const embeddedScriptUsername = useSelector(appState.selectEmbeddedScriptUsername)
    const hideDAW = useSelector(appState.selectHideDAW)
    const hideEditor = useSelector(appState.selectHideEditor)

    const trackWidth = useSelector(daw.selectTrackWidth)
    const trackHeight = useSelector(daw.selectTrackHeight)
    const totalTrackHeight = useSelector(daw.selectTotalTrackHeight)

    const { t } = useTranslation()

    const zoomX = (steps: number) => {
        dispatch(daw.setTrackWidth(Math.min(Math.max(650, trackWidth + steps * 100), 50000)))
    }
    const zoomY = (steps: number) => {
        dispatch(daw.setTrackHeight(Math.min(Math.max(25, trackHeight + steps * 10), 125)))
    }

    const el = useRef<HTMLDivElement>(null)

    const toggleBypass = (trackIndex: number, effectKey: string) => {
        let effects = bypass[trackIndex] ?? []
        if (effects.includes(effectKey)) {
            effects = effects.filter(k => k !== effectKey)
        } else {
            effects = [effectKey, ...effects]
        }
        const updated = { ...bypass, [trackIndex]: effects }
        dispatch(daw.setBypass(updated))
        player.setBypassedEffects(updated)
    }

    const toggleSoloMute = (trackIndex: number, kind: daw.SoloMute) => {
        const updated = { ...soloMute, [trackIndex]: soloMute[trackIndex] === kind ? undefined : kind }
        dispatch(daw.setSoloMute(updated))
        player.setMutedTracks(daw.getMuted(tracks, updated, metronome))
    }

    const [dragStart, setDragStart] = useState<number | null>(null)

    const _loop = useSelector(daw.selectLoop)
    // We have local loop state which is modified while the user sets the loop selection.
    const [loop, setLoop] = useState(_loop)
    // It is synchronized with the loop state in the Redux store when the latter is updated (e.g. on mouse up):
    useEffect(() => setLoop(_loop), [_loop])

    const onMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
        // calculate x position of the bar from mouse position
        let x = event.clientX - (event.currentTarget.firstChild as Element).getBoundingClientRect().left
        if (event.currentTarget.className !== "daw-track") {
            x -= X_OFFSET
        }
        // allow clicking the track controls without affecting dragging
        if (x < (el.current?.scrollLeft ?? 0)) {
            return
        }
        // round to nearest measure
        const measure = Math.round(xScale.invert(x))

        // Do not drag if beyond playLength
        if (measure > playLength) {
            setDragStart(null)
        } else {
            setDragStart(measure)
            // keep track of what state to revert to if looping is canceled
            setLoop({ ...loop, reset: loop.on, start: measure, end: measure })
        }
    }

    const onMouseUp = (event: React.MouseEvent<HTMLDivElement>) => {
        if (dragStart === null) {
            return
        }

        // calculate x position of the bar from mouse position
        let x = event.clientX - (event.currentTarget.firstChild as Element).getBoundingClientRect().left
        if (event.currentTarget.className !== "daw-track") {
            x -= X_OFFSET
        }
        // round to nearest measure
        const measure = Math.min(Math.round(xScale.invert(x)), playLength)

        setDragStart(null)

        let newLoop
        if (loop.start === loop.end) {
            // turn looping off if the loop range is 0 (i.e., no drag)
            newLoop = { ...loop, selection: false, on: loop.reset }
        } else {
            newLoop = { ...loop, selection: true, on: true }
            // NOTE: In the Angular implementation, dawController implicitly relied on player sharing a reference to the mutable `loop` object.
            // Hence, there was only one call to player.setLoop(), which occurred here.
        }

        player.setLoop(newLoop)
        dispatch(daw.setLoop(newLoop))

        if (newLoop.selection) {
            const position = playPosition.get()
            if (!playing || !(position >= loop.start && position <= loop.end)) {
                playPosition.set(loop.start)
                dispatch(daw.setPendingPosition(playing ? loop.start : null))
            }
        } else {
            playPosition.set(measure)
            dispatch(daw.setPendingPosition(playing ? measure : null))
            player.setPosition(measure)
        }
    }

    const onMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
        // calculate x position of the bar from mouse position
        let x = event.clientX - (event.currentTarget.firstChild as Element).getBoundingClientRect().left
        if (event.currentTarget.className !== "daw-track") {
            x -= X_OFFSET
        }
        // round to nearest measure
        const measure = Math.round(xScale.invert(x))

        if (measure <= playLength && measure > 0) {
            setCursorPosition(xScale(measure))
        }

        // Prevent dragging beyond playLength
        if (dragStart === null || measure > playLength) {
            return
        }

        if (measure > dragStart) {
            setLoop({ ...loop, selection: true, start: dragStart, end: measure })
        } else if (measure < dragStart) {
            setLoop({ ...loop, selection: true, start: measure, end: dragStart })
        } else {
            setLoop({ ...loop, selection: false, start: measure, end: measure })
        }
    }

    const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "+" || event.key === "=") {
            zoomX(1)
            uiLogger.shortcut(event.key, "daw")
            reporter.keyboardShortcut(`daw: ${event.key}`)
        } else if (event.key === "-") {
            zoomX(-1)
            uiLogger.shortcut("-", "daw")
            reporter.keyboardShortcut("daw: -")
        }
    }

    const onWheel = (event: WheelEvent) => {
        if ((event.ctrlKey || event.metaKey)) {
            event.preventDefault()
            if (event.shiftKey) {
                // The `|| event.deltaX` is here to compensate for macOS behavior:
                // When the shift key is pressed, and the user is using an external mouse, but *not* an Apple™ Magic Mouse™,
                // and it's a blue moon, but the stars are *not* aligned, macOS remaps vertical scroll into horizontal scroll.
                zoomY(-Math.sign(event.deltaY || event.deltaX))
            } else {
                zoomX(-Math.sign(event.deltaY) * 5)
            }
        } else if (yScrollEl.current) {
            // Would prefer to forward the wheel event to the correct element, by experiments with this (dispatchEvent) proved fruitless.
            // (The element received the event but did not scroll.)
            yScrollEl.current.scrollBy({ top: Math.sign(event.deltaY) * 100, behavior: "smooth" })
        }
    }

    // This is regrettably necessary for reasons describe here: https://github.com/facebook/react/issues/14856
    useEffect(() => {
        if (!el.current) return
        el.current.addEventListener("wheel", onWheel)
        return () => { if (el.current) el.current.removeEventListener("wheel", onWheel) }
    }, [onWheel])

    // Keep triggering an action while the mouse button is held.
    const repeatClick = (action: () => void, interval = 125) => {
        const timer = useRef(0)
        const up = (event: MouseEvent) => {
            if (event.button !== 0) return
            window.clearInterval(timer.current)
            document.removeEventListener("mouseup", up)
        }
        const down = (event: React.MouseEvent<HTMLButtonElement>) => {
            // Only respond to left-click. (Right-click does weird things in some browsers, maybe because of the context menu.)
            if (event.button !== 0) return
            timer.current = window.setInterval(action, interval)
            action()
            // NOTE: We bind this to the document (instead of the same element `down` gets bound to)
            //   in case the user releases the mouse somewhere else.
            document.addEventListener("mouseup", up)
        }
        return down
    }

    // A bit hacky; this allows the interval to continue working after a re-render.
    const zoomXRef = useRef(zoomX); const zoomYRef = useRef(zoomY)
    // Update on re-render:
    zoomXRef.current = zoomX
    zoomYRef.current = zoomY

    const zoomInX = repeatClick(() => zoomXRef.current(2))
    const zoomInY = repeatClick(() => zoomYRef.current(1))
    const zoomOutX = repeatClick(() => zoomXRef.current(-2))
    const zoomOutY = repeatClick(() => zoomYRef.current(-1))

    const autoScroll = useSelector(daw.selectAutoScroll)
    const xScrollEl = useRef<HTMLDivElement>(null)
    const yScrollEl = useRef<HTMLDivElement>(null)

    const theme = useSelector(appState.selectColorTheme)

    const updatePlayArrows = (position: number) => {
        // Update "now playing" arrows in editor.
        const active = []
        const state = store.getState()
        if (selectScriptMatchesDAW(state) && selectPlayArrows(state)) {
            // TODO: consider optimizing (e.g. using onstarted/onended, using precomputed map of range -> clips)
            for (const [index, track] of tracks.entries()) {
                if (index === 0) continue // Skip mix track
                for (const clip of track.clips) {
                    const start = clip.measure
                    const end = clip.measure + clip.end - clip.start
                    if (start <= position && position <= end) {
                        const color = trackColors[index % trackColors.length]
                        if (clip.sourceLines[0] !== undefined) {
                            active.push({ color, lineNumber: clip.sourceLines[0] })
                        }
                    }
                }
            }
        }
        setDAWPlayingLines(active)
    }

    // It's important that updating the play position and scrolling happen at the same time to avoid visual jitter.
    // (e.g. *first* the cursor moves, *then* the scroll catches up - looks flickery.)
    const updatePlayPositionAndScroll = () => {
        const position = player.getPosition()
        playPosition.set(position)
        updatePlayArrows(position)

        if (!(el.current && xScrollEl.current)) return

        const xScroll = el.current.scrollLeft
        const viewMin = xScale.invert(xScroll)
        const viewMax = xScale.invert(xScroll + el.current.clientWidth - X_OFFSET)

        if (position > viewMax) {
            // Flip right
            xScrollEl.current.scrollLeft += xScrollEl.current.clientWidth
        } else if (position < viewMin) {
            // Flip left
            xScrollEl.current.scrollLeft -= xScrollEl.current.clientWidth
        }

        // Follow playback continuously if autoscroll is enabled
        if (autoScroll && (xScale(position) - xScroll) > (el.current.clientWidth - 115) / 2) {
            const fracX = (xScale(position) - (el.current.clientWidth - 115) / 2) / (el.current.scrollWidth - el.current.clientWidth)
            xScrollEl.current.scrollLeft = fracX * (xScrollEl.current.scrollWidth - xScrollEl.current.clientWidth)
        }

        // Sync the container now rather than in the scrollbar's onScroll (dispatched later), so the scroll lands in the
        // same frame as the playhead. The tick no longer re-renders the DAW, so the sync effect below doesn't run.
        const scrollable = xScrollEl.current.scrollWidth - xScrollEl.current.clientWidth
        if (scrollable > 0) {
            el.current.scrollLeft = xScrollEl.current.scrollLeft / scrollable * (el.current.scrollWidth - el.current.clientWidth)
        }
    }

    // HACK: Prevent xScroll and yScroll from getting desync'd after some updates.
    // TODO: We should remove this when we come back to make scroll/zoom enhancements.
    useEffect(() => {
        if (!el.current) return
        if (yScrollEl.current) {
            const fracY = yScrollEl.current.scrollTop / (yScrollEl.current.scrollHeight - yScrollEl.current.clientHeight)
            el.current.scrollTop = fracY * (el.current.scrollHeight - el.current.clientHeight)
        }
        if (xScrollEl.current) {
            const fracX = xScrollEl.current.scrollLeft / (xScrollEl.current.scrollWidth - xScrollEl.current.clientWidth)
            el.current.scrollLeft = fracX * (el.current.scrollWidth - el.current.clientWidth)
        }
    })

    useEffect(() => {
        if (playing) {
            const interval = window.setInterval(updatePlayPositionAndScroll, 60)
            return () => {
                setDAWPlayingLines([])
                window.clearInterval(interval)
            }
        }
    }, [playing, xScale, autoScroll])

    return <section className={`flex flex-col w-full h-full relative overflow-hidden ${theme === "light" ? "theme-light" : "dark"}`} aria-label={t("daw.title")}>
        <div id="daw-live-region" aria-live="polite" aria-atomic="true" className="sr-only"></div>
        {hideEditor &&
        <div style={{ display: "block" }} className="embedded-script-info"> Script {embeddedScriptName} by {embeddedScriptUsername}</div>}
        <Header></Header>

        {!hideDAW &&
        <div id="zoom-container" className="grow relative w-full h-full flex flex-col overflow-x-auto overflow-y-hidden z-0">
            {/* Effects Toggle */}
            <button className="btn-effect flex items-center justify-center bg-white hover:bg-blue-100 dark:text-white dark:bg-gray-900 dark:hover:bg-blue-500"
                title={t("daw.tooltip.toggleEffects")} tabIndex={0} aria-label={t("daw.tooltip.toggleEffects")} onClick={() => dispatch(daw.toggleEffects())} disabled={!hasEffects}>
                <span className="mr-1 text-sm">{t("daw.effect", { count: 0 }).toLocaleUpperCase()}</span>
                <span className={"icon icon-eye" + (showEffects ? "" : "-blocked")}></span>
            </button>

            <div className="grow flex h-full relative">
                {/* DAW Container */}
                <div ref={el} className="grow overflow-hidden" id="daw-container"
                    onMouseDown={onMouseDown} onMouseUp={onMouseUp} onMouseMove={onMouseMove} onKeyDown={onKeyDown}>
                    <div className="relative">
                        <div className="sticky top-0 z-10">
                            <Timeline />
                            <Measureline setCursorPosition={setCursorPosition} />
                        </div>

                        <div className="daw-track-group-container" style={{ marginBottom: "14px" }}>
                            {tracks.map((track, index) => {
                                if (track.visible) {
                                    if (index === 0) {
                                        return <MixTrack key={index} color={trackColors[index % trackColors.length]} track={track}
                                            bypass={bypass[index] ?? []} toggleBypass={key => toggleBypass(index, key)} />
                                    } else if (index < tracks.length) {
                                        return <Track key={index} color={trackColors[index % trackColors.length]} track={track}
                                            mute={muted.includes(index)} soloMute={soloMute[index]} toggleSoloMute={kind => toggleSoloMute(index, kind)}
                                            bypass={bypass[index] ?? []} toggleBypass={key => toggleBypass(index, key)} />
                                    }
                                }
                                return null
                            })}
                        </div>

                        <div className="absolute left-0 h-full" style={{ top: 0 }}>
                            <Playhead />
                            <SchedPlayhead />
                            {/* TODO - Update cursor label on hover */}
                            <Cursor position={cursorPosition} />
                            {(dragStart !== null || (loop.selection && loop.on)) && loop.end !== loop.start &&
                            <div className="daw-highlight" style={{ width: xScale(Math.abs(loop.end - loop.start) + 1) + "px", left: xScale(Math.min(loop.start, loop.end)) }} />}
                        </div>
                    </div>
                </div>

                <div id="horz-zoom-slider-container" className="flex flex-row grow-0 absolute pr-3 pb-1 bg-white w-full justify-end items-center z-20" style={{ boxShadow: "0 -6px 3px -6px black" }}>
                    <button onMouseDown={zoomInX} className="zoom-in pr-1" title={t("ariaDescriptors:daw.horizontalZoomIn")} aria-label={t("ariaDescriptors:daw.horizontalZoomIn")}><i className="icon-plus2 text-[10px]"></i></button>
                    <button onMouseDown={zoomOutX} className="zoom-out pr-1" title={t("ariaDescriptors:daw.horizontalZoomOut")} aria-label={t("ariaDescriptors:daw.horizontalZoomOut")}><i className="icon-minus text-[10px]"></i></button>
                </div>

                <div id="vert-zoom-slider-container" className="flex flex-col grow-0 absolute pb-3 bg-white justify-end items-center z-20" style={{ height: "calc(100% - 30px)", boxShadow: "-6px 0 3px -6px black" }}>
                    <button onMouseDown={zoomInY} className="zoom-in leading-none" title={t("ariaDescriptors:daw.verticalZoomIn")} aria-label={t("ariaDescriptors:daw.verticalZoomIn")}><i className="icon-plus2 text-[10px]"></i></button>
                    <button onMouseDown={zoomOutY} className="zoom-out leading-none" title={t("ariaDescriptors:daw.verticalZoomOut")} aria-label={t("ariaDescriptors:daw.verticalZoomOut")}><i className="icon-minus text-[10px]"></i></button>
                </div>

                <div ref={yScrollEl} id="daw-y-scroll" className="absolute overflow-y-scroll z-20"
                    title={t("ariaDescriptors:daw.verticalScroll")}
                    style={{ width: "15px", top: "32px", right: "2px", bottom: "40px" }}
                    onScroll={e => {
                        if (!el.current) return
                        const target = e.target as Element
                        const fracY = target.scrollTop / (target.scrollHeight - target.clientHeight)
                        el.current.scrollTop = fracY * (el.current.scrollHeight - el.current.clientHeight)
                    }}>
                    <div style={{ width: "1px", height: `max(${totalTrackHeight}px, 100.5%)` }}></div>
                </div>

                <div ref={xScrollEl} id="daw-x-scroll" className="absolute overflow-x-scroll z-20"
                    title={t("ariaDescriptors:daw.horizontalScroll")}
                    style={{ height: "15px", left: X_OFFSET + "px", right: "45px", bottom: "2px" }}
                    onScroll={e => {
                        if (!el.current) return
                        const target = e.target as Element
                        const fracX = target.scrollLeft / (target.scrollWidth - target.clientWidth)
                        el.current.scrollLeft = fracX * (el.current.scrollWidth - el.current.clientWidth)
                    }}>
                    <div style={{ width: `max(${xScale(playLength + 1)}px, 100.5%)`, height: "1px" }}></div>
                </div>
            </div>
        </div>}
    </section>
}
