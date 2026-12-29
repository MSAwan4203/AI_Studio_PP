export const background = {
  contextMenus: {
    sendToChat: 'Send to chat',
  },
  auth: {
    missingDeepSeek:
      'Open aistudio.google.com or start the local backend (`npm run backend`) and try again.',
  },
  export: {
    generating: 'Generating export files',
    cancelled: 'Export cancelled',
    emptyHistory:
      'No messages were returned for the current conversation. The server returned an empty history; please try again.',
  },
  sync: {
    missingWebDav: 'WebDAV is not configured',
    missingSync: 'Cloud sync is not configured',
    configChanged:
      'Sync settings changed in another extension window. Review the current target and try again.',
    configCommitIndeterminate:
      'Could not confirm whether the sync settings were saved. The current settings will be reloaded.',
    missingRemoteFile:
      'Remote file {file} is missing. Download stopped to avoid overwriting local data.',
    authorizationNotRequired: 'The current sync method does not require authorization',
    identityUnavailable: 'OAuth authorization is not available in this browser context',
    oauthCancelled: 'Authorization was cancelled',
    oauthProviderError: 'Authorization failed: {error}',
    oauthMissingCode: 'Authorization failed: no authorization code was returned',
    oauthRefreshFailed: 'Failed to refresh access token (HTTP {status}){detail}',
    oauthTokenExchangeFailed: 'Failed to get token (HTTP {status}){detail}',
    gdriveMissingRefreshToken:
      'Google did not return a refresh_token. Revoke access and authorize again.',
    gdriveMissingAuthorization: 'Google Drive is not authorized. Click Authorize first.',
    gdriveAuthorizationExpired: 'Google authorization expired. Authorize again.',
    gdriveConnectFailed: 'Failed to connect to Google Drive (HTTP {status})',
    gdriveQueryFailed: 'Failed to query {name} (HTTP {status})',
    gdriveDownloadFailed: 'Failed to download {key} from Google Drive (HTTP {status})',
    gdriveUploadFailed: 'Failed to upload {name} to Google Drive (HTTP {status})',
    onedriveMissingRefreshToken:
      'Microsoft did not return a refresh_token. Revoke access and authorize again.',
    onedriveMissingAuthorization: 'OneDrive is not authorized. Click Authorize first.',
    onedriveAuthorizationExpired: 'Microsoft authorization expired. Authorize again.',
    onedriveConnectFailed: 'Failed to connect to OneDrive (HTTP {status})',
    onedriveDownloadFailed: 'Failed to download {key} from OneDrive (HTTP {status})',
    onedriveUploadFailed: 'Failed to upload {key} to OneDrive (HTTP {status})',
  },
  chat: {
    continueWithToolResults:
      '[TOOL_RESULTS]\n{toolResults}\n[/TOOL_RESULTS]\n\nContinue answering based on the tool results above.',
    maxToolSteps: '(Maximum tool-call steps reached; conversation ended)',
    interrupted: 'The assistant was interrupted. Please send your message again.',
    turnAborted: 'Chat turn aborted by user.',
    sessionReset: 'Chat session was reset.',
    operationCancelled: 'Chat operation was cancelled.',
  },
  localBackend: {
    offlineOrUnpaired:
      'Local backend is offline or not paired. Start the local backend server and pair it in Settings.',
    pairingTokenMismatch: 'Pairing token mismatch. Copy the token printed by the local backend.',
    pairingTokenMismatchSettings:
      'Pairing token mismatch. Copy the token printed by the local backend into Settings -> Local Backend.',
    missingGeminiApiKey: 'GEMINI_API_KEY is not set in the local backend .env file.',
    httpError: 'Local backend returned HTTP {status}.',
    unreachable: 'Unable to reach local backend.',
    offline: 'Local backend is offline.',
    toolRequestFailed: 'Local backend tool request failed (HTTP {status}).',
    mcpAddFailed: 'Failed to add MCP server (HTTP {status}).',
    mcpRemoveFailed: 'Failed to remove MCP server (HTTP {status}).',
    mcpRefreshFailed: 'Failed to refresh MCP server (HTTP {status}).',
    chatFailed:
      'Local backend chat failed with HTTP {status}. Check that the local server is running and paired.',
    streamFailed: 'Local backend stream failed.',
    notConfigured: 'Local backend is not configured.',
    toolNameRequired: 'Tool name is required.',
    serverIdRequired: 'Server id is required.',
    noPendingToolApprovals: 'No pending tool approvals.',
    toolExecutionCancelled: '\n\n*(Tool execution cancelled by user.)*',
  },
} as const;
