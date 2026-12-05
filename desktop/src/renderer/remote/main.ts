import type { RemoteApi, RemoteCommand } from '../../shared/ipcChannels'

// The hidden phone connection window (S10.2): one RTCPeerConnection and its `voiceup` data channel.
// Main decides when to start, restart or close; this only runs WebRTC and reports back. Reports
// carry candidate types, never addresses. Messages from the phone go to main unread. Since M8 it
// also sends the screen, send-only: main picks the display (TECH_SPEC §9.2b).

/** Decision note S10.1: 720p, 15 fps, H.264 first. The bitrate cap comes from the settings (S10.3). */
const VIDEO = { width: 1280, height: 720, fps: 15 }

declare global {
  interface Window {
    readonly voiceupRemote: RemoteApi
  }
  /** Chromium's insertable streams; TypeScript's DOM types don't have it yet. */
  class MediaStreamTrackGenerator extends MediaStreamTrack {
    constructor(init: { kind: 'video' })
    readonly writable: WritableStream<VideoFrame>
  }
}

const api = window.voiceupRemote

// Home network for now (PLAN.md, 2026-11-30): public STUN only, no relay (decision note S8.1).
const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }
]

interface Peer {
  readonly sessionId: string
  readonly connection: RTCPeerConnection
  readonly channel: RTCDataChannel
  screen?: MediaStream
  sender?: RTCRtpSender
  /** A black picture instead of the screen (S10.4). */
  paused: boolean
  black?: BlackPicture
  pausing: Promise<void>
}

interface BlackPicture {
  readonly track: MediaStreamTrack
  stop(): void
}

/**
 * Sent instead of the screen while paused (S10.4). A disabled screen track isn't enough: it turns
 * the next captured frame black, but Windows captures nothing while the screen is still or locked,
 * so the phone would keep the last picture. A canvas doesn't work either: this window is never
 * shown, so it never paints and a canvas stream sends nothing. The frames are built directly.
 */
function blackPicture(): BlackPicture {
  const generator = new MediaStreamTrackGenerator({ kind: 'video' })
  const writer = generator.writable.getWriter()
  // I420: black is Y 16, U and V 128.
  const pixels = VIDEO.width * VIDEO.height
  const data = new Uint8Array(pixels * 1.5)
  data.fill(16, 0, pixels)
  data.fill(128, pixels)
  const started = performance.now()
  const frame = (): void => {
    const timestamp = Math.round((performance.now() - started) * 1000)
    const black = new VideoFrame(data, {
      format: 'I420',
      codedWidth: VIDEO.width,
      codedHeight: VIDEO.height,
      timestamp
    })
    writer.write(black).catch((error: unknown) => {
      black.close()
      console.warn('Phone connection: a black frame was dropped', error)
    })
  }
  frame()
  const timer = setInterval(frame, 1000)
  return {
    track: generator,
    stop: () => {
      clearInterval(timer)
      writer.close().catch((error: unknown) => {
        console.warn('Phone connection: the black picture did not close cleanly', error)
      })
      generator.stop()
    }
  }
}

function stopScreen(current: Peer): void {
  // Stops the capture, and Windows' capture indicator with it.
  current.screen?.getTracks().forEach((track) => {
    track.stop()
  })
  current.screen = undefined
}

/** A fresh capture of the screen, or undefined if this peer is gone meanwhile. */
async function captureScreen(current: Peer): Promise<MediaStreamTrack | undefined> {
  const screen = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { max: VIDEO.width },
      height: { max: VIDEO.height },
      frameRate: { ideal: VIDEO.fps, max: VIDEO.fps }
    },
    audio: false
  })
  const track = screen.getVideoTracks().at(0)
  if (peer !== current || track === undefined) {
    screen.getTracks().forEach((t) => {
      t.stop()
    })
    return undefined
  }
  current.screen = screen
  track.contentHint = 'detail'
  return track
}

/**
 * Puts the black picture or the screen on the sender, whichever the pause says. Paused, nothing
 * is captured at all; resuming starts a fresh capture, because Windows ends the old one while it
 * is locked.
 */
async function applyPause(current: Peer): Promise<void> {
  const { sender } = current
  if (sender === undefined) return
  if (current.paused) {
    current.black ??= blackPicture()
    await sender.replaceTrack(current.black.track)
    stopScreen(current)
    return
  }
  const track = current.screen?.getVideoTracks().at(0) ?? (await captureScreen(current))
  if (track === undefined || peer !== current) return
  await sender.replaceTrack(track)
  current.black?.stop()
  current.black = undefined
}

/** One change at a time, in order, so a quick pause and resume can't cross. */
function queuePause(current: Peer): void {
  current.pausing = current.pausing
    .then(() => applyPause(current))
    .catch((error: unknown) => {
      fail(current.sessionId, 'PAUSE_FAILED', error)
    })
}

let peer: Peer | undefined

function close(): void {
  if (peer === undefined) return
  const { connection, channel, screen, black } = peer
  peer = undefined
  black?.stop()
  // Stops the capture, and Windows' capture indicator with it.
  screen?.getTracks().forEach((track) => {
    track.stop()
  })
  channel.close()
  connection.close()
}

async function sendOffer(current: Peer, iceRestart: boolean): Promise<void> {
  const offer = await current.connection.createOffer({ iceRestart })
  await current.connection.setLocalDescription(offer)
  if (peer !== current || offer.sdp === undefined) return
  api.signal({ event: 'sdp:offer', payload: { session_id: current.sessionId, sdp: offer.sdp } })
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback
}

/** The candidate types of the pair in use, or of the last one tried. */
async function reportRoute(current: Peer): Promise<void> {
  const stats = await current.connection.getStats()
  const byId = new Map<string, Record<string, unknown>>()
  stats.forEach((entry: Record<string, unknown>) => {
    byId.set(text(entry['id'], ''), entry)
  })
  let pair: Record<string, unknown> | undefined
  stats.forEach((entry: Record<string, unknown>) => {
    if (entry['type'] !== 'candidate-pair') return
    if (entry['nominated'] === true || entry['state'] === 'succeeded' || pair === undefined) {
      pair = entry
    }
  })
  if (pair === undefined || peer !== current) return
  const local = byId.get(text(pair['localCandidateId'], ''))
  const remote = byId.get(text(pair['remoteCandidateId'], ''))
  api.report({
    kind: 'route',
    sessionId: current.sessionId,
    local: text(local?.['candidateType'], 'none').slice(0, 16),
    remote: text(remote?.['candidateType'], 'none').slice(0, 16),
    protocol: text(local?.['protocol'], '?').slice(0, 8)
  })
}

function fail(sessionId: string, code: string, error: unknown): void {
  console.warn(`Phone connection: ${code}`, error)
  api.report({ kind: 'error', sessionId, code })
}

/** H.264 first, then VP8, then the rest (decision note S10.1). */
function preferCodecs(transceiver: RTCRtpTransceiver): void {
  const codecs = RTCRtpSender.getCapabilities('video')?.codecs ?? []
  const rank = (mime: string): number => (mime === 'video/H264' ? 0 : mime === 'video/VP8' ? 1 : 2)
  transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a.mimeType) - rank(b.mimeType)))
}

/** Adds the screen to the connection; without it the data channel still works (voice). */
async function addScreen(current: Peer, maxBitrate: number): Promise<void> {
  try {
    // Paused from the start: the black picture, and no capture until resumed.
    const track = current.paused
      ? (current.black ??= blackPicture()).track
      : await captureScreen(current)
    if (track === undefined || peer !== current) return
    const transceiver = current.connection.addTransceiver(track, {
      direction: 'sendonly',
      streams: [new MediaStream([track])],
      // A cap only: WebRTC's congestion control still lowers it on a weak link.
      sendEncodings: [{ maxBitrate }]
    })
    preferCodecs(transceiver)
    current.sender = transceiver.sender
    // A pause or resume that came while the capture started is applied now.
    queuePause(current)
  } catch (error: unknown) {
    fail(current.sessionId, 'SCREEN_FAILED', error)
  }
}

function start(sessionId: string, maxBitrate: number, paused: boolean): void {
  close()
  const connection = new RTCPeerConnection({ iceServers: ICE_SERVERS })
  const channel = connection.createDataChannel('voiceup', { ordered: true })
  const current: Peer = { sessionId, connection, channel, paused, pausing: Promise.resolve() }
  peer = current

  connection.onicecandidate = ({ candidate }) => {
    if (peer !== current) return
    api.signal({
      event: 'ice',
      payload: {
        session_id: sessionId,
        candidate: candidate?.candidate ?? null,
        sdp_mid: candidate?.sdpMid ?? null,
        sdp_m_line_index: candidate?.sdpMLineIndex ?? null
      }
    })
  }
  connection.onconnectionstatechange = () => {
    if (peer !== current) return
    const state = connection.connectionState
    api.report({ kind: 'state', sessionId, state })
    if (state === 'connected' || state === 'failed') {
      reportRoute(current).catch((error: unknown) => {
        fail(sessionId, 'STATS_FAILED', error)
      })
    }
  }
  channel.onopen = () => {
    if (peer === current) api.report({ kind: 'channel', sessionId, open: true })
  }
  channel.onclose = () => {
    if (peer === current) api.report({ kind: 'channel', sessionId, open: false })
  }
  // Passed on as it comes: main checks every message against the protocol (S12.2).
  channel.binaryType = 'arraybuffer'
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (peer !== current) return
    if (typeof data === 'string') api.channelMessage({ sessionId, data })
    else if (data instanceof ArrayBuffer)
      api.channelMessage({ sessionId, data: new Uint8Array(data) })
  }

  addScreen(current, maxBitrate)
    .then(() => (peer === current ? sendOffer(current, false) : undefined))
    .catch((error: unknown) => {
      fail(sessionId, 'OFFER_FAILED', error)
    })
}

async function handleSignal(command: Extract<RemoteCommand, { kind: 'signal' }>): Promise<void> {
  const current = peer
  if (current === undefined) return
  if (command.event === 'sdp:answer') {
    const { sdp } = command.payload as { sdp: string }
    await current.connection.setRemoteDescription({ type: 'answer', sdp })
    return
  }
  const ice = command.payload as {
    candidate: string | null
    sdp_mid: string | null
    sdp_m_line_index: number | null
  }
  // A null candidate is the end-of-candidates marker.
  await current.connection.addIceCandidate(
    ice.candidate === null
      ? null
      : { candidate: ice.candidate, sdpMid: ice.sdp_mid, sdpMLineIndex: ice.sdp_m_line_index }
  )
}

api.onCommand((command) => {
  switch (command.kind) {
    case 'start':
      start(command.sessionId, command.maxBitrate, command.paused)
      return
    case 'screen':
      if (peer?.sessionId !== command.sessionId) return
      peer.paused = command.paused
      queuePause(peer)
      return
    case 'restartIce': {
      const current = peer
      if (current?.sessionId !== command.sessionId) return
      current.connection.restartIce()
      sendOffer(current, true).catch((error: unknown) => {
        fail(command.sessionId, 'RESTART_FAILED', error)
      })
      return
    }
    case 'close':
      if (peer?.sessionId === command.sessionId) close()
      return
    case 'send':
      // Dropped if the channel isn't open: the phone asks again, and S12.4 resends the state.
      if (peer?.sessionId === command.sessionId && peer.channel.readyState === 'open') {
        peer.channel.send(command.text)
      }
      return
    case 'signal': {
      const sessionId = peer?.sessionId
      handleSignal(command).catch((error: unknown) => {
        if (sessionId !== undefined) fail(sessionId, 'SIGNAL_FAILED', error)
      })
      return
    }
  }
})
