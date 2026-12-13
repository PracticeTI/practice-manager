/**
 * Progressive archive of the microphone stream.
 *
 * The live transcript is built from 7-second PCM chunks that are sent to the
 * transcription provider and then discarded. This recorder taps the same microphone
 * stream with `MediaRecorder` (Opus, 24 kbps mono) and uploads each fragment as it is
 * produced, so the original audio survives the session and a practitioner can listen
 * back. Fifteen-second fragments are a few tens of kilobytes, far below any host's
 * request body limit.
 *
 * Fragments are stored server-side in order and concatenated for playback. A missing
 * fragment marks the recording `incomplete` rather than presenting the gap as a
 * complete recording.
 */

export const RECORDING_ARCHIVE_BITRATE = 24000
export const RECORDING_ARCHIVE_TIMESLICE_MS = 15000

const ARCHIVE_MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/ogg',
]
const UPLOAD_ATTEMPTS = 2
const UPLOAD_RETRY_DELAY_MS = 750

export function createRecordingClientId() {
    const cryptoObject = typeof globalThis !== 'undefined' ? globalThis.crypto : null
    if (cryptoObject?.randomUUID) return cryptoObject.randomUUID()
    return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function resolveRecordingArchiveMimeType(MediaRecorderCtor) {
    if (!MediaRecorderCtor) return ''
    for (const candidate of ARCHIVE_MIME_CANDIDATES) {
        try {
            if (typeof MediaRecorderCtor.isTypeSupported !== 'function' || MediaRecorderCtor.isTypeSupported(candidate)) {
                return candidate
            }
        } catch {
            // An unsupported candidate is the normal case for most of this list.
        }
    }
    return ''
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * @param {{
 *   stream: MediaStream,
 *   domain: string,
 *   patientId: string|number,
 *   clientId?: string,
 *   getHeaders: () => Promise<Record<string, string>>,
 *   getTranscriptionId?: () => string|number|null,
 *   onError?: (error: Error) => void,
 *   fetchImpl?: typeof fetch,
 *   MediaRecorderCtor?: any,
 *   now?: () => number,
 * }} options
 */
export function createRecordingArchive({
    stream,
    domain,
    patientId,
    clientId = createRecordingClientId(),
    getHeaders,
    getTranscriptionId = () => null,
    onError = () => {},
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    MediaRecorderCtor = typeof window !== 'undefined' ? window.MediaRecorder : null,
    now = () => Date.now(),
} = {}) {
    let recorder = null
    let eventMimeType = ''
    let chunkIndex = 0
    let queue = Promise.resolve()
    let startedAt = 0
    let started = false
    let finishing = false
    let finished = false
    let recordingId = null

    function report(error) {
        const normalized = error instanceof Error ? error : new Error(String(error?.message || error || 'Recording archive failed'))
        try {
            onError(normalized)
        } catch {
            // Reporting must never break capture.
        }
    }

    async function uploadChunk({ blob = null, index = null, isFinal = false, durationMs = 0, transcriptionId = undefined }) {
        if (!fetchImpl) throw new Error('Recording upload is not available')

        const form = new FormData()
        form.append('domain', String(domain || ''))
        form.append('patient_id', String(patientId || ''))
        form.append('client_id', clientId)
        form.append('mime_type', String(blob?.type || eventMimeType || '').trim())
        if (recordingId) form.append('recording_id', String(recordingId))

        const linkedTranscriptionId = transcriptionId === undefined ? getTranscriptionId?.() : transcriptionId
        if (linkedTranscriptionId) form.append('transcription_id', String(linkedTranscriptionId))

        if (blob) {
            form.append('chunk_index', String(index))
            form.append('chunk', blob, `recording-${index}.webm`)
        }
        if (isFinal) {
            form.append('is_final', '1')
            form.append('duration_ms', String(Math.max(0, Math.round(durationMs))))
        }

        let lastError = null
        for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS; attempt += 1) {
            try {
                const headers = await getHeaders()
                const response = await fetchImpl('/api/transcription/recording-chunk', {
                    method: 'POST',
                    headers,
                    body: form,
                })
                const data = await response.json().catch(() => ({}))
                if (!response.ok) {
                    throw new Error(data?.error || 'Recording upload failed')
                }
                if (data?.recording_id) recordingId = data.recording_id
                return data
            } catch (error) {
                lastError = error
                if (attempt < UPLOAD_ATTEMPTS) await delay(UPLOAD_RETRY_DELAY_MS)
            }
        }
        throw lastError || new Error('Recording upload failed')
    }

    function enqueueChunk(blob) {
        chunkIndex += 1
        const index = chunkIndex
        queue = queue
            .then(() => uploadChunk({ blob, index }))
            .catch((error) => {
                report(error)
            })
    }

    function start() {
        if (started) return
        if (!MediaRecorderCtor) throw new Error('MediaRecorder is not available in this browser')
        if (!stream) throw new Error('A microphone stream is required to record audio')

        eventMimeType = resolveRecordingArchiveMimeType(MediaRecorderCtor)
        const options = { audioBitsPerSecond: RECORDING_ARCHIVE_BITRATE }
        if (eventMimeType) options.mimeType = eventMimeType

        recorder = new MediaRecorderCtor(stream, options)
        eventMimeType = String(recorder.mimeType || eventMimeType || '')
        recorder.ondataavailable = (event) => {
            if (event?.data && event.data.size > 0) enqueueChunk(event.data)
        }
        recorder.onerror = (event) => {
            report(event?.error || new Error('Recording archive stopped unexpectedly'))
        }

        startedAt = now()
        started = true
        recorder.start(RECORDING_ARCHIVE_TIMESLICE_MS)
    }

    /**
     * The transcript id is assigned by the transcription route, which may still be
     * finishing its last chunk when a short recording stops. Waiting briefly links
     * the recording to its transcript; finalising without the link is not fatal.
     */
    async function resolveTranscriptionId(maxWaitMs = 5000) {
        const attempts = Math.max(1, Math.ceil(maxWaitMs / 250))
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            const id = getTranscriptionId?.() || null
            if (id) return id
            if (attempt < attempts - 1) await delay(250)
        }
        return getTranscriptionId?.() || null
    }

    function finish() {
        if (finishing) return queue
        finishing = true

        const durationMs = Math.max(0, now() - startedAt)
        queue = queue
            .then(async () => {
                const transcriptionId = await resolveTranscriptionId()
                return uploadChunk({ isFinal: true, durationMs, transcriptionId })
            })
            .catch((error) => {
                report(error)
            })
            .then(() => {
                finished = true
                return null
            })
        return queue
    }

    function stop() {
        if (!started || finished) return queue
        if (finishing) return queue

        return new Promise((resolve) => {
            let settled = false
            const settle = () => {
                if (settled) return
                settled = true
                // Uploads queued before stop must land before the finalise request, which
                // is what `finish` appends to the same chain.
                Promise.resolve(finish()).then(resolve)
            }

            recorder.onstop = settle
            try {
                if (recorder.state === 'inactive') {
                    settle()
                } else {
                    recorder.stop()
                }
            } catch {
                settle()
            }
        })
    }

    return {
        start,
        stop,
        getRecordingId: () => recordingId,
        getClientId: () => clientId,
    }
}
