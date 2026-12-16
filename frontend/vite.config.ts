import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const unitTestFiles = [
  'src/app/navigationRoute.test.ts',
  'src/app/platformShortcuts.test.ts',
  'src/app/recordActions.foreignSessionConflict.test.ts',
  'src/app/sessionChat.isolation.test.ts',
  'src/app/sessionChat.permissions.test.ts',
  'src/app/sessionChat.presentation.test.ts',
  'src/app/sessionChat.recoveryIsolation.test.ts',
  'src/settings/settings.test.ts',
  'src/tauri.test.ts',
  'src/jira/requirements.test.ts',
  'src/testware/acceptanceCriteria.test.ts',
  'src/testware/caseSaveQueue.test.ts',
  'src/testware/testRunReport.test.ts',
  'src/ui/format.test.ts',
  'src/views/SettingsViewSupport.catalog.test.ts',
]

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'editor'
          if (id.includes('lucide-react')) return 'icons'
          return 'vendor'
        }
      }
    }
  },
  server: {
    strictPort: true,
    port: 5173
  },
  test: {
    // The slowest test takes about two seconds on an idle machine, but shared CI
    // hosts have stalled single tests past ten. This ceiling only catches hangs;
    // assertion failures still surface through waitFor's own one-second limit.
    testTimeout: 30_000,
    pool: 'threads',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: unitTestFiles,
        },
      },
      {
        extends: true,
        test: {
          name: 'dom',
          environment: 'jsdom',
          setupFiles: ['./src/test/dialogPolyfill.ts'],
          include: ['src/**/*.test.{ts,tsx}'],
          exclude: unitTestFiles,
        },
      },
    ],
  }
})
