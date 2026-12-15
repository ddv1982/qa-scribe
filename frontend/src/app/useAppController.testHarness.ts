// Load the controller only after controllerTestMock has installed its Tauri mocks.
// Tests that only need Tauri mocks without useAppController should import from
// ./controllerMock.testHarness directly to avoid pulling in the full controller graph.
export {
  cleanupControllerTest,
  deferred,
  getTauriMock,
  getTauriWindowMock,
  renderWithControllerStartup,
  sessionNoteStateFixture,
  setupControllerTest,
} from './controllerMock.testHarness'

export const { useAppController } = await import('./useAppController')
