# Recordings

The original audio behind a live transcription. Transcripts are built from 7-second
PCM chunks that are sent to the provider and discarded, so without this nothing lets a
practitioner check what was actually said.

## What is stored

| Table | Row |
|-------|-----|
| `patient_recordings` | One per recording: patient, optional transcript, status, duration, fragment count and total size |
| `patient_recording_chunks` | One per uploaded fragment, with its own `domain` so the tenant policy filters it directly |

Audio is compressed Opus (24 kbps mono), so an hour is about 11 MB. Fragments are
stored as rows rather than appended to one `BYTEA` value: `file_data = file_data || $1`
rewrites and re-TOASTs the whole column on every chunk, and rows leave a partial
recording recoverable when a tab closes mid-session.

`status` is `recording` until the client finalises, then `complete` when fragments are
contiguous (`1..n`) or `incomplete` when one is missing. An incomplete recording is
kept: it is usually still worth listening to from the start.

Retention follows the transcript. Deleting a transcript permanently (`recycling.js`
purges `pending delete` rows) cascades to the recording and its fragments.

## Capture

`apps/core/src/app/admin/patients/recordingArchive.js` opens a second `MediaRecorder`
on the same microphone stream the transcription pipeline uses. It records Opus at
24 kbps with a 15-second timeslice, and each fragment is posted as it is produced —
roughly 45 KB per request, well below any host's request body limit.

`client_id` is generated once per browser recording (`crypto.randomUUID()`), so a
retried fragment resolves to the same row instead of starting a second recording.

The live transcript path is unchanged: raw PCM is still flushed every 7 seconds as
WAV and sent to the transcription provider. The archive never touches that path, and
a failure in the archive is reported without stopping the transcript.

## API

| Route | Purpose |
|-------|---------|
| `POST /api/transcription/recording-chunk` | Append one fragment, or finalise with `is_final=1` and `duration_ms` |
| `GET /api/database/patient-recordings/[id]` | Metadata plus a short-lived `audio_url` |
| `GET /api/database/patient-recordings/[id]/audio` | Streamed audio, honours `Range` |

The transcript list returns `recording_id` and `recording_seconds` when a recording
exists, which is what the transcript panel uses to render a player.

### Playback authorisation

An `<audio>` element cannot send an `Authorization` header, and putting the admin
session token in a URL would leak it into history and request logs. The metadata route
therefore mints a token scoped to one recording, one domain and 30 minutes
(`lib/recordingAccessToken.js`), and the audio route accepts either that token or the
normal admin bearer token.

The route is listed as self-authorising in `lib/databaseApiGate.js` so the API gate
lets the anonymous `<audio>` request reach it; the handler still rejects a missing or
invalid token. Keep that list to reads of this one route.

## Byte ranges

The audio route maps a requested window onto the fragments that cover it
(`lib/recordingByteRange.js`), reads only those rows, and streams them, so a host's
response size cap does not apply and seeking does not download the whole recording.
It answers `206` with `Content-Range` for a range, `416` with `bytes */<total>` when
unsatisfiable, and `200` for a full read.

## Browser support

Recordings are Opus in WebM. Current Chrome, Edge, Firefox and Safari decode it; when
a browser records AAC in MP4 instead (some Safari versions), that container is stored
and plays natively.

Some Chromium builds ship MP3 and WAV decoders but no Opus decoder — the VS Code
integrated browser is one — so the media element fails with
`MEDIA_ERR_SRC_NOT_SUPPORTED`. The transcript panel detects that failure, explains it,
and offers the file for download rather than leaving a broken player on screen. Nothing
is re-encoded: the recording is unchanged and plays in a normal browser.

## Configuration

`RECORDING_TOKEN_SECRET` optionally signs playback links; it falls back to
`JWT_SECRET` (and, like `lib/auth.js`, to the development default when neither is set).
A deployment that sets `JWT_SECRET` needs no extra configuration.

Storage is the database today. Moving to a bucket means changing where fragments are
written; the client protocol and the range mapping stay the same, because each
fragment is already an independent object.
