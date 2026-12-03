// Live performance view for debugging audio playback (replaces the curriculum pane on this branch).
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
import * as audioCache from "../app/audioCache"
import { Track } from "../types/common"
import { getBuffers, getCreated, getLastMeasure, getLiveEffectGraphs, getLongTasks, getRunning } from "./debugStats"
import { getRunCaches } from "./runCaches"

const HISTORY = 60 // samples (seconds)
const MB = 2 ** 20

interface PlaybackStats { underrunEvents: number, underrunDuration: number }
const getPlaybackStats = (): PlaybackStats | null => (context as any).playbackStats ?? null

interface Sample {
    state: AudioContextState
    underrunsPerSec: number | null
    underrunFraction: number | null
    liveGraphs: number
    graphsNeeded: number
    // Sounds, transformed sounds and clips tracked by audioCache.
    audioCacheMB: number
    clipCacheEntries: number
    cacheBudgetMB: number
    busyPct: number
    executeMs: number | null
    postRunMs: number | null
    // Details
    runningConstant: number
    runningOscillator: number
    runningClips: number
    nodesCreated: number
    bufferLiveMB: number
    soundCacheEntries: number
    heapMB: number | null
    deviceMemoryGB: number | null
    // RAM the cache budget is sized from (override, navigator, or default).
    budgetMemoryGB: number
    budgetMemorySource: audioCache.DeviceMemorySource
    longTaskMaxMs: number
    fps: number
    dawTracks: number
    dawClips: number
}

interface Baseline { time: number, underruns: number, underrunDuration: number }

function takeSample(prev: Baseline, fps: number): [Sample, Baseline] {
    const now = window.performance.now()
    const seconds = Math.max((now - prev.time) / 1000, 0.001)
    const stats = getPlaybackStats()
    const running = getRunning()
    const clipCache = audioCache.stats()
    const budgetMemory = audioCache.deviceMemory()
    const playerTracks = player.getProjectTracks().map(([, track]) => track)
    const playerEffects = playerTracks.reduce((n, track) => n + Object.keys(track.effects).length, 0)
    const dawTracks: Track[] = store.getState().daw.tracks
    const longTasks = getLongTasks(5000)
    const memory = (window.performance as any).memory

    const sample: Sample = {
        state: context.state,
        underrunsPerSec: stats ? (stats.underrunEvents - prev.underruns) / seconds : null,
        underrunFraction: stats ? (stats.underrunDuration - prev.underrunDuration) / seconds : null,
        liveGraphs: getLiveEffectGraphs(),
        // The player holds one graph per play (two while looping: current pass + next pass).
        graphsNeeded: playerEffects === 0 || dawTracks.length === 0 ? 0 : Math.round(playerTracks.length / dawTracks.length),
        audioCacheMB: clipCache.totalBytes / MB,
        clipCacheEntries: clipCache.entries,
        cacheBudgetMB: clipCache.budget / MB,
        busyPct: longTasks.busyFraction * 100,
        executeMs: getLastMeasure("es:execute"),
        postRunMs: getLastMeasure("es:postRun"),
        runningConstant: running.ConstantSourceNode ?? 0,
        runningOscillator: running.OscillatorNode ?? 0,
        runningClips: running.AudioBufferSourceNode ?? 0,
        nodesCreated: Object.values(getCreated()).reduce((a, b) => a + b, 0),
        bufferLiveMB: getBuffers().liveBytes / MB,
        soundCacheEntries: Object.keys(audioLibrary.cache.sounds).length,
        heapMB: memory ? memory.usedJSHeapSize / MB : null,
        // Approximate RAM in GB, rounded by the browser (Chrome only; not available in Firefox or Safari).
        deviceMemoryGB: (window.navigator as any).deviceMemory ?? null,
        budgetMemoryGB: budgetMemory.gb,
        budgetMemorySource: budgetMemory.source,
        longTaskMaxMs: longTasks.maxMs,
        fps,
        dawTracks: Math.max(dawTracks.length - 1, 0), // excluding the mix track
        dawClips: dawTracks.reduce((n, track) => n + track.clips.length, 0),
    }
    return [sample, { time: now, underruns: stats?.underrunEvents ?? 0, underrunDuration: stats?.underrunDuration ?? 0 }]
}

type Level = "ok" | "warn" | "bad"
const VALUE_CLASSES: { [L in Level]: string } = {
    ok: "text-green-700 dark:text-green-400",
    warn: "text-amber-700 dark:text-amber-400",
    bad: "text-red-600 dark:text-red-400",
}
const BAR_CLASSES: { [L in Level]: string } = {
    ok: "border-green-600",
    warn: "border-amber-500",
    bad: "border-red-600",
}

const fmt = (value: number | null, digits = 0) => value === null ? "–" : value.toFixed(digits)

const Sparkline = ({ values, label }: { values: number[], label: string }) => {
    if (values.length < 2) return null
    const max = Math.max(...values, 1)
    const points = values.map((v, i) => `${(i / (HISTORY - 1)) * 100},${20 - (v / max) * 18 - 1}`).join(" ")
    return <svg viewBox="0 0 100 20" preserveAspectRatio="none" className="w-full h-5 mt-1 text-gray-500" role="img" aria-label={label}>
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
}

const Stat = ({ label, value, detail, help, level, children }: {
    label: string, value: string, detail?: string, help: string, level: Level, children?: React.ReactNode
}) =>
    <section className={"px-3 py-2.5 border-l-4 border-b border-b-gray-200 dark:border-b-gray-700 " + BAR_CLASSES[level]}>
        <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-semibold">{label}</h3>
            <span className={"font-mono text-lg tabular-nums whitespace-nowrap " + VALUE_CLASSES[level]}>{value}</span>
        </div>
        {detail && <div className="text-xs font-mono text-gray-600 dark:text-gray-400 text-right">{detail}</div>}
        {children}
        <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{help}</p>
    </section>

// Cache sizes after each of the last few runs, newest first.
const RunCachesTable = ({ budgetMB }: { budgetMB: number }) => {
    const { t } = useTranslation()
    const runs = getRunCaches().slice(-8).reverse()
    const cell = (count: number, bytes: number) => <td className="text-right pl-2 whitespace-nowrap">{count} · {fmt(bytes / MB)} MB</td>
    return <section className="px-3 py-2.5 border-l-4 border-l-gray-300 dark:border-l-gray-600 border-b border-b-gray-200 dark:border-b-gray-700">
        <h3 className="font-semibold">{t("debug.runCaches")}</h3>
        {runs.length === 0
            ? <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t("debug.runCachesEmpty")}</p>
            : <table className="w-full mt-1 text-xs">
                <thead>
                    <tr className="text-gray-600 dark:text-gray-400">
                        <th className="text-left font-normal">{t("debug.runCachesRun")}</th>
                        <th className="text-right font-normal pl-2">{t("debug.runCachesSounds")}</th>
                        <th className="text-right font-normal pl-2">{t("debug.runCachesTransformed")}</th>
                        <th className="text-right font-normal pl-2">{t("debug.runCachesClips")}</th>
                        <th className="text-right font-normal pl-2">{t("debug.runCachesTotal")}</th>
                    </tr>
                </thead>
                <tbody className="tabular-nums">
                    {runs.map(r => <tr key={r.run}>
                        <td className="text-left">{r.run}</td>
                        {cell(r.sounds, r.soundBytes)}
                        {cell(r.transformed, r.transformedBytes)}
                        {cell(r.clips, r.clipBytes)}
                        <td className={"text-right pl-2 whitespace-nowrap " + (r.totalBytes / MB > budgetMB ? VALUE_CLASSES.bad : "")}>{fmt(r.totalBytes / MB)} MB</td>
                    </tr>)}
                </tbody>
            </table>}
        <p className="text-xs font-mono text-gray-600 dark:text-gray-400 mt-1">{t("debug.runCachesBudget", { budget: fmt(budgetMB) })}</p>
        <p className="text-xs text-gray-600 dark:text-gray-400 mt-1">{t("debug.runCachesHelp")}</p>
    </section>
}

const DetailRow = ({ label, value }: { label: string, value: string }) =>
    <div className="flex justify-between gap-2">
        <span className="text-gray-700 dark:text-gray-300">{label}</span>
        <span className="font-mono tabular-nums">{value}</span>
    </div>

export const Debug = () => {
    const { t } = useTranslation()
    const paneIsOpen = useSelector(layout.isEastOpen)
    const currentLocale = useSelector(selectLocale)
    const [history, setHistory] = useState<Sample[]>([])
    const [copied, setCopied] = useState(false)
    const frames = useRef(0)
    const baseline = useRef<Baseline | null>(null)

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
                baseline.current = { time: window.performance.now(), underruns: stats?.underrunEvents ?? 0, underrunDuration: stats?.underrunDuration ?? 0 }
                return
            }
            const fps = frames.current / ((window.performance.now() - baseline.current.time) / 1000)
            frames.current = 0
            const [sample, next] = takeSample(baseline.current, fps)
            baseline.current = next
            setHistory(h => [...h.slice(-(HISTORY - 1)), sample])
        }, 1000)
        return () => {
            window.cancelAnimationFrame(raf)
            window.clearInterval(interval)
        }
    }, [])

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

    let audio: { level: Level, value: string, detail?: string } = { level: "ok", value: "–" }
    if (s) {
        if (s.state !== "running") {
            audio = { level: "warn", value: s.state }
        } else if (s.underrunFraction === null) {
            audio = { level: "ok", value: t("debug.notMeasured") }
        } else {
            const pct = Math.min(s.underrunFraction * 100, 100) // can exceed 100 slightly from sampling jitter
            audio = {
                level: pct >= 90 ? "bad" : pct >= 1 ? "warn" : "ok",
                value: pct >= 90 ? t("debug.audioSilent") : pct >= 1 ? t("debug.audioCrackling") : t("debug.audioOk"),
                detail: t("debug.dropouts", { perSec: fmt(s.underrunsPerSec), pct: fmt(pct) }),
            }
        }
    }

    return <>
        <div dir={currentLocale.direction} className={`h-full flex flex-col text-sm bg-white text-black dark:bg-gray-900 dark:text-white ${paneIsOpen ? "" : "hidden"}`}>
            <TitleBar isCurriculumPane={false} showActions={false} title={t("debug.title")} closeTitle={t("debug.close")} />
            {!s
                ? <p className="p-3 text-gray-600 dark:text-gray-400">{t("debug.collecting")}</p>
                : <div className="overflow-y-auto grow">
                    <Stat label={t("debug.audio")} value={audio.value} detail={audio.detail} level={audio.level} help={t("debug.audioHelp")}>
                        <Sparkline values={series("underrunFraction")} label={t("debug.audio")} />
                    </Stat>
                    <Stat label={t("debug.effectGraphs")} value={String(s.liveGraphs)}
                        detail={t("debug.effectGraphsNeeded", { count: s.graphsNeeded })}
                        level={s.liveGraphs > s.graphsNeeded ? "bad" : "ok"} help={t("debug.effectGraphsHelp")} />
                    <Stat label={t("debug.sliceCache")} value={`${fmt(s.audioCacheMB)} MB`}
                        detail={t("debug.sliceCacheEntries", { count: s.clipCacheEntries, budget: fmt(s.cacheBudgetMB) })}
                        level={s.audioCacheMB > s.cacheBudgetMB ? "bad" : s.audioCacheMB > 0.9 * s.cacheBudgetMB ? "warn" : "ok"} help={t("debug.sliceCacheHelp")} />
                    <RunCachesTable budgetMB={s.cacheBudgetMB} />
                    <Stat label={t("debug.uiBusy")} value={`${fmt(s.busyPct)}%`}
                        level={s.busyPct > 50 ? "bad" : s.busyPct > 20 ? "warn" : "ok"} help={t("debug.uiBusyHelp")} />
                    <Stat label={t("debug.lastRun")}
                        value={s.executeMs === null ? "–" : `${fmt((s.executeMs + (s.postRunMs ?? 0)) / 1000, 1)} s`}
                        detail={s.executeMs === null ? undefined : t("debug.lastRunSplit", { script: fmt(s.executeMs), prep: fmt(s.postRunMs) })}
                        level={s.executeMs !== null && s.executeMs + (s.postRunMs ?? 0) > 1000 ? "warn" : "ok"} help={t("debug.lastRunHelp")} />

                    <details className="px-3 py-2">
                        <summary className="cursor-pointer text-gray-700 dark:text-gray-300">{t("debug.details")}</summary>
                        <div className="mt-2 grid gap-0.5 text-xs">
                            <DetailRow label="ConstantSourceNodes" value={String(s.runningConstant)} />
                            <DetailRow label="OscillatorNodes" value={String(s.runningOscillator)} />
                            <DetailRow label="AudioBufferSourceNodes" value={String(s.runningClips)} />
                            <DetailRow label={t("debug.nodesCreated")} value={String(s.nodesCreated)} />
                            <DetailRow label={t("debug.liveBuffers")} value={`${fmt(s.bufferLiveMB, 1)} MB`} />
                            <DetailRow label={t("debug.soundCache")} value={String(s.soundCacheEntries)} />
                            <DetailRow label={t("debug.jsHeap")} value={s.heapMB === null ? "–" : `${fmt(s.heapMB)} MB`} />
                            <DetailRow label={t("debug.deviceMemory")} value={s.deviceMemoryGB === null ? "–" : `${s.deviceMemoryGB} GB`} />
                            <DetailRow label={t("debug.cacheBudget")}
                                value={t("debug.cacheBudgetValue", { budget: fmt(s.cacheBudgetMB), ram: s.budgetMemoryGB, source: t(`debug.memorySource.${s.budgetMemorySource}`) })} />
                            <DetailRow label={t("debug.longestTask")} value={`${fmt(s.longTaskMaxMs)} ms`} />
                            <DetailRow label={t("debug.fps")} value={fmt(s.fps)} />
                            <DetailRow label={t("debug.dawContents")} value={`${s.dawTracks} / ${s.dawClips}`} />
                        </div>
                        <button type="button" className="mt-2 px-2 py-0.5 rounded border border-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800" onClick={copySnapshot}>
                            {copied ? t("debug.copied") : t("debug.copySnapshot")}
                        </button>
                    </details>
                </div>}
        </div>
        {!paneIsOpen && <Collapsed title={t("debug.title").toLocaleUpperCase()} position="east" />}
    </>
}

export default Debug
