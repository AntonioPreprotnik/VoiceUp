import { contextBridge, ipcRenderer } from 'electron'
import type { Channels as SharedChannels, RemoteApi, RemoteCommand } from '../shared/ipcChannels'

// A sandboxed preload must be a single file, so it can't share code with another preload: the
// bundler would split it into a chunk this can't load. These are checked against the shared list.
const Channels = {
  remoteCommand: 'remote:command',
  remoteSignalOut: 'remote:signalOut',
  remoteReport: 'remote:report',
  remoteChannelIn: 'remote:channelIn'
} as const satisfies Partial<typeof SharedChannels>

// Phone connection window preload (S10.2). Security rule 7: named functions only, and the IPC
// event never reaches the page. Security rule 2: this preload serves the remote window only.
const api: RemoteApi = {
  onCommand: (listener) => {
    ipcRenderer.on(Channels.remoteCommand, (_event, command: RemoteCommand) => {
      listener(command)
    })
  },
  signal: (signal) => {
    ipcRenderer.send(Channels.remoteSignalOut, signal)
  },
  report: (report) => {
    ipcRenderer.send(Channels.remoteReport, report)
  },
  channelMessage: (message) => {
    ipcRenderer.send(Channels.remoteChannelIn, message)
  }
}

contextBridge.exposeInMainWorld('voiceupRemote', api)
