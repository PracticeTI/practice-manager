import test from 'node:test'
import assert from 'node:assert/strict'

import {
    createRecordingArchive,
    createRecordingClientId,
    resolveRecordingArchiveMimeType,
} from '../src/app/admin/patients/recordingArchive.js'

function fakeRecorder(supported) {
    return {
        isTypeSupported: (type) => supported.includes(type),
    }
}

test('the first supported Opus container is preferred', () => {
    assert.equal(
        resolveRecordingArchiveMimeType(fakeRecorder(['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'])),
        'audio/webm;codecs=opus'
    )
    assert.equal(
        resolveRecordingArchiveMimeType(fakeRecorder(['audio/webm', 'audio/mp4'])),
        'audio/webm'
    )
})

test('a browser without a supported container is left to the recorder default', () => {
    assert.equal(resolveRecordingArchiveMimeType(fakeRecorder([])), '')
    assert.equal(resolveRecordingArchiveMimeType(null), '')
})

test('a recorder that cannot answer lets the preferred container through', () => {
    assert.equal(resolveRecordingArchiveMimeType({}), 'audio/webm;codecs=opus')
})

test('a client id is generated without collisions obvious enough to matter', () => {
    const ids = new Set(Array.from({ length: 50 }, () => createRecordingClientId()))
    assert.equal(ids.size, 50)
    for (const id of ids) {
        assert.match(id, /^[A-Za-z0-9._:-]+$/)
    }
})

function fakeMediaRecorderFactory(options = {}) {
    return class FakeMediaRecorder {
        static isTypeSupported(type) {
            return type === 'audio/webm;codecs=opus'
        }

        constructor(stream, recorderOptions) {
            this.stream = stream
            this.recorderOptions = recorderOptions
            this.state = 'inactive'
            this.mimeType = recorderOptions?.mimeType || ''
            fakeMediaRecorderFactory.last = this
        }

        start(timeslice) {
            this.timeslice = timeslice
            this.state = 'recording'
        }

        stop() {
            this.state = 'inactive'
            this.ondataavailable?.({ data: new Blob(['fragment'], { type: this.mimeType }) })
            this.onstop?.()
        }
    }
}

test('fragments stream as they arrive and the finalise call closes the recording', async () => {
    const bodies = []
    const fetchImpl = async (url, init) => {
        bodies.push({ url, body: init.body })
        return { ok: true, json: async () => ({ recording_id: 9, status: 'recording' }) }
    }

    let transcriptionId = 42
    const FailingRecorder = fakeMediaRecorderFactory()
    const archive = createRecordingArchive({
        stream: { id: 'fake-stream' },
        domain: 'southeastot',
        patientId: 21,
        clientId: 'client-1',
        getHeaders: async () => ({}),
        getTranscriptionId: () => transcriptionId,
        fetchImpl,
        MediaRecorderCtor: FailingRecorder,
        onError: (error) => { throw error },
    })

    archive.start()
    assert.equal(fakeMediaRecorderFactory.last.timeslice, 15000)
    assert.equal(fakeMediaRecorderFactory.last.recorderOptions.audioBitsPerSecond, 24000)

    transcriptionId = 42
    await archive.stop()

    assert.equal(bodies.length, 2)
    assert.equal(bodies[0].body.get('chunk_index'), '1')
    assert.equal(bodies[0].body.get('client_id'), 'client-1')
    assert.equal(bodies[0].body.get('is_final'), null)
    assert.ok(bodies[0].body.get('chunk') instanceof Blob)

    assert.equal(bodies[1].body.get('is_final'), '1')
    assert.equal(bodies[1].body.get('transcription_id'), '42')
    assert.equal(bodies[1].body.get('duration_ms') !== null, true)
    assert.equal(bodies[1].body.get('chunk'), null)
    assert.equal(archive.getRecordingId(), 9)
})
