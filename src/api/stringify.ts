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
