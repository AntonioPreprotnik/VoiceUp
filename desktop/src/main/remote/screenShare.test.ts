import type { DesktopCapturerSource, Session, WebFrameMain } from 'electron'
import { beforeEach, describe, expect, it } from 'vitest'
import { resetFakes, session as fakes } from '../../../test/fakes/electron'
import { installScreenShare } from './screenShare'

const REMOTE_FRAME = { name: 'remote' } as unknown as WebFrameMain
const OTHER_FRAME = { name: 'terminal' } as unknown as WebFrameMain
const SCREEN = { id: 'screen:0:0', name: 'Screen 1' } as unknown as DesktopCapturerSource

let source: DesktopCapturerSource | undefined
let listFails = false

beforeEach(() => {
  resetFakes()
  source = SCREEN
  listFails = false
  installScreenShare(fakes.defaultSession as unknown as Session, {
    isRemoteFrame: (frame) => frame === REMOTE_FRAME,
    pickSource: () => (listFails ? Promise.reject(new Error('no')) : Promise.resolve(source))
  })
})

async function ask(frame: WebFrameMain | null): Promise<unknown> {
  return new Promise((resolve) => {
    fakes.defaultSession.displayMediaHandler?.({ frame }, resolve)
  })
}

describe('screen capture for the phone (S10.2)', () => {
  it('gives the remote window the picked screen, video only', async () => {
    expect(await ask(REMOTE_FRAME)).toEqual({ video: SCREEN })
  })

  it.each([
    ['another window', OTHER_FRAME],
    ['no frame', null]
  ])('gives %s nothing', async (_label, frame) => {
    expect(await ask(frame)).toEqual({})
  })

  it('gives nothing when there is no screen, or listing them fails', async () => {
    source = undefined
    expect(await ask(REMOTE_FRAME)).toEqual({})
    listFails = true
    expect(await ask(REMOTE_FRAME)).toEqual({})
  })
})
