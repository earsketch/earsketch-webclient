import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import * as runner from "../../../src/app/runner"
import * as ide from "../../../src/ide/ideState"
import store from "../../../src/reducers"

import { API_SCRIPTS } from "./api.scripts"
import { API_RESULTS } from "./api.results"

describe("API function tests", () => {
    beforeEach(() => {
        store.dispatch(ide.setLogs([]))
    })

    function testPython(name, logs = [], checkResult = true) {
        it(`should compile ${name} correctly in Python`, async () => {
            const result = await runner.run("python", API_SCRIPTS[`${name}.py`])
            if (checkResult) {
                expect(result).toMatchResult(API_RESULTS[name], API_SCRIPTS[`${name}.py`])
            }
            // eslint-disable-next-line no-undef
            const expectedLogs = logs.map(text => ({ level: "info", text: Sk.builtin.str(Sk.ffi.remapToPy(text)).v }))
            expect(ide.selectLogs(store.getState())).toEqual(expectedLogs)
        })
    }

    function testPythonAndJavaScript(name, logs = [], checkResult = true) {
        testPython(name, logs, checkResult)

        it(`should compile ${name} correctly in JavaScript`, async () => {
            const result = await runner.run("javascript", API_SCRIPTS[`${name}.js`])
            if (checkResult) {
                expect(result).toMatchResult(API_RESULTS[name], API_SCRIPTS[`${name}.js`])
            }
            const str = obj => typeof obj === "string" ? obj : JSON.stringify(obj)
            expect(ide.selectLogs(store.getState())).toEqual(logs.map(text => ({ level: "info", text: str(text) })))
        })
    }

    function testPythonAndJavaScriptError(name, message) {
        for (const [language, ext] of [["python", "py"], ["javascript", "js"]]) {
            it(`should raise an error for ${name} in ${language}`, async () => {
                let error
                try {
                    await runner.run(language, API_SCRIPTS[`${name}.${ext}`])
                } catch (e) {
                    error = e
                }
                expect(String(error)).toContain(message)
            })
        }
    }

    // TODO: figure out why this number is different in the browser
    // when not rounded
    // TODO: write tests for RMS_AMPLITUDE as well
    testPythonAndJavaScript("analyze", [0.292])
    testPythonAndJavaScript("analyzeForTime", [0.292])
    testPythonAndJavaScript("analyzeTrack", [0.253])
    testPythonAndJavaScript("analyzeTrackForTime", [0.275])
    testPythonAndJavaScript("createAudioSlice")
    testPythonAndJavaScript("createAudioStretch")
    testPythonAndJavaScript("dur", [2])
    testPythonAndJavaScript("fitMedia")
    describe("importImage (fetch mocked)", () => {
        // 2 columns x 3 rows: red, green / blue, white / black, gray
        const PIXELS = [[[255, 0, 0], [0, 255, 0]], [[0, 0, 255], [255, 255, 255]], [[0, 0, 0], [128, 128, 128]]]
        let png
        beforeEach(async () => {
            if (!png) {
                const canvas = new OffscreenCanvas(2, 3)
                const ctx = canvas.getContext("2d")
                PIXELS.forEach((row, y) => row.forEach(([r, g, b], x) => {
                    ctx.fillStyle = `rgb(${r}, ${g}, ${b})`
                    ctx.fillRect(x, y, 1, 1)
                }))
                png = await canvas.convertToBlob({ type: "image/png" })
            }
            const realFetch = globalThis.fetch.bind(globalThis)
            vi.spyOn(globalThis, "fetch").mockImplementation((url, opts) => {
                if (String(url) === "http://example.com/test.png") {
                    return Promise.resolve(new Response(png))
                }
                return realFetch(url, opts)
            })
        })
        afterEach(() => vi.restoreAllMocks())
        testPythonAndJavaScript("importImage1", [[[54, 182], [18, 255], [0, 128]]])
        testPythonAndJavaScript("importImage2", [PIXELS])
    })
    const IMPORT_FILE_FIXTURE = "Hello from EarSketch importFile test fixture.\n"
    describe("importFile (fetch mocked)", () => {
        beforeEach(() => {
            const realFetch = globalThis.fetch.bind(globalThis)
            vi.spyOn(globalThis, "fetch").mockImplementation((url, opts) => {
                if (String(url) === "http://example.com/test.txt") {
                    return Promise.resolve(new Response(IMPORT_FILE_FIXTURE))
                }
                return realFetch(url, opts)
            })
        })
        afterEach(() => vi.restoreAllMocks())
        testPythonAndJavaScript("importFile", [IMPORT_FILE_FIXTURE])
    })
    describe("importFile and importImage datasets", () => {
        testPythonAndJavaScript("importFileDataset", ["ATGGTGCATCTG"], false)
        // nRows is the width and nCols the height, for compatibility with the old server endpoint.
        testPythonAndJavaScript("importImageDataset", [3, 4], false)
        testPythonAndJavaScriptError("importFileUnknownDataset", "Unknown file dataset FILE_NOT_A_DATASET")
        testPythonAndJavaScriptError("importFileImageDataset", "IMAGE_MANDELBROT is not a file dataset. Use importImage() instead")
        testPythonAndJavaScriptError("importImageFileDataset", "FILE_POEM is not an image dataset. Use importFile() instead")
    })
    testPythonAndJavaScript("insertMedia1")
    testPythonAndJavaScript("insertMedia2")
    testPythonAndJavaScript("insertMediaSection")
    testPythonAndJavaScript("insertMediaSectionMiddle")
    testPythonAndJavaScript("insertMediaSectionTimeStretch")
    testPythonAndJavaScript("insertMediaSectionTimeStretchMiddle")
    // TODO: makeBeat
    testPythonAndJavaScript("makeBeatSlice")
    testPythonAndJavaScript("makeBeatSliceDefault")
    testPythonAndJavaScript("slicesPerMeasure")
    testPythonAndJavaScript("slicesPerMeasureFractions", [
        [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31],
        Array.from({ length: 16 }, (_, x) => 1 + x / 1.5),
        Array.from({ length: 16 }, (_, x) => 1 + x / 12),
        Array.from({ length: 16 }, (_, x) => 1 + x / 1000),
    ], false)
    testPythonAndJavaScriptError("slicesPerMeasureZero", "n must be greater than 0")
    testPythonAndJavaScriptError("slicesPerMeasureNegative", "n must be greater than 0")
    testPythonAndJavaScript("rhythmEffects")
    testPython("fitMediaReturnsNone", ["None"], false) // #2839
    testPython("selectRandomFileReturnsNone", ["None"], false) // #2823
    testPython("durWorksOnTransformedSounds", ["4"], false) // #3501
    // TODO: the rest of the API functions
})
