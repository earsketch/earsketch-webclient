// Live window.performance view for debugging audio playback (replaces the curriculum pane on this branch).
// Polls once per second and keeps its own state, so it never causes the DAW or editor to re-render.
import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"

import { TitleBar } from "../browser/Curriculum"
import { Collapsed } from "../browser/Utils"
import { useAppSelector as useSelector } from "../hooks"
import * as layout from "../ide/layoutState"
import { selectLocale } from "../app/appState"
import store from "../reducers"
import context from "../audio/context"
import * as player from "../audio/player"
import * as audioLibrary from "../app/audiolibrary"
import { getClipCacheStats } from "../app/postRun"
import { Track } from "../types/common"
import { getBuffers, getCreated, getLastMeasure, getLongTasks, getRunning } from "./debugStats"

const HISTORY = 60 // samples (seconds)
const MB = 2 ** 20

interface PlaybackStats { underrunEvents: number, underrunDuration: number, averageLatency: number, maximumLatency: number }
const getPlaybackStats = (): PlaybackStats | null => (context as any).playbackStats ?? null

interface Sample {
    state: AudioContextState
    underrunsPerSec: number | null
    underrunFraction: number | null
    underrunTotal: number | null
    avgLatencyMs: number | null
    maxLatencyMs: number | null
    runningConstant: number
    runningOscillator: number
    runningClips: number
    nodesCreated: number
    nodesPerSec: number
    graphTracks: number
    graphEffects: number
    graphClips: number
    dawTracks: number
    dawClips: number
    bufferLiveMB: number
    bufferLive: number
    clipCacheEntries: number
    clipCacheMB: number
    soundCacheEntries: number
    transformedEntries: number
    heapMB: number | null
    busyPct: number
    longTasks: number
    longTaskMaxMs: number
    fps: number
    executeMs: number | null
    postRunMs: number | null
}

interface Baseline { time: number, underruns: number, underrunDuration: number, nodes: number }

function takeSample(prev: Baseline, fps: number, offsets: { underruns: number }): [Sample, Baseline] {
    const now = window.performance.now()
    const seconds = Math.max((now - prev.time) / 1000, 0.001)
    const stats = getPlaybackStats()
    const created = getCreated()
    const nodes = Object.values(created).reduce((a, b) => a + b, 0)
    const running = getRunning()
    const buffers = getBuffers()
    const clipCache = getClipCacheStats()
    const soundKeys = Object.keys(audioLibrary.cache.sounds)
    const graphs = player.getProjectTracks().map(([, track]) => track)
    const dawTracks = store.getState().daw.tracks
    const longTasks = getLongTasks(5000)
    const memory = (window.performance as any).memory

    const sample: Sample = {
        state: context.state,
        underrunsPerSec: stats ? (stats.underrunEvents - prev.underruns) / seconds : null,
        underrunFraction: stats ? (stats.underrunDuration - prev.underrunDuration) / seconds : null,
        underrunTotal: stats ? stats.underrunEvents - offsets.underruns : null,
        avgLatencyMs: stats ? stats.averageLatency * 1000 : null,
        maxLatencyMs: stats ? stats.maximumLatency * 1000 : null,
        runningConstant: running.ConstantSourceNode ?? 0,
        runningOscillator: running.OscillatorNode ?? 0,
        runningClips: running.AudioBufferSourceNode ?? 0,
        nodesCreated: nodes,
        nodesPerSec: (nodes - prev.nodes) / seconds,
        graphTracks: graphs.length,
        graphEffects: graphs.reduce((n, track) => n + Object.keys(track.effects).length, 0),
        graphClips: graphs.reduce((n, track) => n + track.clips.length, 0),
        dawTracks: Math.max(dawTracks.length - 1, 0), // excluding the mix track
        dawClips: dawTracks.reduce((n: number, track: Track) => n + track.clips.length, 0),
        bufferLiveMB: buffers.liveBytes / MB,
        bufferLive: buffers.live,
        clipCacheEntries: clipCache.entries,
        clipCacheMB: clipCache.bytes / MB,
        soundCacheEntries: soundKeys.length,
        transformedEntries: soundKeys.filter(key => key.includes("|")).length,
        heapMB: memory ? memory.usedJSHeapSize / MB : null,
        busyPct: longTasks.busyFraction * 100,
        longTasks: longTasks.count,
        longTaskMaxMs: longTasks.maxMs,
        fps,
        executeMs: getLastMeasure("es:execute"),
        postRunMs: getLastMeasure("es:postRun"),
    }
    const next: Baseline = {
        time: now,
        underruns: stats?.underrunEvents ?? 0,
        underrunDuration: stats?.underrunDuration ?? 0,
        nodes,
    }
    return [sample, next]
}

type Level = "ok" | "warn" | "bad"
const LEVEL_CLASSES: { [L in Level]: string } = {
    ok: "",
    warn: "text-amber-700 dark:text-amber-400",
    bad: "text-red-600 dark:text-red-400 font-semibold",
}

const fmt = (value: number | null, digits = 0) => value === null ? "–" : value.toFixed(digits)

const Sparkline = ({ values, label }: { values: number[], label: string }) => {
    if (values.length < 2) return <div className="h-6" />
    const max = Math.max(...values, 1)
    const points = values.map((v, i) => `${(i / (HISTORY - 1)) * 100},${24 - (v / max) * 22 - 1}`).join(" ")
    return <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="w-full h-6 text-blue-500" role="img" aria-label={label}>
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
}

const Row = ({ label, value, level = "ok", title }: { label: string, value: string, level?: Level, title?: string }) =>
    <div className="flex justify-between gap-2 py-0.5" title={title}>
        <span className="text-gray-700 dark:text-gray-300 truncate">{label}</span>
        <span className={"font-mono tabular-nums whitespace-nowrap " + LEVEL_CLASSES[level]}>{value}</span>
    </div>

const Section = ({ title, children }: { title: string, children: React.ReactNode }) =>
    <section className="px-3 py-2 border-b border-gray-300 dark:border-gray-700">
        <h3 className="text-xs font-semibold tracking-wide uppercase text-gray-600 dark:text-gray-400 mb-1">{title}</h3>
        {children}
    </section>

export const Debug = () => {
    const { t } = useTranslation()
    const paneIsOpen = useSelector(layout.isEastOpen)
    const currentLocale = useSelector(selectLocale)
    const [history, setHistory] = useState<Sample[]>([])
    const [copied, setCopied] = useState(false)
    const frames = useRef(0)
    const baseline = useRef<Baseline | null>(null)
    const offsets = useRef({ underruns: 0 })

    useEffect(() => {
        let raf = 0
        const onFrame = () => {
            frames.current++
            raf = window.requestAnimationFrame(onFrame)
        }
        raf = window.requestAnimationFrame(onFrame)
        const interval = window.setInterval(() => {
            if (baseline.current === null) {
                const stats = getPlaybackStats()
                baseline.current = {
                    time: window.performance.now(),
                    underruns: stats?.underrunEvents ?? 0,
                    underrunDuration: stats?.underrunDuration ?? 0,
                    nodes: Object.values(getCreated()).reduce((a, b) => a + b, 0),
                }
                offsets.current.underruns = baseline.current.underruns
                return
            }
            const fps = frames.current / ((window.performance.now() - baseline.current.time) / 1000)
            frames.current = 0
            const [sample, next] = takeSample(baseline.current, fps, offsets.current)
            baseline.current = next
            setHistory(h => [...h.slice(-(HISTORY - 1)), sample])
        }, 1000)
        return () => {
            window.cancelAnimationFrame(raf)
            window.clearInterval(interval)
        }
    }, [])

    const reset = () => {
        offsets.current.underruns = getPlaybackStats()?.underrunEvents ?? 0
        setHistory(h => h.slice(-1))
    }

    const copySnapshot = async () => {
        const latest = history[history.length - 1]
        if (!latest) return
        try {
            await window.navigator.clipboard.writeText(JSON.stringify({ time: new Date().toISOString(), ...latest }, null, 2))
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
        } catch {
            console.log("Debug snapshot", latest)
        }
    }

    const s = history[history.length - 1]
    const series = (key: keyof Sample) => history.map(sample => (sample[key] as number | null) ?? 0)

    return <>
        <div dir={currentLocale.direction} className={`h-full flex flex-col text-sm bg-white text-black dark:bg-gray-900 dark:text-white ${paneIsOpen ? "" : "hidden"}`}>
            <TitleBar isCurriculumPane={false} showActions={false} title={t("debug.title")} closeTitle={t("debug.close")} />
            <div className="flex gap-2 px-3 py-2 border-b border-gray-300 dark:border-gray-700">
                <button type="button" className="px-2 py-0.5 rounded border border-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" onClick={reset}>
                    {t("debug.reset")}
                </button>
                <button type="button" className="px-2 py-0.5 rounded border border-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" onClick={copySnapshot}>
                    {copied ? t("debug.copied") : t("debug.copySnapshot")}
                </button>
            </div>
            {!s
                ? <p className="p-3 text-gray-600 dark:text-gray-400">{t("debug.collecting")}</p>
                : <div className="overflow-y-auto grow">
                    <Section title={t("debug.audioThread")}>
                        <Row label={t("debug.contextState")} value={s.state} level={s.state === "running" ? "ok" : "bad"} />
                        {s.underrunsPerSec === null
                            ? <Row label={t("debug.underrunsPerSec")} value={t("debug.notSupported")} />
                            : <>
                                <Row label={t("debug.underrunsPerSec")} value={fmt(s.underrunsPerSec)} level={s.underrunsPerSec > 0 ? "bad" : "ok"} title={t("debug.underrunsHelp")} />
                                <Sparkline values={series("underrunsPerSec")} label={t("debug.underrunsPerSec")} />
                                <Row label={t("debug.timeInUnderrun")} value={fmt((s.underrunFraction ?? 0) * 100) + "%"} level={(s.underrunFraction ?? 0) > 0.01 ? "bad" : "ok"} />
                                <Row label={t("debug.underrunTotal")} value={fmt(s.underrunTotal)} />
                                <Row label={t("debug.latency")} value={`${fmt(s.avgLatencyMs, 1)} / ${fmt(s.maxLatencyMs, 1)} ms`} />
                            </>}
                    </Section>

                    <Section title={t("debug.audioGraph")}>
                        <Row label={t("debug.runningConstant")} value={String(s.runningConstant)} title={t("debug.runningConstantHelp")} />
                        <Sparkline values={series("runningConstant")} label={t("debug.runningConstant")} />
                        <Row label={t("debug.runningOscillator")} value={String(s.runningOscillator)} />
                        <Row label={t("debug.runningClips")} value={String(s.runningClips)} />
                        <Row label={t("debug.playerGraphs")} value={`${s.graphTracks} / ${s.graphEffects} / ${s.graphClips}`} title={t("debug.playerGraphsHelp")} />
                        <Row label={t("debug.nodesCreated")} value={`${s.nodesCreated} (+${fmt(s.nodesPerSec)}/s)`} />
                    </Section>

                    <Section title={t("debug.memory")}>
                        <Row label={t("debug.liveBuffers")} value={`${fmt(s.bufferLiveMB, 1)} MB (${s.bufferLive})`} title={t("debug.liveBuffersHelp")} />
                        <Sparkline values={series("bufferLiveMB")} label={t("debug.liveBuffers")} />
                        <Row label={t("debug.clipCache")} value={`${fmt(s.clipCacheMB, 1)} MB (${s.clipCacheEntries})`} />
                        <Row label={t("debug.soundCache")} value={`${s.soundCacheEntries} (${s.transformedEntries})`} title={t("debug.soundCacheHelp")} />
                        <Row label={t("debug.jsHeap")} value={s.heapMB === null ? t("debug.notSupported") : `${fmt(s.heapMB, 1)} MB`} />
                    </Section>

                    <Section title={t("debug.mainThread")}>
                        <Row label={t("debug.busy")} value={fmt(s.busyPct) + "%"} level={s.busyPct > 50 ? "bad" : s.busyPct > 20 ? "warn" : "ok"} title={t("debug.busyHelp")} />
                        <Sparkline values={series("busyPct")} label={t("debug.busy")} />
                        <Row label={t("debug.longTasks")} value={`${s.longTasks} (${t("debug.max")} ${fmt(s.longTaskMaxMs)} ms)`} />
                        <Row label={t("debug.fps")} value={fmt(s.fps)} level={s.fps < 30 ? "warn" : "ok"} />
                    </Section>

                    <Section title={t("debug.lastRun")}>
                        <Row label={t("debug.execute")} value={s.executeMs === null ? "–" : `${fmt(s.executeMs)} ms`} />
                        <Row label={t("debug.postRun")} value={s.postRunMs === null ? "–" : `${fmt(s.postRunMs)} ms`} />
                        <Row label={t("debug.dawContents")} value={`${s.dawTracks} / ${s.dawClips}`} />
                    </Section>
                </div>}
        </div>
        {!paneIsOpen && <Collapsed title={t("debug.title").toLocaleUpperCase()} position="east" />}
    </>
}

export default Debug
