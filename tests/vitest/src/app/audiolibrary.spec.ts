import { beforeEach, expect, it, vi } from "vitest"
import "../../AudioContextMock/AudioContext.mock"
import { SoundType, type SoundEntity } from "../../../../src/types/common"
import { clearCache, getStaticAudioUrlDomain, getUserSounds } from "../../../../src/app/audiolibrary"
import { getAuth } from "../../../../src/request"

vi.mock("../../../../src/request", () => ({
    getAuth: vi.fn(),
}))

beforeEach(() => {
    clearCache()
    vi.resetAllMocks()
})

it("defaults an undefined sound type to hidden without replacing an explicit type", async () => {
    const withoutType = {
        name: "USER_SOUND",
        tempo: -1,
    } as SoundEntity
    const publicSound = {
        name: "PUBLIC_SOUND",
        type: SoundType.Public,
    } as SoundEntity
    vi.mocked(getAuth).mockResolvedValue([withoutType, publicSound])

    const sounds = await getUserSounds()

    expect(sounds[0].type).toBe(SoundType.Hidden)
    expect(sounds[0].tempo).toBeUndefined()
    expect(sounds[1].type).toBe(SoundType.Public)
})

it("uses the production static audio host for production API hosts", () => {
    const prod = "https://earsketch.gatech.edu/backend-static"
    expect(getStaticAudioUrlDomain("https://api-gw.ersktch.gatech.edu/EarSketchWS")).toBe(prod)
    expect(getStaticAudioUrlDomain("https://api.ersktch.gatech.edu/EarSketchWS")).toBe(prod)
})

it("uses the test static audio host for non-production API hosts", () => {
    const test = "https://earsketch-test.ersktch.gatech.edu/backend-static"
    expect(getStaticAudioUrlDomain("https://api-dev-gw.ersktch.gatech.edu/EarSketchWS")).toBe(test)
    expect(getStaticAudioUrlDomain("https://api-dev.ersktch.gatech.edu/EarSketchWS")).toBe(test)
    expect(getStaticAudioUrlDomain("http://localhost:8080/EarSketchWS")).toBe(test)
})
