import type { Session } from 'electron'

interface MediaDetails {
  readonly mediaTypes?: readonly string[]
}

/**
 * Security rule 6: every permission is denied, except the microphone for the recorder window, only
 * for audio, and screen capture for the phone connection window, only for video (S10.2; which
 * screen is still main's choice, `remote/screenShare.ts`). Both take a webContents id.
 */
export function installPermissions(
  session: Session,
  isRecorder: (id: number) => boolean,
  isRemote: (id: number) => boolean = () => false
): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const { mediaTypes = [] } = details as MediaDetails
    const only = (kind: string): boolean =>
      mediaTypes.length > 0 && mediaTypes.every((type) => type === kind)
    const microphone = permission === 'media' && only('audio') && isRecorder(webContents.id)
    const screen = permission === 'display-capture' && only('video') && isRemote(webContents.id)
    callback(microphone || screen)
  })
  session.setPermissionCheckHandler((webContents, permission) => {
    return permission === 'media' && webContents !== null && isRecorder(webContents.id)
  })
}
