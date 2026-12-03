// Client-side replacements for the former /thirdparty/stringifyfile and /thirdparty/stringifyimage endpoints.
// Note: because these fetch directly from the browser, the remote server must allow cross-origin requests (CORS).

// Fetch a text file from the web and return its contents.
export async function stringifyFile(url: string): Promise<string> {
    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`Response code ${response.status}`)
    }
    return response.text()
}

// Fetch an image from the web, scale it to `width` x `height` (nearest-neighbor), and return its pixels as
// a list of `height` rows, each containing `width` grayscale luminosity values (0-255), or [R, G, B] triples if `rgb` is true.
export async function stringifyImage(url: string, width: number, height: number, rgb: boolean): Promise<number[][] | number[][][]> {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
        throw new Error("Image dimensions must be positive integers")
    }

    const response = await fetch(url)
    if (!response.ok) {
        throw new Error(`Response code ${response.status}`)
    }
    const bitmap = await window.createImageBitmap(await response.blob())

    const canvas = document.createElement("canvas")
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!
    // Match the old server's Image.SCALE_FAST (nearest-neighbor) scaling.
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const { data } = ctx.getImageData(0, 0, width, height)

    const rows = []
    for (let y = 0; y < height; y++) {
        const row = []
        for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
            row.push(rgb ? [r, g, b] : Math.min(Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b), 255))
        }
        rows.push(row)
    }
    return rows as number[][] | number[][][]
}
