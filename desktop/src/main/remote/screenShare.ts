import {
  desktopCapturer,
  screen,
  webContents,
  type DesktopCapturerSource,
  type Session,
  type WebFrameMain
} from 'electron'
import { log } from '../log'

export interface ScreenShareOptions {
  /** Whether this frame is the hidden phone connection window's own page. */
  readonly isRemoteFrame: (frame: WebFrameMain | null) => boolean
  /** The display to send, picked here and never by the page (decision note S10.1). */
  readonly pickSource: () => Promise<DesktopCapturerSource | undefined>
}

/**
 * The screen for the phone (S10.2 video, TECH_SPEC §9.2b). Only the remote window's page may
 * capture, only video, and only the source main picks; every other request gets nothing.
 */
export function installScreenShare(session: Session, options: ScreenShareOptions): void {
  session.setDisplayMediaRequestHandler((request, callback) => {
    if (!options.isRemoteFrame(request.frame)) {
      log.warn('Screen capture refused: not the phone connection window')
      callback({})
      return
    }
    options
      .pickSource()
      .then((source) => {
        if (source === undefined) {
          log.warn('Screen capture: no screen to share')
          callback({})
          return
        }
        log.info('Phone connection: sharing the screen')
        // Video only: the phone never hears the PC.
        callback({ video: source })
      })
      .catch((error: unknown) => {
        log.error('Screen capture: could not list the screens', error)
        callback({})
      })
  })
}

/** The primary display, or the first one if Windows names none (S10.3 adds a choice). */
export async function primaryScreen(): Promise<DesktopCapturerSource | undefined> {
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: 0, height: 0 }
  })
  const primary = String(screen.getPrimaryDisplay().id)
  return sources.find((source) => source.display_id === primary) ?? sources.at(0)
}

/** The top frame of a page in a window of the given kind. */
export function isTopFrameOf(frame: WebFrameMain | null, isKind: (id: number) => boolean): boolean {
  if (frame === null || frame.parent !== null) return false
  const owner = webContents.fromFrame(frame)
  return owner !== undefined && isKind(owner.id)
}
