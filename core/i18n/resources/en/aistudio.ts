import type { AiStudioMessages } from '../zh-CN/aistudio';

export const aiStudio = {
  common: {
    close: 'Close',
  },
  conversation: {
    defaultTitle: 'AI Studio Chat',
  },
  bar: {
    backendReady: 'Backend Ready',
    keylessReady: 'Keyless Ready',
    unpaired: 'Unpaired',
    backendOffline: 'Backend Offline',
    counts: '{memories} Mem · {skills} Skills · {tools} Tools',
    checkBackendTitle: 'Check local backend connection',
    checkedBackendToast: 'Checked local backend status',
    loopApprovalNeeded: 'Approval needed',
    loopPaused: 'Paused ({used}/{max})',
    loopProgress: 'Loop {used}/{max}',
    contextSynced: 'Context Synced',
    injectContext: 'Inject Context',
    injectContextAutoTitle:
      'Auto-Inject is ON (syncs System Instructions automatically). Click to force-inject now.',
    injectContextManualTitle: 'Inject your Memories, Preset, Skills, and Tools into AI Studio.',
    autoOn: 'Auto: On',
    autoOff: 'Auto: Off',
    autoModeOnToast:
      'Zero-Click Auto Mode ON — context sync, read-only MCP tools, auto-memory & skills active',
    autoModePausedToast: 'Auto Mode paused',
    autoModeTitle:
      'Automatically sync context and run read-only local/MCP tools, auto-memory, and skill creation for any model in AI Studio',
    skills: 'Skills',
    tools: 'Tools',
    toolsWithCount: 'Tools ({count})',
    addMemory: '+ Memory',
    resetLoop: 'Reset Loop',
    resetLoopToast: 'Auto-Loop step counter reset',
    expand: 'Expand',
    hide: 'Hide',
  },
  skillsDrawer: {
    title: 'Insert Skill into AI Studio',
    searchPlaceholder: 'Filter skills by name or description...',
    emptyNoSkills: 'No enabled skills yet. Add or import Skills in the AI Studio++ sidepanel.',
    emptyNoMatches: 'No skills match your filter.',
    defaultDescription: 'Reusable skill instruction',
  },
  memoryDrawer: {
    title: 'Save Long-Term Memory',
    placeholder: 'Remember a project fact, preference, or constraint...',
    categories: {
      user: 'User Preference',
      topic: 'Project / Topic',
      feedback: 'Feedback / Rule',
      reference: 'Reference',
    },
    save: 'Save Memory',
    emptyError: 'Enter memory text first',
  },
  toolsDrawer: {
    title: 'Local Tool Runner & Keyless Auto-Loop',
    scanPage: 'Scan Page',
    detectedCallsToast: 'Detected {count} tool call(s) in latest AI Studio turn',
    noCallsToast: 'No tool calls detected in latest turn',
    loopActiveNote:
      'Auto-Loop is active ({used}/{max} steps). Read-only tools run and reply automatically; file writes and shell commands pause here for approval.',
    loopInactiveNote:
      'Click Inject Context first so AI Studio knows your tools, then turn on Auto-Loop to run tools locally with zero Gemini API key.',
    empty:
      'No tool calls detected yet. When AI Studio emits a tool call, it appears here for execution or approval.',
    status: {
      pending: 'Awaiting approval',
      running: 'Running...',
      done: 'Completed',
      error: 'Failed',
    },
    approveAndSendBack: 'Approve & Send Back',
    approveAndRun: 'Approve & Run',
    dismiss: 'Dismiss',
    insertIntoAiStudio: 'Insert into AI Studio',
    copyOutput: 'Copy Output',
    copiedOutputToast: 'Copied tool output',
  },
  autoLoop: {
    watching: 'Watching AI Studio replies for tool calls',
    off: 'Auto-Loop off',
    stepCounterReset: 'Step counter reset',
    promptInputNotFound: 'AI Studio prompt input not found',
    promptInputNotFoundNotify: 'Could not find AI Studio prompt input to send tool results.',
    sendingResult: 'Sending tool result back to AI Studio',
    sentResult: 'Sent tool result ({used}/{max})',
    pausedAfterStepsNotify:
      'Auto-Loop paused after {max} autonomous steps. Click Reset to continue.',
    insertedClickRun: 'Inserted tool result — click Run in AI Studio',
    insertedClickRunNotify: 'Inserted tool result into AI Studio prompt. Click Run to continue.',
    pausedSafetyCap: 'Paused at {max}-step safety cap',
    waitingApproval: '{count} tool call(s) waiting for approval',
    approvalNeededNotify: 'Approval needed for {tools}',
    runningTools: 'Running {tools}...',
    toolErrorNotify: 'Auto-Loop tool error: {message}',
  },
  memory: {
    savedFromAiStudio: 'Saved from Google AI Studio',
  },
  toasts: {
    autoSavedMemory: 'Auto-saved memory: {detail}',
    savedReusableSkill: 'Saved reusable skill',
    injectedSystemInstructions: 'Injected {count} chars into System Instructions',
    systemInstructionsUpToDate: 'System Instructions already up to date',
    prependedPrompt:
      'Prepended {count} chars into Prompt (open System Instructions to inject there)',
    insertedSkill: 'Inserted skill "/{name}"',
    savedMemory: 'Saved memory to local library',
    insertedToolResult: 'Inserted {name} result into AI Studio',
  },
  errors: {
    localBackendOffline: 'Local backend offline',
    noActiveContext: 'No active memory, preset, or skill context is configured yet.',
    inputsNotFound:
      'Could not find the AI Studio System Instructions or Prompt input on this page.',
    composeContextFailed: 'Failed to compose system context.',
    promptInputNotFound: 'AI Studio prompt input not found.',
    saveMemoryFailed: 'Failed to save memory.',
    localBackendToolFailed: 'Local backend tool execution failed.',
    toolExecutionFailed: 'Tool execution failed',
  },
} as const satisfies AiStudioMessages;
