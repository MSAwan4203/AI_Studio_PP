export const app = {
  sideNavLabel: 'Sidebar navigation',
  version: 'v{version}',
  tabs: {
    chat: 'Chat',
    library: 'Library',
    memory: 'Memory',
    projects: 'Projects',
    saved: 'Saved',
    capabilities: 'Capabilities',
    preset: 'Presets',
    automation: 'Automation',
    settings: 'Settings',
  },
  errorBoundary: {
    routeTitle: 'This view ran into a problem',
    rootTitle: 'Something went wrong',
    routeDescription:
      '{view} could not load. Your other tabs still work, and a sanitized crash report was saved.',
    subpageDescription:
      '{view} could not load. Other settings tabs still work, and a sanitized crash report was saved.',
    rootDescription:
      'The panel encountered an unexpected error. Reload to restore it, or export diagnostics for troubleshooting.',
    floatingChatDescription:
      'Floating chat ran into a problem. Reload the panel to restore chat, or export diagnostics.',
    defaultViewName: 'This view',
    retry: 'Retry',
    reloadPanel: 'Reload Panel',
    exportDiagnostics: 'Export Diagnostics',
    exporting: 'Exporting...',
    exportFailed: 'Could not download diagnostics.',
    technicalDetails: 'Technical details',
    errorLabel: 'Error',
    routeLabel: 'Route',
    reportIdLabel: 'Report ID',
  },
} as const;
