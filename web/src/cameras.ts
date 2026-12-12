import { answerSendsVideo, followed, parseAnswer, type Camera } from './cameras-model.js'

const API = '/plugins/signalk-unifi-protect'
const POLL_MS = 1_000
const RETRY_AFTER_ERROR_MS = 10_000
/** Without a WebRTC connection by then, the page plays the MP4 stream instead. */
const WEBRTC_WAIT_MS = 6_000
const ICE_GATHER_MS = 2_000
/** How long the check of a refused MP4 stream's type may take. */
const SERVED_CHECK_MS = 8_000
const STORE = 'signalk-unifi-protect.cameras'

const nav = document.getElementById('cameras') as HTMLElement
const follow = document.getElementById('follow') as HTMLInputElement
const qualitySelect = document.getElementById('quality') as HTMLSelectElement
const video = document.getElementById('video') as HTMLVideoElement
const message = document.getElementById('message') as HTMLParagraphElement

interface Stored {
  camera?: string
  follow?: boolean
  quality?: string
}

function load(): Stored {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}')
    return typeof stored === 'object' && stored !== null ? stored : {}
  } catch {
    return {}
  }
}

const stored = load()
let cameras: Camera[] = []
let shown: string | undefined = stored.camera
let shownMotionSeenMs: number | undefined
let live = false
/** One try to play a camera's stream. */
interface Attempt {
  key: string
  quality: string
  /** go2rtc answered WebRTC without video. */
  noWebrtcVideo?: boolean
  /** The browser refused the MP4 stream as a source it cannot play. */
  refused?: boolean
}

let playing: Attempt | undefined
let peer: RTCPeerConnection | undefined
let fallbackTimer: ReturnType<typeof setTimeout> | undefined
/** The stream that last failed to play, and when it may be tried again. */
let failed: { key: string; quality: string; retryAtMs: number; attempt: Attempt } | undefined
/**
 * Cameras whose video this browser cannot play. Polls leave them be; a click
 * on one tries it again, and a change of quality all of them, for example
 * after Enhanced encoding was turned off in Protect.
 */
const noVideo = new Set<string>()
/** The camera Follow motion last switched away from, to go back to. */
let followedFrom: string | undefined

/** The camera's video is in a codec this browser cannot play. */
class NoVideo extends Error {}
follow.checked = stored.follow ?? false
qualitySelect.value = stored.quality === 'high' ? 'high' : 'medium'

function save(): void {
  const value: Stored = { camera: shown, follow: follow.checked, quality: qualitySelect.value }
  localStorage.setItem(STORE, JSON.stringify(value))
}

function say(text: string): void {
  message.textContent = text
  message.hidden = text === ''
}

function stopVideo(): void {
  clearTimeout(fallbackTimer)
  peer?.close()
  peer = undefined
  video.pause()
  video.removeAttribute('src')
  video.srcObject = null
  playing = undefined
}

function streamUrl(key: string, quality: string, file: string): string {
  return `${API}/live/${encodeURIComponent(key)}/${file}?quality=${encodeURIComponent(quality)}`
}

function playMp4(key: string, quality: string): void {
  peer?.close()
  peer = undefined
  video.srcObject = null
  video.src = streamUrl(key, quality, 'stream.mp4')
  void video.play().catch(() => undefined)
}

async function gathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return
  }
  await new Promise<void>((resolve) => {
    const done = (): void => {
      if (pc.iceGatheringState === 'complete') {
        resolve()
      }
    }
    pc.addEventListener('icegatheringstatechange', done)
    setTimeout(resolve, ICE_GATHER_MS)
  })
}

async function playWebrtc(attempt: Attempt): Promise<void> {
  const { key, quality } = attempt
  const pc = new RTCPeerConnection()
  peer = pc
  const media = new MediaStream()
  pc.addTransceiver('video', { direction: 'recvonly' })
  pc.addTransceiver('audio', { direction: 'recvonly' })
  pc.addEventListener('track', (event) => {
    media.addTrack(event.track)
    video.srcObject = media
    void video.play().catch(() => undefined)
  })
  pc.addEventListener('connectionstatechange', () => {
    if (pc === peer && pc.connectionState === 'connected') {
      clearTimeout(fallbackTimer)
      say('')
    }
    if (pc === peer && pc.connectionState === 'failed') {
      clearTimeout(fallbackTimer)
      playMp4(key, quality)
    }
  })
  await pc.setLocalDescription(await pc.createOffer())
  await gathered(pc)
  const res = await fetch(streamUrl(key, quality, 'webrtc'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/sdp' },
    body: pc.localDescription?.sdp ?? ''
  })
  if (!res.ok) {
    throw new Error(await errorText(res))
  }
  const sdp = await res.text()
  if (!answerSendsVideo(sdp)) {
    if (pc === peer) {
      attempt.noWebrtcVideo = true
      throw new NoVideo()
    }
    // The MP4 fallback already runs: unless it shows video, its 'error' then
    // means the codec. Or it already failed, refused.
    if (playing === attempt && video.videoWidth === 0) {
      attempt.noWebrtcVideo = true
    } else if (failed?.attempt === attempt && attempt.refused === true) {
      attempt.noWebrtcVideo = true
      blameCodecIfServed(attempt)
    }
  }
  if (pc !== peer) {
    return
  }
  await pc.setRemoteDescription({ type: 'answer', sdp })
}

async function errorText(res: Response): Promise<string> {
  try {
    const body: unknown = await res.json()
    const error = (body as { error?: unknown }).error
    return typeof error === 'string' ? error : `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

function show(key: string | undefined): void {
  const quality = qualitySelect.value
  if (!live || key === undefined) {
    stopVideo()
    return
  }
  if (playing?.key === key && playing.quality === quality) {
    return
  }
  stopVideo()
  // A new attempt supersedes the last failure, and with it a codec check
  // still pending for it.
  failed = undefined
  const attempt: Attempt = { key, quality }
  playing = attempt
  say('Connecting…')
  fallbackTimer = setTimeout(() => {
    if (playing === attempt) {
      playMp4(key, quality)
    }
  }, WEBRTC_WAIT_MS)
  playWebrtc(attempt).catch((err: unknown) => {
    if (playing !== attempt) {
      return
    }
    clearTimeout(fallbackTimer)
    if (err instanceof NoVideo) {
      // Some browsers decode H.265 in MP4, though not over WebRTC; where it
      // fails, 'loadedmetadata' or 'error' below says so.
      playMp4(key, quality)
      return
    }
    console.warn(`WebRTC failed, playing MP4: ${err instanceof Error ? err.message : String(err)}`)
    playMp4(key, quality)
  })
}

/**
 * Instead of a black picture: back to the camera Follow motion left for this
 * one, or else a message saying what to change.
 */
function cannotPlay(key: string): void {
  stopVideo()
  noVideo.add(key)
  const back = followedFrom
  followedFrom = undefined
  if (follow.checked && back !== undefined && !noVideo.has(back)) {
    if (cameras.some((c) => c.key === back)) {
      shown = back
      shownMotionSeenMs = undefined
      render()
      show(shown)
      return
    }
  }
  render()
  say(noVideoText(key))
}

function noVideoText(key: string): string {
  const name = cameras.find((c) => c.key === key)?.name ?? key
  return (
    `${name} sends video this browser cannot play, probably H.265. ` +
    'Turn off Enhanced encoding for this camera in UniFi Protect.'
  )
}

video.addEventListener('playing', () => {
  say('')
})

// An MP4 stream whose video the browser cannot decode plays its sound alone.
video.addEventListener('loadedmetadata', () => {
  if (playing === undefined || video.srcObject !== null) {
    return
  }
  if (video.videoWidth === 0) {
    cannotPlay(playing.key)
  } else {
    // It decodes the video, so a later error is the network's, not the codec's.
    playing.noWebrtcVideo = false
  }
})

/**
 * The MP4 stream's type as the server sends it, with go2rtc's codecs
 * (`video/mp4; codecs="hvc1…"`); undefined for an error answer.
 */
async function servedType(key: string, quality: string): Promise<string | undefined> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, SERVED_CHECK_MS)
  try {
    const res = await fetch(streamUrl(key, quality, 'stream.mp4'), {
      cache: 'no-store',
      signal: controller.signal
    })
    const type = res.headers.get('Content-Type') ?? ''
    return res.ok && type.startsWith('video/') ? type : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    // Ends the stream once its headers are read.
    controller.abort()
  }
}

/**
 * After a WebRTC answer without video and a refused MP4, the camera is marked
 * when the server does send the stream and the browser says it cannot play
 * its codecs; a refusal by a server error or a passing network fault stays
 * on the retry path. Applies while the failed attempt is still the last one.
 */
function blameCodecIfServed(attempt: Attempt): void {
  void servedType(attempt.key, attempt.quality).then((type) => {
    const current =
      failed?.attempt === attempt &&
      playing === undefined &&
      shown === attempt.key &&
      qualitySelect.value === attempt.quality
    if (current && type !== undefined && video.canPlayType(type) === '') {
      cannotPlay(attempt.key)
    }
  })
}

video.addEventListener('error', () => {
  const attempt = playing
  if (attempt === undefined) {
    return
  }
  // Stopped, so a later poll starts over, but not at every poll while the
  // camera stays unreachable.
  attempt.refused = video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED
  stopVideo()
  failed = {
    key: attempt.key,
    quality: attempt.quality,
    retryAtMs: Date.now() + RETRY_AFTER_ERROR_MS,
    attempt
  }
  say('The video could not be played')
  if (attempt.noWebrtcVideo === true && attempt.refused) {
    blameCodecIfServed(attempt)
  }
})

function waitingAfterError(key: string | undefined, now: number): boolean {
  return (
    playing === undefined &&
    failed !== undefined &&
    failed.key === key &&
    failed.quality === qualitySelect.value &&
    now < failed.retryAtMs
  )
}

function render(): void {
  nav.replaceChildren(
    ...cameras.map((camera) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = camera.name
      button.setAttribute('aria-pressed', String(camera.key === shown))
      button.classList.toggle('motion', camera.motion)
      if (noVideo.has(camera.key)) {
        button.classList.add('no-video')
        button.title = 'This browser cannot play the video of this camera'
      }
      button.addEventListener('click', () => {
        noVideo.delete(camera.key)
        followedFrom = undefined
        shown = camera.key
        shownMotionSeenMs = Date.now()
        save()
        render()
        show(shown)
      })
      return button
    })
  )
}

async function poll(): Promise<void> {
  try {
    const res = await fetch(`${API}/cameras`, { cache: 'no-store' })
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? 'Sign in to see the cameras'
          : `HTTP ${res.status}`
      )
    }
    const answer = parseAnswer(await res.json())
    if (answer === undefined) {
      throw new Error('Unexpected answer from the plugin')
    }
    cameras = answer.cameras
    live = answer.live
    const now = Date.now()
    if (cameras.find((c) => c.key === shown)?.motion) {
      shownMotionSeenMs = now
    }
    if (follow.checked) {
      const next = followed(cameras, shown, shownMotionSeenMs, now, noVideo)
      if (next !== shown) {
        followedFrom = shown
        shown = next
        shownMotionSeenMs = now
      }
    }
    if (!cameras.some((c) => c.key === shown)) {
      shown = cameras[0]?.key
    }
    render()
    if (!live) {
      stopVideo()
      say(answer.reason)
    } else if (shown !== undefined && noVideo.has(shown)) {
      // Not tried again; after a restart, the message comes back.
      if (playing !== undefined) {
        stopVideo()
      }
      say(noVideoText(shown))
    } else if (!waitingAfterError(shown, now)) {
      show(shown)
    }
  } catch (err) {
    say(err instanceof Error ? err.message : String(err))
  }
}

follow.addEventListener('change', save)
qualitySelect.addEventListener('change', () => {
  save()
  // Each quality is its own stream: every camera may be worth a try again.
  noVideo.clear()
  render()
  show(shown)
})

void poll()
setInterval(() => void poll(), POLL_MS)
